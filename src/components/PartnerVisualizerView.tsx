import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  ExternalLink,
  FolderOpen,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { InstrumentPreset } from '../audio/WebSoundFontEngine';
import {
  BLACK_KEYS_61,
  WHITE_KEYS_61,
  formatActiveNotes,
  midiToNoteName,
} from '../logic/keyboardGeometry';
import {
  VISUALIZER_THEMES,
  buildConcertDemoScore,
  computeFallingNoteRectY,
  type LiveRibbonNote,
  type PartnerMessage,
  type VisualizerThemeId,
} from '../logic/partnerVisualizer';
import {
  PartnerWssRelayClient,
  isValidPairingCode,
  sanitizePairingCode,
  type RelayConnectionState,
  type RemoteCalibCommand,
  type RemoteCalibState,
} from '../logic/partnerRelay';
import { RemoteCalibrationModal } from './RemoteCalibrationModal';

export interface PartnerVisualizerViewProps {
  presets: InstrumentPreset[];
  selectedPresetId: string;
  onSelectPreset: (id: string) => void;
  onOpenSf2Library: () => void;
  loadedSf2Name: string | null;
  storedBanksCount: number;
  sustainEnabled: boolean;
  onToggleSustain: () => void;
  pcAudioEnabled: boolean;
  onTogglePcAudio: () => void;
  masterVolume: number;
  onMasterVolumeChange: (val: number) => void;
  reverbMix: number;
  onReverbMixChange: (val: number) => void;
  onPlayNote: (midi: number, velocity: number) => void;
  onStopNote: (midi: number) => void;
  onSetRemoteSustain: (enabled: boolean) => void;
  incomingChannelRef: React.MutableRefObject<((msg: PartnerMessage) => void) | null>;
}

type VisualizerMode = 'falling' | 'live';

const LOOKAHEAD_MS = 2700;
const RIBBON_SPEED_PX_PER_MS = 0.25;
const INITIAL_SHOWCASE_MS = 1860;

interface KeyRect {
  midi: number;
  x: number;
  w: number;
  isBlack: boolean;
}

interface StardustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  seed: number;
  tint: string;
}

interface LightStreak {
  x: number;
  y: number;
  vx: number;
  vy: number;
  length: number;
  alpha: number;
  tint: string;
}

interface MistPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  tint: string;
}

function getKeyRects(canvasWidth: number): {
  whiteRects: KeyRect[];
  blackRects: KeyRect[];
  byMidi: Map<number, KeyRect>;
} {
  const byMidi = new Map<number, KeyRect>();
  const whiteRects: KeyRect[] = WHITE_KEYS_61.map((k) => {
    const r: KeyRect = {
      midi: k.midi,
      x: k.u0 * canvasWidth,
      w: (k.u1 - k.u0) * canvasWidth,
      isBlack: false,
    };
    byMidi.set(k.midi, r);
    return r;
  });

  const blackRects: KeyRect[] = BLACK_KEYS_61.map((k) => {
    const r: KeyRect = {
      midi: k.midi,
      x: k.u0 * canvasWidth,
      w: (k.u1 - k.u0) * canvasWidth,
      isBlack: true,
    };
    byMidi.set(k.midi, r);
    return r;
  });

  return { whiteRects, blackRects, byMidi };
}

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Deterministic PRNG for building an ultra-lush initial curl-noise stardust showcase frame
 * without burning background CPU when paused.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pre-renders tiny offscreen radial mist and ember glow sprites so hundreds of
 * additive fluid stardust particles draw in ~1 ms even on software compositors.
 */
