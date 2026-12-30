export type PartnerMessage =
  | { type: 'noteOn'; midi: number; velocity: number; timestampMs: number }
  | { type: 'noteOff'; midi: number; timestampMs: number }
  | { type: 'allNotesOff' }
  | { type: 'sustain'; enabled: boolean }
  | { type: 'preset'; presetId: string }
  | { type: 'ping'; timestampMs: number };

export interface ScheduledNoteEvent {
  id: number;
  midi: number;
  /** Start time in ms relative to piece start */
  startMs: number;
  /** Duration in ms */
  durationMs: number;
  velocity: number;
  hand: 'left' | 'right';
}

export interface LiveRibbonNote {
  id: number;
  midi: number;
  startMs: number;
  endMs: number | null;
  velocity: number;
  hand: 'left' | 'right';
}

export interface VisualSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alpha: number;
  radius: number;
  color: string;
}

export type VisualizerThemeId = 'sapphire-gold' | 'concert-amber' | 'aurora-studio';

export interface VisualizerTheme {
  id: VisualizerThemeId;
  label: string;
  bgTop: string;
  bgBottom: string;
  leftPrimary: string;
  leftEdge: string;
  leftGlow: string;
  rightPrimary: string;
  rightEdge: string;
  rightGlow: string;
  strikeLine: string;
  sparkTintLeft: string;
  sparkTintRight: string;
}

export const VISUALIZER_THEMES: Record<VisualizerThemeId, VisualizerTheme> = {
  'sapphire-gold': {
    id: 'sapphire-gold',
    label: 'Rousseau Eis & Saphir',
    bgTop: '#010205',
    bgBottom: '#050811',
    leftPrimary: '#4B82EE',
    leftEdge: '#93C5FD',
    leftGlow: 'rgba(75, 130, 238, 0.72)',
    rightPrimary: '#BCE4F8',
    rightEdge: '#F0F9FF',
    rightGlow: 'rgba(198, 235, 255, 0.85)',
    strikeLine: '#8FC8FF',
    sparkTintLeft: '#93C5FD',
    sparkTintRight: '#E0F2FE',
  },
  'concert-amber': {
    id: 'concert-amber',
    label: 'Bernstein & Gold',
    bgTop: '#030201',
    bgBottom: '#0D0804',
    leftPrimary: '#D97706',
    leftEdge: '#FCD34D',
    leftGlow: 'rgba(245, 158, 11, 0.72)',
    rightPrimary: '#FEF08A',
    rightEdge: '#FFFBEB',
    rightGlow: 'rgba(254, 240, 138, 0.84)',
    strikeLine: '#FBBF24',
    sparkTintLeft: '#FDBA74',
    sparkTintRight: '#FEF9C3',
  },
  'aurora-studio': {
    id: 'aurora-studio',
    label: 'Nordlicht',
    bgTop: '#010406',
    bgBottom: '#041016',
    leftPrimary: '#10B981',
    leftEdge: '#6EE7B7',
    leftGlow: 'rgba(16, 185, 129, 0.72)',
    rightPrimary: '#7DD3FC',
    rightEdge: '#E0F2FE',
    rightGlow: 'rgba(125, 211, 252, 0.84)',
    strikeLine: '#5EEAD4',
    sparkTintLeft: '#6EE7B7',
    sparkTintRight: '#BAE6FD',
  },
};

export function serializePartnerMessage(msg: PartnerMessage): string {
  return JSON.stringify(msg);
}

/**
 * Safely parses JSON MIDI events coming from the Android PartnerStreamClient
 * or another browser tab via BroadcastChannel / WSS Relay.
 */
