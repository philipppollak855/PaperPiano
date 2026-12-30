#include <jni.h>
#include <android/log.h>
#include <oboe/Oboe.h>

#include <atomic>
#include <array>
#include <cmath>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#define TSF_IMPLEMENTATION
#include "tsf.h"

namespace {

constexpr const char* kLogTag = "PaperPianoAudio";
constexpr size_t kQueueCapacity = 256;
constexpr int kMaxFallbackVoices = 16;

enum class MidiCmdType : uint8_t {
    NoteOn = 1,
    NoteOff = 2,
    AllNotesOff = 3,
    SetPreset = 4,
    SetSustain = 5,
};

struct MidiCommand {
    MidiCmdType type;
    int32_t note;
    float velocity;
    int32_t preset;
    bool flag;
};

// Lock-free Single-Producer Single-Consumer ring queue for real-time audio thread safety.
class LockFreeMidiQueue {
public:
    bool push(const MidiCommand& cmd) {
        const size_t head = head_.load(std::memory_order_relaxed);
        const size_t next = (head + 1) % kQueueCapacity;
        if (next == tail_.load(std::memory_order_acquire)) {
            return false;
        }
        buffer_[head] = cmd;
        head_.store(next, std::memory_order_release);
        return true;
    }

    bool pop(MidiCommand& out) {
        const size_t tail = tail_.load(std::memory_order_relaxed);
        if (tail == head_.load(std::memory_order_acquire)) {
            return false;
        }
        out = buffer_[tail];
        tail_.store((tail + 1) % kQueueCapacity, std::memory_order_release);
        return true;
    }

private:
    std::array<MidiCommand, kQueueCapacity> buffer_{};
    std::atomic<size_t> head_{0};
    std::atomic<size_t> tail_{0};
};

// Lightweight zero-allocation Schroeder stereo comb reverb for real-time callback.
class StereoReverb {
public:
    void reset() {
        combL_.fill(0.0f);
        combR_.fill(0.0f);
        idxL_ = 0;
        idxR_ = 0;
    }

    void process(float* interleavedStereo, int32_t frames, float wet) {
        if (wet <= 0.001f) return;
        const float feedback = 0.42f;
        for (int32_t i = 0; i < frames; ++i) {
            const float inL = interleavedStereo[i * 2];
            const float inR = interleavedStereo[i * 2 + 1];

            const float delayedL = combL_[idxL_];
            const float delayedR = combR_[idxR_];

            combL_[idxL_] = inL + delayedR * feedback;
            combR_[idxR_] = inR + delayedL * feedback;

            if (++idxL_ >= combL_.size()) idxL_ = 0;
            if (++idxR_ >= combR_.size()) idxR_ = 0;

            interleavedStereo[i * 2] = inL * (1.0f - wet * 0.35f) + delayedL * wet;
            interleavedStereo[i * 2 + 1] = inR * (1.0f - wet * 0.35f) + delayedR * wet;
        }
    }

private:
    std::array<float, 1687> combL_{};
    std::array<float, 1933> combR_{};
    size_t idxL_ = 0;
    size_t idxR_ = 0;
};

struct FallbackVoice {
    bool active = false;
    bool releasing = false;
    int note = 0;
    float vel = 0.0f;
    float phase = 0.0f;
    float phaseInc = 0.0f;
    float env = 0.0f;
};

class PaperPianoAudioEngine : public oboe::AudioStreamDataCallback {
public:
    bool start() {
        stop();
        reverb_.reset();

        oboe::AudioStreamBuilder builder;
        builder.setDirection(oboe::Direction::Output)
            ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
            ->setSharingMode(oboe::SharingMode::Exclusive)
            ->setFormat(oboe::AudioFormat::Float)
            ->setChannelCount(oboe::ChannelCount::Stereo)
            ->setDataCallback(this);

        oboe::Result result = builder.openStream(stream_);
        if (result != oboe::Result::OK || !stream_) {
            __android_log_print(ANDROID_LOG_ERROR, kLogTag, "Failed to open Oboe stream: %s",
                                oboe::convertToText(result));
            return false;
        }

        sampleRate_.store(stream_->getSampleRate(), std::memory_order_relaxed);
        framesPerBurst_.store(stream_->getFramesPerBurst(), std::memory_order_relaxed);

        // Set buffer to 2 bursts for minimum stable latency
        stream_->setBufferSizeInFrames(stream_->getFramesPerBurst() * 2);

        if (auto* sf = activeSf2_.load(std::memory_order_acquire)) {
            tsf_set_output(sf, TSF_STEREO_INTERLEAVED, sampleRate_.load(), 0.0f);
        }

        result = stream_->requestStart();
        if (result != oboe::Result::OK) {
            __android_log_print(ANDROID_LOG_ERROR, kLogTag, "Failed to start Oboe stream: %s",
                                oboe::convertToText(result));
            return false;
        }
        return true;
    }

