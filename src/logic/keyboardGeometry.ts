export interface PianoKey {
  midi: number;
  name: string;
  octave: number;
  isBlack: boolean;
  /** Normalized x start in [0, 1] across the 61-key span */
  u0: number;
  /** Normalized x end in [0, 1] across the 61-key span */
  u1: number;
  /** Normalized y start in [0, 1] (top edge) */
  v0: number;
  /** Normalized y end in [0, 1] (bottom edge: 1.0 for white, 0.62 for black) */
  v1: number;
  /** Index among white keys (0..35) or -1 for black keys */
  whiteIndex: number;
}

export const MIDI_MIN = 36; // C2
export const MIDI_MAX = 96; // C7
export const TOTAL_KEYS = 61;
export const WHITE_KEY_COUNT = 36;
export const BLACK_KEY_COUNT = 25;
export const BLACK_KEY_HEIGHT = 0.62;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const BLACK_SEMITONES = new Set([1, 3, 6, 8, 10]);

/** Offsets of black key centers relative to the boundary between adjacent white keys (in white-key widths). */
const BLACK_OFFSET_BY_SEMITONE: Record<number, number> = {
  1: -0.05, // C# slightly left of C|D boundary
  3: 0.05,  // D# slightly right of D|E boundary
  6: -0.07, // F# slightly left of F|G boundary
  8: 0.0,   // G# centered on G|A boundary
  10: 0.07, // A# slightly right of A|B boundary
};

const BLACK_KEY_WIDTH_RATIO = 0.60;

export function midiToNoteName(midi: number): string {
  const semitone = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[semitone]}${octave}`;
}

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function buildKeyboard61(): PianoKey[] {
  const whiteStep = 1 / WHITE_KEY_COUNT;
  const blackHalfWidth = (whiteStep * BLACK_KEY_WIDTH_RATIO) / 2;
  const keys: PianoKey[] = [];
  let whiteIdx = 0;

  for (let midi = MIDI_MIN; midi <= MIDI_MAX; midi++) {
    const semitone = midi % 12;
    const isBlack = BLACK_SEMITONES.has(semitone);
    const name = midiToNoteName(midi);
    const octave = Math.floor(midi / 12) - 1;

    if (!isBlack) {
      const u0 = whiteIdx * whiteStep;
      const u1 = (whiteIdx + 1) * whiteStep;
      keys.push({
        midi,
        name,
        octave,
        isBlack: false,
        u0,
        u1,
        v0: 0,
        v1: 1,
        whiteIndex: whiteIdx,
      });
      whiteIdx++;
    } else {
      const boundaryU = whiteIdx * whiteStep;
      const offset = (BLACK_OFFSET_BY_SEMITONE[semitone] ?? 0) * whiteStep;
      const centerU = boundaryU + offset;
      keys.push({
        midi,
        name,
        octave,
        isBlack: true,
        u0: Math.max(0, centerU - blackHalfWidth),
        u1: Math.min(1, centerU + blackHalfWidth),
        v0: 0,
        v1: BLACK_KEY_HEIGHT,
        whiteIndex: -1,
      });
    }
  }

  return keys;
}

export const KEYBOARD_61: readonly PianoKey[] = buildKeyboard61();
export const WHITE_KEYS_61: readonly PianoKey[] = KEYBOARD_61.filter((k) => !k.isBlack);
export const BLACK_KEYS_61: readonly PianoKey[] = KEYBOARD_61.filter((k) => k.isBlack);

/**
 * Maps a normalized keyboard coordinate (u, v) in [0, 1] x [0, 1] to a MIDI note (36..96).
 * Black keys have higher hit priority in the upper region (v <= BLACK_KEY_HEIGHT).
 * Returns null if outside the keyboard rectangle.
 */
export function hitTestKeyboard61(u: number, v: number): PianoKey | null {
  if (u < 0 || u > 1 || v < 0 || v > 1) {
    return null;
  }

  if (v <= BLACK_KEY_HEIGHT) {
    for (let i = 0; i < BLACK_KEYS_61.length; i++) {
      const key = BLACK_KEYS_61[i];
      if (u >= key.u0 && u <= key.u1) {
        return key;
      }
    }
  }

  const whiteIdx = Math.min(WHITE_KEY_COUNT - 1, Math.max(0, Math.floor(u * WHITE_KEY_COUNT)));
  return WHITE_KEYS_61[whiteIdx] ?? null;
}

/**
 * Formats active MIDI notes sorted ascending as "C4 + E4 + G4".
 */
export function formatActiveNotes(midiNotes: Iterable<number>): string {
  const sorted = Array.from(new Set(midiNotes)).sort((a, b) => a - b);
  if (sorted.length === 0) return '—';
  return sorted.map(midiToNoteName).join(' + ');
}

/**
 * Standard OpenCV DICT_4X4_50 4x4 bit matrices (1 = white cell, 0 = black cell)
 * for corner marker IDs 0 (Top-Left), 1 (Top-Right), 2 (Bottom-Right), 3 (Bottom-Left).
 * Rendered inside a 6x6 grid with a 1-cell solid black outer border.
 */
export const ARUCO_4X4_50: Record<0 | 1 | 2 | 3, readonly (readonly (0 | 1)[])[]> = {
  0: [
    [1, 0, 1, 1],
    [0, 1, 0, 1],
    [0, 0, 1, 1],
    [0, 0, 1, 0],
  ],
  1: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [1, 0, 0, 1],
    [1, 0, 1, 0],
  ],
  2: [
    [0, 0, 1, 1],
    [0, 0, 1, 1],
    [0, 0, 1, 0],
    [1, 1, 0, 1],
  ],
  3: [
    [1, 0, 0, 1],
    [1, 0, 0, 1],
    [0, 1, 0, 0],
    [0, 1, 1, 0],
  ],
};
