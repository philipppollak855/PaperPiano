import { BLACK_KEY_HEIGHT, getKeyboardSpec, hitTestKeyboard, type KeyboardSize } from './keyboardGeometry';

export interface FingertipSample {
  /** Stable fingertip identifier (0..9: 2 hands x landmarks 4, 8, 12, 16, 20) */
  id: number;
  /** Normalized keyboard u coordinate (0..1) via inverse homography */
  u: number;
  /** Normalized keyboard v coordinate (0..1) via inverse homography */
  v: number;
  /** Height above paper plane: 0 = touching paper, >0 = raised above key */
  z: number;
  /** Vertical image scale at this key relative to the near edge (optical samples only). */
  verticalScale?: number;
  /** Timestamp in ms */
  timestampMs: number;
}

export interface TapEvent {
  type: 'noteOn' | 'noteOff';
  midi: number;
  velocity: number; // 0..1
  fingerId: number;
  source: 'visual' | 'hybrid-mic' | 'release';
}

export interface TapDetectorConfig {
  keyboardSize: KeyboardSize;
  /** Sensitivity 0.1 (strict) .. 1.0 (sensitive) */
  sensitivity: number;
  /** Debounce hysteresis window in ms (default 40ms per spec 35-45ms) */
  debounceMs: number;
  /** Maximum simultaneous active voices (default 10) */
  maxPolyphony: number;
  /** Enable acoustic peak boost from microphone */
  micTriggerEnabled: boolean;
  /** Sustain pedal state (defers Note Off until released) */
  sustainEnabled: boolean;
}

interface FingerState {
  lastZ: number;
  lastVelZ: number;
  lastTimeMs: number;
  activeMidi: number | null;
  lastTriggerMs: number;
}

export class HybridTapDetector {
  private fingerStates = new Map<number, FingerState>();
  /** Currently sounding MIDI notes -> count of holding fingers or 'sustained' */
  private heldMidiFingers = new Map<number, Set<number>>();
  private sustainedMidi = new Set<number>();
  private config: TapDetectorConfig;

  constructor(config?: Partial<TapDetectorConfig>) {
    this.config = {
      keyboardSize: 61,
      sensitivity: 0.65,
      debounceMs: 40,
      maxPolyphony: 10,
      micTriggerEnabled: false,
      sustainEnabled: false,
      ...config,
    };
  }

  public updateConfig(partial: Partial<TapDetectorConfig>): TapEvent[] {
    const prevSize = this.config.keyboardSize;
    const prevSustain = this.config.sustainEnabled;
    this.config = { ...this.config, ...partial };
    if (prevSize !== this.config.keyboardSize) return this.reset();
    const events: TapEvent[] = [];

    if (prevSustain && !this.config.sustainEnabled) {
      for (const midi of this.sustainedMidi) {
        if (!this.heldMidiFingers.has(midi)) {
          events.push({ type: 'noteOff', midi, velocity: 0, fingerId: -1, source: 'release' });
        }
      }
      this.sustainedMidi.clear();
    }

    return events;
  }

  public getConfig(): TapDetectorConfig {
    return { ...this.config };
  }

  public getActiveNotes(): number[] {
    const active = new Set<number>();
    for (const midi of this.heldMidiFingers.keys()) active.add(midi);
    for (const midi of this.sustainedMidi) active.add(midi);
    return Array.from(active).sort((a, b) => a - b);
  }

  public reset(): TapEvent[] {
    const events: TapEvent[] = [];
    for (const midi of this.getActiveNotes()) {
      events.push({ type: 'noteOff', midi, velocity: 0, fingerId: -1, source: 'release' });
    }
    this.fingerStates.clear();
    this.heldMidiFingers.clear();
    this.sustainedMidi.clear();
    return events;
  }