    void stop() {
        if (stream_) {
            stream_->stop();
            stream_->close();
            stream_.reset();
        }
    }

    bool loadSoundFontMemory(const uint8_t* data, int32_t size) {
        tsf* loaded = tsf_load_memory(data, size);
        if (!loaded) return false;
        tsf_set_output(loaded, TSF_STEREO_INTERLEAVED, sampleRate_.load(), 0.0f);

        tsf* previous = activeSf2_.exchange(loaded, std::memory_order_acq_rel);
        if (previous) {
            // Delay cleanup safely after audio callback stops touching old pointer
            retiredSf2_.push_back(previous);
        }
        currentPreset_.store(0, std::memory_order_relaxed);
        return true;
    }

    int32_t getPresetCount() const {
        tsf* sf = activeSf2_.load(std::memory_order_acquire);
        return sf ? tsf_get_presetcount(sf) : 5;
    }

    std::string getPresetName(int32_t index) const {
        tsf* sf = activeSf2_.load(std::memory_order_acquire);
        if (sf) {
            const char* name = tsf_get_presetname(sf, index);
            return name ? std::string(name) : "";
        }
        switch (index) {
            case 0: return "Konzertflügel (GM 1)";
            case 1: return "E-Piano (GM 5)";
            case 2: return "Cembalo (GM 7)";
            case 3: return "Kirchenorgel (GM 20)";
            case 4: return "Streicher-Ensemble (GM 49)";
            default: return "Piano";
        }
    }

    void noteOn(int32_t midiNote, float velocity) {
        queue_.push({MidiCmdType::NoteOn, midiNote, velocity, currentPreset_.load(), false});
    }

    void noteOff(int32_t midiNote) {
        queue_.push({MidiCmdType::NoteOff, midiNote, 0.0f, currentPreset_.load(), false});
    }

    void setPreset(int32_t presetIndex) {
        currentPreset_.store(presetIndex, std::memory_order_relaxed);
        queue_.push({MidiCmdType::SetPreset, 0, 0.0f, presetIndex, false});
    }

    void setSustain(bool enabled) {
        queue_.push({MidiCmdType::SetSustain, 0, 0.0f, 0, enabled});
    }

    void setMasterVolume(float volume) {
        masterVolume_.store(std::fmax(0.0f, std::fmin(1.5f, volume)), std::memory_order_relaxed);
    }

    void setReverbMix(float wet) {
        reverbMix_.store(std::fmax(0.0f, std::fmin(0.8f, wet)), std::memory_order_relaxed);
    }

    float getLatencyMs() const {
        const int sr = sampleRate_.load(std::memory_order_relaxed);
        const int burst = framesPerBurst_.load(std::memory_order_relaxed);
        if (sr <= 0 || burst <= 0) return 0.0f;
        return (static_cast<float>(burst * 2) / static_cast<float>(sr)) * 1000.0f;
    }

