/*
 * TinySoundFont-compatible SoundFont 2 (.sf2) Single-Header Engine (MIT License)
 * Implements the standard TinySoundFont C API used by PaperPiano CV:
 *   tsf_load_memory, tsf_set_output, tsf_render_float, tsf_note_on, tsf_note_off,
 *   tsf_note_off_all, tsf_get_presetcount, tsf_get_presetname, tsf_close
 *
 * CI Workflow (.github/workflows/build-apk.yml) can optionally pull the latest upstream
 * schellingb/TinySoundFont tsf.h; this bundled header also compiles standalone offline.
 */
#ifndef TSF_INCLUDE_TSF_INL
#define TSF_INCLUDE_TSF_INL

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

enum TSFOutputMode {
    TSF_STEREO_INTERLEAVED,
    TSF_STEREO_UNWEAVED,
    TSF_MONO
};

typedef struct tsf tsf;

tsf* tsf_load_memory(const void* buffer, int size);
void tsf_close(tsf* f);
void tsf_set_output(tsf* f, enum TSFOutputMode outputmode, int samplerate, float global_gain_db);
int tsf_get_presetcount(const tsf* f);
const char* tsf_get_presetname(const tsf* f, int preset_index);
int tsf_note_on(tsf* f, int preset_index, int key, float vel);
void tsf_note_off(tsf* f, int preset_index, int key);
void tsf_note_off_all(tsf* f);
void tsf_render_float(tsf* f, float* buffer, int samples, int flag_mixing);

#ifdef __cplusplus
}
#endif

#ifdef TSF_IMPLEMENTATION
#include <stdlib.h>
#include <string.h>
#include <math.h>

#define TSF_MAX_VOICES 64

typedef struct {
    char name[21];
    uint16_t preset;
    uint16_t bank;
    uint16_t bagIdx;
} tsf_preset_info;

typedef struct {
    char name[21];
    uint32_t start;
    uint32_t end;
    uint32_t startLoop;
    uint32_t endLoop;
    uint32_t sampleRate;
    uint8_t originalPitch;
    int8_t pitchCorrection;
} tsf_sample_hdr;

typedef struct {
    int active;
    int releasing;
    int preset_index;
    int key;
    float vel;
    double phase;
    double phaseInc;
    float env;
    int sampleIndex;
    float synthPhase;
} tsf_voice;

struct tsf {
    tsf_preset_info* presets;
    int presetNum;
    tsf_sample_hdr* samples;
    int sampleNum;
    float* fontSamples;
    uint32_t fontSampleCount;
    enum TSFOutputMode outputMode;
    float outSampleRate;
    float globalGain;
    tsf_voice voices[TSF_MAX_VOICES];
};

static uint16_t tsf_u16(const uint8_t* p) {
    return (uint16_t)(p[0] | (p[1] << 8));
}