  /**
   * Processes one frame of up to 10 fingertip samples plus an optional normalized
   * acoustic microphone peak level (0..1) from AudioRecord / Web Audio analyser.
   */
  public processFrame(samples: readonly FingertipSample[], acousticPeak = 0): TapEvent[] {
    const events: TapEvent[] = [];
    const seenIds = new Set<number>();

    // Higher sensitivity lowers the required tap height threshold and deceleration impulse.
    const touchZThreshold = 0.08 + this.config.sensitivity * 0.14;
    const minDownwardImpulse = Math.max(0.05, 0.36 - this.config.sensitivity * 0.28);
    const micPeakThreshold = Math.max(0.12, 0.55 - this.config.sensitivity * 0.35);
    const hasAcousticTap = this.config.micTriggerEnabled && acousticPeak >= micPeakThreshold;

    for (const sample of samples) {
      seenIds.add(sample.id);
      const prev = this.fingerStates.get(sample.id);
      const key = hitTestKeyboard(sample.u, sample.v, this.config.keyboardSize);
      const compression = 1 - Math.max(0.35, Math.min(1, sample.verticalScale ?? 1));
      const liftZThreshold = touchZThreshold + 0.06 + 0.04 * compression;
      const requiredImpulse = minDownwardImpulse * (1 - 0.28 * compression);

      if (!prev) {
        this.fingerStates.set(sample.id, {
          lastZ: sample.z,
          lastVelZ: 0,
          lastTimeMs: sample.timestampMs,
          activeMidi: null,
          lastTriggerMs: -1e9,
        });
        continue;
      }

      const dtSec = Math.max(0.004, (sample.timestampMs - prev.lastTimeMs) / 1000);
      // Downward velocity is positive when z decreases toward paper plane (0).
      const velZ = (prev.lastZ - sample.z) / dtSec;
      // Sudden deceleration upon hitting the desk: previously moving down fast, now stopped at surface.
      const decelerationImpulse = prev.lastVelZ - velZ;

      const isOnPaper = sample.z <= touchZThreshold;
      const isLifted = sample.z >= liftZThreshold;

      if (prev.activeMidi !== null) {
        const heldKey = compression > 0 && getKeyboardSpec(this.config.keyboardSize).keys.find((k) => k.midi === prev.activeMidi);
        const onInnerEdge = heldKey && sample.u >= heldKey.u0 && sample.u <= heldKey.u1 &&
          Math.abs(sample.v - BLACK_KEY_HEIGHT) <= 0.06 * compression;
        const leftKey = (!key || key.midi !== prev.activeMidi) && !onInnerEdge;
        if (isLifted || leftKey) {
          this.releaseFingerFromMidi(sample.id, prev.activeMidi, events);
          prev.activeMidi = null;
        }
      }

      if (prev.activeMidi === null && key && isOnPaper) {
        const elapsedSinceTrigger = sample.timestampMs - prev.lastTriggerMs;
        const visualStrike =
          (prev.lastZ > touchZThreshold && velZ >= requiredImpulse) ||
          decelerationImpulse >= requiredImpulse;
        const micStrike = hasAcousticTap && sample.z <= touchZThreshold + 0.04;

        if ((visualStrike || micStrike) && elapsedSinceTrigger >= this.config.debounceMs) {
          const activeCount = this.getActiveNotes().length;
          const alreadySounding =
            this.heldMidiFingers.has(key.midi) || this.sustainedMidi.has(key.midi);

          if (alreadySounding || activeCount < this.config.maxPolyphony) {
            const rawVel = micStrike
              ? Math.min(1, 0.35 + acousticPeak * 0.65)
              : Math.min(1, 0.38 + Math.min(1, Math.max(velZ, decelerationImpulse) / 2.2) * 0.62);
            const velocity = Math.round(rawVel * 100) / 100;

            prev.activeMidi = key.midi;
            prev.lastTriggerMs = sample.timestampMs;

            let fingers = this.heldMidiFingers.get(key.midi);
            if (!fingers) {
              fingers = new Set<number>();
              this.heldMidiFingers.set(key.midi, fingers);
            }
            fingers.add(sample.id);
            this.sustainedMidi.delete(key.midi);

            events.push({
              type: 'noteOn',
              midi: key.midi,
              velocity,
              fingerId: sample.id,
              source: micStrike ? 'hybrid-mic' : 'visual',
            });
          }
        }
      }

      prev.lastZ = sample.z;
      prev.lastVelZ = velZ;
      prev.lastTimeMs = sample.timestampMs;
    }

    // Release fingers no longer present in frame
    for (const [fingerId, state] of this.fingerStates.entries()) {
      if (!seenIds.has(fingerId)) {
        if (state.activeMidi !== null) {
          this.releaseFingerFromMidi(fingerId, state.activeMidi, events);
        }
        this.fingerStates.delete(fingerId);
      }
    }

    return events;
  }

  private releaseFingerFromMidi(fingerId: number, midi: number, events: TapEvent[]): void {
    const fingers = this.heldMidiFingers.get(midi);
    if (!fingers) return;
    fingers.delete(fingerId);
    if (fingers.size === 0) {
      this.heldMidiFingers.delete(midi);
      if (this.config.sustainEnabled) {
        this.sustainedMidi.add(midi);
      } else {
        events.push({ type: 'noteOff', midi, velocity: 0, fingerId, source: 'release' });
      }
    }
  }
}