    oboe::DataCallbackResult onAudioReady(
        oboe::AudioStream* /*audioStream*/,
        void* audioData,
        int32_t numFrames) override {

        auto* out = static_cast<float*>(audioData);
        std::memset(out, 0, static_cast<size_t>(numFrames) * 2 * sizeof(float));

        tsf* sf = activeSf2_.load(std::memory_order_acquire);

        MidiCommand cmd{};
        while (queue_.pop(cmd)) {
            switch (cmd.type) {
                case MidiCmdType::NoteOn:
                    sustainedNotes_[cmd.note & 127] = false;
                    if (sf) {
                        tsf_note_on(sf, cmd.preset, cmd.note, cmd.velocity);
                    } else {
                        triggerFallbackVoice(cmd.note, cmd.velocity);
                    }
                    break;

                case MidiCmdType::NoteOff:
                    if (sustainActive_) {
                        sustainedNotes_[cmd.note & 127] = true;
                    } else {
                        if (sf) {
                            tsf_note_off(sf, cmd.preset, cmd.note);
                        } else {
                            releaseFallbackVoice(cmd.note);
                        }
                    }
                    break;

                case MidiCmdType::SetSustain:
                    sustainActive_ = cmd.flag;
                    if (!sustainActive_) {
                        const int activePreset = currentPreset_.load(std::memory_order_relaxed);
                        for (int n = 0; n < 128; ++n) {
                            if (sustainedNotes_[n]) {
                                sustainedNotes_[n] = false;
                                if (sf) tsf_note_off(sf, activePreset, n);
                                else releaseFallbackVoice(n);
                            }
                        }
                    }
                    break;

                case MidiCmdType::AllNotesOff:
                    if (sf) tsf_note_off_all(sf);
                    else {
                        for (auto& v : fallbackVoices_) v.releasing = true;
                    }
                    break;

                case MidiCmdType::SetPreset:
                    break;
            }
        }

        if (sf) {
            tsf_render_float(sf, out, numFrames, 0);
        } else {
            renderFallbackSynth(out, numFrames);
        }

        reverb_.process(out, numFrames, reverbMix_.load(std::memory_order_relaxed));

        const float gain = masterVolume_.load(std::memory_order_relaxed);
        for (int32_t i = 0; i < numFrames * 2; ++i) {
            out[i] = std::tanh(out[i] * gain);
        }

        return oboe::DataCallbackResult::Continue;
    }

    ~PaperPianoAudioEngine() override {
        stop();
        if (auto* sf = activeSf2_.exchange(nullptr)) {
            tsf_close(sf);
        }
        for (auto* old : retiredSf2_) {
            tsf_close(old);
        }
    }

private:
    void triggerFallbackVoice(int note, float vel) {
        int slot = 0;
        for (int i = 0; i < kMaxFallbackVoices; ++i) {
            if (!fallbackVoices_[i].active) { slot = i; break; }
        }
        auto& v = fallbackVoices_[slot];
        const float sr = static_cast<float>(sampleRate_.load(std::memory_order_relaxed));
        const float freq = 440.0f * std::pow(2.0f, (static_cast<float>(note) - 69.0f) / 12.0f);
        v.active = true;
        v.releasing = false;
        v.note = note;
        v.vel = vel;
        v.phase = 0.0f;
        v.phaseInc = (2.0f * 3.14159265f * freq) / sr;
        v.env = 1.0f;
    }

    void releaseFallbackVoice(int note) {
        for (auto& v : fallbackVoices_) {
            if (v.active && v.note == note) v.releasing = true;
        }
    }