export function parsePartnerMessage(raw: unknown): PartnerMessage | null {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object') return null;
    const rec = obj as Record<string, unknown>;

    if (rec.type === 'noteOn' && typeof rec.midi === 'number') {
      const midi = Math.round(rec.midi);
      if (midi < 0 || midi > 127) return null;
      const velocity =
        typeof rec.velocity === 'number'
          ? Math.max(0.05, Math.min(1, rec.velocity))
          : typeof rec.vel === 'number'
          ? Math.max(0.05, Math.min(1, rec.vel))
          : 0.8;
      return {
        type: 'noteOn',
        midi,
        velocity,
        timestampMs: typeof rec.timestampMs === 'number' ? rec.timestampMs : Date.now(),
      };
    }

    if (rec.type === 'noteOff' && typeof rec.midi === 'number') {
      const midi = Math.round(rec.midi);
      if (midi < 0 || midi > 127) return null;
      return {
        type: 'noteOff',
        midi,
        timestampMs: typeof rec.timestampMs === 'number' ? rec.timestampMs : Date.now(),
      };
    }

    if (rec.type === 'allNotesOff') {
      return { type: 'allNotesOff' };
    }

    if (rec.type === 'sustain' && typeof rec.enabled === 'boolean') {
      return { type: 'sustain', enabled: rec.enabled };
    }

    if (rec.type === 'preset' && typeof rec.presetId === 'string') {
      return { type: 'preset', presetId: rec.presetId };
    }

    if (rec.type === 'ping') {
      return {
        type: 'ping',
        timestampMs: typeof rec.timestampMs === 'number' ? rec.timestampMs : Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Generates a cinematic Concert Nocturne / Prelude piece spanning bass, flowing mid-register
 * arpeggios, and soaring upper-octave singing melody notes (like Rousseau / SeeMusic showcases).
 */
export function buildConcertDemoScore(): { notes: ScheduledNoteEvent[]; loopDurationMs: number } {
  // 8 harmonic bars: [bass1, bass2, arp1, arp2, arp3, melodyHigh1, melodyHigh2]
  const bars: readonly (readonly [number, number, number, number, number, number, number])[] = [
    [48, 55, 60, 64, 67, 79, 84], // C major
    [45, 52, 57, 60, 64, 81, 84], // Am7
    [41, 48, 53, 57, 60, 77, 81], // Fmaj7
    [43, 50, 55, 59, 62, 79, 83], // G6
    [48, 55, 60, 64, 67, 84, 88], // Cmaj7
    [45, 52, 57, 60, 67, 81, 86], // Am9
    [41, 48, 53, 57, 64, 79, 84], // Fmaj9
    [43, 50, 55, 59, 65, 79, 83], // G7
  ];

  const stepMs = 185;
  const notes: ScheduledNoteEvent[] = [];
  let nextId = 1;

  bars.forEach((chord, barIdx) => {
    const barStart = barIdx * 16 * stepMs;
    const [b1, b2, a1, a2, a3, mel1, mel2] = chord;

    // Soaring long luminous melody notes in the right hand (high crystal register)
    notes.push({
      id: nextId++,
      midi: mel1,
      startMs: barStart + stepMs * 1,
      durationMs: stepMs * 6.8,
      velocity: 0.88,
      hand: 'right',
    });
    notes.push({
      id: nextId++,
      midi: mel2,
      startMs: barStart + stepMs * 8.5,
      durationMs: stepMs * 6.5,
      velocity: 0.92,
      hand: 'right',
    });

    for (let half = 0; half < 2; half++) {
      const halfStart = barStart + half * 8 * stepMs;
      // Left hand flowing sapphire arpeggio
      const leftSeq = [b1, b2, a1, a2, a3, a2, a1, b2];
      leftSeq.forEach((midi, idx) => {
        notes.push({
          id: nextId++,
          midi,
          startMs: halfStart + idx * stepMs,
          durationMs: idx === 0 ? stepMs * 2.8 : stepMs * 1.15,
          velocity: idx === 0 ? 0.82 : 0.64 + (idx % 3) * 0.05,
          hand: 'left',
        });
      });

      // Delicate upper-register harmonic bell notes
      notes.push({
        id: nextId++,
        midi: mel1 - 5,
        startMs: halfStart + stepMs * 5,
        durationMs: stepMs * 1.5,
        velocity: 0.72,
        hand: 'right',
      });
    }
  });

  return {
    notes,
    loopDurationMs: bars.length * 16 * stepMs,
  };
}

/**
 * Projects a falling note's vertical start/end Y coordinates onto a viewport of height `strikeY`.
 * `lookaheadMs` controls how many milliseconds of upcoming notes are visible above the keyboard.
 */
export function computeFallingNoteRectY(
  noteStartMs: number,
  noteDurationMs: number,
  playheadMs: number,
  strikeY: number,
  lookaheadMs: number
): { yTop: number; yBottom: number; isStriking: boolean } | null {
  const noteEndMs = noteStartMs + noteDurationMs;
  if (noteEndMs < playheadMs || noteStartMs > playheadMs + lookaheadMs) {
    return null;
  }

  const pxPerMs = strikeY / Math.max(100, lookaheadMs);
  const yBottom = Math.min(strikeY, strikeY - (noteStartMs - playheadMs) * pxPerMs);
  const yTop = Math.max(-4, strikeY - (noteEndMs - playheadMs) * pxPerMs);
  const isStriking = playheadMs >= noteStartMs && playheadMs <= noteEndMs;

  return { yTop, yBottom, isStriking };
}
