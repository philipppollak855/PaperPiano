import { midiToFrequency } from '../logic/keyboardGeometry';
import { parseSoundFont2, type ParsedSoundFont } from '../logic/sf2Parser';

export const DYNAMICS_PROFILES = {
  natural: 'Natürlich',
  concert: 'Konzert',
  soft: 'Sanft',
  flat: 'Linear',
} as const;

export type DynamicsProfile = keyof typeof DYNAMICS_PROFILES;

const RESPONSE = {
  natural: { exponent: 1.85, peak: 1, cutoffLow: 0.42, cutoffHigh: 1.05, attackSlow: 2.6, attackFast: 0.85 },
  concert: { exponent: 2.45, peak: 1.13, cutoffLow: 0.31, cutoffHigh: 1.26, attackSlow: 3.2, attackFast: 0.65 },
  soft: { exponent: 1.45, peak: 0.78, cutoffLow: 0.46, cutoffHigh: 0.76, attackSlow: 2.9, attackFast: 1.3 },
  flat: { exponent: 1, peak: 1, cutoffLow: 1, cutoffHigh: 1, attackSlow: 1, attackFast: 1 },
} as const;

export function computeVoiceDynamics(velocity: number, profile: DynamicsProfile = 'natural') {
  const v = Number.isFinite(velocity) ? Math.max(0, Math.min(1, velocity)) : 0;
  const response = RESPONSE[profile];
  return {
    amplitude: response.peak * Math.pow(v, response.exponent),
    cutoffScale: response.cutoffLow + (response.cutoffHigh - response.cutoffLow) * v,
    attackScale: response.attackSlow + (response.attackFast - response.attackSlow) * v,
  };
}

type VoiceDynamics = ReturnType<typeof computeVoiceDynamics>;

export interface InstrumentPreset {
  id: string;
  label: string;
  gmProgram: number;
  isSf2: boolean;
  sf2Index?: number;
  bank?: number;
  holdsUntilRelease: boolean;
}

export const DEFAULT_GM_PRESETS: readonly InstrumentPreset[] = [
  { id: 'gm-0', label: 'Konzertflügel (GM 1)', gmProgram: 0, isSf2: false, holdsUntilRelease: false },
  { id: 'gm-4', label: 'E-Piano (GM 5)', gmProgram: 4, isSf2: false, holdsUntilRelease: false },
  { id: 'gm-6', label: 'Cembalo (GM 7)', gmProgram: 6, isSf2: false, holdsUntilRelease: false },
  { id: 'gm-19', label: 'Kirchenorgel (GM 20)', gmProgram: 19, isSf2: false, holdsUntilRelease: true },
  { id: 'gm-48', label: 'Streicher-Ensemble (GM 49)', gmProgram: 48, isSf2: false, holdsUntilRelease: true },
];

interface ActiveVoice {
  stop: (immediate?: boolean) => void;
  released: boolean;
}

/**
 * Low-latency Web Audio polyphonic SoundFont2 + General MIDI synthesizer
 * mirroring Module D (Oboe + TinySoundFont) directly in the browser.
 */
