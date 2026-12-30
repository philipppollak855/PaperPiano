import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  FolderOpen,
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
  type VisualSpark,
  type VisualizerThemeId,
} from '../logic/partnerVisualizer';
import {
  PartnerWssRelayClient,
  isValidPairingCode,
  sanitizePairingCode,
  type RelayConnectionState,
} from '../logic/partnerRelay';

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

const LOOKAHEAD_MS = 2600;
const RIBBON_SPEED_PX_PER_MS = 0.24;
const INITIAL_SHOWCASE_MS = 860;

interface KeyRect {
  midi: number;
  x: number;
  w: number;
  isBlack: boolean;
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

function createInitialShowcaseSparks(
  canvasWidth: number,
  strikeY: number,
  themeId: VisualizerThemeId
): VisualSpark[] {
  const theme = VISUALIZER_THEMES[themeId];
  const { byMidi } = getKeyRects(canvasWidth);
  const activeShowcaseMidis = [48, 52, 64];
  const sparks: VisualSpark[] = [];
  activeShowcaseMidis.forEach((midi, idx) => {
    const rect = byMidi.get(midi);
    if (!rect) return;
    const cx = rect.x + rect.w / 2;
    const color = midi < 60 ? theme.leftPrimary : theme.rightPrimary;
    for (let i = 0; i < 6; i++) {
      const angle = ((idx * 7 + i * 29) % 100) / 100;
      sparks.push({
        x: cx + (angle - 0.5) * 44,
        y: strikeY - 8 - i * 16 - (idx % 2) * 8,
        vx: (angle - 0.5) * 0.6,
        vy: -0.9 - (i % 3) * 0.35,
        alpha: 0.72 - i * 0.09,
        radius: 1.6 + (i % 3) * 0.85,
        color,
      });
    }
  });
  return sparks;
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
  const [activeDisplayNotes, setActiveDisplayNotes] = useState<Set<number>>(
    () => new Set([48, 52, 64])
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 1280, height: 640 });

  // Playback & live visual state kept in refs for silky 60 FPS without React re-renders
  const modeRef = useRef<VisualizerMode>(mode);
  modeRef.current = mode;
  const themeRef = useRef<VisualizerThemeId>(themeId);
  themeRef.current = themeId;
  const demoPlayingRef = useRef<boolean>(demoPlaying);
  demoPlayingRef.current = demoPlaying;
  const pcAudioRef = useRef<boolean>(pcAudioEnabled);
  pcAudioRef.current = pcAudioEnabled;

  const playheadMsRef = useRef<number>(INITIAL_SHOWCASE_MS);
  const lastFrameTimeRef = useRef<number>(0);
  const activeDemoNoteIdsRef = useRef<Set<number>>(new Set());
  const liveHeldNotesRef = useRef<Map<number, LiveRibbonNote>>(new Map());
  const liveRibbonsRef = useRef<LiveRibbonNote[]>([]);
  const nextRibbonIdRef = useRef<number>(1);
  const sparksRef = useRef<VisualSpark[]>([]);
  const pointerKeyRef = useRef<Map<number, number>>(new Map());
  const rafIdRef = useRef<number>(0);
  const relayRef = useRef<PartnerWssRelayClient | null>(null);
  const lastActiveSummaryRef = useRef<string>('');

  const spawnSparks = useCallback((midi: number, velocity: number, hand: 'left' | 'right') => {
    const { width, height } = sizeRef.current;
    const kbHeight = Math.max(108, Math.min(162, Math.round(height * 0.25)));
    const strikeY = height - kbHeight;
    const { byMidi } = getKeyRects(width);
    const rect = byMidi.get(midi);
    if (!rect) return;

    const theme = VISUALIZER_THEMES[themeRef.current];
    const color = hand === 'left' ? theme.leftPrimary : theme.rightPrimary;
    const cx = rect.x + rect.w / 2;
    const count = Math.round(4 + velocity * 5);

    for (let i = 0; i < count; i++) {
      if (sparksRef.current.length >= 76) {
        sparksRef.current.shift();
      }
      sparksRef.current.push({
        x: cx + (Math.random() - 0.5) * Math.max(10, rect.w * 0.8),
        y: strikeY - 2,
        vx: (Math.random() - 0.5) * 1.4,
        vy: -(1.1 + Math.random() * 2.2),
        alpha: 0.72 + Math.random() * 0.28,
        radius: 1.4 + Math.random() * 2.1,
        color,
      });
    }
  }, []);