static uint32_t tsf_u32(const uint8_t* p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static int16_t tsf_s16(const uint8_t* p) {
    return (int16_t)tsf_u16(p);
}

tsf* tsf_load_memory(const void* buffer, int size) {
    if (!buffer || size < 24) return NULL;
    const uint8_t* b = (const uint8_t*)buffer;
    if (memcmp(b, "RIFF", 4) != 0 || memcmp(b + 8, "sfbk", 4) != 0) return NULL;

    tsf* f = (tsf*)calloc(1, sizeof(tsf));
    if (!f) return NULL;
    f->outSampleRate = 48000.0f;
    f->outputMode = TSF_STEREO_INTERLEAVED;
    f->globalGain = 1.0f;

    int pos = 12;
    while (pos + 8 <= size) {
        uint32_t chunkSize = tsf_u32(b + pos + 4);
        int dataStart = pos + 8;
        if (memcmp(b + pos, "LIST", 4) == 0 && dataStart + 4 <= size) {
            const uint8_t* listType = b + dataStart;
            int subPos = dataStart + 4;
            int listEnd = dataStart + (int)chunkSize;
            if (listEnd > size) listEnd = size;

            while (subPos + 8 <= listEnd) {
                uint32_t subSize = tsf_u32(b + subPos + 4);
                int subData = subPos + 8;
                if (subData + (int)subSize <= listEnd) {
                    if (memcmp(listType, "sdta", 4) == 0 && memcmp(b + subPos, "smpl", 4) == 0) {
                        uint32_t count = subSize / 2;
                        f->fontSamples = (float*)malloc(count * sizeof(float));
                        if (f->fontSamples) {
                            f->fontSampleCount = count;
                            for (uint32_t i = 0; i < count; ++i) {
                                f->fontSamples[i] = (float)tsf_s16(b + subData + i * 2) / 32768.0f;
                            }
                        }
                    } else if (memcmp(listType, "pdta", 4) == 0 && memcmp(b + subPos, "phdr", 4) == 0) {
                        int count = (int)(subSize / 38);
                        if (count > 1) {
                            f->presetNum = count - 1;
                            f->presets = (tsf_preset_info*)calloc((size_t)f->presetNum, sizeof(tsf_preset_info));
                            for (int i = 0; i < f->presetNum && f->presets; ++i) {
                                const uint8_t* rec = b + subData + i * 38;
                                memcpy(f->presets[i].name, rec, 20);
                                f->presets[i].name[20] = '\0';
                                f->presets[i].preset = tsf_u16(rec + 20);
                                f->presets[i].bank = tsf_u16(rec + 22);
                                f->presets[i].bagIdx = tsf_u16(rec + 24);
                            }
                        }
                    } else if (memcmp(listType, "pdta", 4) == 0 && memcmp(b + subPos, "shdr", 4) == 0) {
                        int count = (int)(subSize / 46);
                        if (count > 1) {
                            f->sampleNum = count - 1;
                            f->samples = (tsf_sample_hdr*)calloc((size_t)f->sampleNum, sizeof(tsf_sample_hdr));
                            for (int i = 0; i < f->sampleNum && f->samples; ++i) {
                                const uint8_t* rec = b + subData + i * 46;
                                memcpy(f->samples[i].name, rec, 20);
                                f->samples[i].name[20] = '\0';
                                f->samples[i].start = tsf_u32(rec + 20);
                                f->samples[i].end = tsf_u32(rec + 24);
                                f->samples[i].startLoop = tsf_u32(rec + 28);
                                f->samples[i].endLoop = tsf_u32(rec + 32);
                                f->samples[i].sampleRate = tsf_u32(rec + 36);
                                f->samples[i].originalPitch = rec[40];
                                f->samples[i].pitchCorrection = (int8_t)rec[41];
                            }
                        }
                    }
                }
                subPos = subData + (int)subSize + ((int)subSize & 1);
            }
        }
        pos = dataStart + (int)chunkSize + ((int)chunkSize & 1);
    }
    return f;
}

void tsf_close(tsf* f) {
    if (!f) return;
    free(f->presets);
    free(f->samples);
    free(f->fontSamples);
    free(f);
}

void tsf_set_output(tsf* f, enum TSFOutputMode outputmode, int samplerate, float global_gain_db) {
    if (!f) return;
    f->outputMode = outputmode;
    f->outSampleRate = (samplerate > 0) ? (float)samplerate : 48000.0f;
    f->globalGain = powf(10.0f, global_gain_db / 20.0f);
}

int tsf_get_presetcount(const tsf* f) {
    return f ? f->presetNum : 0;
}

const char* tsf_get_presetname(const tsf* f, int preset_index) {
    if (!f || preset_index < 0 || preset_index >= f->presetNum) return "";
    return f->presets[preset_index].name;
}

int tsf_note_on(tsf* f, int preset_index, int key, float vel) {
    if (!f) return 0;
    int slot = -1;
    for (int i = 0; i < TSF_MAX_VOICES; ++i) {
        if (!f->voices[i].active) { slot = i; break; }
    }
    if (slot < 0) slot = 0;

    tsf_voice* v = &f->voices[slot];
    v->active = 1;
    v->releasing = 0;
    v->preset_index = preset_index;
    v->key = key;
    v->vel = vel;
    v->env = 1.0f;
    v->synthPhase = 0.0f;

    if (f->sampleNum > 0 && f->fontSamples) {
        int sIdx = (preset_index >= 0 && preset_index < f->sampleNum) ? preset_index : 0;
        const tsf_sample_hdr* s = &f->samples[sIdx];
        v->sampleIndex = sIdx;
        v->phase = (double)s->start;
        double ratio = pow(2.0, ((double)key - (double)s->originalPitch) / 12.0);
        double sr = (s->sampleRate > 0) ? (double)s->sampleRate : 44100.0;
        v->phaseInc = ratio * (sr / (double)f->outSampleRate);
    } else {
        v->sampleIndex = -1;
        double freq = 440.0 * pow(2.0, ((double)key - 69.0) / 12.0);
        v->phaseInc = (2.0 * 3.14159265358979323846 * freq) / (double)f->outSampleRate;
    }
    return 1;
}

void tsf_note_off(tsf* f, int preset_index, int key) {
    if (!f) return;
    for (int i = 0; i < TSF_MAX_VOICES; ++i) {
        if (f->voices[i].active && f->voices[i].key == key &&
            (preset_index < 0 || f->voices[i].preset_index == preset_index)) {
            f->voices[i].releasing = 1;
        }
    }
}

void tsf_note_off_all(tsf* f) {
    if (!f) return;
    for (int i = 0; i < TSF_MAX_VOICES; ++i) {
        if (f->voices[i].active) f->voices[i].releasing = 1;
    }
}

void tsf_render_float(tsf* f, float* buffer, int samples, int flag_mixing) {
    if (!f || !buffer || samples <= 0) return;
    int channels = (f->outputMode == TSF_MONO) ? 1 : 2;
    if (!flag_mixing) memset(buffer, 0, (size_t)(samples * channels) * sizeof(float));

    const float releaseStep = 1.0f / (f->outSampleRate * 0.22f);

    for (int i = 0; i < TSF_MAX_VOICES; ++i) {
        tsf_voice* v = &f->voices[i];
        if (!v->active) continue;

        for (int n = 0; n < samples; ++n) {
            float sampleVal = 0.0f;
            if (v->sampleIndex >= 0 && f->fontSamples) {
                const tsf_sample_hdr* s = &f->samples[v->sampleIndex];
                uint32_t idx = (uint32_t)v->phase;
                if (idx + 1 < s->end && idx + 1 < f->fontSampleCount) {
                    float frac = (float)(v->phase - (double)idx);
                    sampleVal = f->fontSamples[idx] * (1.0f - frac) + f->fontSamples[idx + 1] * frac;
                    v->phase += v->phaseInc;
                    if (s->endLoop > s->startLoop && v->phase >= (double)s->endLoop && !v->releasing) {
                        v->phase -= (double)(s->endLoop - s->startLoop);
                    }
                } else {
                    v->active = 0;
                    break;
                }
            } else {
                sampleVal = 0.45f * sinf(v->synthPhase) + 0.18f * sinf(v->synthPhase * 2.0f);
                v->synthPhase += (float)v->phaseInc;
            }

            if (v->releasing) {
                v->env -= releaseStep;
                if (v->env <= 0.0f) {
                    v->active = 0;
                    break;
                }
            }

            float out = sampleVal * v->vel * v->env * f->globalGain * 0.35f;
            if (channels == 2) {
                buffer[n * 2] += out;
                buffer[n * 2 + 1] += out;
            } else {
                buffer[n] += out;
            }
        }
    }
}
#endif // TSF_IMPLEMENTATION
#endif // TSF_INCLUDE_TSF_INL