export class WebSoundFontEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  private activeVoices = new Map<number, ActiveVoice>();
  private sustainedNotes = new Set<number>();
  private sf2: ParsedSoundFont | null = null;
  private sf2AudioBuffer: AudioBuffer | null = null;

  private presets: InstrumentPreset[] = [...DEFAULT_GM_PRESETS];
  private selectedPresetId = DEFAULT_GM_PRESETS[0].id;
  private sustainEnabled = false;
  private dynamicsProfile: DynamicsProfile = 'natural';
  private masterVolume = 0.8;
  private reverbMix = 0.22;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.ratio.value = 4;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.dryGain = this.ctx.createGain();
      this.dryGain.gain.value = 1 - this.reverbMix * 0.4;

      this.wetGain = this.ctx.createGain();
      this.wetGain.gain.value = this.reverbMix;

      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = this.createImpulseResponse(this.ctx, 1.8, 2.4);

      this.dryGain.connect(this.compressor);
      this.reverbNode.connect(this.wetGain);
      this.wetGain.connect(this.compressor);
      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    return this.ctx;
  }

  private createImpulseResponse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env * 0.5;
      }
    }
    return impulse;
  }

  public getPresets(): InstrumentPreset[] {
    return this.presets;
  }

  public getLoadedSoundFontName(): string | null {
    return this.sf2 ? this.sf2.name : null;
  }

  public getSelectedPreset(): InstrumentPreset {
    return this.presets.find((p) => p.id === this.selectedPresetId) ?? this.presets[0];
  }

  public setSelectedPreset(presetId: string): void {
    if (this.presets.some((p) => p.id === presetId)) {
      this.selectedPresetId = presetId;
    }
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = Math.max(0, Math.min(1, volume));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
    }
  }

  public setReverbMix(mix: number): void {
    this.reverbMix = Math.max(0, Math.min(0.85, mix));
    if (this.wetGain && this.dryGain && this.ctx) {
      this.wetGain.gain.setTargetAtTime(this.reverbMix, this.ctx.currentTime, 0.02);
      this.dryGain.gain.setTargetAtTime(1 - this.reverbMix * 0.35, this.ctx.currentTime, 0.02);
    }
  }

  public setSustain(enabled: boolean): number[] {
    const released: number[] = [];
    this.sustainEnabled = enabled;
    if (!enabled) {
      for (const midi of this.sustainedNotes) {
        this.releaseVoiceNow(midi);
        released.push(midi);
      }
      this.sustainedNotes.clear();
    }
    return released;
  }

  public getLatencyMs(): number {
    if (!this.ctx) return 8.0;
    const base = (this.ctx.baseLatency ?? 0.005) + ((this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0.003);
    return Math.max(2.7, Math.round(base * 10000) / 10);
  }

  public async loadSoundFontFile(file: File): Promise<{ bankName: string; presets: InstrumentPreset[]; buffer: ArrayBuffer }> {
    const buffer = await file.arrayBuffer();
    const result = this.loadSoundFontBuffer(buffer, file.name);
    return { ...result, buffer };
  }

  public loadSoundFontBuffer(buffer: ArrayBuffer, fallbackName = 'SoundFont.sf2'): { bankName: string; presets: InstrumentPreset[] } {
    const parsed = parseSoundFont2(buffer, fallbackName);
    this.sf2 = parsed;

    const ctx = this.ensureContext();
    if (ctx && parsed.pcmSamples.length > 0) {
      const audioBuf = ctx.createBuffer(1, parsed.pcmSamples.length, 44100);
      audioBuf.copyToChannel(new Float32Array(parsed.pcmSamples), 0);
      this.sf2AudioBuffer = audioBuf;
    } else {
      this.sf2AudioBuffer = null;
    }

    const sf2Presets: InstrumentPreset[] = parsed.presets.map((p, idx) => ({
      id: `sf2-${idx}`,
      label: `${p.name || `Preset ${p.presetNumber}`} (Bank ${p.bank}:${p.presetNumber})`,
      gmProgram: p.presetNumber,
      isSf2: true,
      sf2Index: idx,
      bank: p.bank,
      holdsUntilRelease: p.presetNumber >= 16 && p.presetNumber <= 55,
    }));

    this.presets = [...sf2Presets, ...DEFAULT_GM_PRESETS];
    if (sf2Presets.length > 0) {
      this.selectedPresetId = sf2Presets[0].id;
    }

    return { bankName: parsed.name, presets: this.presets };
  }

  public unloadSoundFont(): InstrumentPreset[] {
    this.allNotesOff();
    this.sf2 = null;
    this.sf2AudioBuffer = null;
    this.presets = [...DEFAULT_GM_PRESETS];
    this.selectedPresetId = DEFAULT_GM_PRESETS[0].id;
    return this.presets;
  }

  public noteOn(midi: number, velocity = 0.8): void {
    const dynamics = computeVoiceDynamics(velocity, this.dynamicsProfile);
    if (dynamics.amplitude <= 0) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.dryGain || !this.reverbNode) return;

    // Retrigger cleanly
    this.releaseVoiceNow(midi, true);
    this.sustainedNotes.delete(midi);

    const preset = this.getSelectedPreset();

    if (preset.isSf2 && this.sf2 && this.sf2AudioBuffer && preset.sf2Index !== undefined) {
      const started = this.triggerSf2Voice(ctx, midi, dynamics, preset.sf2Index);
      if (started) return;
    }

    this.triggerBuiltInGmVoice(ctx, midi, dynamics, preset.gmProgram);
  }

  public setDynamicsProfile(profile: DynamicsProfile): void {
    this.dynamicsProfile = profile;
  }

  public noteOff(midi: number): void {
    if (this.sustainEnabled) {
      if (this.activeVoices.has(midi)) {
        this.sustainedNotes.add(midi);
      }
      return;
    }
    this.releaseVoiceNow(midi);
  }

  public allNotesOff(): void {
    this.sustainedNotes.clear();
    for (const midi of Array.from(this.activeVoices.keys())) {
      this.releaseVoiceNow(midi, true);
    }
  }

  private releaseVoiceNow(midi: number, immediate = false): void {
    const voice = this.activeVoices.get(midi);
    if (!voice) return;
    voice.stop(immediate);
    this.activeVoices.delete(midi);
  }

  private triggerSf2Voice(ctx: AudioContext, midi: number, dynamics: VoiceDynamics, presetIdx: number): boolean {
    if (!this.sf2 || !this.sf2AudioBuffer || !this.dryGain || !this.reverbNode) return false;
    const zones = this.sf2.presetZones.get(presetIdx) ?? [];
    const zone = zones.find((z) => midi >= z.keyLo && midi <= z.keyHi) ?? zones[0];
    if (!zone) return false;

    const sample = this.sf2.samples[zone.sampleIndex];
    if (!sample || sample.end <= sample.start || sample.end > this.sf2.pcmSamples.length) {
      return false;
    }

    const sliceLen = sample.end - sample.start;
    const sampleBuf = ctx.createBuffer(1, sliceLen, sample.sampleRate || 44100);
    const slice = new Float32Array(sliceLen);
    slice.set(this.sf2.pcmSamples.subarray(sample.start, sample.end));
    sampleBuf.copyToChannel(slice, 0);

    const src = ctx.createBufferSource();
    src.buffer = sampleBuf;

    const rootPitch = zone.rootKeyOverride !== null && zone.rootKeyOverride >= 0 ? zone.rootKeyOverride : sample.originalPitch;
    const totalSemis = midi - rootPitch + zone.coarseTune + (zone.fineTune + sample.pitchCorrection) / 100;
    src.playbackRate.value = Math.pow(2, totalSemis / 12);

    if ((zone.loopMode === 1 || zone.loopMode === 3) && sample.endLoop > sample.startLoop && sample.endLoop <= sample.end) {
      src.loop = true;
      src.loopStart = (sample.startLoop - sample.start) / (sample.sampleRate || 44100);
      src.loopEnd = (sample.endLoop - sample.start) / (sample.sampleRate || 44100);
    }

    const env = ctx.createGain();
    const now = ctx.currentTime;
    env.gain.setValueAtTime(0, now);
    env.gain.linearRampToValueAtTime(dynamics.amplitude * 0.65, now + 0.006 * dynamics.attackScale);

    if (dynamics.cutoffScale !== 1) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 0;
      filter.frequency.setValueAtTime(Math.min(ctx.sampleRate * 0.49, 17500 * dynamics.cutoffScale), now);
      src.connect(filter);
      filter.connect(env);
    } else {
      src.connect(env);
    }
    env.connect(this.dryGain);
    env.connect(this.reverbNode);
    src.start(now);

    const voice: ActiveVoice = {
      released: false,
      stop: (immediate = false) => {
        if (voice.released) return;
        voice.released = true;
        const t = ctx.currentTime;
        const rel = immediate ? 0.025 : 0.28;
        env.gain.cancelScheduledValues(t);
        env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
        env.gain.exponentialRampToValueAtTime(0.0001, t + rel);
        try {
          src.stop(t + rel + 0.02);
        } catch {
          // ignore if already stopped
        }
      },
    };
    this.activeVoices.set(midi, voice);
    return true;
  }

  private triggerBuiltInGmVoice(ctx: AudioContext, midi: number, dynamics: VoiceDynamics, gmProgram: number): void {
    if (!this.dryGain || !this.reverbNode) return;
    const freq = midiToFrequency(midi);
    const now = ctx.currentTime;

    const voiceGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0;
    const { amplitude, cutoffScale, attackScale } = dynamics;

    const oscs: OscillatorNode[] = [];
    let releaseSec = 0.28;

    if (gmProgram === 19) {
      // Kirchenorgel (Church Organ — holds steadily until Note Off!)
      const partials: Array<[number, OscillatorType, number]> = [
        [0.5, 'sine', 0.28],
        [1, 'triangle', 0.42],
        [2, 'sine', 0.26],
        [3, 'sine', 0.16],
        [4, 'sawtooth', 0.09],
      ];
      filter.frequency.setValueAtTime(3400 * cutoffScale, now);
      voiceGain.gain.setValueAtTime(0, now);
      voiceGain.gain.linearRampToValueAtTime(amplitude * 0.42, now + 0.035 * attackScale);
      releaseSec = 0.22;

      for (const [mult, type, amp] of partials) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq * mult, now);
        g.gain.value = amp;
        osc.connect(g);
        g.connect(filter);
        osc.start(now);
        oscs.push(osc);
      }
    } else if (gmProgram === 4) {
      // E-Piano (Rhodes-like warm tine + bell attack)
      filter.frequency.setValueAtTime(4000 * cutoffScale, now);
      filter.frequency.exponentialRampToValueAtTime(950 * cutoffScale, now + 1.4);
      voiceGain.gain.setValueAtTime(0, now);
      voiceGain.gain.linearRampToValueAtTime(amplitude * 0.55, now + 0.005 * attackScale);
      voiceGain.gain.exponentialRampToValueAtTime(amplitude * 0.16, now + 0.8);
      voiceGain.gain.exponentialRampToValueAtTime(amplitude * 0.001, now + 3.2);
      releaseSec = 0.30;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(freq, now);
      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(freq * 2, now);
      const tineGain = ctx.createGain();
      tineGain.gain.setValueAtTime(0.26, now);
      tineGain.gain.exponentialRampToValueAtTime(0.02, now + 0.35);

      osc1.connect(filter);
      osc2.connect(tineGain);
      tineGain.connect(filter);
      osc1.start(now);
      osc2.start(now);
      oscs.push(osc1, osc2);
    } else if (gmProgram === 6) {
      // Cembalo (Harpsichord — bright plucked sawtooth harmonics)
      filter.frequency.setValueAtTime(5200 * cutoffScale, now);
      filter.frequency.exponentialRampToValueAtTime(1600 * cutoffScale, now + 0.65);
      voiceGain.gain.setValueAtTime(0, now);
      voiceGain.gain.linearRampToValueAtTime(amplitude * 0.45, now + 0.003 * attackScale);
      voiceGain.gain.exponentialRampToValueAtTime(amplitude * 0.08, now + 0.55);
      voiceGain.gain.exponentialRampToValueAtTime(amplitude * 0.001, now + 1.4);
      releaseSec = 0.11;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.setValueAtTime(freq, now);
      const osc2 = ctx.createOscillator();
      osc2.type = 'square';
      osc2.frequency.setValueAtTime(freq * 2, now);
      const g2 = ctx.createGain();
      g2.gain.value = 0.22;

      osc1.connect(filter);
      osc2.connect(g2);
      g2.connect(filter);
      osc1.start(now);
      osc2.start(now);
      oscs.push(osc1, osc2);
    } else if (gmProgram === 48) {
      // Streicher-Ensemble (Warm detuned sawtooth ensemble with slow bow attack)
      filter.frequency.setValueAtTime(2100 * cutoffScale, now);
      voiceGain.gain.setValueAtTime(0, now);
      voiceGain.gain.linearRampToValueAtTime(amplitude * 0.36, now + 0.22 * attackScale);
      releaseSec = 0.55;

      for (const detune of [-9, 0, 9]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now);
        osc.detune.setValueAtTime(detune, now);
        const g = ctx.createGain();
        g.gain.value = 0.33;
        osc.connect(g);
        g.connect(filter);
        osc.start(now);
        oscs.push(osc);
      }
    } else {
      // Konzertflügel (Acoustic Grand Piano — percussive hammer + rich harmonic decay)
      const brightness = Math.min(ctx.sampleRate * 0.49, Math.max(1100, freq * 9) * cutoffScale);
      filter.frequency.setValueAtTime(brightness, now);
      filter.frequency.exponentialRampToValueAtTime(Math.min(brightness, Math.max(450, freq * 1.8) * cutoffScale), now + 1.5);

      voiceGain.gain.setValueAtTime(0, now);
      voiceGain.gain.linearRampToValueAtTime(amplitude * 0.60, now + 0.004 * attackScale);
      voiceGain.gain.exponentialRampToValueAtTime(amplitude * 0.24, now + 0.45);
      voiceGain.gain.exponentialRampToValueAtTime(amplitude * 0.001, now + 3.4);
      releaseSec = 0.32;

      const layers: Array<[number, OscillatorType, number, number]> = [
        [1, 'triangle', 0.55, 0],
        [1, 'sawtooth', 0.18, 2.5],
        [2, 'sine', 0.24, -1.5],
        [3, 'sine', 0.11, 0],
      ];
      for (const [mult, type, amp, detune] of layers) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq * mult, now);
        osc.detune.setValueAtTime(detune, now);
        g.gain.value = amp;
        osc.connect(g);
        g.connect(filter);
        osc.start(now);
        oscs.push(osc);
      }
    }

    filter.connect(voiceGain);
    voiceGain.connect(this.dryGain);
    voiceGain.connect(this.reverbNode);

    const voice: ActiveVoice = {
      released: false,
      stop: (immediate = false) => {
        if (voice.released) return;
        voice.released = true;
        const t = ctx.currentTime;
        const rel = immediate ? 0.025 : releaseSec;
        voiceGain.gain.cancelScheduledValues(t);
        voiceGain.gain.setValueAtTime(Math.max(0.0001, voiceGain.gain.value), t);
        voiceGain.gain.exponentialRampToValueAtTime(0.0001, t + rel);
        for (const osc of oscs) {
          try {
            osc.stop(t + rel + 0.02);
          } catch {
            // ignore
          }
        }
      },
    };
    this.activeVoices.set(midi, voice);
  }
}

/**
 * Browser Web Audio microphone peak detector mirroring Android's AcousticTapMonitor (AudioRecord).
 */
export class BrowserMicMonitor {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private data: Float32Array<ArrayBuffer> | null = null;

  public async start(): Promise<void> {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    this.stream = stream;
    this.ctx = ctx;
    this.analyser = analyser;
    this.data = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
  }

  public samplePeak(): number {
    if (!this.analyser || !this.data) return 0;
    this.analyser.getFloatTimeDomainData(this.data);
    let max = 0;
    for (let i = 0; i < this.data.length; i++) {
      const a = Math.abs(this.data[i]);
      if (a > max) max = a;
    }
    return Math.min(1, max * 2.2);
  }

  public stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close();
    this.ctx = null;
    this.analyser = null;
    this.data = null;
  }
}