  const syncActiveSummary = useCallback((activeMap: Map<number, 'left' | 'right'>) => {
    const sorted = Array.from(activeMap.keys()).sort((a, b) => a - b);
    const sig = sorted.join(',');
    if (sig !== lastActiveSummaryRef.current) {
      lastActiveSummaryRef.current = sig;
      setActiveDisplayNotes(new Set(sorted));
    }
  }, []);

  const renderFrame = useCallback(
    (nowMs: number, stepPhysics: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { width: w, height: h } = sizeRef.current;
      if (w < 40 || h < 40) return;

      const theme = VISUALIZER_THEMES[themeRef.current];
      const kbHeight = Math.max(108, Math.min(162, Math.round(h * 0.25)));
      const strikeY = h - kbHeight;
      const { whiteRects, blackRects, byMidi } = getKeyRects(w);

      // 1. Deep concert-hall backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, 0, strikeY);
      bgGrad.addColorStop(0, theme.bgTop);
      bgGrad.addColorStop(0.7, theme.bgBottom);
      bgGrad.addColorStop(1, '#070A12');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Subtle atmospheric concert spotlight glow near the strike zone
      const stageGlow = ctx.createRadialGradient(
        w * 0.5,
        strikeY,
        20,
        w * 0.5,
        strikeY - strikeY * 0.15,
        w * 0.55
      );
      stageGlow.addColorStop(0, 'rgba(56, 189, 248, 0.08)');
      stageGlow.addColorStop(0.55, 'rgba(15, 23, 42, 0.02)');
      stageGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = stageGlow;
      ctx.fillRect(0, 0, w, strikeY);

      // 2. Subtle octave vertical hairlines & labels (C2..C7)
      ctx.save();
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      for (const wk of whiteRects) {
        if (wk.midi % 12 === 0) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.11)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(wk.x) + 0.5, 0);
          ctx.lineTo(Math.round(wk.x) + 0.5, strikeY);
          ctx.stroke();

          ctx.fillStyle = 'rgba(148, 163, 184, 0.42)';
          ctx.fillText(midiToNoteName(wk.midi), wk.x + 5, 16);
        } else if (wk.midi % 12 === 5) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.045)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(wk.x) + 0.5, 0);
          ctx.lineTo(Math.round(wk.x) + 0.5, strikeY);
          ctx.stroke();
        }
      }

      // 3. Soft horizontal measure/beat guide lines in falling mode
      if (modeRef.current === 'falling') {
        const beatMs = 780;
        const pxPerMs = strikeY / LOOKAHEAD_MS;
        const firstBeat = Math.floor(playheadMsRef.current / beatMs) * beatMs;
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.065)';
        ctx.lineWidth = 1;
        for (let t = firstBeat; t <= playheadMsRef.current + LOOKAHEAD_MS; t += beatMs) {
          const y = strikeY - (t - playheadMsRef.current) * pxPerMs;
          if (y > 4 && y < strikeY - 4) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();

      const activeKeyHands = new Map<number, 'left' | 'right'>();

      // 4A. Render Falling Notes (Concert Demo Mode)
      if (modeRef.current === 'falling') {
        const playhead = playheadMsRef.current;
        const loopDur = demoScore.loopDurationMs;
        const currentlyStrikingIds = new Set<number>();

        // Render current loop + wrapped next loop for seamless waterfall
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
            const glow = note.hand === 'left' ? theme.leftGlow : theme.rightGlow;
            const inset = rect.isBlack ? 1 : 2;
            const bx = rect.x + inset;
            const bw = Math.max(5, rect.w - inset * 2);
            const bh = Math.max(6, proj.yBottom - proj.yTop);

            if (proj.isStriking) {
              activeKeyHands.set(note.midi, note.hand);
              if (offset === 0) {
                currentlyStrikingIds.add(note.id);
              }
            }

            ctx.save();
            // Outer aura when approaching/striking
            if (proj.isStriking || strikeY - proj.yBottom < 36) {
              ctx.shadowColor = glow;
              ctx.shadowBlur = proj.isStriking ? 18 : 9;
            }

            const barGrad = ctx.createLinearGradient(bx, proj.yTop, bx + bw, proj.yBottom);
            barGrad.addColorStop(0, primary);
            barGrad.addColorStop(1, proj.isStriking ? '#FFFFFF' : primary);

            ctx.globalAlpha = proj.isStriking ? 0.98 : 0.84;
            ctx.fillStyle = barGrad;
            drawRoundedBar(ctx, bx, proj.yTop, bw, bh, Math.min(7, bw * 0.35));
            ctx.fill();

            // Specular crystal glass sheen along left edge
            ctx.shadowBlur = 0;
            ctx.globalAlpha = proj.isStriking ? 0.45 : 0.24;
            ctx.fillStyle = '#FFFFFF';
            drawRoundedBar(ctx, bx + 1.5, proj.yTop + 2, Math.max(2, bw * 0.24), Math.max(2, bh - 4), 2);
            ctx.fill();

            // Subtle crisp border
            ctx.globalAlpha = 0.72;
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
            ctx.lineWidth = 1;
            drawRoundedBar(ctx, bx + 0.5, proj.yTop + 0.5, bw - 1, bh - 1, Math.min(7, bw * 0.35));
            ctx.stroke();

            // Note name badge inside wide striking bar
            if (bw >= 17 && bh >= 20) {
              ctx.globalAlpha = 0.92;
              ctx.fillStyle = '#070A12';
              ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
              ctx.textAlign = 'center';
              ctx.fillText(midiToNoteName(note.midi), bx + bw / 2, proj.yBottom - 6);
            }
            ctx.restore();
          }
        }

        // Trigger synchronized PC audio + sparks when demo is actively running
        if (stepPhysics && demoPlayingRef.current) {
          for (const id of currentlyStrikingIds) {
            if (!activeDemoNoteIdsRef.current.has(id)) {
              const ev = demoScore.notes.find((n) => n.id === id);
              if (ev) {
                activeDemoNoteIdsRef.current.add(id);
                if (pcAudioRef.current) {
                  onPlayNote(ev.midi, ev.velocity);
                }
                spawnSparks(ev.midi, ev.velocity, ev.hand);
              }
            }
          }
          for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
            if (!currentlyStrikingIds.has(prevId)) {
              const ev = demoScore.notes.find((n) => n.id === prevId);
              activeDemoNoteIdsRef.current.delete(prevId);
              if (ev) {
                onStopNote(ev.midi);
              }
            }
          }
        }
      }

      // 4B. Render Live Rising Ribbons (from Live-HUD BroadcastChannel, Android LAN WebSocket, or direct play)
      const ribbons = liveRibbonsRef.current;
      const keepRibbons: LiveRibbonNote[] = [];
      for (const r of ribbons) {
        const rect = byMidi.get(r.midi);
        if (!rect) continue;

        const ageStart = Math.max(0, nowMs - r.startMs);
        const ageEnd = r.endMs === null ? 0 : Math.max(0, nowMs - r.endMs);
        const yTop = strikeY - ageStart * RIBBON_SPEED_PX_PER_MS;
        const yBottom = strikeY - ageEnd * RIBBON_SPEED_PX_PER_MS;

        if (yBottom < -20) continue; // floated off top
        keepRibbons.push(r);

        if (r.endMs === null) {
          activeKeyHands.set(r.midi, r.hand);
        }

        const clampedTop = Math.max(-4, yTop);
        const clampedBottom = Math.min(strikeY, yBottom);
        const bh = Math.max(6, clampedBottom - clampedTop);
        const primary = r.hand === 'left' ? theme.leftPrimary : theme.rightPrimary;
        const glow = r.hand === 'left' ? theme.leftGlow : theme.rightGlow;
        const inset = rect.isBlack ? 1 : 2;
        const bx = rect.x + inset;
        const bw = Math.max(5, rect.w - inset * 2);

        ctx.save();
        ctx.shadowColor = glow;
        ctx.shadowBlur = r.endMs === null ? 18 : 10;
        const grad = ctx.createLinearGradient(bx, clampedBottom, bx, clampedTop);
        grad.addColorStop(0, r.endMs === null ? '#FFFFFF' : primary);
        grad.addColorStop(0.25, primary);
        grad.addColorStop(1, primary);
        ctx.globalAlpha = Math.max(0.25, Math.min(0.95, clampedBottom / strikeY + 0.2));
        ctx.fillStyle = grad;
        drawRoundedBar(ctx, bx, clampedTop, bw, bh, Math.min(7, bw * 0.35));
        ctx.fill();

        ctx.shadowBlur = 0;
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = '#FFFFFF';
        drawRoundedBar(ctx, bx + 1.5, clampedTop + 2, Math.max(2, bw * 0.24), Math.max(2, bh - 4), 2);
        ctx.fill();
        ctx.restore();
      }
      liveRibbonsRef.current = keepRibbons;

      // 5. Radial Keybed Bloom above each active key at the strike line
      for (const [midi, hand] of activeKeyHands.entries()) {
        const rect = byMidi.get(midi);
        if (!rect) continue;
        const cx = rect.x + rect.w / 2;
        const glow = hand === 'left' ? theme.leftGlow : theme.rightGlow;
        const bloom = ctx.createRadialGradient(cx, strikeY, 2, cx, strikeY, 64);
        bloom.addColorStop(0, glow);
        bloom.addColorStop(0.45, glow.replace('0.5', '0.18'));
        bloom.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = bloom;
        ctx.fillRect(cx - 64, strikeY - 64, 128, 68);
      }

      // 6. Luminous Rising Sparks
      const nextSparks: VisualSpark[] = [];
      for (const sp of sparksRef.current) {
        if (stepPhysics) {
          sp.x += sp.vx;
          sp.y += sp.vy;
          sp.vy *= 0.985;
          sp.alpha -= 0.016;
        }
        if (sp.alpha > 0.03 && sp.y > 0) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, sp.alpha);
          ctx.fillStyle = sp.color;
          ctx.shadowColor = sp.color;
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, sp.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          nextSparks.push(sp);
        }
      }
      sparksRef.current = nextSparks;

      // 7. Razor-Sharp Luminous Strike Line & Crimson Felt Rail
      ctx.save();
      ctx.fillStyle = '#190A0D';
      ctx.fillRect(0, strikeY - 3, w, 5);

      ctx.strokeStyle = theme.strikeLine;
      ctx.lineWidth = 1.6;
      ctx.shadowColor = theme.strikeLine;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(0, strikeY - 1);
      ctx.lineTo(w, strikeY - 1);
      ctx.stroke();
      ctx.restore();

      // 8. Sculpted 61-Key Concert Keyboard
      // White keys
      for (const wk of whiteRects) {
        const activeHand = activeKeyHands.get(wk.midi);
        const isC = wk.midi % 12 === 0;
        const x = wk.x;
        const kw = wk.w;

        const keyGrad = ctx.createLinearGradient(x, strikeY + 2, x, h);
        if (activeHand) {
          const color = activeHand === 'left' ? theme.leftPrimary : theme.rightPrimary;
          keyGrad.addColorStop(0, color);
          keyGrad.addColorStop(0.55, color);
          keyGrad.addColorStop(1, '#F8FAFC');
        } else {
          keyGrad.addColorStop(0, '#D8DFEA');
          keyGrad.addColorStop(0.08, '#F8FAFC');
          keyGrad.addColorStop(0.88, '#F1F5F9');
          keyGrad.addColorStop(1, '#CBD5E1');
        }

        ctx.fillStyle = keyGrad;
        ctx.fillRect(x + 0.5, strikeY + 2, Math.max(2, kw - 1), kbHeight - 3);

        // Key separator line
        ctx.strokeStyle = '#1E293B';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(x + 0.5, strikeY + 2, Math.max(2, kw - 1), kbHeight - 3);

        // Bottom pressed shadow lip
        ctx.fillStyle = activeHand ? 'rgba(0,0,0,0.12)' : 'rgba(15, 23, 42, 0.22)';
        ctx.fillRect(x + 1, h - 5, Math.max(1, kw - 2), 4);

        // Octave label on C keys
        if (isC && kw >= 14) {
          ctx.fillStyle = activeHand ? '#05070C' : '#475569';
          ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(midiToNoteName(wk.midi), x + kw / 2, h - 10);
        }
      }

      // Black keys
      const blackHeight = Math.round(kbHeight * 0.62);
      for (const bk of blackRects) {
        const activeHand = activeKeyHands.get(bk.midi);
        const x = bk.x;
        const kw = bk.w;

        ctx.save();
        // Drop shadow under ebony key
        ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
        ctx.fillRect(x + 1.5, strikeY + 3, kw, blackHeight + 3);

        const bkGrad = ctx.createLinearGradient(x, strikeY + 2, x, strikeY + 2 + blackHeight);
        if (activeHand) {
          const color = activeHand === 'left' ? theme.leftPrimary : theme.rightPrimary;
          bkGrad.addColorStop(0, '#0F172A');
          bkGrad.addColorStop(0.28, color);
          bkGrad.addColorStop(1, '#FFFFFF');
          ctx.shadowColor = activeHand === 'left' ? theme.leftGlow : theme.rightGlow;
          ctx.shadowBlur = 12;
        } else {
          bkGrad.addColorStop(0, '#1E2430');
          bkGrad.addColorStop(0.14, '#0B0F17');
          bkGrad.addColorStop(0.84, '#18202F');
          bkGrad.addColorStop(1, '#334155');
        }

        ctx.fillStyle = bkGrad;
        drawRoundedBar(ctx, x, strikeY + 2, kw, blackHeight, 3);
        ctx.fill();

        // Top chamfer highlight
        ctx.shadowBlur = 0;
        ctx.fillStyle = activeHand ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.12)';
        ctx.fillRect(x + 2, strikeY + 4, Math.max(2, kw - 4), blackHeight - 10);
        ctx.restore();
      }

      syncActiveSummary(activeKeyHands);
    },
    [demoScore, onPlayNote, onStopNote, spawnSparks, syncActiveSummary]
  );

  // Start / schedule idle-pausing RAF loop
  const ensureLoopRunning = useCallback(() => {
    if (rafIdRef.current !== 0) return;

    const tick = (nowMs: number) => {
      if (lastFrameTimeRef.current === 0) {
        lastFrameTimeRef.current = nowMs;
      }
      const dt = Math.min(48, Math.max(0, nowMs - lastFrameTimeRef.current));
      lastFrameTimeRef.current = nowMs;

      if (demoPlayingRef.current && modeRef.current === 'falling') {
        const nextHead = playheadMsRef.current + dt;
        if (nextHead >= demoScore.loopDurationMs) {
          playheadMsRef.current = nextHead % demoScore.loopDurationMs;
          // Release any held notes across loop seam
          for (const prevId of Array.from(activeDemoNoteIdsRef.current)) {
            const ev = demoScore.notes.find((n) => n.id === prevId);
            if (ev) onStopNote(ev.midi);
          }
          activeDemoNoteIdsRef.current.clear();
        } else {
          playheadMsRef.current = nextHead;
        }
      }

      renderFrame(nowMs, true);

      const shouldContinue =
        (demoPlayingRef.current && modeRef.current === 'falling') ||
        liveRibbonsRef.current.length > 0 ||
        sparksRef.current.length > 0;

      if (shouldContinue) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = 0;
        lastFrameTimeRef.current = 0;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [demoScore, onStopNote, renderFrame]);

  // Handle incoming MIDI events (from Live-HUD BroadcastChannel or Android WebSocket LAN)
  const handleExternalPartnerMessage = useCallback(
    (msg: PartnerMessage) => {
      const now = performance.now();
      if (msg.type === 'noteOn') {
        const hand: 'left' | 'right' = msg.midi < 60 ? 'left' : 'right';
        // Close existing ribbon on same MIDI if any
        const existing = liveHeldNotesRef.current.get(msg.midi);
        if (existing) {
          existing.endMs = now;
        }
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
        spawnSparks(msg.midi, msg.velocity, hand);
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
      } else if (msg.type === 'sustain') {
        onSetRemoteSustain(msg.enabled);
      }
    },
    [ensureLoopRunning, onPlayNote, onSetRemoteSustain, onStopNote, spawnSparks]
  );

  // Register handler for BroadcastChannel messages from App.tsx
  useEffect(() => {
    incomingChannelRef.current = handleExternalPartnerMessage;
    return () => {
      incomingChannelRef.current = null;
    };
  }, [handleExternalPartnerMessage, incomingChannelRef]);

  // ResizeObserver for crisp high-DPI rendering (capped at 1.5 DPR for smooth headless & laptop perf)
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
      if (!demoPlayingRef.current && sparksRef.current.length === 0 && modeRef.current === 'falling') {
        const kbHeight = Math.max(108, Math.min(162, Math.round(h * 0.25)));
        sparksRef.current = createInitialShowcaseSparks(w, h - kbHeight, themeRef.current);
      }
      renderFrame(performance.now(), false);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);
    return () => ro.disconnect();
  }, [renderFrame]);

  // Re-draw static showcase when theme or mode switches while idle
  useEffect(() => {
    const { width, height } = sizeRef.current;
    const kbHeight = Math.max(108, Math.min(162, Math.round(height * 0.25)));
    if (!demoPlaying) {
      sparksRef.current =
        mode === 'falling'
          ? createInitialShowcaseSparks(width, height - kbHeight, themeId)
          : [];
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
    const kbHeight = Math.max(108, Math.min(162, Math.round(height * 0.25)));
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
      velocity: 0.84,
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
        velocity: 0.8,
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
      const client = new PartnerWssRelayClient('partner_pc', {
        onStateChange: (nextState, peerLabel) => {
          setRelayStatus(nextState);
          if (peerLabel) setPairedPeerLabel(peerLabel);
          if (nextState === 'connected') {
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
      });
      relayRef.current = client;
      client.connect(clean);
    },
    [handleExternalPartnerMessage]
  );

  // Auto-pair if opened via ?mode=partner&code=12345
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
      setRelayStatus('idle');
      setPairedPeerLabel('');
      return;
    }
    connectWithCode(pairingCodeInput);
  };

  const activeNotesLabel = useMemo(
    () => formatActiveNotes(activeDisplayNotes),
    [activeDisplayNotes]
  );

  return (
    <main className="flex flex-1 min-h-0 flex-col overflow-hidden bg-[#05070C]">
      {/* Compact Single-Row Partner-PC Ribbon */}
      <section
        aria-label="Partner-Computer Steuerung"
        className="flex flex-wrap xl:flex-nowrap items-center gap-1.5 border-b border-slate-800/90 bg-[#0C101A] px-3 sm:px-4 py-1.5"
      >
        {/* Mode switcher */}
        <div
          className="inline-flex h-8 items-center rounded border border-slate-700 bg-[#070A10] p-0.5 shrink-0"
          role="group"
          aria-label="Visualisierungs-Modus"
        >
          <button
            type="button"
            onClick={() => setMode('falling')}
            className={`h-7 rounded-sm px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'falling'
                ? 'bg-cyan-500/20 text-cyan-200'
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
            className={`h-7 rounded-sm px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'live'
                ? 'bg-cyan-500/20 text-cyan-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Live-Stream
          </button>
        </div>

        {/* Concert Demo Play / Restart */}
        <button
          type="button"
          onClick={handleToggleDemo}
          aria-pressed={demoPlaying}
          className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            demoPlaying
              ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
              : 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
          }`}
        >
          {demoPlaying ? (
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {demoPlaying ? 'Pause' : 'Konzert-Demo'}
        </button>

        <button
          type="button"
          onClick={handleRestartDemo}
          title="Präludium in C von vorn starten"
          aria-label="Konzert-Demo neu starten"
          className="inline-flex h-8 w-8 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-slate-100 transition-colors shrink-0"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="h-5 w-px bg-slate-800 hidden xl:block shrink-0" aria-hidden="true" />

        {/* Concert Palette Theme */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Sparkles className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden="true" />
          <label htmlFor="partner-theme-select" className="sr-only">
            Farbschema wählen
          </label>
          <select
            id="partner-theme-select"
            value={themeId}
            onChange={(e) => setThemeId(e.target.value as VisualizerThemeId)}
            className="h-8 rounded border border-slate-700 bg-[#070A10] px-2 text-xs font-medium text-slate-100 focus:border-cyan-500 focus:outline-none"
          >
            {(Object.values(VISUALIZER_THEMES) as typeof VISUALIZER_THEMES[VisualizerThemeId][]).map(
              (t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              )
            )}
          </select>
        </div>

        {/* Instrument + SF2 Library */}
        <div className="flex items-center gap-1.5 shrink-0">
          <label htmlFor="partner-instrument-select" className="sr-only">
            PC-Instrument wählen
          </label>
          <select
            id="partner-instrument-select"
            value={selectedPresetId}
            onChange={(e) => onSelectPreset(e.target.value)}
            className="h-8 w-[166px] rounded border border-slate-700 bg-[#070A10] px-2 text-xs font-medium text-slate-100 focus:border-cyan-500 focus:outline-none truncate"
          >
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onOpenSf2Library}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-200 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderOpen className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            .sf2 ({storedBanksCount})
          </button>
        </div>

        {/* PC Audio output toggle */}
        <button
          type="button"
          onClick={onTogglePcAudio}
          aria-pressed={pcAudioEnabled}
          className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            pcAudioEnabled
              ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-500'
          }`}
        >
          {pcAudioEnabled ? (
            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          PC-Audio {pcAudioEnabled ? 'AN' : 'AUS'}
        </button>

        <button
          type="button"
          onClick={onToggleSustain}
          aria-pressed={sustainEnabled}
          className={`h-8 rounded border px-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            sustainEnabled
              ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
              : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'
          }`}
        >
          Sustain
        </button>

        {/* 5-Digit Code Pairing Button */}
        <button
          type="button"
          onClick={() => setPairingPanelOpen((o) => !o)}
          aria-expanded={pairingPanelOpen}
          className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            relayStatus === 'connected'
              ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
              : relayStatus === 'waiting_peer' || relayStatus === 'connecting'
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
              : pairingPanelOpen
              ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
              : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'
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

        {/* Right-aligned live chord readout */}
        <div className="ml-auto flex items-center gap-2 font-mono text-xs tabular-nums text-slate-300 whitespace-nowrap shrink-0">
          <span className="text-slate-400 hidden 2xl:inline">
            {mode === 'falling' ? 'Präludium in C' : 'Live-Empfang'}
          </span>
          <span className="text-slate-600 hidden 2xl:inline" aria-hidden="true">·</span>
          <span
            data-testid="partner-active-notes"
            className="min-w-[120px] text-right font-semibold text-cyan-300 truncate max-w-[180px]"
          >
            {activeNotesLabel}
          </span>
        </div>
      </section>

      {/* Main Falling Notes Concert Stage */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 w-full overflow-hidden select-none"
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

        {/* Docked 5-Digit Pairing Code & Dual-Screen Overlay */}
        {pairingPanelOpen && (
          <aside
            aria-label="Partner-PC Kopplung per 5-stelligem Code"
            className="absolute right-4 top-4 z-20 w-[356px] max-w-[calc(100%-2rem)] rounded-lg border border-slate-700/90 bg-[#0D121D]/98 p-4 text-xs text-slate-200 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
              <div className="flex items-center gap-2 font-semibold text-slate-100">
                <Wifi className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                Partner-PC Kopplung (5-stelliger Code)
              </div>
              <button
                type="button"
                onClick={() => setPairingPanelOpen(false)}
                aria-label="Kopplungs-Panel schließen"
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-3 space-y-3.5">
              {/* Primary: 5-Digit Handshake (HTTPS / Netlify compatible) */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleToggleCodePairing();
                }}
                className="space-y-2.5"
              >
                <label
                  htmlFor="partner-pairing-code"
                  className="block text-[11px] font-medium text-slate-300"
                >
                  5-stelligen Code aus der Android-App (oder Live-HUD) eingeben:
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
                    className="h-10 flex-1 rounded border border-slate-700 bg-[#070A10] px-3 text-center font-mono text-lg font-bold tracking-[0.3em] tabular-nums text-cyan-300 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none disabled:opacity-70"
                  />
                  <button
                    type="submit"
                    disabled={
                      relayStatus === 'idle' || relayStatus === 'error'
                        ? !isValidPairingCode(pairingCodeInput)
                        : false
                    }
                    className={`h-10 rounded px-3.5 text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                      relayStatus === 'connected' ||
                      relayStatus === 'waiting_peer' ||
                      relayStatus === 'connecting'
                        ? 'bg-rose-500/20 text-rose-200 border border-rose-500/50 hover:bg-rose-500/30'
                        : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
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
                  Tippe in der Android-App (oder im Browser Live-HUD) auf <span className="text-slate-200 font-medium">Partner-PC</span>, lies den 5-stelligen Code ab und gib ihn hier ein. Läuft verschlüsselt per WSS (HTTPS-kompatibel für Netlify, kein eigener Server nötig).
                </p>
              </form>

              {/* Secondary: Same-browser BroadcastChannel Sync */}
              <div className="rounded border border-slate-800 bg-[#090D16] px-3 py-2.5">
                <div className="flex items-center justify-between font-medium text-slate-200">
                  <span>Zweitbildschirm (selber PC)</span>
                  <span className="font-mono text-[11px] text-emerald-400">Aktiv</span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  Auf demselben Rechner synchronisiert Live-HUD automatisch verzögerungsfrei per Browser-Channel.
                </p>
                <a
                  href="?mode=partner"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20 transition-colors"
                >
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  Zweitbildschirm-Fenster öffnen
                </a>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Compact Bottom Audio & Bank Footer */}
      <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 bg-[#0C101A] px-4 py-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <Volume2 className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <label htmlFor="partner-volume-slider" className="text-[11px] text-slate-400">
              PC-Pegel
            </label>
            <input
              id="partner-volume-slider"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={masterVolume}
              onChange={(e) => onMasterVolumeChange(parseFloat(e.target.value))}
              className="studio-slider w-20"
            />
            <span className="w-8 font-mono text-[11px] tabular-nums text-slate-300">
              {Math.round(masterVolume * 100)}%
            </span>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="partner-reverb-slider" className="text-[11px] text-slate-400">
              Konzert-Hall
            </label>
            <input
              id="partner-reverb-slider"
              type="range"
              min={0}
              max={0.75}
              step={0.05}
              value={reverbMix}
              onChange={(e) => onReverbMixChange(parseFloat(e.target.value))}
              className="studio-slider w-16"
            />
            <span className="w-8 font-mono text-[11px] tabular-nums text-slate-300">
              {Math.round(reverbMix * 100)}%
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span>
            PC-SoundFont: {loadedSf2Name ?? 'Integrierte GM-Engine'}
          </span>
          <span className="hidden md:inline text-slate-600" aria-hidden="true">·</span>
          <span className="hidden md:inline">
            Linke Hand = Gold/Bernstein · Rechte Hand = Saphir/Cyan · Klaviatur direkt spielbar
          </span>
        </div>
      </footer>
    </main>
  );
};