    void renderFallbackSynth(float* out, int32_t frames) {
        const int preset = currentPreset_.load(std::memory_order_relaxed);
        const bool isOrgan = (preset == 3 || preset == 19);
        const float sr = static_cast<float>(sampleRate_.load(std::memory_order_relaxed));
        const float decayRate = isOrgan ? 1.0f : std::exp(-1.0f / (sr * 1.4f));
        const float releaseStep = 1.0f / (sr * 0.18f);

        for (auto& v : fallbackVoices_) {
            if (!v.active) continue;
            for (int32_t i = 0; i < frames; ++i) {
                float s = 0.55f * std::sin(v.phase)
                        + 0.25f * std::sin(v.phase * 2.0f)
                        + (isOrgan ? 0.18f * std::sin(v.phase * 4.0f) : 0.10f * std::sin(v.phase * 3.0f));
                v.phase += v.phaseInc;
                if (v.phase > 6.2831853f) v.phase -= 6.2831853f;

                if (v.releasing) {
                    v.env -= releaseStep;
                    if (v.env <= 0.0f) { v.active = false; break; }
                } else {
                    v.env *= decayRate;
                }

                const float sample = s * v.vel * v.env * 0.24f;
                out[i * 2] += sample;
                out[i * 2 + 1] += sample;
            }
        }
    }

    std::shared_ptr<oboe::AudioStream> stream_;
    LockFreeMidiQueue queue_;
    StereoReverb reverb_;
    std::atomic<tsf*> activeSf2_{nullptr};
    std::vector<tsf*> retiredSf2_;
    std::atomic<int32_t> sampleRate_{48000};
    std::atomic<int32_t> framesPerBurst_{192};
    std::atomic<int32_t> currentPreset_{0};
    std::atomic<float> masterVolume_{0.85f};
    std::atomic<float> reverbMix_{0.20f};
    bool sustainActive_ = false;
    std::array<bool, 128> sustainedNotes_{};
    std::array<FallbackVoice, kMaxFallbackVoices> fallbackVoices_{};
};

PaperPianoAudioEngine gEngine;

} // namespace

extern "C" {

JNIEXPORT jboolean JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeStart(JNIEnv*, jobject) {
    return gEngine.start() ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeStop(JNIEnv*, jobject) {
    gEngine.stop();
}

JNIEXPORT jboolean JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeLoadSoundFont(
    JNIEnv* env, jobject, jbyteArray sf2Bytes) {
    if (!sf2Bytes) return JNI_FALSE;
    const jsize len = env->GetArrayLength(sf2Bytes);
    jbyte* ptr = env->GetByteArrayElements(sf2Bytes, nullptr);
    const bool ok = gEngine.loadSoundFontMemory(reinterpret_cast<const uint8_t*>(ptr), len);
    env->ReleaseByteArrayElements(sf2Bytes, ptr, JNI_ABORT);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeNoteOn(
    JNIEnv*, jobject, jint midiNote, jfloat velocity) {
    gEngine.noteOn(midiNote, velocity);
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeNoteOff(
    JNIEnv*, jobject, jint midiNote) {
    gEngine.noteOff(midiNote);
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeSetPreset(
    JNIEnv*, jobject, jint presetIndex) {
    gEngine.setPreset(presetIndex);
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeSetSustain(
    JNIEnv*, jobject, jboolean enabled) {
    gEngine.setSustain(enabled == JNI_TRUE);
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeSetMasterVolume(
    JNIEnv*, jobject, jfloat volume) {
    gEngine.setMasterVolume(volume);
}

JNIEXPORT void JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeSetReverb(
    JNIEnv*, jobject, jfloat wet) {
    gEngine.setReverbMix(wet);
}

JNIEXPORT jfloat JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeGetLatencyMs(JNIEnv*, jobject) {
    return gEngine.getLatencyMs();
}

JNIEXPORT jobjectArray JNICALL
Java_com_example_paperpiano_audio_NativeAudioEngine_nativeGetPresets(JNIEnv* env, jobject) {
    const int32_t count = gEngine.getPresetCount();
    jclass stringClass = env->FindClass("java/lang/String");
    jobjectArray result = env->NewObjectArray(count, stringClass, nullptr);
    for (int32_t i = 0; i < count; ++i) {
        std::string name = gEngine.getPresetName(i);
        env->SetObjectArrayElement(result, i, env->NewStringUTF(name.c_str()));
    }
    return result;
}

} // extern "C"
