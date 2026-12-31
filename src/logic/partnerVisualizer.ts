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

export type VisualizerThemeId =
  | 'sapphire-gold' | 'concert-amber' | 'aurora-studio' | 'cyber-neon'
  | 'crimson-ember' | 'midnight-violet' | 'rainbow-prism'
  | 'ivory-daylight' | 'pastel-sky' | 'sakura-blossom' | 'paper-ink';

export interface VisualizerTheme {
  id: VisualizerThemeId;
  label: string;
  isLight: boolean;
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

function makePalette(
  id: VisualizerThemeId,
  label: string,
  isLight: boolean,
  [bgTop, bgBottom, leftPrimary, leftEdge, rightPrimary, rightEdge, strikeLine]: readonly string[]
): VisualizerTheme {
  return {
    id, label, isLight, bgTop, bgBottom, leftPrimary, leftEdge, rightPrimary, rightEdge, strikeLine,
    leftGlow: `${leftPrimary}88`,
    rightGlow: `${rightPrimary}88`,
    sparkTintLeft: isLight ? leftPrimary : leftEdge,
    sparkTintRight: isLight ? rightPrimary : rightEdge,
  };
}

export const VISUALIZER_THEMES: Record<VisualizerThemeId, VisualizerTheme> = {
  'sapphire-gold': {
    id: 'sapphire-gold',
    label: 'Rousseau Eis & Saphir',
    isLight: false,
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
    isLight: false,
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
    isLight: false,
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
  'cyber-neon': makePalette('cyber-neon', 'Cyber · Magenta & Cyan', false, ['#11051B', '#182349', '#EC4899', '#FFB1F0', '#22D3EE', '#B9F9FF', '#F879FF']),
  'crimson-ember': makePalette('crimson-ember', 'Glut & Rubin', false, ['#140608', '#3C0C16', '#E11D48', '#FDA4AF', '#FB923C', '#FFEDD5', '#FB7185']),
  'midnight-violet': makePalette('midnight-violet', 'Amethyst', false, ['#0B0722', '#201044', '#A78BFA', '#DDD6FE', '#D946EF', '#F5D0FE', '#C4B5FD']),
  'rainbow-prism': makePalette('rainbow-prism', 'Regenbogen · Chroma', false, ['#080918', '#171B36', '#22D3EE', '#A5F3FC', '#F472B6', '#FBCFE8', '#DDD6FE']),
  'ivory-daylight': makePalette('ivory-daylight', 'Helles Atelier', true, ['#FFFCF5', '#EDE5D6', '#5142A5', '#3D2F81', '#AD5336', '#863D28', '#6D4E85']),
  'pastel-sky': makePalette('pastel-sky', 'Pastell-Himmel', true, ['#F7FDFF', '#D8EDF7', '#307098', '#245678', '#8262AA', '#684787', '#39687F']),
  'sakura-blossom': makePalette('sakura-blossom', 'Kirschblüte Hell', true, ['#FFF8FC', '#F8DFEB', '#A62658', '#802045', '#9255A0', '#6E3779', '#9A3C64']),
  'paper-ink': makePalette('paper-ink', 'Papier & Tusche', true, ['#FAF8F1', '#E8E3D8', '#252A30', '#1D2126', '#536171', '#384654', '#41484B']),
};

export const VISUALIZER_EFFECTS = {
  sparks: 'Sternenstaub / Funken',
  fireworks: 'Feuerwerk',
  smoke: 'Rauch / Nebel',
  ripples: 'Schallwellen',
  flames: 'Flammen / Glut',
  petals: 'Blüten / Konfetti',
  beams: 'Lichtstrahlen',
  none: 'Pur / Minimal',
} as const;

export type VisualizerEffectId = keyof typeof VISUALIZER_EFFECTS;

export const VISUALIZER_NOTE_STYLES = {
  glossy: 'Glanz',
  'neon-outline': 'Neon-Kontur',
  glass: 'Glas',
  'flat-minimal': 'Flach / Minimal',
} as const;

export type VisualizerNoteStyle = keyof typeof VISUALIZER_NOTE_STYLES;
export const EFFECT_INTENSITY_MIN = 0.3;
export const EFFECT_INTENSITY_MAX = 1.8;

export function filterVisualizerThemes(light: boolean): VisualizerTheme[] {
  return Object.values(VISUALIZER_THEMES).filter((palette) => palette.isLight === light);
}

export function getNoteColors(theme: VisualizerTheme, midi: number, hand: 'left' | 'right') {
  if (theme.id === 'rainbow-prism') {
    const hue = (midi % 12) * 30;
    return { primary: `hsl(${hue} 88% 59%)`, edge: `hsl(${hue} 95% 81%)` };
  }
  return hand === 'left'
    ? { primary: theme.leftPrimary, edge: theme.leftEdge }
    : { primary: theme.rightPrimary, edge: theme.rightEdge };
}

export interface StageParticle {
  effect: Exclude<VisualizerEffectId, 'sparks' | 'none'>;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  lifetime: number;
  size: number;
  phase: number;
  tint: string;
}

const EFFECT_PROFILES = {
  fireworks: { count: 22, lifetime: 54, size: 2.4 },
  smoke: { count: 5, lifetime: 107, size: 21 },
  ripples: { count: 3, lifetime: 47, size: 17 },
  flames: { count: 12, lifetime: 40, size: 11 },
  petals: { count: 9, lifetime: 93, size: 6 },
  beams: { count: 2, lifetime: 33, size: 13 },
} as const;

export function createStageBurst(
  effect: VisualizerEffectId, x: number, y: number, tint: string, velocity: number, intensity: number,
  random: () => number = Math.random
): StageParticle[] {
  if (effect === 'none' || effect === 'sparks' || !Number.isFinite(intensity) || !Number.isFinite(velocity)) return [];
  const gain = Math.min(EFFECT_INTENSITY_MAX, Math.max(EFFECT_INTENSITY_MIN, intensity));
  const strength = 0.7 + Math.max(0, Math.min(1, velocity)) * 0.55;
  const profile = EFFECT_PROFILES[effect];
  const count = Math.max(1, Math.round(profile.count * gain * strength));
  return Array.from({ length: count }, (_, index) => {
    const phase = random() * Math.PI * 2;
    const angle = (index / count) * Math.PI * 2 + random() * 0.18;
    const speed = (2 + random() * 4.4) * strength;
    const stationary = effect === 'ripples' || effect === 'beams';
    return {
      effect, x: x + (effect === 'smoke' ? (random() - 0.5) * 16 : 0), y,
      vx: stationary ? 0 : effect === 'fireworks' ? Math.cos(angle) * speed : (random() - 0.5) * 2,
      vy: stationary ? 0 : effect === 'fireworks' ? Math.sin(angle) * speed - 3.4 : -speed * (effect === 'smoke' ? 0.23 : 0.64),
      lifetime: profile.lifetime * (0.8 + random() * 0.4),
      age: effect === 'ripples' ? -index * 5 : 0,
      size: profile.size * (0.7 + random() * 0.7) * Math.sqrt(gain),
      phase, tint,
    };
  });
}

export function advanceStageParticle(particle: StageParticle, dt: number): StageParticle | null {
  const age = particle.age + dt;
  if (age >= particle.lifetime) return null;
  if (age <= 0) return { ...particle, age };
  const { effect, phase } = particle;
  const drift = effect === 'smoke' || effect === 'petals' || effect === 'flames'
    ? Math.sin(age * 0.12 + phase) * (effect === 'petals' ? 1.2 : 0.45) : 0;
  const gravity = effect === 'fireworks' ? 0.16 : effect === 'petals' ? 0.07 : effect === 'flames' ? -0.035 : 0;
  return {
    ...particle, age,
    x: particle.x + (particle.vx + drift) * dt,
    y: particle.y + particle.vy * dt,
    vx: particle.vx * (effect === 'fireworks' ? Math.pow(0.985, dt) : 1),
    vy: particle.vy + gravity * dt,
  };
}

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
