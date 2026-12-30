export type PartnerMessage =
  | { type: 'noteOn'; midi: number; velocity: number; timestampMs: number }
  | { type: 'noteOff'; midi: number; timestampMs: number }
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
  leftGlow: string;
  rightPrimary: string;
  rightGlow: string;
  strikeLine: string;
}

export const VISUALIZER_THEMES: Record<VisualizerThemeId, VisualizerTheme> = {
  'sapphire-gold': {
    id: 'sapphire-gold',
    label: 'Saphir & Gold',
    bgTop: '#05070C',
    bgBottom: '#0B1120',
    leftPrimary: '#F59E0B',
    leftGlow: 'rgba(245, 158, 11, 0.55)',
    rightPrimary: '#06B6D4',
    rightGlow: 'rgba(6, 182, 212, 0.58)',
    strikeLine: '#38BDF8',
  },
  'concert-amber': {
    id: 'concert-amber',
    label: 'Bernstein-Saal',
    bgTop: '#090705',
    bgBottom: '#16110B',
    leftPrimary: '#D97706',
    leftGlow: 'rgba(217, 119, 6, 0.52)',
    rightPrimary: '#FDE68A',
    rightGlow: 'rgba(253, 230, 138, 0.52)',
    strikeLine: '#F59E0B',
  },
  'aurora-studio': {
    id: 'aurora-studio',
    label: 'Nordlicht',
    bgTop: '#04090B',
    bgBottom: '#091820',
    leftPrimary: '#10B981',
    leftGlow: 'rgba(16, 185, 129, 0.55)',
    rightPrimary: '#38BDF8',
    rightGlow: 'rgba(56, 189, 248, 0.58)',
    strikeLine: '#34D399',
  },
};

export function serializePartnerMessage(msg: PartnerMessage): string {
  return JSON.stringify(msg);
}

/**
 * Safely parses JSON MIDI events coming from the Android PartnerStreamClient
 * (WebSocket LAN bridge) or another browser tab via BroadcastChannel.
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
 * Generates a flowing Bach-inspired C-Major Prelude arpeggio sequence for the
 * Partner-Computer Falling Notes concert mode (loops cleanly every 8 bars).
 */
export function buildConcertDemoScore(): { notes: ScheduledNoteEvent[]; loopDurationMs: number } {
  // 8 harmonic measures (each broken chord arpeggiated twice = 16 sixteenth-note pulses per bar)
  const bars: readonly (readonly [number, number, number, number, number])[] = [
    [48, 52, 55, 60, 64], // C major
    [48, 50, 57, 62, 65], // Dm7/C
    [47, 50, 55, 62, 65], // G7/B
    [48, 52, 55, 60, 64], // C major
    [48, 52, 57, 64, 69], // Am/C
    [48, 50, 54, 57, 62], // D7/C
    [47, 50, 55, 62, 67], // G/B
    [47, 48, 52, 55, 60], // Cmaj7/B
  ];

  const stepMs = 195;
  const notes: ScheduledNoteEvent[] = [];
  let nextId = 1;

  bars.forEach((chord, barIdx) => {
    const barStart = barIdx * 16 * stepMs;
    const [b1, b2, m1, m2, t1] = chord;

    for (let half = 0; half < 2; half++) {
      const halfStart = barStart + half * 8 * stepMs;
      // Left hand holds warm bass dyad across the half-bar
      notes.push({
        id: nextId++,
        midi: b1,
        startMs: halfStart,
        durationMs: stepMs * 7.6,
        velocity: 0.72,
        hand: 'left',
      });
      notes.push({
        id: nextId++,
        midi: b2,
        startMs: halfStart + stepMs,
        durationMs: stepMs * 6.6,
        velocity: 0.66,
        hand: 'left',
      });

      // Right hand sparkling 6-note rising arpeggio
      const pattern = [m1, m2, t1, m1, m2, t1];
      pattern.forEach((midi, pIdx) => {
        notes.push({
          id: nextId++,
          midi,
          startMs: halfStart + (2 + pIdx) * stepMs,
          durationMs: stepMs * 1.45,
          velocity: pIdx === 2 || pIdx === 5 ? 0.84 : 0.68,
          hand: 'right',
        });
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