function createGlowSprites(): {
  emberWhite: HTMLCanvasElement;
  mistSoft: HTMLCanvasElement;
} {
  const emberWhite = document.createElement('canvas');
  emberWhite.width = 24;
  emberWhite.height = 24;
  const ectx = emberWhite.getContext('2d');
  if (ectx) {
    const g = ectx.createRadialGradient(12, 12, 0, 12, 12, 12);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(225,245,255,0.85)');
    g.addColorStop(0.65, 'rgba(125,190,255,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ectx.fillStyle = g;
    ectx.fillRect(0, 0, 24, 24);
  }

  const mistSoft = document.createElement('canvas');
  mistSoft.width = 96;
  mistSoft.height = 96;
  const mctx = mistSoft.getContext('2d');
  if (mctx) {
    const g = mctx.createRadialGradient(48, 48, 4, 48, 48, 48);
    g.addColorStop(0, 'rgba(190, 215, 245, 0.22)');
    g.addColorStop(0.5, 'rgba(130, 165, 215, 0.08)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    mctx.fillStyle = g;
    mctx.fillRect(0, 0, 96, 96);
  }

  return { emberWhite, mistSoft };
}

function stepFluidParticles(
  stardust: StardustParticle[],
  streaks: LightStreak[],
  mists: MistPuff[],
  dtScale: number
): {
  nextStardust: StardustParticle[];
  nextStreaks: LightStreak[];
  nextMists: MistPuff[];
} {
  const nextStardust: StardustParticle[] = [];
  for (const p of stardust) {
    p.life += dtScale;
    if (p.life >= p.maxLife || p.y < -20) continue;

    // Smooth trigonometric curl-noise flow field creating silk-like swirling wisps
    const curlAngle =
      Math.sin(p.y * 0.0175 + p.seed) * 1.55 +
      Math.cos(p.x * 0.012 - p.y * 0.0085 + p.seed * 0.7) * 1.15;
    p.vx = p.vx * 0.92 + Math.sin(curlAngle) * 0.32 * dtScale;
    p.vy = p.vy * 0.975 - 0.048 * dtScale + Math.cos(curlAngle) * 0.1 * dtScale;

    p.x += p.vx * dtScale;
    p.y += p.vy * dtScale;
    nextStardust.push(p);
  }

  const nextStreaks: LightStreak[] = [];
  for (const s of streaks) {
    s.x += s.vx * dtScale;
    s.y += s.vy * dtScale;
    s.vx *= 0.95;
    s.vy *= 0.95;
    s.alpha -= 0.032 * dtScale;
    if (s.alpha > 0.04 && s.y > -30) {
      nextStreaks.push(s);
    }
  }

  const nextMists: MistPuff[] = [];
  for (const m of mists) {
    m.x += m.vx * dtScale;
    m.y += m.vy * dtScale;
    m.radius += 0.35 * dtScale;
    m.alpha -= 0.0065 * dtScale;
    if (m.alpha > 0.015) {
      nextMists.push(m);
    }
  }

  return { nextStardust, nextStreaks, nextMists };
}

function buildInitialShowcaseFx(
  canvasWidth: number,
  strikeY: number,
  themeId: VisualizerThemeId
): { stardust: StardustParticle[]; streaks: LightStreak[]; mists: MistPuff[] } {
  const theme = VISUALIZER_THEMES[themeId];
  const { byMidi } = getKeyRects(canvasWidth);
  const rand = mulberry32(42911);

  // Representative active & recently struck keys across the concert stage
  const emitters: readonly { midi: number; hand: 'left' | 'right'; intensity: number; seed: number }[] = [
    { midi: 48, hand: 'left', intensity: 0.72, seed: 1.1 },
    { midi: 60, hand: 'left', intensity: 1.0, seed: 2.7 },
    { midi: 64, hand: 'left', intensity: 0.92, seed: 3.4 },
    { midi: 74, hand: 'right', intensity: 0.85, seed: 4.9 },
    { midi: 81, hand: 'right', intensity: 1.0, seed: 6.2 },
    { midi: 84, hand: 'right', intensity: 1.15, seed: 7.4 },
  ];

  let stardust: StardustParticle[] = [];
  let streaks: LightStreak[] = [];
  let mists: MistPuff[] = [];

  // Run 78 deterministic simulation ticks to organically weave fluid stardust ribbons
  for (let tick = 0; tick < 78; tick++) {
    for (const em of emitters) {
      const rect = byMidi.get(em.midi);
      if (!rect) continue;
      const cx = rect.x + rect.w / 2;
      const tint = em.hand === 'left' ? theme.sparkTintLeft : theme.sparkTintRight;

      if (tick % 2 === 0 && stardust.length < 360) {
        const count = em.intensity > 1.0 ? 4 : 2;
        for (let i = 0; i < count; i++) {
          stardust.push({
            x: cx + (rand() - 0.5) * Math.max(8, rect.w * 0.75),
            y: strikeY - 2 - rand() * 8,
            vx: (rand() - 0.5) * 1.15,
            vy: -(1.25 + rand() * 2.15) * em.intensity,
            life: 0,
            maxLife: 45 + rand() * 68,
            size: 1.1 + rand() * 2.1,
            seed: em.seed + (rand() - 0.5) * 0.45,
            tint,
          });
        }
      }

      if (tick === 42 || tick === 64) {
        mists.push({
          x: cx + (rand() - 0.5) * 26,
          y: strikeY - 12 - rand() * 14,
          vx: (rand() - 0.5) * 0.35,
          vy: -(0.35 + rand() * 0.35),
          radius: 30 + rand() * 26,
          alpha: 0.24 + rand() * 0.14,
          tint,
        });
      }

      if (tick >= 69 && tick % 3 === 0) {
        const angle = -Math.PI / 2 + (rand() - 0.5) * 0.95;
        const speed = 3.6 + rand() * 3.2;
        streaks.push({
          x: cx + (rand() - 0.5) * 12,
          y: strikeY - 4,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          length: 20 + rand() * 24,
          alpha: 0.55 + rand() * 0.35,
          tint,
        });
      }
    }

    const stepped = stepFluidParticles(stardust, streaks, mists, 1);
    stardust = stepped.nextStardust;
    streaks = stepped.nextStreaks;
    mists = stepped.nextMists;
  }

  return { stardust, streaks, mists };
}

export const PartnerVisualizerView: React.FC<PartnerVisualizerViewProps> = ({
  presets,
  selectedPresetId,
  onSelectPreset,
  onOpenSf2Library,
  loadedSf2Name,
  storedBanksCount,
  sustainEnabled,
  onToggleSustain,
  pcAudioEnabled,
  onTogglePcAudio,
  masterVolume,
  onMasterVolumeChange,
  reverbMix,
  onReverbMixChange,
  onPlayNote,
  onStopNote,
  onSetRemoteSustain,
  incomingChannelRef,
}) => {
  const demoScore = useMemo(() => buildConcertDemoScore(), []);

  const [mode, setMode] = useState<VisualizerMode>('falling');
  const [themeId, setThemeId] = useState<VisualizerThemeId>('sapphire-gold');
  const [demoPlaying, setDemoPlaying] = useState<boolean>(false);
  const [cinemaMode, setCinemaMode] = useState<boolean>(false);
  const [pairingPanelOpen, setPairingPanelOpen] = useState<boolean>(false);
  const [pairingCodeInput, setPairingCodeInput] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const param = new URLSearchParams(window.location.search).get('code');
      if (param) return sanitizePairingCode(param);
    }
    return '';
  });
  const [relayStatus, setRelayStatus] = useState<RelayConnectionState>('idle');
  const [pairedPeerLabel, setPairedPeerLabel] = useState<string>('');
  const [relayMessageCount, setRelayMessageCount] = useState<number>(0);
  const [remoteCalibOpen, setRemoteCalibOpen] = useState<boolean>(false);
  const [remoteCalibState, setRemoteCalibState] = useState<RemoteCalibState | null>(null);
  const [activeDisplayNotes, setActiveDisplayNotes] = useState<Set<number>>(
    () => new Set([60, 64, 81, 84])
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spritesRef = useRef<{ emberWhite: HTMLCanvasElement; mistSoft: HTMLCanvasElement } | null>(
    null
  );
  const sizeRef = useRef<{ width: number; height: number }>({ width: 1280, height: 640 });

  // Playback & fluid FX refs (zero React re-renders during 60 FPS animation)
  const modeRef = useRef<VisualizerMode>(mode);
  modeRef.current = mode;
  const themeRef = useRef<VisualizerThemeId>(themeId);
  themeRef.current = themeId;
  const demoPlayingRef = useRef<boolean>(demoPlaying);
  demoPlayingRef.current = demoPlaying;
  const pcAudioRef = useRef<boolean>(pcAudioEnabled);
  pcAudioRef.current = pcAudioEnabled;
  const sustainRef = useRef<boolean>(sustainEnabled);
  sustainRef.current = sustainEnabled;

  const playheadMsRef = useRef<number>(INITIAL_SHOWCASE_MS);
  const lastFrameTimeRef = useRef<number>(0);
  const activeDemoNoteIdsRef = useRef<Set<number>>(new Set());
  const liveHeldNotesRef = useRef<Map<number, LiveRibbonNote>>(new Map());
  const liveRibbonsRef = useRef<LiveRibbonNote[]>([]);
  const nextRibbonIdRef = useRef<number>(1);
  const stardustRef = useRef<StardustParticle[]>([]);
  const streaksRef = useRef<LightStreak[]>([]);
  const mistsRef = useRef<MistPuff[]>([]);
  const pointerKeyRef = useRef<Map<number, number>>(new Map());
  const rafIdRef = useRef<number>(0);
  const relayRef = useRef<PartnerWssRelayClient | null>(null);
  const lastActiveSummaryRef = useRef<string>('');
  const emitTickRef = useRef<number>(0);

  const emitKeyBurst = useCallback(
    (midi: number, velocity: number, hand: 'left' | 'right', isSustainedTick = false) => {
      const { width, height } = sizeRef.current;
      const kbHeight = Math.max(104, Math.min(154, Math.round(height * 0.22)));
      const strikeY = height - kbHeight;
      const { byMidi } = getKeyRects(width);
      const rect = byMidi.get(midi);
      if (!rect) return;

      const theme = VISUALIZER_THEMES[themeRef.current];
      const tint = hand === 'left' ? theme.sparkTintLeft : theme.sparkTintRight;
      const cx = rect.x + rect.w / 2;
      const baseSeed = (midi % 17) * 0.77 + (emitTickRef.current % 50) * 0.015;

      // 1. Curl-noise stardust filament particles
      const dustCount = isSustainedTick ? 2 : Math.round(14 + velocity * 14);
      for (let i = 0; i < dustCount; i++) {
        if (stardustRef.current.length >= 420) {
          stardustRef.current.shift();
        }
        stardustRef.current.push({
          x: cx + (Math.random() - 0.5) * Math.max(8, rect.w * 0.8),
          y: strikeY - 2 - Math.random() * 6,
          vx: (Math.random() - 0.5) * (isSustainedTick ? 0.9 : 1.7),
          vy: -(1.2 + Math.random() * (isSustainedTick ? 1.8 : 2.9)) * (0.7 + velocity * 0.45),
          life: 0,
          maxLife: 48 + Math.random() * 72,
          size: 1.0 + Math.random() * 2.2,
          seed: baseSeed + (Math.random() - 0.5) * 0.38,
          tint,
        });
      }

      if (!isSustainedTick) {
        // 2. Crisp diagonal velocity light-streaks shooting off impact
        const streakCount = Math.round(2 + velocity * 3);
        for (let i = 0; i < streakCount; i++) {
          if (streaksRef.current.length >= 36) streaksRef.current.shift();
          const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.1;
          const speed = 3.2 + Math.random() * 4.2;
          streaksRef.current.push({
            x: cx + (Math.random() - 0.5) * 10,
            y: strikeY - 4,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            length: 18 + Math.random() * 24,
            alpha: 0.62 + Math.random() * 0.35,
            tint,
          });
        }

        // 3. Soft billowing volumetric mist puff right above key impact
        if (mistsRef.current.length >= 20) mistsRef.current.shift();
        mistsRef.current.push({
          x: cx + (Math.random() - 0.5) * 18,
          y: strikeY - 12,
          vx: (Math.random() - 0.5) * 0.4,
          vy: -(0.35 + Math.random() * 0.4),
          radius: 26 + velocity * 22,
          alpha: 0.26 + velocity * 0.16,
          tint,
        });
      }
    },
    []
  );

  const syncActiveSummary = useCallback((activeMap: Map<number, 'left' | 'right'>) => {
    const sorted = Array.from(activeMap.keys()).sort((a, b) => a - b);
    const sig = sorted.join(',');
    if (sig !== lastActiveSummaryRef.current) {
      lastActiveSummaryRef.current = sig;
      setActiveDisplayNotes(new Set(sorted));
    }
  }, []);

  const renderFrame = useCallback(
    (nowMs: number, stepPhysics: boolean, dtMs = 16.67) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      if (!spritesRef.current) {
        spritesRef.current = createGlowSprites();
      }
      const { emberWhite, mistSoft } = spritesRef.current;

      const { width: w, height: h } = sizeRef.current;
      if (w < 40 || h < 40) return;

      const theme = VISUALIZER_THEMES[themeRef.current];
      const kbHeight = Math.max(104, Math.min(154, Math.round(h * 0.22)));
      const strikeY = h - kbHeight;
      const { whiteRects, blackRects, byMidi } = getKeyRects(w);

      // 1. Pitch-black velvet concert hall void
      const bgGrad = ctx.createLinearGradient(0, 0, 0, strikeY);
      bgGrad.addColorStop(0, theme.bgTop);
      bgGrad.addColorStop(0.82, theme.bgBottom);
      bgGrad.addColorStop(1, '#070B14');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Whisper-thin architectural octave hairlines (C2..C7)
      ctx.save();
      for (const wk of whiteRects) {
        if (wk.midi % 12 === 0) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.055)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(wk.x) + 0.5, 0);
          ctx.lineTo(Math.round(wk.x) + 0.5, strikeY);
          ctx.stroke();
        }
      }
      ctx.restore();

      const activeKeyHands = new Map<number, 'left' | 'right'>();

      // 3A. Falling Notes (Frosted-glass concert bars — pure art, zero clutter)
      if (modeRef.current === 'falling') {
        const playhead = playheadMsRef.current;
        const loopDur = demoScore.loopDurationMs;
        const currentlyStrikingIds = new Set<number>();

        const offsets = [0, loopDur];
        for (const offset of offsets) {
          for (const note of demoScore.notes) {
            const adjStart = note.startMs + offset;
            const proj = computeFallingNoteRectY(
              adjStart,
              note.durationMs,
              playhead,
              strikeY,
              LOOKAHEAD_MS
            );
            if (!proj) continue;

            const rect = byMidi.get(note.midi);
            if (!rect) continue;

            const primary = note.hand === 'left' ? theme.leftPrimary : theme.rightPrimary;
            const edge = note.hand === 'left' ? theme.leftEdge : theme.rightEdge;
            const inset = rect.isBlack ? 1.5 : 3;
            const bx = rect.x + inset;
            const bw = Math.max(5, rect.w - inset * 2);
            const bh = Math.max(8, proj.yBottom - proj.yTop);

            if (proj.isStriking) {
              activeKeyHands.set(note.midi, note.hand);
              if (offset === 0) {
                currentlyStrikingIds.add(note.id);
              }
            }

            ctx.save();
            // Sleek frosted translucent glass gradient
            const barGrad = ctx.createLinearGradient(bx, proj.yTop, bx, proj.yBottom);
            if (proj.isStriking) {
              barGrad.addColorStop(0, primary);
              barGrad.addColorStop(0.75, edge);
              barGrad.addColorStop(1, '#FFFFFF');
            } else {
              barGrad.addColorStop(0, primary);
              barGrad.addColorStop(1, primary);
            }

            ctx.globalAlpha = proj.isStriking ? 0.94 : 0.82;
            ctx.fillStyle = barGrad;
            drawRoundedBar(ctx, bx, proj.yTop, bw, bh, Math.min(5, bw * 0.35));
            ctx.fill();

            // Crisp luminous glass rim highlight
            ctx.globalAlpha = proj.isStriking ? 0.78 : 0.42;
            ctx.strokeStyle = edge;
            ctx.lineWidth = 1;
            drawRoundedBar(ctx, bx + 0.5, proj.yTop + 0.5, bw - 1, bh - 1, Math.min(5, bw * 0.35));
            ctx.stroke();

            // Subtle inner glass specular bevel along left edge
            ctx.globalAlpha = proj.isStriking ? 0.35 : 0.16;
            ctx.fillStyle = '#FFFFFF';
            drawRoundedBar(ctx, bx + 1.5, proj.yTop + 2, Math.max(1.5, bw * 0.2), Math.max(2, bh - 4), 2);
            ctx.fill();
            ctx.restore();
          }
        }

        // Synchronized PC Audio + Continuous Fluid Emission while demo runs
        if (stepPhysics && demoPlayingRef.current) {
          emitTickRef.current += 1;
          for (const id of currentlyStrikingIds) {
            const ev = demoScore.notes.find((n) => n.id === id);
            if (!ev) continue;
            if (!activeDemoNoteIdsRef.current.has(id)) {
              activeDemoNoteIdsRef.current.add(id);
              if (pcAudioRef.current) {
                onPlayNote(ev.midi, ev.velocity);
              }
              emitKeyBurst(ev.midi, ev.velocity, ev.hand, false);
            } else if (emitTickRef.current % 2 === 0) {
              emitKeyBurst(ev.midi, ev.velocity, ev.hand, true);
            }
          }
          for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
            if (!currentlyStrikingIds.has(prevId)) {
              const ev = demoScore.notes.find((n) => n.id === prevId);
              activeDemoNoteIdsRef.current.delete(prevId);
              if (ev) onStopNote(ev.midi);
            }
          }
        }
      }

      // 3B. Live Rising Crystal Ribbons (from Android 5-digit code, Live-HUD, or direct play)
      const ribbons = liveRibbonsRef.current;
      const keepRibbons: LiveRibbonNote[] = [];
      const maxHoldMs = sustainRef.current ? 10000 : 5000;
      for (const r of ribbons) {
        const rect = byMidi.get(r.midi);
        if (!rect) continue;

        const ageStart = Math.max(0, nowMs - r.startMs);
        // Safety guard: auto-close orphaned ribbons if a network noteOff packet was lost
        if (r.endMs === null && ageStart > maxHoldMs) {
          r.endMs = r.startMs + maxHoldMs;
          if (liveHeldNotesRef.current.get(r.midi)?.id === r.id) {
            liveHeldNotesRef.current.delete(r.midi);
          }
          if (pcAudioRef.current) {
            onStopNote(r.midi);
          }
        }

        const ageEnd = r.endMs === null ? 0 : Math.max(0, nowMs - r.endMs);
        const yTop = strikeY - ageStart * RIBBON_SPEED_PX_PER_MS;
        const yBottom = strikeY - ageEnd * RIBBON_SPEED_PX_PER_MS;

        if (yBottom < -20) continue;
        keepRibbons.push(r);

        if (r.endMs === null) {
          activeKeyHands.set(r.midi, r.hand);
          if (stepPhysics && emitTickRef.current % 2 === 0) {
            emitKeyBurst(r.midi, r.velocity, r.hand, true);
          }
        }

        const clampedTop = Math.max(-4, yTop);
        const clampedBottom = Math.min(strikeY, yBottom);
        const bh = Math.max(8, clampedBottom - clampedTop);
        const primary = r.hand === 'left' ? theme.leftPrimary : theme.rightPrimary;
        const edge = r.hand === 'left' ? theme.leftEdge : theme.rightEdge;
        const inset = rect.isBlack ? 1.5 : 3;
        const bx = rect.x + inset;
        const bw = Math.max(5, rect.w - inset * 2);

        ctx.save();
        const grad = ctx.createLinearGradient(bx, clampedBottom, bx, clampedTop);
        grad.addColorStop(0, r.endMs === null ? '#FFFFFF' : edge);
        grad.addColorStop(0.22, primary);
        grad.addColorStop(1, primary);
        ctx.globalAlpha = Math.max(0.22, Math.min(0.92, clampedBottom / strikeY + 0.2));
        ctx.fillStyle = grad;
        drawRoundedBar(ctx, bx, clampedTop, bw, bh, Math.min(5, bw * 0.35));
        ctx.fill();

        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = edge;
        ctx.lineWidth = 1;
        drawRoundedBar(ctx, bx + 0.5, clampedTop + 0.5, bw - 1, bh - 1, Math.min(5, bw * 0.35));
        ctx.stroke();
        ctx.restore();
      }
      liveRibbonsRef.current = keepRibbons;

      // 4. Advance Fluid FX Physics (only when actively animating)
      if (stepPhysics) {
        const dtScale = Math.min(2.2, Math.max(0.35, dtMs / 16.67));
        const stepped = stepFluidParticles(
          stardustRef.current,
          streaksRef.current,
          mistsRef.current,
          dtScale
        );
        stardustRef.current = stepped.nextStardust;
        streaksRef.current = stepped.nextStreaks;
        mistsRef.current = stepped.nextMists;
      }

      // 5. ADDITIVE CONCERT FX PASS (Rousseau / SeeMusic magic!)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // 5A. Soft volumetric mist/smoke plumes hovering above striking keys
      for (const m of mistsRef.current) {
        ctx.globalAlpha = Math.max(0, Math.min(0.65, m.alpha));
        const d = m.radius * 2;
        ctx.drawImage(mistSoft, m.x - m.radius, m.y - m.radius, d, d);
      }

      // 5B. High-velocity diagonal light streaks shooting off impact
      ctx.lineCap = 'round';
      for (const s of streaksRef.current) {
        const mag = Math.hypot(s.vx, s.vy) || 1;
        const dx = (s.vx / mag) * s.length;
        const dy = (s.vy / mag) * s.length;
        const grad = ctx.createLinearGradient(s.x, s.y, s.x - dx, s.y - dy);
        grad.addColorStop(0, 'rgba(255,255,255,0.95)');
        grad.addColorStop(0.45, s.tint);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = Math.max(0, s.alpha);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x - dx, s.y - dy);
        ctx.stroke();
      }

      // 5C. Swirling Curl-Noise Stardust Wisps (crisp luminous pinpoint embers)
      for (const p of stardustRef.current) {
        const progress = p.life / p.maxLife;
        const fade = progress < 0.12 ? progress / 0.12 : Math.pow(1 - progress, 1.35);
        const alpha = Math.max(0, Math.min(1, fade * 0.95));
        if (alpha <= 0.02) continue;

        ctx.globalAlpha = alpha;
        const drawSize = p.size * 3.8;
        ctx.drawImage(emberWhite, p.x - drawSize / 2, p.y - drawSize / 2, drawSize, drawSize);

        // Razor-sharp incandescent white pixel center
        if (p.size > 1.35) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(p.x - 0.65, p.y - 0.65, 1.3, 1.3);
        }
      }

      // 5D. Incandescent White-Hot Strike Starbursts & Vertical Light Pillars
      for (const [midi, hand] of activeKeyHands.entries()) {
        const rect = byMidi.get(midi);
        if (!rect) continue;
        const cx = rect.x + rect.w / 2;
        const glow = hand === 'left' ? theme.leftGlow : theme.rightGlow;

        // Wide chromatic halo
        ctx.globalAlpha = 0.82;
        const outer = ctx.createRadialGradient(cx, strikeY - 2, 2, cx, strikeY - 8, 72);
        outer.addColorStop(0, glow);
        outer.addColorStop(0.45, glow.replace('0.72', '0.22').replace('0.85', '0.26'));
        outer.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = outer;
        ctx.fillRect(cx - 72, strikeY - 78, 144, 82);

        // Vertical incandescent beam shooting up the note bar
        const pillarH = hand === 'right' ? 88 : 54;
        const pillar = ctx.createLinearGradient(cx, strikeY, cx, strikeY - pillarH);
        pillar.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
        pillar.addColorStop(0.35, glow);
        pillar.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = pillar;
        ctx.fillRect(cx - rect.w * 0.52, strikeY - pillarH, rect.w * 1.04, pillarH);

        // White-hot diamond core right on the felt contact edge
        ctx.globalAlpha = 1;
        const core = ctx.createRadialGradient(cx, strikeY - 2, 0, cx, strikeY - 2, 20);
        core.addColorStop(0, '#FFFFFF');
        core.addColorStop(0.38, 'rgba(240, 249, 255, 0.88)');
        core.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = core;
        ctx.fillRect(cx - 20, strikeY - 22, 40, 24);
      }

      ctx.restore();

      // 6. Photorealistic Crimson Velvet Felt Rail (signature grand piano detail!)
      const feltH = 5;
      const feltGrad = ctx.createLinearGradient(0, strikeY - feltH, 0, strikeY + 1);
      feltGrad.addColorStop(0, '#2C0609');
      feltGrad.addColorStop(0.45, '#991B1B');
      feltGrad.addColorStop(0.85, '#6B0F14');
      feltGrad.addColorStop(1, '#1F0406');
      ctx.fillStyle = feltGrad;
      ctx.fillRect(0, strikeY - feltH, w, feltH + 1);

      // Subtle dark fallboard rim above felt
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(0, strikeY - feltH - 1, w, 1);

      // 7. Photorealistic 61-Key Concert Grand Keybed
      // Ivory white keys
      for (const wk of whiteRects) {
        const activeHand = activeKeyHands.get(wk.midi);
        const x = wk.x;
        const kw = wk.w;

        const keyGrad = ctx.createLinearGradient(x, strikeY + 1, x, h);
        if (activeHand) {
          const primary = activeHand === 'left' ? theme.leftPrimary : theme.rightPrimary;
          const edge = activeHand === 'left' ? theme.leftEdge : theme.rightEdge;
          keyGrad.addColorStop(0, '#FFFFFF');
          keyGrad.addColorStop(0.14, edge);
          keyGrad.addColorStop(0.7, primary);
          keyGrad.addColorStop(1, primary);
        } else {
          // Warm contact shadow right under red velvet felt -> crisp porcelain ivory
          keyGrad.addColorStop(0, '#A8B0BE');
          keyGrad.addColorStop(0.055, '#E9ECEF');
          keyGrad.addColorStop(0.18, '#F8F9FA');
          keyGrad.addColorStop(0.9, '#ECEFF3');
          keyGrad.addColorStop(1, '#C5CCD6');
        }

        ctx.fillStyle = keyGrad;
        ctx.fillRect(x + 0.5, strikeY + 1, Math.max(2, kw - 1), kbHeight - 1);

        // Ultra-crisp key seam
        ctx.fillStyle = '#0E121A';
        ctx.fillRect(x, strikeY + 1, 0.85, kbHeight);
      }

      // Glossy ebony black keys
      const blackHeight = Math.round(kbHeight * 0.62);
      for (const bk of blackRects) {
        const activeHand = activeKeyHands.get(bk.midi);
        const x = bk.x;
        const kw = bk.w;

        ctx.save();
        // Realistic directional cast shadow on ivory keys
        ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        ctx.fillRect(x + 2, strikeY + 1, kw, blackHeight + 4);

        const bkGrad = ctx.createLinearGradient(x, strikeY + 1, x, strikeY + 1 + blackHeight);
        if (activeHand) {
          const primary = activeHand === 'left' ? theme.leftPrimary : theme.rightPrimary;
          bkGrad.addColorStop(0, '#FFFFFF');
          bkGrad.addColorStop(0.24, primary);
          bkGrad.addColorStop(0.92, '#1E293B');
          bkGrad.addColorStop(1, '#0F172A');
        } else {
          bkGrad.addColorStop(0, '#0B0D12');
          bkGrad.addColorStop(0.08, '#171C26');
          bkGrad.addColorStop(0.84, '#090C11');
          bkGrad.addColorStop(0.94, '#2A3342');
          bkGrad.addColorStop(1, '#05070B');
        }

        ctx.fillStyle = bkGrad;
        drawRoundedBar(ctx, x, strikeY + 1, kw, blackHeight, 2.5);
        ctx.fill();

        // Sculpted glossy top bevel face
        ctx.fillStyle = activeHand ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.09)';
        ctx.fillRect(x + 2, strikeY + 3, Math.max(2, kw - 4), blackHeight - 11);

        // Crisp front lip catchlight
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(x + 2, strikeY + blackHeight - 7, Math.max(2, kw - 4), 1.5);
        ctx.restore();
      }

      syncActiveSummary(activeKeyHands);
    },
    [demoScore, emitKeyBurst, onPlayNote, onStopNote, syncActiveSummary]
  );

  // Idle-pausing RAF loop
  const ensureLoopRunning = useCallback(() => {
    if (rafIdRef.current !== 0) return;

    const tick = (nowMs: number) => {
      if (lastFrameTimeRef.current === 0) {
        lastFrameTimeRef.current = nowMs;
      }
      const dt = Math.min(48, Math.max(4, nowMs - lastFrameTimeRef.current));
      lastFrameTimeRef.current = nowMs;

      if (demoPlayingRef.current && modeRef.current === 'falling') {
        const nextHead = playheadMsRef.current + dt;
        if (nextHead >= demoScore.loopDurationMs) {
          playheadMsRef.current = nextHead % demoScore.loopDurationMs;
          for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
            const ev = demoScore.notes.find((n) => n.id === prevId);
            if (ev) onStopNote(ev.midi);
          }
          activeDemoNoteIdsRef.current.clear();
        } else {
          playheadMsRef.current = nextHead;
        }
      }

      renderFrame(nowMs, true, dt);

      const shouldContinue =
        (demoPlayingRef.current && modeRef.current === 'falling') ||
        liveRibbonsRef.current.length > 0 ||
        stardustRef.current.length > 0 ||
        streaksRef.current.length > 0 ||
        mistsRef.current.length > 0;

      if (shouldContinue) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = 0;
        lastFrameTimeRef.current = 0;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [demoScore, onStopNote, renderFrame]);

  const releaseAllLiveNotes = useCallback(() => {
    const now = performance.now();
    for (const [midi, ribbon] of liveHeldNotesRef.current.entries()) {
      ribbon.endMs = now;
      if (pcAudioRef.current) {
        onStopNote(midi);
      }
    }
    liveHeldNotesRef.current.clear();
    for (const r of liveRibbonsRef.current) {
      if (r.endMs === null) r.endMs = now;
    }
  }, [onStopNote]);

  // Handle incoming MIDI events (from 5-digit WSS Relay, BroadcastChannel, or direct play)
  const handleExternalPartnerMessage = useCallback(
    (msg: PartnerMessage) => {
      const now = performance.now();
      if (msg.type === 'noteOn') {
        const hand: 'left' | 'right' = msg.midi < 60 ? 'left' : 'right';
        const existing = liveHeldNotesRef.current.get(msg.midi);
        if (existing) existing.endMs = now;
        const ribbon: LiveRibbonNote = {
          id: nextRibbonIdRef.current++,
          midi: msg.midi,
          startMs: now,
          endMs: null,
          velocity: msg.velocity,
          hand,
        };
        liveHeldNotesRef.current.set(msg.midi, ribbon);
        liveRibbonsRef.current.push(ribbon);
        emitKeyBurst(msg.midi, msg.velocity, hand, false);
        if (pcAudioRef.current) {
          onPlayNote(msg.midi, msg.velocity);
        }
        ensureLoopRunning();
      } else if (msg.type === 'noteOff') {
        const existing = liveHeldNotesRef.current.get(msg.midi);
        if (existing) {
          existing.endMs = now;
          liveHeldNotesRef.current.delete(msg.midi);
        }
        if (pcAudioRef.current) {
          onStopNote(msg.midi);
        }
        ensureLoopRunning();
      } else if (msg.type === 'allNotesOff') {
        releaseAllLiveNotes();
        ensureLoopRunning();
      } else if (msg.type === 'sustain') {
        onSetRemoteSustain(msg.enabled);
      }
    },
    [emitKeyBurst, ensureLoopRunning, onPlayNote, onSetRemoteSustain, onStopNote, releaseAllLiveNotes]
  );

  useEffect(() => {
    incomingChannelRef.current = handleExternalPartnerMessage;
    return () => {
      incomingChannelRef.current = null;
    };
  }, [handleExternalPartnerMessage, incomingChannelRef]);

  // ResizeObserver (DPR capped at 1.5)
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(320, Math.floor(rect.width));
      const h = Math.max(280, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      sizeRef.current = { width: w, height: h };
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      if (!demoPlayingRef.current && modeRef.current === 'falling' && stardustRef.current.length === 0) {
        const kbHeight = Math.max(104, Math.min(154, Math.round(h * 0.22)));
        const fx = buildInitialShowcaseFx(w, h - kbHeight, themeRef.current);
        stardustRef.current = fx.stardust;
        streaksRef.current = fx.streaks;
        mistsRef.current = fx.mists;
      }
      renderFrame(performance.now(), false);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [renderFrame]);

  // Re-generate frozen showcase when switching palette or mode while idle
  useEffect(() => {
    const { width, height } = sizeRef.current;
    const kbHeight = Math.max(104, Math.min(154, Math.round(height * 0.22)));
    if (!demoPlaying) {
      if (mode === 'falling') {
        const fx = buildInitialShowcaseFx(width, height - kbHeight, themeId);
        stardustRef.current = fx.stardust;
        streaksRef.current = fx.streaks;
        mistsRef.current = fx.mists;
      } else {
        stardustRef.current = [];
        streaksRef.current = [];
        mistsRef.current = [];
      }
      renderFrame(performance.now(), false);
    }
  }, [themeId, mode, demoPlaying, renderFrame]);

  // Cleanup RAF & WSS relay on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== 0) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
        const ev = demoScore.notes.find((n) => n.id === prevId);
        if (ev) onStopNote(ev.midi);
      }
      activeDemoNoteIdsRef.current.clear();
      relayRef.current?.disconnect();
      relayRef.current = null;
    };
  }, [demoScore, onStopNote]);

  const handleToggleDemo = () => {
    if (mode !== 'falling') {
      setMode('falling');
      modeRef.current = 'falling';
    }
    setDemoPlaying((prev) => {
      const next = !prev;
      demoPlayingRef.current = next;
      if (next) {
        lastFrameTimeRef.current = 0;
        ensureLoopRunning();
      } else {
        if (rafIdRef.current !== 0 && liveRibbonsRef.current.length === 0) {
          window.cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = 0;
          lastFrameTimeRef.current = 0;
        }
        for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
          const ev = demoScore.notes.find((n) => n.id === prevId);
          if (ev) onStopNote(ev.midi);
        }
        activeDemoNoteIdsRef.current.clear();
      }
      return next;
    });
  };

  const handleRestartDemo = () => {
    for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
      const ev = demoScore.notes.find((n) => n.id === prevId);
      if (ev) onStopNote(ev.midi);
    }
    activeDemoNoteIdsRef.current.clear();
    releaseAllLiveNotes();
    liveRibbonsRef.current = [];
    stardustRef.current = [];
    streaksRef.current = [];
    mistsRef.current = [];
    playheadMsRef.current = 0;
    setMode('falling');
    modeRef.current = 'falling';
    setDemoPlaying(true);
    demoPlayingRef.current = true;
    lastFrameTimeRef.current = 0;
    ensureLoopRunning();
  };

  // Direct pointer play on the sculpted concert keyboard
  const hitTestKey = (clientX: number, clientY: number): number | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const { width, height } = sizeRef.current;
    const kbHeight = Math.max(104, Math.min(154, Math.round(height * 0.22)));
    const strikeY = height - kbHeight;
    if (y < strikeY) return null;

    const { whiteRects, blackRects } = getKeyRects(width);
    const blackBottom = strikeY + Math.round(kbHeight * 0.62);
    if (y <= blackBottom) {
      for (const bk of blackRects) {
        if (x >= bk.x && x <= bk.x + bk.w) return bk.midi;
      }
    }
    for (const wk of whiteRects) {
      if (x >= wk.x && x <= wk.x + wk.w) return wk.midi;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const midi = hitTestKey(e.clientX, e.clientY);
    if (midi === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerKeyRef.current.set(e.pointerId, midi);
    handleExternalPartnerMessage({
      type: 'noteOn',
      midi,
      velocity: 0.88,
      timestampMs: Date.now(),
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointerKeyRef.current.has(e.pointerId)) return;
    const midi = hitTestKey(e.clientX, e.clientY);
    const prevMidi = pointerKeyRef.current.get(e.pointerId);
    if (midi !== null && midi !== prevMidi) {
      if (prevMidi !== undefined) {
        handleExternalPartnerMessage({ type: 'noteOff', midi: prevMidi, timestampMs: Date.now() });
      }
      pointerKeyRef.current.set(e.pointerId, midi);
      handleExternalPartnerMessage({
        type: 'noteOn',
        midi,
        velocity: 0.82,
        timestampMs: Date.now(),
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const prevMidi = pointerKeyRef.current.get(e.pointerId);
    if (prevMidi !== undefined) {
      pointerKeyRef.current.delete(e.pointerId);
      handleExternalPartnerMessage({ type: 'noteOff', midi: prevMidi, timestampMs: Date.now() });
    }
  };

  // 5-Digit Pairing Code WSS Handshake (HTTPS / Netlify compatible)
  const connectWithCode = useCallback(
    (codeToConnect: string) => {
      const clean = sanitizePairingCode(codeToConnect);
      if (!isValidPairingCode(clean)) return;

      relayRef.current?.disconnect();
      releaseAllLiveNotes();
      liveRibbonsRef.current = [];
      const client = new PartnerWssRelayClient('partner_pc', {
        onStateChange: (nextState, peerLabel) => {
          setRelayStatus(nextState);
          if (peerLabel) setPairedPeerLabel(peerLabel);
          if (nextState === 'connected') {
            releaseAllLiveNotes();
            setDemoPlaying(false);
            demoPlayingRef.current = false;
            setMode('live');
            modeRef.current = 'live';
          }
        },
        onMidiMessage: (msg) => {
          setRelayMessageCount((c) => c + 1);
          if (modeRef.current !== 'live') {
            setDemoPlaying(false);
            demoPlayingRef.current = false;
            setMode('live');
            modeRef.current = 'live';
          }
          handleExternalPartnerMessage(msg);
        },
        onCalibState: (st) => {
          setRemoteCalibState((prev) => ({
            ...st,
            snapshotJpg: st.snapshotJpg ?? prev?.snapshotJpg,
          }));
        },
      });
      relayRef.current = client;
      client.connect(clean);
    },
    [handleExternalPartnerMessage, releaseAllLiveNotes]
  );

  const handleSendRemoteCommand = useCallback((cmd: RemoteCalibCommand) => {
    relayRef.current?.sendRemoteCommand(cmd);
  }, []);

  const handleOpenRemoteCalib = useCallback(() => {
    setPairingPanelOpen(false);
    setRemoteCalibOpen(true);
    if (relayRef.current) {
      relayRef.current.sendRemoteCommand({ action: 'requestState' });
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const param = new URLSearchParams(window.location.search).get('code');
    if (param) {
      const clean = sanitizePairingCode(param);
      if (isValidPairingCode(clean)) {
        setPairingPanelOpen(true);
        connectWithCode(clean);
      }
    }
  }, [connectWithCode]);

  const handleToggleCodePairing = () => {
    if (
      relayStatus === 'connected' ||
      relayStatus === 'waiting_peer' ||
      relayStatus === 'connecting'
    ) {
      relayRef.current?.disconnect();
      relayRef.current = null;
      releaseAllLiveNotes();
      setRelayStatus('idle');
      setPairedPeerLabel('');
      setRemoteCalibState(null);
      return;
    }
    connectWithCode(pairingCodeInput);
  };

  const activeNotesLabel = useMemo(
    () => formatActiveNotes(activeDisplayNotes),
    [activeDisplayNotes]
  );

  return (
    <main className="flex flex-1 min-h-0 flex-col overflow-hidden bg-[#020307]">
      {/* Sleek Modern Glass Studio Control Bar */}
      <section
        aria-label="Partner-Computer Steuerung"
        className="studio-glass flex flex-wrap xl:flex-nowrap items-center gap-2 border-b border-white/[0.07] px-3 sm:px-5 py-2"
      >
        {/* Mode segmented capsule */}
        <div
          className="inline-flex h-8 items-center rounded-lg bg-white/[0.04] border border-white/[0.08] p-0.5 shrink-0"
          role="group"
          aria-label="Visualisierungs-Modus"
        >
          <button
            type="button"
            onClick={() => setMode('falling')}
            className={`h-7 rounded-md px-2.5 text-xs font-medium transition-all whitespace-nowrap ${
              mode === 'falling'
                ? 'bg-sky-400/20 text-sky-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Falling Notes
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('live');
              setDemoPlaying(false);
              demoPlayingRef.current = false;
            }}
            className={`h-7 rounded-md px-2.5 text-xs font-medium transition-all whitespace-nowrap ${
              mode === 'live'
                ? 'bg-sky-400/20 text-sky-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Live-Stream
          </button>
        </div>

        {/* Transport Group */}
        <div className="inline-flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleToggleDemo}
            aria-pressed={demoPlaying}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-all whitespace-nowrap ${
              demoPlaying
                ? 'bg-amber-400/20 text-amber-100 border border-amber-400/40'
                : 'bg-gradient-to-r from-sky-400 to-blue-500 text-slate-950 shadow-[0_0_18px_rgba(56,189,248,0.28)] hover:brightness-110'
            }`}
          >
            {demoPlaying ? (
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            )}
            {demoPlaying ? 'Pause' : 'Konzert-Demo'}
          </button>

          <button
            type="button"
            onClick={handleRestartDemo}
            title="Von vorn starten"
            aria-label="Konzert-Demo neu starten"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.09] hover:text-white transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Visual Palette + Instrument Group */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2">
            <Sparkles className="h-3.5 w-3.5 text-sky-300 shrink-0" aria-hidden="true" />
            <label htmlFor="partner-theme-select" className="sr-only">
              Farbschema wählen
            </label>
            <select
              id="partner-theme-select"
              value={themeId}
              onChange={(e) => setThemeId(e.target.value as VisualizerThemeId)}
              className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none pr-1"
            >
              {(Object.values(VISUALIZER_THEMES) as typeof VISUALIZER_THEMES[VisualizerThemeId][]).map(
                (t) => (
                  <option key={t.id} value={t.id} className="bg-[#0B0F1A] text-slate-100">
                    {t.label}
                  </option>
                )
              )}
            </select>
          </div>

          <label htmlFor="partner-instrument-select" className="sr-only">
            PC-Instrument wählen
          </label>
          <select
            id="partner-instrument-select"
            value={selectedPresetId}
            onChange={(e) => onSelectPreset(e.target.value)}
            className="h-8 w-[160px] rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-100 focus:border-sky-400/60 focus:outline-none truncate"
          >
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id} className="bg-[#0B0F1A] text-slate-100">
                {preset.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onOpenSf2Library}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-200 hover:border-sky-400/50 hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0"
          >
            <FolderOpen className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
            .sf2 ({storedBanksCount})
          </button>
        </div>

        {/* Audio & Pairing Group */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onTogglePcAudio}
            aria-pressed={pcAudioEnabled}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap ${
              pcAudioEnabled
                ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                : 'border-white/[0.08] bg-white/[0.04] text-slate-400 hover:text-slate-200'
            }`}
          >
            {pcAudioEnabled ? (
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Audio
          </button>

          <button
            type="button"
            onClick={onToggleSustain}
            aria-pressed={sustainEnabled}
            className={`h-8 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap ${
              sustainEnabled
                ? 'border-sky-400/50 bg-sky-400/15 text-sky-100'
                : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
            }`}
          >
            Sustain
          </button>

          <button
            type="button"
            onClick={() => setPairingPanelOpen((o) => !o)}
            aria-expanded={pairingPanelOpen}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap ${
              relayStatus === 'connected'
                ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-200'
                : relayStatus === 'waiting_peer' || relayStatus === 'connecting'
                ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                : pairingPanelOpen
                ? 'border-sky-400/50 bg-sky-400/15 text-sky-100'
                : 'border-white/[0.08] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
            }`}
          >
            {relayStatus === 'connected' || relayStatus === 'waiting_peer' ? (
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {relayStatus === 'connected'
              ? `Code ${pairingCodeInput}`
              : relayStatus === 'waiting_peer'
              ? `Wartet (${pairingCodeInput})`
              : 'Handy-Code'}
          </button>

          <button
            type="button"
            onClick={handleOpenRemoteCalib}
            title="Handy-Kamera manuell am PC kalibrieren"
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-all whitespace-nowrap ${
              remoteCalibOpen
                ? 'border-sky-400/60 bg-sky-400/20 text-sky-100'
                : relayStatus === 'connected'
                ? 'border-sky-400/45 bg-sky-400/12 text-sky-200 hover:bg-sky-400/22'
                : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
            }`}
          >
            <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
            Fern-Kalibrierung
          </button>

          <button
            type="button"
            onClick={() => setCinemaMode((v) => !v)}
            aria-pressed={cinemaMode}
            title={cinemaMode ? 'Fußleiste einblenden' : 'Kino-Modus (maximale Bühne)'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
              cinemaMode
                ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            {cinemaMode ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Right-aligned live chord readout */}
        <div className="ml-auto flex items-center gap-2 font-mono text-xs tabular-nums text-slate-300 whitespace-nowrap shrink-0">
          <span
            data-testid="partner-active-notes"
            className="min-w-[110px] text-right font-semibold text-sky-200 truncate max-w-[190px]"
          >
            {activeNotesLabel}
          </span>
        </div>
      </section>

      {/* Full-Bleed Rousseau / SeeMusic Concert Canvas */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 w-full overflow-hidden select-none bg-[#010205]"
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="block h-full w-full touch-none cursor-pointer"
          aria-label="Partner-Computer Falling-Notes Konzertbühne mit 61 Tasten"
        />

        {/* Sleek Floating 5-Digit Pairing Card */}
        {pairingPanelOpen && (
          <aside
            aria-label="Partner-PC Kopplung per 5-stelligem Code"
            className="studio-glass absolute right-4 top-4 z-20 w-[364px] max-w-[calc(100%-2rem)] rounded-2xl border border-white/[0.11] p-5 text-xs text-slate-200 shadow-[0_24px_60px_rgba(0,0,0,0.75)]"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
              <div className="flex items-center gap-2.5 font-semibold text-sm text-white">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-400/15 border border-sky-400/30 text-sky-300">
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                Handy-Kopplung
              </div>
              <button
                type="button"
                onClick={() => setPairingPanelOpen(false)}
                aria-label="Kopplungs-Panel schließen"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.08] hover:text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleToggleCodePairing();
                }}
                className="space-y-3"
              >
                <label
                  htmlFor="partner-pairing-code"
                  className="block text-xs font-medium text-slate-300"
                >
                  5-stelligen Code aus der Android-App eingeben:
                </label>
                <div className="flex gap-2">
                  <input
                    id="partner-pairing-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={5}
                    value={pairingCodeInput}
                    disabled={
                      relayStatus === 'connected' ||
                      relayStatus === 'waiting_peer' ||
                      relayStatus === 'connecting'
                    }
                    onChange={(e) => setPairingCodeInput(sanitizePairingCode(e.target.value))}
                    placeholder="48291"
                    className="h-11 flex-1 rounded-xl border border-white/[0.12] bg-[#04060B] px-3 text-center font-mono text-xl font-bold tracking-[0.34em] tabular-nums text-sky-200 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none disabled:opacity-70"
                  />
                  <button
                    type="submit"
                    disabled={
                      relayStatus === 'idle' || relayStatus === 'error'
                        ? !isValidPairingCode(pairingCodeInput)
                        : false
                    }
                    className={`h-11 rounded-xl px-4 text-xs font-semibold transition-all whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                      relayStatus === 'connected' ||
                      relayStatus === 'waiting_peer' ||
                      relayStatus === 'connecting'
                        ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40 hover:bg-rose-500/30'
                        : 'bg-gradient-to-r from-sky-400 to-blue-500 text-slate-950 hover:brightness-110'
                    }`}
                  >
                    {relayStatus === 'connected' || relayStatus === 'waiting_peer'
                      ? 'Trennen'
                      : relayStatus === 'connecting'
                      ? 'Verbindet…'
                      : 'Verbinden'}
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                  <span>
                    Handshake:{' '}
                    <span
                      className={
                        relayStatus === 'connected'
                          ? 'text-emerald-300 font-semibold'
                          : relayStatus === 'waiting_peer' || relayStatus === 'connecting'
                          ? 'text-amber-300'
                          : relayStatus === 'error'
                          ? 'text-rose-300'
                          : 'text-slate-300'
                      }
                    >
                      {relayStatus === 'connected'
                        ? `Verbunden (${pairedPeerLabel || 'App'})`
                        : relayStatus === 'waiting_peer'
                        ? `Warte auf Handy (${pairingCodeInput})…`
                        : relayStatus === 'connecting'
                        ? 'WSS-Verbindung…'
                        : relayStatus === 'error'
                        ? 'Relay nicht erreichbar'
                        : 'Bereit'}
                    </span>
                  </span>
                  {relayMessageCount > 0 && <span>{relayMessageCount} Töne</span>}
                </div>

                <p className="text-[11px] leading-relaxed text-slate-400">
                  In der Android-App (oder im Live-HUD) auf <span className="text-slate-200 font-medium">Partner-PC</span> tippen und den 5-stelligen Code hier eingeben. Funktioniert verschlüsselt über Netlify HTTPS.
                </p>

                {relayStatus === 'connected' && (
                  <button
                    type="button"
                    onClick={handleOpenRemoteCalib}
                    className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-xl border border-sky-400/45 bg-sky-400/15 text-xs font-semibold text-sky-100 hover:bg-sky-400/25 transition-colors"
                  >
                    <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                    Fern-Kalibrierung öffnen (Live-Kamerabild)
                  </button>
                )}
              </form>

              <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-3">
                <div className="flex items-center justify-between font-medium text-slate-200">
                  <span>Zweitbildschirm (selber PC)</span>
                  <span className="font-mono text-[11px] text-emerald-300">Aktiv</span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  Auf demselben PC werden Live-HUD-Töne verzögerungsfrei per Browser-Channel gespiegelt.
                </p>
                <a
                  href="?mode=partner"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-400/10 px-3 py-1.5 text-[11px] font-semibold text-sky-200 hover:bg-sky-400/20 transition-colors"
                >
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  Zweitbildschirm-Fenster öffnen
                </a>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Sleek Bottom Audio Bar (hidden in Cinema Mode for pure full-bleed concert visuals) */}
      {!cinemaMode && (
        <footer className="studio-glass flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.07] px-5 py-2 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-5">
            <div className="flex items-center gap-2.5">
              <Volume2 className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
              <label htmlFor="partner-volume-slider" className="text-[11px] text-slate-400">
                Pegel
              </label>
              <input
                id="partner-volume-slider"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={masterVolume}
                onChange={(e) => onMasterVolumeChange(parseFloat(e.target.value))}
                className="studio-slider w-24"
              />
              <span className="w-8 font-mono text-[11px] tabular-nums text-slate-200">
                {Math.round(masterVolume * 100)}%
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              <label htmlFor="partner-reverb-slider" className="text-[11px] text-slate-400">
                Saal-Hall
              </label>
              <input
                id="partner-reverb-slider"
                type="range"
                min={0}
                max={0.75}
                step={0.05}
                value={reverbMix}
                onChange={(e) => onReverbMixChange(parseFloat(e.target.value))}
                className="studio-slider w-20"
              />
              <span className="w-8 font-mono text-[11px] tabular-nums text-slate-200">
                {Math.round(reverbMix * 100)}%
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-slate-400">
            <span className="text-slate-300">
              SoundFont: {loadedSf2Name ?? 'Integrierte GM-Engine'}
            </span>
            <span className="hidden md:inline text-slate-600" aria-hidden="true">·</span>
            <span className="hidden md:inline">
              Klaviatur direkt spielbar · Tastatur A–L · Leertaste = Sustain
            </span>
          </div>
        </footer>
      )}
      {/* Remote Manual Calibration Modal (PC -> Android Phone) */}
      <RemoteCalibrationModal
        open={remoteCalibOpen}
        relayStatus={relayStatus}
        pairingCode={pairingCodeInput}
        calibState={remoteCalibState}
        onSendCommand={handleSendRemoteCommand}
        onOpenPairing={() => setPairingPanelOpen(true)}
        onClose={() => setRemoteCalibOpen(false)}
      />
    </main>
  );
};
