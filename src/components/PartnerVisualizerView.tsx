import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Circle,
  Crosshair,
  Download,
  ExternalLink,
  FolderOpen,
  GraduationCap,
  Lightbulb,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  Repeat,
  Rewind,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { InstrumentPreset } from '../audio/WebSoundFontEngine';
import {
  deleteStoredMidi,
  formatDurationMs,
  listStoredMidis,
  loadStoredMidi,
  saveMidiToLibrary,
  type StoredMidiMeta,
} from '../audio/midiStorage';
import {
  formatActiveNotes,
  getKeyboardSpec,
  hitTestKeyboard,
  midiToNoteName,
  type KeyboardSize,
} from '../logic/keyboardGeometry';
import {
  BUILTIN_MIDI_SONGS,
  encodeMidiFile,
  evaluateLearningStep,
  parseMidiFile,
  prepareMidiPlayback,
  type BuiltinSongSpec,
  type ParsedMidiSong,
  type PracticeHandFilter,
} from '../logic/midiParser';
import {
  EFFECT_INTENSITY_MAX,
  EFFECT_INTENSITY_MIN,
  VISUALIZER_EFFECTS,
  VISUALIZER_NOTE_STYLES,
  VISUALIZER_THEMES,
  advanceStageParticle,
  computeFallingNoteRectY,
  createStageBurst,
  filterVisualizerThemes,
  getNoteColors,
  type LiveRibbonNote,
  type PartnerMessage,
  type ScheduledNoteEvent,
  type StageParticle,
  type VisualizerEffectId,
  type VisualizerNoteStyle,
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
import { MidiLibraryModal } from './MidiLibraryModal';

export interface PartnerVisualizerViewProps {
  keyboardSize: KeyboardSize;
  dynamicsControl: React.ReactNode;
  midiExpression: boolean;
  onToggleMidiExpression: () => void;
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
type SongPlaybackMode = 'playback' | 'playalong' | 'wait';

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

function getKeyRects(canvasWidth: number, keyboardSize: KeyboardSize): {
  whiteRects: KeyRect[];
  blackRects: KeyRect[];
  byMidi: Map<number, KeyRect>;
} {
  const byMidi = new Map<number, KeyRect>();
  const { whiteKeys, blackKeys } = getKeyboardSpec(keyboardSize);
  const whiteRects: KeyRect[] = whiteKeys.map((k) => {
    const r: KeyRect = {
      midi: k.midi,
      x: k.u0 * canvasWidth,
      w: (k.u1 - k.u0) * canvasWidth,
      isBlack: false,
    };
    byMidi.set(k.midi, r);
    return r;
  });

  const blackRects: KeyRect[] = blackKeys.map((k) => {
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
function drawNoteBar(
  ctx: CanvasRenderingContext2D, style: VisualizerNoteStyle, x: number, y: number,
  width: number, height: number, primary: string, edge: string, alpha: number, striking: boolean
) {
  const radius = style === 'flat-minimal' ? 1 : Math.min(5, width * 0.35);
  ctx.save();
  drawRoundedBar(ctx, x, y, width, height, radius);
  ctx.globalAlpha = alpha;
  if (style === 'glossy' || style === 'glass') {
    const sheen = ctx.createLinearGradient(x, y, x + width, y);
    sheen.addColorStop(0, edge);
    sheen.addColorStop(0.33, primary);
    sheen.addColorStop(1, style === 'glass' || striking ? edge : primary);
    ctx.fillStyle = sheen;
    ctx.globalAlpha = alpha * (style === 'glass' ? 0.45 : 1);
    ctx.fill();
  } else if (style === 'flat-minimal') {
    ctx.fillStyle = primary;
    ctx.fill();
  }
  if (style !== 'flat-minimal') {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = style === 'neon-outline' ? primary : edge;
    ctx.lineWidth = style === 'neon-outline' ? 2 : 1;
    if (style === 'neon-outline') {
      ctx.shadowColor = primary;
      ctx.shadowBlur = 8;
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawStageParticle(ctx: CanvasRenderingContext2D, particle: StageParticle) {
  const { effect, x, y, size, age, lifetime, tint, phase, vx, vy } = particle;
  if (age < 0) return;
  const progress = age / lifetime;
  const fade = Math.max(0, 1 - progress);
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.fillStyle = tint;
  ctx.strokeStyle = tint;
  ctx.lineCap = 'round';
  ctx.beginPath();
  switch (effect) {
    case 'fireworks':
      ctx.lineWidth = size * fade;
      ctx.moveTo(x - vx * 3, y - vy * 3);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, size * 0.6, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'smoke':
    case 'flames': {
      const smoke = effect === 'smoke';
      const radius = size * (smoke ? 1 + progress * 2.4 : 1 - progress * 0.68);
      ctx.globalAlpha *= smoke ? 0.32 * Math.min(1, progress * 9 + 0.15) : 0.72 + Math.sin(age * 0.8 + phase) * 0.25;
      ctx.translate(x, y);
      ctx.scale(1, smoke ? 0.8 : 1.55);
      const haze = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      haze.addColorStop(0, smoke ? tint : '#FBBF24');
      if (!smoke) haze.addColorStop(0.45, '#F97316');
      haze.addColorStop(1, 'transparent');
      ctx.fillStyle = haze;
      ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      break;
    }
    case 'ripples': {
      const radius = size * (0.3 + 4 * progress);
      ctx.lineWidth = 1.8 * fade;
      ctx.ellipse(x, y, radius, radius * 0.56, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'petals':
      ctx.translate(x, y);
      ctx.rotate(phase + age * 0.09);
      ctx.ellipse(0, 0, size * Math.max(0.18, Math.abs(Math.sin(age * 0.14 + phase))), size * 0.45, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'beams': {
      const length = size * (2 + 9 * Math.min(1, progress * 4));
      const beam = ctx.createLinearGradient(x, y, x, y - length);
      beam.addColorStop(0, tint);
      beam.addColorStop(1, 'transparent');
      ctx.fillStyle = beam;
      ctx.moveTo(x - size * 0.24, y);
      ctx.lineTo(x - size, y - length);
      ctx.lineTo(x + size, y - length);
      ctx.lineTo(x + size * 0.24, y);
      ctx.fill();
      break;
    }
  }
  ctx.restore();
}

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
  themeId: VisualizerThemeId,
  keyboardSize: KeyboardSize
): { stardust: StardustParticle[]; streaks: LightStreak[]; mists: MistPuff[] } {
  const theme = VISUALIZER_THEMES[themeId];
  const { byMidi } = getKeyRects(canvasWidth, keyboardSize);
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
  keyboardSize,
  dynamicsControl,
  midiExpression,
  onToggleMidiExpression,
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
  const initialSong = useMemo(() => BUILTIN_MIDI_SONGS[0].build(), []);

  const [activeSongId, setActiveSongId] = useState<string>(BUILTIN_MIDI_SONGS[0].id);
  const [activeSong, setActiveSong] = useState<ParsedMidiSong>(initialSong);
  const [storedMidis, setStoredMidis] = useState<StoredMidiMeta[]>([]);
  const [midiLibraryOpen, setMidiLibraryOpen] = useState<boolean>(false);
  const [midiError, setMidiError] = useState<string | null>(null);

  const [mode, setMode] = useState<VisualizerMode>('falling');
  const [playbackMode, setPlaybackMode] = useState<SongPlaybackMode>('playback');
  const [autoStopEnabled, setAutoStopEnabled] = useState<boolean>(false);
  const [lightKeysEnabled, setLightKeysEnabled] = useState<boolean>(true);
  const [guideAudioEnabled, setGuideAudioEnabled] = useState<boolean>(true);
  const [practiceHand, setPracticeHand] = useState<PracticeHandFilter>('both');
  const [tempoScale, setTempoScale] = useState<number>(1.0);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [scrubberMs, setScrubberMs] = useState<number>(INITIAL_SHOWCASE_MS);
  const [waitingLabel, setWaitingLabel] = useState<string>('');
  const [learnHits, setLearnHits] = useState<number>(0);
  const [learnStreak, setLearnStreak] = useState<number>(0);

  // Recording studio state
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingElapsedMs, setRecordingElapsedMs] = useState<number>(0);
  const [recordingNoteCount, setRecordingNoteCount] = useState<number>(0);
  const [recentRecordingBanner, setRecentRecordingBanner] = useState<{
    id: string;
    title: string;
    noteCount: number;
    durationMs: number;
  } | null>(null);

  const [themeId, setThemeId] = useState<VisualizerThemeId>('sapphire-gold');
  const [effect, setEffect] = useState<VisualizerEffectId>('sparks');
  const [noteStyle, setNoteStyle] = useState<VisualizerNoteStyle>('glossy');
  const [effectIntensity, setEffectIntensity] = useState(1);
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

  // Playback, learning & fluid FX refs (zero React re-renders during 60 FPS animation)
  const playbackSong = useMemo(
    () => prepareMidiPlayback(activeSong, keyboardSize, midiExpression),
    [activeSong, keyboardSize, midiExpression]
  );
  const activeSongRef = useRef(playbackSong);
  activeSongRef.current = playbackSong;
  const modeRef = useRef<VisualizerMode>(mode);
  modeRef.current = mode;
  const playbackModeRef = useRef<SongPlaybackMode>(playbackMode);
  playbackModeRef.current = playbackMode;
  const autoStopRef = useRef<boolean>(autoStopEnabled);
  autoStopRef.current = autoStopEnabled;
  const lightKeysRef = useRef<boolean>(lightKeysEnabled);
  lightKeysRef.current = lightKeysEnabled;
  const guideAudioRef = useRef<boolean>(guideAudioEnabled);
  guideAudioRef.current = guideAudioEnabled;
  const practiceHandRef = useRef<PracticeHandFilter>(practiceHand);
  practiceHandRef.current = practiceHand;
  const tempoScaleRef = useRef<number>(tempoScale);
  tempoScaleRef.current = tempoScale;
  const loopARef = useRef<number | null>(loopA);
  loopARef.current = loopA;
  const loopBRef = useRef<number | null>(loopB);
  loopBRef.current = loopB;
  const themeRef = useRef<VisualizerThemeId>(themeId);
  themeRef.current = themeId;
  const keyboardSizeRef = useRef(keyboardSize);
  keyboardSizeRef.current = keyboardSize;
  const visualSettingsRef = useRef({ effect, noteStyle, effectIntensity, midiExpression });
  visualSettingsRef.current = { effect, noteStyle, effectIntensity, midiExpression };
  const demoPlayingRef = useRef<boolean>(demoPlaying);
  demoPlayingRef.current = demoPlaying;
  const pcAudioRef = useRef<boolean>(pcAudioEnabled);
  pcAudioRef.current = pcAudioEnabled;
  const sustainRef = useRef<boolean>(sustainEnabled);
  sustainRef.current = sustainEnabled;

  const playheadMsRef = useRef<number>(INITIAL_SHOWCASE_MS);
  const lastFrameTimeRef = useRef<number>(0);
  const activeDemoNotesRef = useRef(new Map<number, number>());
  const stopSongAudio = useCallback(() => {
    for (const midi of new Set(activeDemoNotesRef.current.values())) onStopNote(midi);
    activeDemoNotesRef.current.clear();
  }, [onStopNote]);
  const completedLearnNoteIdsRef = useRef<Set<number>>(new Set());
  const waitingNoteIdsRef = useRef<ScheduledNoteEvent[]>([]);
  const lastUiSyncRef = useRef<number>(0);
  const lastGuideSyncSigRef = useRef<string>('');
  const liveHeldNotesRef = useRef<Map<number, LiveRibbonNote>>(new Map());
  const liveRibbonsRef = useRef<LiveRibbonNote[]>([]);
  const nextRibbonIdRef = useRef<number>(1);
  const stardustRef = useRef<StardustParticle[]>([]);
  const streaksRef = useRef<LightStreak[]>([]);
  const mistsRef = useRef<MistPuff[]>([]);
  const stageParticlesRef = useRef<StageParticle[]>([]);
  const pointerKeyRef = useRef<Map<number, number>>(new Map());
  const rafIdRef = useRef<number>(0);
  const relayRef = useRef<PartnerWssRelayClient | null>(null);
  const lastActiveSummaryRef = useRef<string>('');
  const emitTickRef = useRef<number>(0);

  // Recording buffers
  const isRecordingRef = useRef<boolean>(false);
  const recStartPerfRef = useRef<number>(0);
  const recHeldRef = useRef<Map<number, { startMs: number; velocity: number }>>(new Map());
  const recNotesRef = useRef<ScheduledNoteEvent[]>([]);

  // Load persisted MIDI library & recordings on mount
  useEffect(() => {
    let cancelled = false;
    void listStoredMidis().then((items) => {
      if (!cancelled) setStoredMidis(items);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Recording elapsed timer
  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      setRecordingElapsedMs(Math.max(0, performance.now() - recStartPerfRef.current));
    }, 200);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const emitKeyBurst = useCallback(
    (midi: number, velocity: number, hand: 'left' | 'right', isSustainedTick = false) => {
      const { width, height } = sizeRef.current;
      const kbHeight = Math.max(104, Math.min(154, Math.round(height * 0.22)));
      const strikeY = height - kbHeight;
      const { byMidi } = getKeyRects(width, keyboardSizeRef.current);
      const rect = byMidi.get(midi);
      if (!rect) return;

      const theme = VISUALIZER_THEMES[themeRef.current];
      const { effect, effectIntensity } = visualSettingsRef.current;
      const tint = theme.id === 'rainbow-prism' ? getNoteColors(theme, midi, hand).primary
        : hand === 'left' ? theme.sparkTintLeft : theme.sparkTintRight;
      const cx = rect.x + rect.w / 2;
      if (effect !== 'sparks') {
        if (!isSustainedTick && effect !== 'none') {
          stageParticlesRef.current.push(...createStageBurst(effect, cx, strikeY - 4, tint, velocity, effectIntensity));
          if (stageParticlesRef.current.length > 420) stageParticlesRef.current.splice(0, stageParticlesRef.current.length - 420);
        }
        return;
      }
      const baseSeed = (midi % 17) * 0.77 + (emitTickRef.current % 50) * 0.015;

      // 1. Curl-noise stardust filament particles
      const dustCount = Math.max(1, Math.round((isSustainedTick ? 1 + velocity * 2 : 6 + velocity * 22) * effectIntensity));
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
        const streakCount = Math.round((2 + velocity * 3) * effectIntensity);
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
      const { effect, noteStyle, effectIntensity } = visualSettingsRef.current;
      const kbHeight = Math.max(104, Math.min(154, Math.round(h * 0.22)));
      const strikeY = h - kbHeight;
      const { whiteRects, blackRects, byMidi } = getKeyRects(w, keyboardSizeRef.current);

      // 1. Pitch-black velvet concert hall void
      const bgGrad = ctx.createLinearGradient(0, 0, 0, strikeY);
      bgGrad.addColorStop(0, theme.bgTop);
      bgGrad.addColorStop(0.82, theme.bgBottom);
      bgGrad.addColorStop(1, theme.bgBottom);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Whisper-thin architectural octave hairlines (C2..C7)
      ctx.save();
      for (const wk of whiteRects) {
        if (wk.midi % 12 === 0) {
          ctx.strokeStyle = theme.isLight ? 'rgba(42, 35, 61, 0.16)' : 'rgba(255, 255, 255, 0.065)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(wk.x) + 0.5, 0);
          ctx.lineTo(Math.round(wk.x) + 0.5, strikeY);
          ctx.stroke();
        }
      }
      ctx.restore();

      const activeKeyHands = new Map<number, 'left' | 'right'>();
      const strikeVelocities = new Map<number, number>();
      const upcomingGuideHands = new Map<number, { hand: 'left' | 'right'; proximity: number }>();
      const waitingGuideHands = new Map<number, 'left' | 'right'>();

      // 3A. Falling Notes (Playback, Playalong & Interactive Leuchttasten Learning Mode)
      if (modeRef.current === 'falling') {
        const song = activeSongRef.current;
        const playhead = playheadMsRef.current;
        const pMode = playbackModeRef.current;
        const handFilter = practiceHandRef.current;
        const showLights = lightKeysRef.current;
        const loopDur = song.durationMs;
        const currentlyAudible = new Map<number, ScheduledNoteEvent>();

        const autoStopActive = autoStopRef.current;

        // Evaluate waiting & upcoming Leuchttasten guides
        if (showLights || autoStopActive) {
          const stepState = evaluateLearningStep(
            song.notes,
            playhead,
            pMode === 'playback' ? 'both' : handFilter,
            completedLearnNoteIdsRef.current,
            autoStopActive ? 68 : 40,
            900
          );
          if (autoStopActive) {
            waitingNoteIdsRef.current = stepState.waitingNotes;
            for (const wn of stepState.waitingNotes) {
              waitingGuideHands.set(wn.midi, wn.hand);
            }
          } else {
            waitingNoteIdsRef.current = [];
          }
          for (const un of stepState.upcomingNotes) {
            const prox = Math.max(0.15, Math.min(1, 1 - (un.startMs - playhead) / 900));
            const prev = upcomingGuideHands.get(un.midi);
            if (!prev || prox > prev.proximity) {
              upcomingGuideHands.set(un.midi, { hand: un.hand, proximity: prox });
            }
          }
        } else {
          waitingNoteIdsRef.current = [];
        }

        const offsets =
          pMode === 'playback' && !autoStopActive && loopARef.current === null ? [0, loopDur] : [0];
        for (const offset of offsets) {
          for (const note of song.notes) {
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

            const isPracticedHand =
              pMode === 'playback' || handFilter === 'both' || note.hand === handFilter;
            const isWaitingThis =
              offset === 0 &&
              autoStopActive &&
              waitingNoteIdsRef.current.some((w) => w.id === note.id);

            const { primary, edge } = getNoteColors(theme, note.midi, note.hand);
            const inset = Math.min(rect.isBlack ? 1.5 : 3, rect.w * 0.18);
            const bx = rect.x + inset;
            const bw = rect.w - inset * 2;
            const bh = Math.max(8, proj.yBottom - proj.yTop);

            if (proj.isStriking) {
              const waitingBlocksThisSound = autoStopActive && isPracticedHand && !completedLearnNoteIdsRef.current.has(note.id);
              const shouldAutoSound =
                !waitingBlocksThisSound &&
                (pMode === 'playback' ||
                  !isPracticedHand ||
                  (pMode === 'playalong' && guideAudioRef.current));

              if (!waitingBlocksThisSound && (pMode === 'playback' || !isPracticedHand || completedLearnNoteIdsRef.current.has(note.id))) {
                activeKeyHands.set(note.midi, note.hand);
                strikeVelocities.set(note.midi, Math.max(strikeVelocities.get(note.midi) ?? 0, note.velocity));
              }
              if (offset === 0 && shouldAutoSound) {
                currentlyAudible.set(note.id, note);
              }
            }

            ctx.save();
            const alpha = isWaitingThis || proj.isStriking ? 0.98 : isPracticedHand ? 0.85 : 0.36;
            drawNoteBar(ctx, noteStyle, bx, proj.yTop, bw, bh,
              isWaitingThis ? '#059669' : primary, isWaitingThis ? '#6EE7B7' : edge, alpha, proj.isStriking);

            // Crisp note name label inside falling bar when Leuchttasten is active
            if (showLights && bw >= 16 && bh >= 20 && isPracticedHand) {
              ctx.globalAlpha = 0.95;
              ctx.fillStyle = theme.isLight && noteStyle !== 'neon-outline' && noteStyle !== 'glass' ? '#FFFFFF' : theme.isLight ? '#211939' : noteStyle === 'neon-outline' ? edge : '#04070E';
              ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(midiToNoteName(note.midi), bx + bw / 2, proj.yBottom - 10);
            }
            ctx.restore();
          }
        }

        // Synchronized PC Audio + Continuous Fluid Emission while playing
        if (stepPhysics && demoPlayingRef.current) {
          emitTickRef.current += 1;
          for (const [id, midi] of activeDemoNotesRef.current) {
            if (currentlyAudible.get(id)?.midi !== midi) {
              activeDemoNotesRef.current.delete(id);
              if (![...activeDemoNotesRef.current.values()].includes(midi)) onStopNote(midi);
            }
          }
          for (const [id, ev] of currentlyAudible) {
            if (!activeDemoNotesRef.current.has(id)) {
              activeDemoNotesRef.current.set(id, ev.midi);
              if (pcAudioRef.current) {
                onPlayNote(ev.midi, ev.velocity);
              }
              emitKeyBurst(ev.midi, ev.velocity, ev.hand, false);
            } else if (emitTickRef.current % 2 === 0) {
              emitKeyBurst(ev.midi, ev.velocity, ev.hand, true);
            }
          }
        }
      }

      // 3B. Live Rising Crystal Ribbons (from Android 5-digit code, Live-HUD, or direct play)
      const ribbons = liveRibbonsRef.current;
      const keepRibbons: LiveRibbonNote[] = [];
      const maxHoldMs = sustainRef.current ? 10000 : 5000;
      for (const r of ribbons) {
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

        const rect = byMidi.get(r.midi);
        if (!rect) continue;
        if (r.endMs === null) {
          activeKeyHands.set(r.midi, r.hand);
          strikeVelocities.set(r.midi, Math.max(strikeVelocities.get(r.midi) ?? 0, r.velocity));
          if (stepPhysics && emitTickRef.current % 2 === 0) {
            emitKeyBurst(r.midi, r.velocity, r.hand, true);
          }
        }

        const clampedTop = Math.max(-4, yTop);
        const clampedBottom = Math.min(strikeY, yBottom);
        const bh = Math.max(8, clampedBottom - clampedTop);
        const { primary, edge } = getNoteColors(theme, r.midi, r.hand);
        const inset = Math.min(rect.isBlack ? 1.5 : 3, rect.w * 0.18);
        const bx = rect.x + inset;
        const bw = rect.w - inset * 2;
        drawNoteBar(ctx, noteStyle, bx, clampedTop, bw, bh, primary, edge,
          Math.max(0.22, Math.min(0.92, clampedBottom / strikeY + 0.2)), r.endMs === null);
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
        stageParticlesRef.current = stageParticlesRef.current.flatMap((particle) => {
          const next = advanceStageParticle(particle, dtScale);
          return next ? [next] : [];
        });
      }

      // 5. ADDITIVE CONCERT FX PASS (Rousseau / SeeMusic magic!)
      ctx.save();
      ctx.globalCompositeOperation = theme.isLight ? 'source-over' : 'lighter';
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, strikeY);
      ctx.clip();
      for (const particle of stageParticlesRef.current) {
        if (particle.effect === effect) drawStageParticle(ctx, particle);
      }
      ctx.restore();

      // 5A. Soft volumetric mist/smoke plumes hovering above striking keys
      for (const m of effect === 'sparks' && !theme.isLight ? mistsRef.current : []) {
        ctx.globalAlpha = Math.max(0, Math.min(0.65, m.alpha));
        const d = m.radius * 2;
        ctx.drawImage(mistSoft, m.x - m.radius, m.y - m.radius, d, d);
      }

      // 5B. High-velocity diagonal light streaks shooting off impact
      ctx.lineCap = 'round';
      for (const s of effect === 'sparks' ? streaksRef.current : []) {
        const mag = Math.hypot(s.vx, s.vy) || 1;
        const dx = (s.vx / mag) * s.length;
        const dy = (s.vy / mag) * s.length;
        const grad = ctx.createLinearGradient(s.x, s.y, s.x - dx, s.y - dy);
        grad.addColorStop(0, theme.isLight ? s.tint : 'rgba(255,255,255,0.95)');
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
      for (const p of effect === 'sparks' ? stardustRef.current : []) {
        const progress = p.life / p.maxLife;
        const fade = progress < 0.12 ? progress / 0.12 : Math.pow(1 - progress, 1.35);
        const alpha = Math.max(0, Math.min(1, fade * 0.95));
        if (alpha <= 0.02) continue;

        ctx.globalAlpha = alpha;
        const drawSize = p.size * 3.8;
        if (!theme.isLight) ctx.drawImage(emberWhite, p.x - drawSize / 2, p.y - drawSize / 2, drawSize, drawSize);

        // Razor-sharp incandescent white pixel center
        if (theme.isLight || p.size > 1.35) {
          ctx.fillStyle = theme.isLight ? p.tint : '#FFFFFF';
          const dot = theme.isLight ? p.size : 1.3;
          ctx.fillRect(p.x - dot / 2, p.y - dot / 2, dot, dot);
        }
      }

      // 5D. Incandescent White-Hot Strike Starbursts & Vertical Light Pillars
      for (const [midi, hand] of effect === 'sparks' ? activeKeyHands : []) {
        const rect = byMidi.get(midi);
        if (!rect) continue;
        const cx = rect.x + rect.w / 2;
        const glow = hand === 'left' ? theme.leftGlow : theme.rightGlow;

        // Wide chromatic halo
        const strength = 0.22 + 0.78 * (strikeVelocities.get(midi) ?? 0.75);
        ctx.globalAlpha = Math.min(1, strength * effectIntensity);
        const outer = ctx.createRadialGradient(cx, strikeY - 2, 2, cx, strikeY - 8, 72);
        outer.addColorStop(0, glow);
        outer.addColorStop(0.45, glow.replace('0.72', '0.22').replace('0.85', '0.26'));
        outer.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = outer;
        ctx.fillRect(cx - 72, strikeY - 78, 144, 82);

        // Vertical incandescent beam shooting up the note bar
        const pillarH = (hand === 'right' ? 88 : 54) * strength;
        const pillar = ctx.createLinearGradient(cx, strikeY, cx, strikeY - pillarH);
        pillar.addColorStop(0, theme.isLight ? glow : 'rgba(255, 255, 255, 0.92)');
        pillar.addColorStop(0.35, glow);
        pillar.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = pillar;
        ctx.fillRect(cx - rect.w * 0.52, strikeY - pillarH, rect.w * 1.04, pillarH);

        // White-hot diamond core right on the felt contact edge
        ctx.globalAlpha = Math.min(1, strength * effectIntensity);
        const core = ctx.createRadialGradient(cx, strikeY - 2, 0, cx, strikeY - 2, 20);
        core.addColorStop(0, theme.isLight ? glow : '#FFFFFF');
        core.addColorStop(0.38, theme.isLight ? 'transparent' : 'rgba(240, 249, 255, 0.88)');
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
      ctx.fillStyle = theme.strikeLine;
      ctx.fillRect(0, strikeY - feltH, w, theme.isLight ? 2 : 1);

      // Subtle dark fallboard rim above felt
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(0, strikeY - feltH - 1, w, 1);

      // 7. Concert grand keybed and Leuchttasten illumination
      const showLights = lightKeysRef.current;
      const pulse = 0.55 + 0.45 * Math.sin(nowMs * 0.0085);

      // Ivory white keys
      for (const wk of whiteRects) {
        const activeHand = activeKeyHands.get(wk.midi);
        const waitingHand = waitingGuideHands.get(wk.midi);
        const upcoming = upcomingGuideHands.get(wk.midi);
        const x = wk.x;
        const kw = wk.w;

        const keyGrad = ctx.createLinearGradient(x, strikeY + 1, x, h);
        if (waitingHand) {
          // Intense emerald/mint Leuchttaste waiting for user press
          keyGrad.addColorStop(0, '#FFFFFF');
          keyGrad.addColorStop(0.18, '#6EE7B7');
          keyGrad.addColorStop(0.72, '#10B981');
          keyGrad.addColorStop(1, '#047857');
        } else if (activeHand) {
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

        // Soft pre-illumination Leuchttaste overlay for upcoming keys
        if (showLights && !waitingHand && !activeHand && upcoming) {
          const glowCol = upcoming.hand === 'left' ? 'rgba(59, 130, 246, ' : 'rgba(14, 165, 233, ';
          ctx.fillStyle = `${glowCol}${(0.16 + upcoming.proximity * 0.34).toFixed(2)})`;
          ctx.fillRect(x + 0.5, strikeY + 1, Math.max(2, kw - 1), kbHeight - 1);
          // Crisp LED beacon bar along top of key
          ctx.fillStyle = upcoming.hand === 'left' ? '#60A5FA' : '#38BDF8';
          ctx.fillRect(x + 2, strikeY + 2, Math.max(2, kw - 4), 4);
        }

        // Pulsing outer ring for waiting Leuchttaste
        if (waitingHand) {
          ctx.save();
          ctx.strokeStyle = `rgba(167, 243, 208, ${(0.55 + pulse * 0.45).toFixed(2)})`;
          ctx.lineWidth = 2.5;
          ctx.strokeRect(x + 1.5, strikeY + 2, Math.max(2, kw - 3), kbHeight - 3);
          ctx.restore();
        }

        // Ultra-crisp key seam
        ctx.fillStyle = '#0E121A';
        ctx.fillRect(x, strikeY + 1, 0.85, kbHeight);

        // Crisp note name & L/R guide label on illuminated keys (or C-octaves when lightKeys on)
        if (showLights && kw >= 16) {
          const isLit = Boolean(waitingHand || activeHand || upcoming);
          if (isLit || wk.midi % 12 === 0) {
            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            if (isLit) {
              const handTag = waitingHand ?? activeHand ?? upcoming?.hand;
              ctx.fillStyle = waitingHand ? '#022C22' : '#06101E';
              ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.fillText(midiToNoteName(wk.midi), x + kw / 2, h - 18);
              if (handTag) {
                ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
                ctx.fillText(handTag === 'left' ? 'L' : 'R', x + kw / 2, h - 32);
              }
            } else {
              ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
              ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.fillText(midiToNoteName(wk.midi), x + kw / 2, h - 12);
            }
            ctx.restore();
          }
        }
      }

      // Glossy ebony black keys
      const blackHeight = Math.round(kbHeight * 0.62);
      for (const bk of blackRects) {
        const activeHand = activeKeyHands.get(bk.midi);
        const waitingHand = waitingGuideHands.get(bk.midi);
        const upcoming = upcomingGuideHands.get(bk.midi);
        const x = bk.x;
        const kw = bk.w;

        ctx.save();
        // Realistic directional cast shadow on ivory keys
        ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        ctx.fillRect(x + 2, strikeY + 1, kw, blackHeight + 4);

        const bkGrad = ctx.createLinearGradient(x, strikeY + 1, x, strikeY + 1 + blackHeight);
        if (waitingHand) {
          bkGrad.addColorStop(0, '#FFFFFF');
          bkGrad.addColorStop(0.25, '#34D399');
          bkGrad.addColorStop(0.88, '#059669');
          bkGrad.addColorStop(1, '#022C22');
        } else if (activeHand) {
          const primary = activeHand === 'left' ? theme.leftPrimary : theme.rightPrimary;
          bkGrad.addColorStop(0, '#FFFFFF');
          bkGrad.addColorStop(0.24, primary);
          bkGrad.addColorStop(0.92, '#1E293B');
          bkGrad.addColorStop(1, '#0F172A');
        } else if (showLights && upcoming) {
          const col = upcoming.hand === 'left' ? '#3B82F6' : '#38BDF8';
          bkGrad.addColorStop(0, col);
          bkGrad.addColorStop(0.45, '#1E293B');
          bkGrad.addColorStop(1, '#090C11');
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

        if (waitingHand) {
          ctx.strokeStyle = `rgba(167, 243, 208, ${(0.6 + pulse * 0.4).toFixed(2)})`;
          ctx.lineWidth = 2;
          drawRoundedBar(ctx, x + 0.5, strikeY + 1.5, kw - 1, blackHeight - 1, 2.5);
          ctx.stroke();
        }

        // Sculpted glossy top bevel face
        ctx.fillStyle = waitingHand || activeHand ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.09)';
        ctx.fillRect(x + 2, strikeY + 3, Math.max(2, kw - 4), blackHeight - 11);

        // Crisp front lip catchlight
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(x + 2, strikeY + blackHeight - 7, Math.max(2, kw - 4), 1.5);

        if (showLights && (waitingHand || activeHand || upcoming) && kw >= 11) {
          ctx.fillStyle = waitingHand ? '#022C22' : '#F8FAFC';
          ctx.font = '700 8px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(midiToNoteName(bk.midi).replace(/\d$/, ''), x + kw / 2, strikeY + blackHeight - 16);
        }
        ctx.restore();
      }

      // 8. Floating Target Guide Pill above Waiting Leuchttasten
      if (waitingGuideHands.size > 0) {
        for (const [midi] of waitingGuideHands.entries()) {
          const rect = byMidi.get(midi);
          if (!rect) continue;
          const cx = rect.x + rect.w / 2;
          const label = midiToNoteName(midi);
          ctx.save();
          ctx.fillStyle = 'rgba(4, 47, 46, 0.92)';
          drawRoundedBar(ctx, cx - 18, strikeY - 30, 36, 20, 6);
          ctx.fill();
          ctx.strokeStyle = '#34D399';
          ctx.lineWidth = 1.2;
          drawRoundedBar(ctx, cx - 18, strikeY - 30, 36, 20, 6);
          ctx.stroke();
          ctx.fillStyle = '#A7F3D0';
          ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, cx, strikeY - 20);
          ctx.restore();
        }
      }

      // Sync Leuchttasten target keys to connected Android phone HUD (throttled / on change)
      if (relayRef.current && showLights) {
        const leftIds: number[] = [];
        const rightIds: number[] = [];
        const waitIds: number[] = [];
        for (const [m, hnd] of waitingGuideHands.entries()) {
          waitIds.push(m);
          if (hnd === 'left') leftIds.push(m);
          else rightIds.push(m);
        }
        for (const [m, info] of upcomingGuideHands.entries()) {
          if (waitingGuideHands.has(m)) continue;
          if (info.hand === 'left') leftIds.push(m);
          else rightIds.push(m);
        }
        for (const [m, hnd] of activeKeyHands.entries()) {
          if (waitingGuideHands.has(m) || upcomingGuideHands.has(m)) continue;
          if (hnd === 'left') leftIds.push(m);
          else rightIds.push(m);
        }
        const sig = `${leftIds.sort().join(',')}|${rightIds.sort().join(',')}|${waitIds.sort().join(',')}`;
        if (sig !== lastGuideSyncSigRef.current) {
          lastGuideSyncSigRef.current = sig;
          relayRef.current.sendRemoteCommand({
            action: 'setGuideNotes',
            left: leftIds.slice(0, 8),
            right: rightIds.slice(0, 8),
            waiting: waitIds.slice(0, 8),
          });
        }
      }

      syncActiveSummary(activeKeyHands);
    },
    [emitKeyBurst, onPlayNote, onStopNote, syncActiveSummary]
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
        const song = activeSongRef.current;
        const pMode = playbackModeRef.current;
        const autoStopActive = autoStopRef.current;
        const isWaiting = autoStopActive && waitingNoteIdsRef.current.length > 0;

        if (!isWaiting) {
          const scaledDt = dt * tempoScaleRef.current;
          const prevHead = playheadMsRef.current;
          let nextHead = prevHead + scaledDt;

          // When Auto-Stopp is enabled, snap cleanly onto the next unplayed target note so it pauses right at the strike line
          if (autoStopActive) {
            const handFilter = pMode === 'playback' ? 'both' : practiceHandRef.current;
            for (const n of song.notes) {
              if (completedLearnNoteIdsRef.current.has(n.id)) continue;
              const isPracticed = handFilter === 'both' || n.hand === handFilter;
              if (!isPracticed) continue;
              if (n.startMs >= prevHead - 40 && n.startMs <= nextHead + 24) {
                nextHead = Math.min(nextHead, n.startMs);
                break;
              }
            }
          }

          const lA = loopARef.current;
          const lB = loopBRef.current;

          if (lA !== null && lB !== null && lB > lA + 300 && nextHead >= lB) {
            playheadMsRef.current = lA;
            completedLearnNoteIdsRef.current.clear();
            stopSongAudio();
          } else if (nextHead >= song.durationMs) {
            playheadMsRef.current = 0;
            completedLearnNoteIdsRef.current.clear();
            stopSongAudio();
          } else {
            playheadMsRef.current = nextHead;
          }
        }
      }

      renderFrame(nowMs, true, dt);

      // Throttled UI sync (scrubber + waiting note readout ~8 Hz)
      if (nowMs - lastUiSyncRef.current > 120) {
        lastUiSyncRef.current = nowMs;
        setScrubberMs(Math.round(playheadMsRef.current));
        const waitSet = new Set(waitingNoteIdsRef.current.map((n) => n.midi));
        const nextWaitLabel = waitSet.size > 0 ? formatActiveNotes(waitSet) : '';
        setWaitingLabel((prev) => (prev === nextWaitLabel ? prev : nextWaitLabel));
      }

      const shouldContinue =
        (demoPlayingRef.current && modeRef.current === 'falling') ||
        liveRibbonsRef.current.length > 0 ||
        stardustRef.current.length > 0 ||
        streaksRef.current.length > 0 ||
        mistsRef.current.length > 0 ||
        stageParticlesRef.current.length > 0;

      if (shouldContinue) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = 0;
        lastFrameTimeRef.current = 0;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [renderFrame, stopSongAudio]);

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

  // Handle incoming MIDI events (from 5-digit WSS Relay, BroadcastChannel, keyboard, or mouse)
  const handleExternalPartnerMessage = useCallback(
    (msg: PartnerMessage) => {
      const now = performance.now();
      if (msg.type === 'noteOn') {
        const hand: 'left' | 'right' = msg.midi < 60 ? 'left' : 'right';

        // 1. Capture into active Recording buffer
        if (isRecordingRef.current) {
          const relMs = Math.max(0, Math.round(now - recStartPerfRef.current));
          recHeldRef.current.set(msg.midi, { startMs: relMs, velocity: msg.velocity });
        }

        // 2. Match against waiting Leuchttasten notes whenever Auto-Stopp is active
        if (modeRef.current === 'falling' && autoStopRef.current) {
          let matchedAny = false;
          for (const wn of waitingNoteIdsRef.current) {
            if (wn.midi === msg.midi && !completedLearnNoteIdsRef.current.has(wn.id)) {
              completedLearnNoteIdsRef.current.add(wn.id);
              matchedAny = true;
            }
          }
          if (matchedAny) {
            waitingNoteIdsRef.current = waitingNoteIdsRef.current.filter(
              (wn) => !completedLearnNoteIdsRef.current.has(wn.id)
            );
            setLearnHits((h) => h + 1);
            setLearnStreak((s) => s + 1);
            if (!demoPlayingRef.current) {
              setDemoPlaying(true);
              demoPlayingRef.current = true;
            }
          } else if (waitingNoteIdsRef.current.length > 0) {
            setLearnStreak(0);
          }
        }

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
        if (isRecordingRef.current) {
          const started = recHeldRef.current.get(msg.midi);
          if (started) {
            recHeldRef.current.delete(msg.midi);
            const endMs = Math.max(started.startMs + 60, Math.round(now - recStartPerfRef.current));
            recNotesRef.current.push({
              id: recNotesRef.current.length + 1,
              midi: msg.midi,
              startMs: started.startMs,
              durationMs: endMs - started.startMs,
              velocity: started.velocity,
              hand: msg.midi < 60 ? 'left' : 'right',
            });
            setRecordingNoteCount(recNotesRef.current.length);
          }
        }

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
      if (!demoPlayingRef.current && modeRef.current === 'falling' && visualSettingsRef.current.effect === 'sparks' && stardustRef.current.length === 0) {
        const kbHeight = Math.max(104, Math.min(154, Math.round(h * 0.22)));
        const fx = buildInitialShowcaseFx(w, h - kbHeight, themeRef.current, keyboardSizeRef.current);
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
      stageParticlesRef.current = [];
      if (mode === 'falling' && effect === 'sparks') {
        const fx = buildInitialShowcaseFx(width, height - kbHeight, themeId, keyboardSize);
        stardustRef.current = fx.stardust;
        streaksRef.current = fx.streaks;
        mistsRef.current = fx.mists;
      } else {
        stardustRef.current = [];
        streaksRef.current = [];
        mistsRef.current = [];
        if (mode === 'falling' && effect !== 'none') {
          const random = mulberry32(325);
          const theme = VISUALIZER_THEMES[themeId];
          const { byMidi } = getKeyRects(width, keyboardSize);
          for (const [index, midi] of [47, 54, 64, 71, 79].entries()) {
            const rect = byMidi.get(midi);
            if (!rect) continue;
            const { primary } = getNoteColors(theme, midi, index < 2 ? 'left' : 'right');
            const burst = createStageBurst(effect, rect.x + rect.w / 2, height - kbHeight - 5, primary, 0.75, effectIntensity, random);
            for (let tick = 0; tick < 10 + index * 3; tick++) {
              for (let i = 0; i < burst.length; i++) {
                burst[i] = advanceStageParticle(burst[i], 1) ?? burst[i];
              }
            }
            stageParticlesRef.current.push(...burst);
          }
        }
      }
      renderFrame(performance.now(), false);
    }
  }, [themeId, keyboardSize, effect, effectIntensity, noteStyle, mode, demoPlaying, renderFrame]);

  // Cleanup RAF & WSS relay on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== 0) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      stopSongAudio();
      relayRef.current?.disconnect();
      relayRef.current = null;
    };
  }, [stopSongAudio]);

  const loadSongIntoStage = useCallback(
    (songId: string, song: ParsedMidiSong, startInLearnMode: boolean) => {
      stopSongAudio();
      releaseAllLiveNotes();
      completedLearnNoteIdsRef.current.clear();
      waitingNoteIdsRef.current = [];
      liveRibbonsRef.current = [];
      stardustRef.current = [];
      streaksRef.current = [];
      mistsRef.current = [];
      stageParticlesRef.current = [];
      setActiveSongId(songId);
      setActiveSong(song);
      activeSongRef.current = prepareMidiPlayback(song, keyboardSizeRef.current, visualSettingsRef.current.midiExpression);
      setLoopA(null);
      setLoopB(null);
      setLearnHits(0);
      setLearnStreak(0);
      setWaitingLabel('');
      playheadMsRef.current = 0;
      setScrubberMs(0);
      setMode('falling');
      modeRef.current = 'falling';
      if (startInLearnMode) {
        setPlaybackMode('wait');
        playbackModeRef.current = 'wait';
        setAutoStopEnabled(true);
        autoStopRef.current = true;
        setLightKeysEnabled(true);
        lightKeysRef.current = true;
      } else {
        setPlaybackMode('playback');
        playbackModeRef.current = 'playback';
        setAutoStopEnabled(false);
        autoStopRef.current = false;
      }
      setDemoPlaying(true);
      demoPlayingRef.current = true;
      lastFrameTimeRef.current = 0;
      ensureLoopRunning();
    },
    [ensureLoopRunning, releaseAllLiveNotes, stopSongAudio]
  );

  const handleSelectBuiltinSong = useCallback(
    (spec: BuiltinSongSpec, startInLearnMode: boolean) => {
      loadSongIntoStage(spec.id, spec.build(), startInLearnMode);
    },
    [loadSongIntoStage]
  );

  const handleUploadMidiFiles = useCallback(
    async (files: FileList) => {
      setMidiError(null);
      try {
        let lastLoaded: { id: string; song: ParsedMidiSong } | null = null;
        for (const file of Array.from(files)) {
          const buffer = await file.arrayBuffer();
          const parsed = parseMidiFile(buffer, file.name);
          const id = `midi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          await saveMidiToLibrary({
            id,
            title: parsed.title,
            fileName: file.name,
            source: 'upload',
            durationMs: parsed.durationMs,
            noteCount: parsed.notes.length,
            bpm: parsed.bpm,
            sizeBytes: buffer.byteLength,
            savedAt: Date.now(),
            notes: parsed.notes,
            midiBuffer: buffer,
          });
          lastLoaded = { id, song: parsed };
        }
        const updated = await listStoredMidis();
        setStoredMidis(updated);
        if (lastLoaded) {
          loadSongIntoStage(lastLoaded.id, lastLoaded.song, false);
        }
      } catch (err) {
        setMidiError(
          err instanceof Error ? err.message : 'MIDI-Datei konnte nicht eingelesen werden.'
        );
      }
    },
    [loadSongIntoStage]
  );

  const handleSelectStoredMidi = useCallback(
    async (id: string, startInLearnMode: boolean) => {
      const rec = await loadStoredMidi(id);
      if (!rec) return;
      if (rec.source === 'upload') {
        try {
          loadSongIntoStage(rec.id, parseMidiFile(rec.midiBuffer, rec.title), startInLearnMode);
          return;
        } catch {
          // Older library entries may only have usable cached notes.
        }
      }
      loadSongIntoStage(
        rec.id,
        {
          title: rec.title,
          notes: rec.notes,
          durationMs: rec.durationMs,
          bpm: rec.bpm,
          trackCount: 2,
        },
        startInLearnMode
      );
    },
    [loadSongIntoStage]
  );

  const handleDownloadStoredMidi = useCallback(async (id: string) => {
    const rec = await loadStoredMidi(id);
    if (!rec) return;
    const blob = new Blob([rec.midiBuffer], { type: 'audio/midi' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = rec.fileName.endsWith('.mid') ? rec.fileName : `${rec.fileName}.mid`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const handleDeleteStoredMidi = useCallback(async (id: string) => {
    await deleteStoredMidi(id);
    const updated = await listStoredMidis();
    setStoredMidis(updated);
  }, []);

  // Real-time MIDI Recording (Start / Stop -> auto-save .mid in IndexedDB)
  const handleToggleRecording = useCallback(async () => {
    if (!isRecordingRef.current) {
      recNotesRef.current = [];
      recHeldRef.current.clear();
      recStartPerfRef.current = performance.now();
      isRecordingRef.current = true;
      setIsRecording(true);
      setRecordingElapsedMs(0);
      setRecordingNoteCount(0);
      setRecentRecordingBanner(null);
      return;
    }

    // Stop recording & finalize still-held notes
    isRecordingRef.current = false;
    setIsRecording(false);
    const endRelMs = Math.max(200, Math.round(performance.now() - recStartPerfRef.current));
    for (const [midi, started] of recHeldRef.current.entries()) {
      recNotesRef.current.push({
        id: recNotesRef.current.length + 1,
        midi,
        startMs: started.startMs,
        durationMs: Math.max(80, endRelMs - started.startMs),
        velocity: started.velocity,
        hand: midi < 60 ? 'left' : 'right',
      });
    }
    recHeldRef.current.clear();

    if (recNotesRef.current.length === 0) {
      return;
    }

    // Normalize timestamps to clean 450ms lead-in
    const sorted = [...recNotesRef.current].sort((a, b) => a.startMs - b.startMs || a.midi - b.midi);
    const firstStart = sorted[0].startMs;
    let maxEnd = 0;
    const normalized: ScheduledNoteEvent[] = sorted.map((n, idx) => {
      const startMs = Math.max(0, n.startMs - firstStart + 450);
      if (startMs + n.durationMs > maxEnd) maxEnd = startMs + n.durationMs;
      return { ...n, id: idx + 1, startMs };
    });

    const nowDate = new Date();
    const stamp = nowDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const title = `Aufnahme ${stamp}`;
    const fileName = `PaperPiano-Aufnahme-${nowDate.getHours()}${String(nowDate.getMinutes()).padStart(2, '0')}.mid`;
    const midiBytes = encodeMidiFile(normalized, title, 120);
    const id = `rec-${Date.now()}`;
    const durationMs = Math.max(1500, maxEnd + 800);

    await saveMidiToLibrary({
      id,
      title,
      fileName,
      source: 'recording',
      durationMs,
      noteCount: normalized.length,
      bpm: 120,
      sizeBytes: midiBytes.byteLength,
      savedAt: Date.now(),
      notes: normalized,
      midiBuffer: midiBytes.buffer,
    });

    const updated = await listStoredMidis();
    setStoredMidis(updated);
    setRecentRecordingBanner({
      id,
      title,
      noteCount: normalized.length,
      durationMs,
    });
  }, []);

  const handleSeekSong = useCallback(
    (nextMs: number) => {
      stopSongAudio();
      const clamped = Math.max(0, Math.min(activeSongRef.current.durationMs, nextMs));
      playheadMsRef.current = clamped;
      setScrubberMs(Math.round(clamped));
      completedLearnNoteIdsRef.current.clear();
      waitingNoteIdsRef.current = [];
      for (const n of activeSongRef.current.notes) {
        if (n.startMs < clamped - 80) {
          completedLearnNoteIdsRef.current.add(n.id);
        }
      }
      renderFrame(performance.now(), false);
    },
    [renderFrame, stopSongAudio]
  );

  const handleCycleAbLoop = useCallback(() => {
    const pos = Math.round(playheadMsRef.current);
    if (loopA === null) {
      setLoopA(pos);
      setLoopB(null);
    } else if (loopB === null) {
      if (pos > loopA + 400) {
        setLoopB(pos);
      } else {
        setLoopB(Math.min(activeSongRef.current.durationMs, loopA + 4000));
      }
    } else {
      setLoopA(null);
      setLoopB(null);
    }
  }, [loopA, loopB]);

  const handleToggleDemo = useCallback(() => {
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
        stopSongAudio();
      }
      return next;
    });
  }, [mode, ensureLoopRunning, stopSongAudio]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      if (midiLibraryOpen || remoteCalibOpen) return;
      if (event.target instanceof Element && event.target.closest('input, select, textarea, button, summary, a, [contenteditable], [role="dialog"]')) return;
      event.preventDefault();
      handleToggleDemo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleDemo, midiLibraryOpen, remoteCalibOpen]);

  const handleRestartDemo = () => {
    stopSongAudio();
    releaseAllLiveNotes();
    completedLearnNoteIdsRef.current.clear();
    waitingNoteIdsRef.current = [];
    liveRibbonsRef.current = [];
    stardustRef.current = [];
    streaksRef.current = [];
    mistsRef.current = [];
    stageParticlesRef.current = [];
    setLearnHits(0);
    setLearnStreak(0);
    setWaitingLabel('');
    playheadMsRef.current = loopA ?? 0;
    setScrubberMs(loopA ?? 0);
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
    const { width, height } = sizeRef.current;
    if (!rect.width || !rect.height) return null;
    const x = (clientX - rect.left) * width / rect.width;
    const y = (clientY - rect.top) * height / rect.height;
    const kbHeight = Math.max(104, Math.min(154, Math.round(height * 0.22)));
    const strikeY = height - kbHeight;
    if (y < strikeY) return null;

    return hitTestKeyboard(x / width, (y - strikeY) / kbHeight, keyboardSize)?.midi ?? null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const midi = hitTestKey(e.clientX, e.clientY);
    if (midi === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerKeyRef.current.set(e.pointerId, midi);
    handleExternalPartnerMessage({
      type: 'noteOn',
      midi,
      velocity: e.pointerType !== 'mouse' && e.pressure > 0 ? e.pressure : 0.88,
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
            // Keep falling/learning mode if user is already practicing a song
            if (playbackModeRef.current === 'playback' && !demoPlayingRef.current) {
              setMode('live');
              modeRef.current = 'live';
            }
          }
        },
        onMidiMessage: (msg) => {
          setRelayMessageCount((c) => c + 1);
          // Do NOT leave Falling/Lernhilfe mode while user is practicing with Leuchttasten!
          if (
            modeRef.current !== 'live' &&
            playbackModeRef.current === 'playback' &&
            !demoPlayingRef.current
          ) {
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
  const lightPalette = VISUALIZER_THEMES[themeId].isLight;
  const displayedPalettes = filterVisualizerThemes(lightPalette);

  return (
    <main className="flex flex-1 min-h-0 flex-col overflow-hidden">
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

        {/* Transport, MIDI Library & Recording Group */}
        <div className="inline-flex max-w-full flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleDemo}
            aria-pressed={demoPlaying}
            title="Abspielen oder pausieren (Leertaste)"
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
            {demoPlaying ? 'Pause' : playbackMode === 'wait' ? 'Üben starten' : 'Abspielen'}
          </button>

          <button
            type="button"
            onClick={handleRestartDemo}
            title="Von vorn starten"
            aria-label="Stück neu starten"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.09] hover:text-white transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => {
              setMidiError(null);
              setMidiLibraryOpen(true);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-100 hover:border-sky-400/50 hover:bg-white/[0.08] transition-colors whitespace-nowrap"
          >
            <Music className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
            MIDI &amp; Songs ({storedMidis.length + BUILTIN_MIDI_SONGS.length})
          </button>

          <button
            type="button"
            onClick={() => void handleToggleRecording()}
            aria-pressed={isRecording}
            title={isRecording ? 'Aufnahme beenden & als .mid speichern' : 'Eigenes Spiel als MIDI aufnehmen'}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-all whitespace-nowrap font-mono tabular-nums ${
              isRecording
                ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                : 'border-white/[0.09] bg-white/[0.04] text-slate-200 hover:border-rose-400/45 hover:text-rose-200'
            }`}
          >
            {isRecording ? (
              <>
                <Square className="h-3 w-3 fill-rose-400 text-rose-400" aria-hidden="true" />
                Stopp {formatDurationMs(recordingElapsedMs)} ({recordingNoteCount})
              </>
            ) : (
              <>
                <Circle className="h-3 w-3 fill-rose-500 text-rose-500" aria-hidden="true" />
                Aufnehmen
              </>
            )}
          </button>
        </div>

        <details className="studio-drawer" name="partner-tools">
          <summary className="studio-chip"><Sparkles size={14} aria-hidden="true" /> Visuals &amp; Design</summary>
          <div className="studio-glass studio-drawer-panel visuals-studio">
            <div className="studio-segment" role="group" aria-label="Helligkeit der Bühne">
              {([true, false] as const).map((light) => (
                <button key={String(light)} type="button" aria-pressed={lightPalette === light}
                  onClick={() => { if (light !== lightPalette) setThemeId(filterVisualizerThemes(light)[0].id); }}>
                  {light ? 'Hell' : 'Dunkel'}
                </button>
              ))}
            </div>
            <label>
              Farbpalette
              <select value={themeId} onChange={(e) => setThemeId(e.target.value as VisualizerThemeId)}>
                {displayedPalettes.map((palette) => <option key={palette.id} value={palette.id}>{palette.label}</option>)}
              </select>
            </label>
            <label>
              Effekt
              <select value={effect} onChange={(e) => setEffect(e.target.value as VisualizerEffectId)}>
                {Object.entries(VISUALIZER_EFFECTS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label>
              Notenstil
              <select value={noteStyle} onChange={(e) => setNoteStyle(e.target.value as VisualizerNoteStyle)}>
                {Object.entries(VISUALIZER_NOTE_STYLES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label>
              Effektintensität: {Math.round(effectIntensity * 100)} %
              <input type="range" className="studio-slider" min={EFFECT_INTENSITY_MIN} max={EFFECT_INTENSITY_MAX}
                step={0.05} value={effectIntensity} disabled={effect === 'none'}
                onChange={(e) => setEffectIntensity(e.currentTarget.valueAsNumber)} />
            </label>
          </div>
        </details>

        <details className="studio-drawer" name="partner-tools">
          <summary className="studio-chip">Instrument &amp; Verbindung</summary>
          <div className="studio-glass studio-drawer-panel flex flex-wrap items-center gap-2 p-3">
            {dynamicsControl}
            <button type="button" className="studio-chip" aria-pressed={midiExpression} onClick={onToggleMidiExpression}
              title="Gleichförmige MIDI-Stücke dezent phrasieren">
              MIDI-Ausdruck
            </button>
        <div className="flex items-center gap-1.5 shrink-0">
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
        <div className="flex max-w-full flex-wrap items-center gap-1.5">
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

        </div>
          </div>
        </details>

          <button
            type="button"
            onClick={() => setCinemaMode((v) => !v)}
            aria-pressed={cinemaMode}
            title={cinemaMode ? 'Fußleiste einblenden' : 'Kino-Modus (maximale Bühne)'}
            aria-label={cinemaMode ? 'Kino-Modus verlassen' : 'Kino-Modus einschalten'}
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

      {/* Dedicated Leuchttasten, Lernhilfe & Playback Deck (visible in Falling Notes mode) */}
      {!cinemaMode && mode === 'falling' && (
        <section
          aria-label="Lernhilfe, Leuchttasten und Playback-Steuerung"
          className="studio-glass flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/[0.07] px-3 sm:px-5 py-2 text-xs text-slate-200"
        >
          {/* Active Song Title */}
          <button
            type="button"
            onClick={() => setMidiLibraryOpen(true)}
            className="max-w-[190px] truncate text-left font-semibold text-white hover:text-sky-300 transition-colors shrink-0"
            title={`Aktuelles Stück: ${activeSong.title} (klicken zum Wechseln)`}
          >
            {activeSong.title}
          </button>

          <details className="studio-drawer" name="partner-tools">
            <summary className="studio-chip">Üben &amp; Tempo</summary>
            <div className="studio-glass studio-drawer-panel flex flex-wrap items-center gap-2 p-3">
          {/* Playback Option Selector: Playback | Mitspielen | Warten (Lernhilfe) */}
          <div
            className="inline-flex h-7 items-center rounded-md border border-white/[0.08] bg-white/[0.03] p-0.5 shrink-0"
            role="group"
            aria-label="Lern- und Playback-Modus"
          >
            <button
              type="button"
              onClick={() => {
                setPlaybackMode('playback');
                playbackModeRef.current = 'playback';
                setAutoStopEnabled(false);
                autoStopRef.current = false;
                waitingNoteIdsRef.current = [];
              }}
              aria-pressed={playbackMode === 'playback'}
              className={`h-6 rounded px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
                playbackMode === 'playback'
                  ? 'bg-sky-400/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Playback
            </button>
            <button
              type="button"
              onClick={() => {
                setPlaybackMode('playalong');
                playbackModeRef.current = 'playalong';
                setAutoStopEnabled(false);
                autoStopRef.current = false;
                waitingNoteIdsRef.current = [];
              }}
              aria-pressed={playbackMode === 'playalong'}
              className={`h-6 rounded px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
                playbackMode === 'playalong'
                  ? 'bg-sky-400/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mitspielen
            </button>
            <button
              type="button"
              onClick={() => {
                setPlaybackMode('wait');
                playbackModeRef.current = 'wait';
                setAutoStopEnabled(true);
                autoStopRef.current = true;
                setLightKeysEnabled(true);
                lightKeysRef.current = true;
              }}
              aria-pressed={playbackMode === 'wait'}
              className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                playbackMode === 'wait'
                  ? 'bg-emerald-400/20 text-emerald-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <GraduationCap className="h-3 w-3" aria-hidden="true" />
              Lernhilfe
            </button>
          </div>

          {/* Optional Auto-Stopp Toggle (works in Playback, Mitspielen & Lernhilfe) */}
          <button
            type="button"
            onClick={() => {
              setAutoStopEnabled((prev) => {
                const next = !prev;
                autoStopRef.current = next;
                if (!next) {
                  waitingNoteIdsRef.current = [];
                  setWaitingLabel('');
                } else {
                  setLightKeysEnabled(true);
                  lightKeysRef.current = true;
                }
                renderFrame(performance.now(), false);
                return next;
              });
            }}
            aria-pressed={autoStopEnabled}
            title="Stoppt automatisch vor jeder Zielnote, bis die richtige Taste gespielt wurde"
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              autoStopEnabled
                ? 'border-emerald-400/55 bg-emerald-400/20 text-emerald-200'
                : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
            }`}
          >
            Auto-Stopp {autoStopEnabled ? 'An' : 'Aus'}
          </button>

          {/* Leuchttasten Toggle */}
          <button
            type="button"
            onClick={() => {
              setLightKeysEnabled((v) => {
                const next = !v;
                lightKeysRef.current = next;
                renderFrame(performance.now(), false);
                return next;
              });
            }}
            aria-pressed={lightKeysEnabled}
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              lightKeysEnabled
                ? 'border-emerald-400/45 bg-emerald-400/15 text-emerald-200'
                : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Lightbulb className="h-3 w-3" aria-hidden="true" />
            Leuchttasten
          </button>

          {/* Guide-Audio Toggle when in Playalong mode */}
          {playbackMode === 'playalong' && (
            <button
              type="button"
              onClick={() => setGuideAudioEnabled((v) => !v)}
              aria-pressed={guideAudioEnabled}
              title="Original-Klavierbegleitung beim Mitspielen hören oder stummschalten"
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                guideAudioEnabled
                  ? 'border-sky-400/45 bg-sky-400/15 text-sky-200'
                  : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
              }`}
            >
              {guideAudioEnabled ? 'Vorspiel-Ton An' : 'Nur eigenes Spiel'}
            </button>
          )}

          {/* Hand Filter (when practicing) */}
          {playbackMode !== 'playback' && (
            <div
              className="inline-flex h-7 items-center rounded-md border border-white/[0.08] bg-white/[0.03] p-0.5 shrink-0"
              role="group"
              aria-label="Übungs-Hand wählen"
            >
              {(['both', 'right', 'left'] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setPracticeHand(h)}
                  aria-pressed={practiceHand === h}
                  className={`h-6 rounded px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    practiceHand === h
                      ? 'bg-white/[0.12] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {h === 'both' ? 'Beide' : h === 'right' ? 'Rechts' : 'Links'}
                </button>
              ))}
            </div>
          )}

          {/* Tempo Slider (25% - 150%) */}
          <div className="flex items-center gap-1.5 shrink-0">
            <label htmlFor="song-tempo-slider" className="text-[11px] text-slate-400 whitespace-nowrap">
              Tempo
            </label>
            <input
              id="song-tempo-slider"
              type="range"
              min={0.25}
              max={1.5}
              step={0.05}
              value={tempoScale}
              onChange={(e) => setTempoScale(parseFloat(e.target.value))}
              className="studio-slider w-16"
            />
            <span className="w-9 font-mono text-[11px] tabular-nums text-slate-200">
              {Math.round(tempoScale * 100)}%
            </span>
          </div>

          {/* Rewind -5s + A-B Loop */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => handleSeekSong(playheadMsRef.current - 5000)}
              title="5 Sekunden zurück"
              aria-label="5 Sekunden zurückspulen"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 text-[11px] text-slate-300 hover:bg-white/[0.08]"
            >
              <Rewind className="h-3 w-3" aria-hidden="true" />
              -5s
            </button>
            <button
              type="button"
              onClick={handleCycleAbLoop}
              title="A-B Schleife setzen (1. Klick = A, 2. Klick = B, 3. Klick = Aus)"
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
                loopA !== null && loopB !== null
                  ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                  : loopA !== null
                  ? 'border-sky-400/45 bg-sky-400/15 text-sky-200'
                  : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200'
              }`}
            >
              <Repeat className="h-3 w-3" aria-hidden="true" />
              {loopA !== null && loopB !== null
                ? `Loop ${formatDurationMs(loopA)}–${formatDurationMs(loopB)}`
                : loopA !== null
                ? `A: ${formatDurationMs(loopA)} → B?`
                : 'A–B Loop'}
            </button>
          </div>

            </div>
          </details>

          {/* Interactive Timeline Scrubber */}
          <div className="flex flex-1 min-w-[160px] items-center gap-2">
            <span className="font-mono text-[11px] tabular-nums text-slate-400 whitespace-nowrap">
              {formatDurationMs(scrubberMs)}
            </span>
            <input
              type="range"
              aria-label="Song-Position"
              min={0}
              max={Math.max(1000, activeSong.durationMs)}
              step={50}
              value={Math.min(activeSong.durationMs, scrubberMs)}
              onChange={(e) => handleSeekSong(Number(e.target.value))}
              className="studio-slider flex-1"
            />
            <span className="font-mono text-[11px] tabular-nums text-slate-400 whitespace-nowrap">
              {formatDurationMs(activeSong.durationMs)}
            </span>
          </div>

          {/* Learning / Auto-Stopp status readout (unboxed metadata) */}
          {autoStopEnabled && (
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums whitespace-nowrap shrink-0">
              {waitingLabel ? (
                <span className="font-semibold text-emerald-300">
                  Drücke: {waitingLabel}
                </span>
              ) : (
                <span className="text-slate-400">Bereit</span>
              )}
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="text-slate-300">
                {learnHits} Treffer · Serie {learnStreak}
              </span>
            </div>
          )}
        </section>
      )}

      {/* Post-Recording Quick Action Banner */}
      {recentRecordingBanner && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-400/25 bg-emerald-950/35 px-4 py-2 text-xs text-emerald-100"
        >
          <span>
            <strong>{recentRecordingBanner.title}</strong> dauerhaft gespeichert ({recentRecordingBanner.noteCount} Töne · {formatDurationMs(recentRecordingBanner.durationMs)}).
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void handleSelectStoredMidi(recentRecordingBanner.id, false);
                setRecentRecordingBanner(null);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-400/15 px-2.5 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-400/25"
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              Abspielen
            </button>
            <button
              type="button"
              onClick={() => {
                void handleSelectStoredMidi(recentRecordingBanner.id, true);
                setRecentRecordingBanner(null);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-sky-400/40 bg-sky-400/15 px-2.5 text-[11px] font-semibold text-sky-100 hover:bg-sky-400/25"
            >
              <GraduationCap className="h-3 w-3" aria-hidden="true" />
              Mit Leuchttasten üben
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadStoredMidi(recentRecordingBanner.id)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.15] bg-white/[0.06] px-2.5 text-[11px] font-medium text-white hover:bg-white/[0.12]"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              .mid laden
            </button>
            <button
              type="button"
              onClick={() => setRecentRecordingBanner(null)}
              aria-label="Hinweis schließen"
              className="p-1 text-slate-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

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
          aria-label={`Partner-Computer Konzertbühne mit ${keyboardSize} Tasten`}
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
              Leertaste: Abspielen/Pause · S: Sustain · F: Vollbild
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

      {/* MIDI Songs, Recordings & Free MIDI Library Links Modal */}
      <MidiLibraryModal
        isOpen={midiLibraryOpen}
        onClose={() => setMidiLibraryOpen(false)}
        storedMidis={storedMidis}
        activeSongId={activeSongId}
        errorMessage={midiError}
        onUploadMidiFiles={(files) => void handleUploadMidiFiles(files)}
        onSelectBuiltinSong={handleSelectBuiltinSong}
        onSelectStoredMidi={(id, learn) => void handleSelectStoredMidi(id, learn)}
        onDownloadStoredMidi={(id) => void handleDownloadStoredMidi(id)}
        onDeleteStoredMidi={(id) => void handleDeleteStoredMidi(id)}
      />
    </main>
  );
};
