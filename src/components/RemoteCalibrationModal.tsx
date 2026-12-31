import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  Crosshair,
  Flashlight,
  FlipHorizontal2,
  FlipVertical2,
  Hand,
  Lock,
  Mic,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Unlock,
  X,
} from 'lucide-react';
import {
  applyHomography,
  computeUnitToQuadHomography,
  isValidConvexQuad,
  isPreviewKeyboardUpsideDown,
  mapPreviewPoint,
  mirrorPreviewPoint,
  type Point2D,
  type PreviewViewport,
  type QuadCorners,
} from '../logic/homography';
import { getKeyboardSpec, type KeyboardSize } from '../logic/keyboardGeometry';
import type {
  RelayConnectionState,
  RemoteCalibCommand,
  RemoteCalibState,
} from '../logic/partnerRelay';

export interface RemoteCalibrationModalProps {
  open: boolean;
  relayStatus: RelayConnectionState;
  pairingCode: string;
  calibState: RemoteCalibState | null;
  keyboardSize?: KeyboardSize;
  onSendCommand: (cmd: RemoteCalibCommand) => void;
  onOpenPairing: () => void;
  onClose: () => void;
}

type CornerTuple = [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
];

const DEFAULT_CORNERS: CornerTuple = [
  [0.085, 0.25],
  [0.915, 0.25],
  [0.955, 0.78],
  [0.045, 0.78],
];

const CORNER_LABELS = ['OL', 'OR', 'UR', 'UL'] as const;
const CORNER_NAMES = ['Oben-Links', 'Oben-Rechts', 'Unten-Rechts', 'Unten-Links'] as const;
const VIEWBOX_W = 960;
const VIEWBOX_H = 540;
const FULL_VIEW: PreviewViewport = { x: 0, y: 0, zoom: 1 };

function previewImageStyle(view: PreviewViewport, flipX: boolean, flipY: boolean): React.CSSProperties {
  return {
    left: `${-view.x * view.zoom * 100}%`,
    top: `${-view.y * view.zoom * 100}%`,
    width: `${view.zoom * 100}%`,
    height: `${view.zoom * 100}%`,
    maxWidth: 'none',
    transform: `scale(${flipX !== Boolean(view.rotate180) ? -1 : 1}, ${flipY !== Boolean(view.rotate180) ? -1 : 1})`,
  };
}

function clampNorm(v: number): number {
  return Math.max(0.005, Math.min(0.995, v));
}

function isPointInQuad(x: number, y: number, quad: CornerTuple): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const xi = quad[i][0];
    const yi = quad[i][1];
    const xj = quad[j][0];
    const yj = quad[j][1];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export const RemoteCalibrationModal: React.FC<RemoteCalibrationModalProps> = ({
  open,
  relayStatus,
  pairingCode,
  calibState,
  keyboardSize,
  onSendCommand,
  onOpenPairing,
  onClose,
}) => {
  const [localCorners, setLocalCorners] = useState<CornerTuple>(
    () => calibState?.corners ?? DEFAULT_CORNERS
  );
  const [selectedCorner, setSelectedCorner] = useState<number>(0);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [localSens, setLocalSens] = useState<number>(calibState?.sensitivity ?? 0.65);
  const [actionFlash, setActionFlash] = useState<string | null>(null);
  const [view, setView] = useState(FULL_VIEW);
  const [zoomMode, setZoomMode] = useState('1');
  const [showLoupe, setShowLoupe] = useState(false);
  const [editMirror, setEditMirror] = useState(() => ({
    x: calibState?.mirrorX ?? false,
    y: calibState?.mirrorY ?? false,
  }));
  const editMirrorRef = useRef(editMirror);
  const manualViewRotationRef = useRef(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragModeRef = useRef<
    | { kind: 'none' }
    | { kind: 'corner'; idx: number; offsetX: number; offsetY: number }
    | { kind: 'board'; lastX: number; lastY: number }
  >({ kind: 'none' });
  const localCornersRef = useRef<CornerTuple>(localCorners);
  localCornersRef.current = localCorners;

  const isConnected = relayStatus === 'connected';

  // Sync incoming Android corners when not actively dragging
  useEffect(() => {
    if (!calibState) return;
    if (dragModeRef.current.kind === 'none') {
      const flipX = editMirrorRef.current.x !== calibState.mirrorX;
      const flipY = editMirrorRef.current.y !== calibState.mirrorY;
      const [ol, or, ur, ul] = calibState.corners;
      const point = ([x, y]: [number, number]) => ({ x, y });
      const autoRotate = !manualViewRotationRef.current && (calibState.linesLocked || calibState.isLocked)
        ? isPreviewKeyboardUpsideDown([point(ol), point(or), point(ur), point(ul)], calibState.mirrorX, calibState.mirrorY)
        : undefined;
      if (flipX || flipY) {
        const next = { x: calibState.mirrorX, y: calibState.mirrorY };
        editMirrorRef.current = next;
        setEditMirror(next);
      }
      if (flipX || flipY || autoRotate !== undefined) {
        setView((prev) => {
          const rotate180 = autoRotate ?? Boolean(prev.rotate180);
          const rotateChanged = Boolean(prev.rotate180) !== rotate180;
          const moveX = flipX !== rotateChanged;
          const moveY = flipY !== rotateChanged;
          if (!moveX && !moveY && !rotateChanged) return prev;
          const origin = mirrorPreviewPoint(prev, moveX, moveY);
          return {
            x: origin.x - (moveX ? 1 / prev.zoom : 0),
            y: origin.y - (moveY ? 1 / prev.zoom : 0),
            zoom: prev.zoom,
            rotate180,
          };
        });
      }
      setLocalCorners(calibState.corners);
    }
    setLocalSens(calibState.sensitivity);
  }, [calibState]);

  // Request fresh frame when modal opens
  useEffect(() => {
    if (open && isConnected) {
      onSendCommand({ action: 'requestState' });
    }
  }, [open, isConnected, onSendCommand]);

  // Optional auto-refresh camera snapshot every 2.2 seconds while modal is open
  useEffect(() => {
    if (!open || !isConnected || !autoRefresh) return;
    const id = window.setInterval(() => {
      if (dragModeRef.current.kind === 'none') {
        onSendCommand({ action: 'requestState' });
      }
    }, 2200);
    return () => window.clearInterval(id);
  }, [open, isConnected, autoRefresh, onSendCommand]);

  const flashNotice = useCallback((msg: string) => {
    setActionFlash(msg);
    window.setTimeout(() => {
      setActionFlash((curr) => (curr === msg ? null : curr));
    }, 2200);
  }, []);

  const pushCorners = useCallback(
    (next: CornerTuple, immediate: boolean) => {
      const point = ([x, y]: [number, number]) => ({ x, y });
      if (!isValidConvexQuad([point(next[0]), point(next[1]), point(next[2]), point(next[3])])) return;
      setLocalCorners(next);
      localCornersRef.current = next;
      if (isConnected && immediate) {
        onSendCommand({ action: 'setCorners', corners: next, mirrorX: editMirror.x, mirrorY: editMirror.y });
      }
    },
    [editMirror, isConnected, onSendCommand]
  );

  const focusZoom = useCallback((mode: string, index: number) => {
    const corners = localCornersRef.current;
    const yValues = corners.map((point) => point[1]);
    const minY = Math.min(...yValues);
    const maxY = Math.max(...yValues);
    const zoom = mode === 'auto' ? Math.max(1, Math.min(3, 0.55 / Math.max(0.01, maxY - minY))) : Number(mode);
    const half = 0.5 / zoom;
    const origin = (center: number) => Math.min(1 - 2 * half, Math.max(0, center - half));
    setView((prev) => ({
      ...prev,
      x: origin(prev.rotate180 ? 1 - corners[index][0] : corners[index][0]),
      y: origin(prev.rotate180 ? 1 - (minY + maxY) / 2 : (minY + maxY) / 2),
      zoom,
    }));
  }, []);

  const selectCorner = useCallback((index: number) => {
    setSelectedCorner(index);
    setShowLoupe(true);
    focusZoom(zoomMode, index);
  }, [focusZoom, zoomMode]);

  const nudgeSelectedCorner = useCallback(
    (dx: number, dy: number) => {
      const curr = localCornersRef.current;
      const next: CornerTuple = [
        [...curr[0]] as [number, number],
        [...curr[1]] as [number, number],
        [...curr[2]] as [number, number],
        [...curr[3]] as [number, number],
      ];
      next[selectedCorner] = [
        clampNorm(next[selectedCorner][0] + (view.rotate180 ? -dx : dx)),
        clampNorm(next[selectedCorner][1] + (view.rotate180 ? -dy : dy)),
      ];
      pushCorners(next, true);
    },
    [selectedCorner, pushCorners, view.rotate180]
  );

  // Keyboard arrow fine-tuning while modal is open
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      const step = e.shiftKey ? 0.01 : 0.0025;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        nudgeSelectedCorner(-step, 0);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        nudgeSelectedCorner(step, 0);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        nudgeSelectedCorner(0, -step);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        nudgeSelectedCorner(0, step);
      } else if (e.key >= '1' && e.key <= '4') {
        selectCorner(Number(e.key) - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, nudgeSelectedCorner, onClose, selectCorner]);

  const clientToNorm = useCallback((clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const point = mapPreviewPoint({ x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height }, view, true);
    return [point.x, point.y];
  }, [view]);

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;
    const [nx, ny] = pt;
    const curr = localCornersRef.current;

    const badge = (e.target as Element).closest('[data-corner]');
    let bestIdx = badge ? Number(badge.getAttribute('data-corner')) : -1;
    if (bestIdx < 0) {
      const { width, height } = e.currentTarget.getBoundingClientRect();
      let bestDist = 26;
      for (let i = 0; i < 4; i++) {
        const d = Math.hypot((curr[i][0] - nx) * width * view.zoom, (curr[i][1] - ny) * height * view.zoom);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
    }

    if (bestIdx >= 0) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setSelectedCorner(bestIdx);
      setShowLoupe(true);
      dragModeRef.current = { kind: 'corner', idx: bestIdx, offsetX: curr[bestIdx][0] - nx, offsetY: curr[bestIdx][1] - ny };
      return;
    }

    if (isPointInQuad(nx, ny, curr)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragModeRef.current = { kind: 'board', lastX: nx, lastY: ny };
    }
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const mode = dragModeRef.current;
    if (mode.kind === 'none') return;
    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;
    const [nx, ny] = pt;
    const curr = localCornersRef.current;

    if (mode.kind === 'corner') {
      const next: CornerTuple = [
        [...curr[0]] as [number, number],
        [...curr[1]] as [number, number],
        [...curr[2]] as [number, number],
        [...curr[3]] as [number, number],
      ];
      next[mode.idx] = [clampNorm(nx + mode.offsetX), clampNorm(ny + mode.offsetY)];
      pushCorners(next, false);
    } else if (mode.kind === 'board') {
      const dx = nx - mode.lastX;
      const dy = ny - mode.lastY;
      mode.lastX = nx;
      mode.lastY = ny;
      const minX = Math.min(curr[0][0], curr[1][0], curr[2][0], curr[3][0]);
      const maxX = Math.max(curr[0][0], curr[1][0], curr[2][0], curr[3][0]);
      const minY = Math.min(curr[0][1], curr[1][1], curr[2][1], curr[3][1]);
      const maxY = Math.max(curr[0][1], curr[1][1], curr[2][1], curr[3][1]);
      const cdx = Math.max(0.005 - minX, Math.min(0.995 - maxX, dx));
      const cdy = Math.max(0.005 - minY, Math.min(0.995 - maxY, dy));
      const next: CornerTuple = [
        [curr[0][0] + cdx, curr[0][1] + cdy],
        [curr[1][0] + cdx, curr[1][1] + cdy],
        [curr[2][0] + cdx, curr[2][1] + cdy],
        [curr[3][0] + cdx, curr[3][1] + cdy],
      ];
      pushCorners(next, false);
    }
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragModeRef.current.kind === 'none') return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragModeRef.current = { kind: 'none' };
    pushCorners(localCornersRef.current, true);
  };

  // Exact 3x3 projective homography matching Android ArucoHomography & PaperPianoHud
  const activeKeyboardSize = calibState?.keyboardSize ?? keyboardSize ?? 61;
  const projectedKeys = useMemo(() => {
    const quadPts: QuadCorners = [
      { x: localCorners[0][0] * VIEWBOX_W, y: localCorners[0][1] * VIEWBOX_H },
      { x: localCorners[1][0] * VIEWBOX_W, y: localCorners[1][1] * VIEWBOX_H },
      { x: localCorners[2][0] * VIEWBOX_W, y: localCorners[2][1] * VIEWBOX_H },
      { x: localCorners[3][0] * VIEWBOX_W, y: localCorners[3][1] * VIEWBOX_H },
    ];
    const H = computeUnitToQuadHomography(quadPts);
    const project = (u: number, v: number): Point2D => {
      if (H) return applyHomography(H, { x: u, y: v });
      // Safe fallback bilinear
      const topX = quadPts[0].x + (quadPts[1].x - quadPts[0].x) * u;
      const topY = quadPts[0].y + (quadPts[1].y - quadPts[0].y) * u;
      const botX = quadPts[3].x + (quadPts[2].x - quadPts[3].x) * u;
      const botY = quadPts[3].y + (quadPts[2].y - quadPts[3].y) * u;
      return { x: topX + (botX - topX) * v, y: topY + (botY - topY) * v };
    };
    const toView = (point: Point2D): Point2D => {
      const p = mapPreviewPoint({ x: point.x / VIEWBOX_W, y: point.y / VIEWBOX_H }, view);
      return { x: p.x * VIEWBOX_W, y: p.y * VIEWBOX_H };
    };
    const toPoly = (u0: number, u1: number, v1: number): string => {
      const p0 = toView(project(u0, 0));
      const p1 = toView(project(u1, 0));
      const p2 = toView(project(u1, v1));
      const p3 = toView(project(u0, v1));
      return `${p0.x.toFixed(1)},${p0.y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)} ${p3.x.toFixed(1)},${p3.y.toFixed(1)}`;
    };

    const { whiteKeys, blackKeys } = getKeyboardSpec(activeKeyboardSize);
    const whitePolys = whiteKeys.map((k) => ({
      midi: k.midi,
      points: toPoly(k.u0, k.u1, 1),
    }));
    const blackPolys = blackKeys.map((k) => ({
      midi: k.midi,
      points: toPoly(k.u0, k.u1, k.v1),
    }));
    const viewPoints = quadPts.map(toView);
    const borderPoints = viewPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    return { quadPts: viewPoints, whitePolys, blackPolys, borderPoints };
  }, [localCorners, activeKeyboardSize, view]);

  if (!open) return null;

  const isLocked = calibState?.isLocked ?? false;
  const autoAruco = calibState?.autoAruco ?? true;
  const mirrorX = calibState?.mirrorX ?? false;
  const mirrorY = calibState?.mirrorY ?? false;
  const torch = calibState?.torch ?? false;
  const micTrigger = calibState?.micTrigger ?? false;
  const paperCalibrated = calibState?.paperCalibrated ?? false;
  const tiltDeg = calibState?.tiltDeg ?? 90;
  const snapshotUrl = calibState?.snapshotJpg
    ? `data:image/jpeg;base64,${calibState.snapshotJpg}`
    : null;
  const snapshotFlipX = editMirror.x !== (calibState?.snapshotMirrorX ?? mirrorX);
  const snapshotFlipY = editMirror.y !== (calibState?.snapshotMirrorY ?? mirrorY);
  const [cornerX, cornerY] = localCorners[selectedCorner];
  const loupeCenter = mirrorPreviewPoint({ x: cornerX, y: cornerY }, Boolean(view.rotate180), Boolean(view.rotate180));
  const loupeView = { x: loupeCenter.x - 0.125, y: loupeCenter.y - 0.125, zoom: 4, rotate180: view.rotate180 };
  const rotateView = () => {
    if (dragModeRef.current.kind !== 'none') return;
    manualViewRotationRef.current = true;
    setView((prev) => ({
      x: 1 - prev.x - 1 / prev.zoom,
      y: 1 - prev.y - 1 / prev.zoom,
      zoom: prev.zoom,
      rotate180: !prev.rotate180,
    }));
  };
  const changeOrientation = (x: boolean, y: boolean) => {
    if (dragModeRef.current.kind !== 'none') return;
    onSendCommand({ action: 'setOptions', mirrorX: x, mirrorY: y });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Fern-Kalibrierung der Android-Kamera"
      className="studio-dark-dialog fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-5"
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0A0F1A] text-slate-100 shadow-[0_30px_90px_rgba(0,0,0,0.85)]">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D1424] px-5 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-sky-400/35 bg-sky-400/15 text-sky-300">
              <Crosshair className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Fern-Kalibrierung per PC
              </h2>
              <p className="text-[11px] text-slate-400">
                {isConnected
                  ? `Verbunden mit Handy (Code ${pairingCode})${calibState?.keyboardSize ? ` · ${calibState.keyboardSize} Tasten` : ''} · Winkel ${tiltDeg}° (${tiltDeg < 65 ? 'Flachwinkel' : 'Draufsicht'})`
                  : 'Bitte zuerst über Handy-Code verbinden, um das Live-Kamerabild zu steuern.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {actionFlash && (
              <span className="rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200">
                {actionFlash}
              </span>
            )}
            {isConnected && (
              <>
                <button
                  type="button"
                  onClick={() => setAutoRefresh((v) => !v)}
                  aria-pressed={autoRefresh}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                    autoRefresh
                      ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-Bild {autoRefresh ? 'An' : 'Aus'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSendCommand({ action: 'requestState' });
                    flashNotice('Kamerabild angefordert…');
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 text-xs font-medium text-slate-200 hover:bg-white/[0.1] transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Bild aktualisieren
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Fern-Kalibrierung schließen"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.08] hover:text-white transition-colors"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Body: Live Camera Calibration Canvas + Remote Control Sidebar */}
        <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[1fr_320px] overflow-y-auto lg:overflow-hidden">
          {/* Left: Live camera view and draggable keyboard overlay */}
          <div className="flex flex-col items-center justify-center bg-[#04070E] p-4">
            {!isConnected ? (
              <div className="flex max-w-md flex-col items-center rounded-2xl border border-white/[0.09] bg-[#0B1220] p-6 text-center">
                <Camera className="h-10 w-10 text-sky-400/80 mb-3" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-white">Handy noch nicht gekoppelt</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                  Tippe in der Android-App im Menü auf <strong className="text-slate-200">Partner-PC</strong> und gib den 5-stelligen Code ein. Danach erscheint hier das Live-Kamerabild zum präzisen Kalibrieren per Maus.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPairing();
                  }}
                  className="mt-4 inline-flex h-9 items-center gap-2 rounded-xl bg-gradient-to-r from-sky-400 to-blue-500 px-4 text-xs font-semibold text-slate-950 hover:brightness-110 transition-all"
                >
                  Handy-Code eingeben
                </button>
              </div>
            ) : (
              <div className="w-full max-w-4xl space-y-3">
                <div className="flex items-center justify-end gap-2 text-xs text-slate-200">
                  <label htmlFor="calibration-zoom">Auf Klaviatur zoomen</label>
                  <select
                    id="calibration-zoom"
                    value={zoomMode}
                    onChange={(e) => {
                      setZoomMode(e.target.value);
                      focusZoom(e.target.value, selectedCorner);
                    }}
                    className="rounded-md border border-white/10 bg-[#0B1220] px-2 py-1"
                  >
                    <option value="1">1×</option>
                    <option value="2">2×</option>
                    <option value="3">3×</option>
                    <option value="auto">Auto-Zoom</option>
                  </select>
                </div>
                <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.12] bg-[#070B14] shadow-2xl select-none">
                  {snapshotUrl ? (
                    <img
                      src={snapshotUrl}
                      alt="Live-Vorschau der Handy-Kamera"
                      draggable={false}
                      className="pointer-events-none absolute object-fill select-none"
                      style={previewImageStyle(view, snapshotFlipX, snapshotFlipY)}
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center text-slate-400 text-xs gap-2">
                      <RefreshCw className="h-5 w-5 animate-spin text-sky-400" aria-hidden="true" />
                      <span>Warte auf Kamerabild vom Handy…</span>
                    </div>
                  )}

                  {/* Projective keyboard and corner handles */}
                  <svg
                    ref={svgRef}
                    viewBox={`0 0 ${VIEWBOX_W} ${VIEWBOX_H}`}
                    preserveAspectRatio="none"
                    onPointerDown={handleSvgPointerDown}
                    onPointerMove={handleSvgPointerMove}
                    onPointerUp={handleSvgPointerUp}
                    onPointerCancel={handleSvgPointerUp}
                    className="absolute inset-0 h-full w-full touch-none cursor-crosshair"
                  >
                    {/* White keys */}
                    {projectedKeys.whitePolys.map((k) => (
                      <polygon
                        key={k.midi}
                        points={k.points}
                        fill="rgba(255,255,255,0.13)"
                        stroke="rgba(203,213,225,0.52)"
                        strokeWidth={1.1}
                      />
                    ))}

                    {/* Black keys */}
                    {projectedKeys.blackPolys.map((k) => (
                      <polygon
                        key={k.midi}
                        points={k.points}
                        fill="rgba(9,12,18,0.68)"
                        stroke="rgba(148,163,184,0.4)"
                        strokeWidth={0.8}
                      />
                    ))}

                    {/* Outer Board Frame */}
                    <polygon
                      points={projectedKeys.borderPoints}
                      fill="none"
                      stroke={isLocked ? '#10B981' : '#38BDF8'}
                      strokeWidth={isLocked ? 2.4 : 2.8}
                      strokeDasharray={isLocked ? undefined : '12 7'}
                    />

                    {/* 4 Draggable Corner Handles */}
                    {projectedKeys.quadPts.map((pt, idx) => {
                      const active = selectedCorner === idx;
                      const strokeCol = active ? '#F59E0B' : isLocked ? '#10B981' : '#38BDF8';
                      const rowMate = projectedKeys.quadPts[idx ^ 1];
                      const colMate = projectedKeys.quadPts[3 - idx];
                      const badgeX = Math.max(2, Math.min(VIEWBOX_W - 30, pt.x < rowMate.x ? pt.x - 33 : pt.x + 5));
                      const above = pt.y === colMate.y ? idx < 2 : pt.y < colMate.y;
                      const badgeY = Math.max(2, Math.min(VIEWBOX_H - 20, above ? pt.y - 28 : pt.y + 10));
                      return (
                        <g key={idx}>
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={active ? 9 : 6}
                            fill={active ? 'rgba(245,158,11,0.22)' : 'rgba(56,189,248,0.14)'}
                            stroke={strokeCol}
                            strokeWidth={active ? 3 : 2.2}
                          />
                          <line
                            x1={pt.x - (active ? 28 : 14)}
                            y1={pt.y}
                            x2={pt.x + (active ? 28 : 14)}
                            y2={pt.y}
                            stroke={strokeCol}
                            strokeWidth={1.8}
                          />
                          <line
                            x1={pt.x}
                            y1={pt.y - (active ? 28 : 14)}
                            x2={pt.x}
                            y2={pt.y + (active ? 28 : 14)}
                            stroke={strokeCol}
                            strokeWidth={1.8}
                          />
                          <circle cx={pt.x} cy={pt.y} r={3.5} fill="#FFFFFF" />
                          <g data-corner={idx} className="cursor-grab">
                            <line x1={pt.x} y1={pt.y} x2={badgeX + 14} y2={badgeY + 9} stroke={strokeCol} pointerEvents="none" />
                            <rect
                              x={badgeX}
                              y={badgeY}
                              width={28}
                              height={18}
                              rx={5}
                              fill="#090D16"
                              fillOpacity={0.88}
                              stroke={strokeCol}
                              strokeWidth={1}
                            />
                            <text
                              x={badgeX + 14}
                              y={badgeY + 12.5}
                              textAnchor="middle"
                              fill="#F8FAFC"
                              fontSize={10}
                              fontWeight={700}
                              fontFamily="monospace"
                            >
                              {CORNER_LABELS[idx]}
                            </text>
                          </g>
                        </g>
                      );
                    })}
                  </svg>
                  {snapshotUrl && showLoupe && (
                    <div className={`pointer-events-none absolute top-2 w-1/4 max-w-44 ${projectedKeys.quadPts[selectedCorner].x < VIEWBOX_W / 2 ? 'right-2' : 'left-2'}`}>
                      <div className="relative aspect-video overflow-hidden rounded-md border border-amber-300 bg-slate-950 shadow-lg">
                        <img src={snapshotUrl} alt="" className="absolute object-fill"
                          style={previewImageStyle(loupeView, snapshotFlipX, snapshotFlipY)} />
                        <span className="absolute left-1/2 top-0 h-full w-px bg-amber-300" />
                        <span className="absolute left-0 top-1/2 h-px w-full bg-amber-300" />
                        <span className="absolute bottom-0.5 right-1 bg-slate-950/80 px-1 text-[10px] text-white">
                          {CORNER_LABELS[selectedCorner]} · 4× Lupe
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Fine-Adjustment Strip below the camera preview */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B1220] px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400 mr-1">Aktive Ecke:</span>
                    {CORNER_LABELS.map((lbl, idx) => (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => selectCorner(idx)}
                        className={`h-7 rounded-md px-2.5 font-mono text-[11px] font-semibold transition-colors ${
                          selectedCorner === idx
                            ? 'bg-amber-400/20 text-amber-200 border border-amber-400/50'
                            : 'bg-white/[0.04] text-slate-300 border border-white/[0.08] hover:bg-white/[0.09]'
                        }`}
                      >
                        {idx + 1}: {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-400 mr-1">
                      Feinjustierung ({CORNER_NAMES[selectedCorner]}):
                    </span>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(-0.0025, 0)}
                      title="Links (Pfeiltaste Links)"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.1] bg-white/[0.05] text-slate-200 hover:bg-white/[0.12]"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(0, -0.0025)}
                      title="Hoch (Pfeiltaste Hoch)"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.1] bg-white/[0.05] text-slate-200 hover:bg-white/[0.12]"
                    >
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(0, 0.0025)}
                      title="Runter (Pfeiltaste Runter)"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.1] bg-white/[0.05] text-slate-200 hover:bg-white/[0.12]"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nudgeSelectedCorner(0.0025, 0)}
                      title="Rechts (Pfeiltaste Rechts)"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.1] bg-white/[0.05] text-slate-200 hover:bg-white/[0.12]"
                    >
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right: Remote Camera, Detection & Calibration Controls */}
          <aside className="flex flex-col gap-3.5 border-t lg:border-t-0 lg:border-l border-white/[0.08] bg-[#0C1220] p-4 overflow-y-auto text-xs">
            {/* Board Lock & Auto-ArUco */}
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Rahmen & Fixierung</span>
                <span className="font-mono text-[10px] text-slate-400">
                  {isLocked ? 'FIXIERT' : autoAruco ? 'AUTO' : 'MANUELL'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => {
                    onSendCommand({ action: 'setOptions', isLocked: !isLocked });
                    flashNotice(!isLocked ? 'Tastatur auf Handy fixiert' : 'Fixierung gelöst');
                  }}
                  className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                    isLocked
                      ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-200'
                      : 'border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]'
                  }`}
                >
                  {isLocked ? (
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {isLocked ? 'Fixiert' : 'Fixieren'}
                </button>
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => {
                    onSendCommand({ action: 'setOptions', autoAruco: true, isLocked: false });
                  }}
                  className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                    autoAruco
                      ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                      : 'border-white/[0.1] bg-white/[0.04] text-slate-300 hover:bg-white/[0.09]'
                  }`}
                >
                  <ScanLine className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-ArUco suchen
                </button>
              </div>
              {autoAruco && (
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => onSendCommand({ action: 'setOptions', autoAruco: false })}
                  className="w-full rounded-lg border border-white/[0.09] py-1 text-xs text-slate-300 hover:bg-white/[0.08] disabled:opacity-40"
                >
                  Auto-ArUco ausschalten
                </button>
              )}
              <button
                type="button"
                disabled={!isConnected}
                onClick={() => {
                  onSendCommand({ action: 'resetCalib' });
                  flashNotice('Kalibrierung zurückgesetzt');
                }}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.03] text-slate-300 hover:bg-white/[0.08] disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Ecken & Kalibrierung zurücksetzen
              </button>
            </div>

            {/* Silent Touch Calibration */}
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Lautlose Tasten-Erkennung</span>
                {paperCalibrated && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-300">
                    <Check className="h-3 w-3" aria-hidden="true" /> Angelernt
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={!isConnected}
                onClick={() => {
                  onSendCommand({ action: 'startPaperCalib' });
                  flashNotice('2s Papier-Kalibrierung gestartet — Finger aufs Papier!');
                }}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-400/15 font-semibold text-sky-100 hover:bg-sky-400/25 disabled:opacity-40 transition-colors"
              >
                <Hand className="h-3.5 w-3.5" aria-hidden="true" />
                {paperCalibrated ? 'Papier neu anlernen (2s)' : 'Papier anlernen (2s)'}
              </button>

              <button
                type="button"
                disabled={!isConnected}
                onClick={() => {
                  onSendCommand({ action: 'captureRef' });
                  flashNotice('Leere Tastatur als Referenz gespeichert');
                }}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] text-slate-200 hover:bg-white/[0.09] disabled:opacity-40 transition-colors"
              >
                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                Leere Tastatur merken (Referenz)
              </button>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => onSendCommand({ action: 'setOptions', torch: !torch })}
                  className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                    torch
                      ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
                      : 'border-white/[0.09] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Flashlight className="h-3.5 w-3.5" aria-hidden="true" />
                  LED {torch ? 'An' : 'Aus'}
                </button>
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={() => onSendCommand({ action: 'setOptions', micTrigger: !micTrigger })}
                  className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                    micTrigger
                      ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                      : 'border-white/[0.09] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                  Mikro {micTrigger ? 'An' : 'Aus'}
                </button>
              </div>
            </div>

            {/* Sensitivity & Orientation */}
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="remote-sens-slider" className="font-semibold text-slate-200">
                    Empfindlichkeit
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-sky-300">
                    {Math.round(localSens * 100)}%
                  </span>
                </div>
                <input
                  id="remote-sens-slider"
                  type="range"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  disabled={!isConnected}
                  value={localSens}
                  onChange={(e) => {
                    const nextVal = parseFloat(e.target.value);
                    setLocalSens(nextVal);
                    onSendCommand({ action: 'setOptions', sensitivity: nextVal });
                  }}
                  className="studio-slider w-full"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block font-semibold text-slate-200">Kamera ausrichten</span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() =>
                      changeOrientation(!mirrorX, mirrorY)
                    }
                    className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                      mirrorX
                        ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                        : 'border-white/[0.09] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Spiegel X
                  </button>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() =>
                      changeOrientation(mirrorX, !mirrorY)
                    }
                    className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-40 ${
                      mirrorY
                        ? 'border-sky-400/50 bg-sky-400/15 text-sky-200'
                        : 'border-white/[0.09] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    <FlipVertical2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Spiegel Y
                  </button>
                  <button
                    type="button"
                    aria-pressed={Boolean(view.rotate180)}
                    onClick={rotateView}
                    className="col-span-2 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Ansicht 180° drehen
                  </button>
                </div>
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-slate-400 px-1">
              Ziehe die 4 Ecken <strong className="text-slate-300">OL / OR / UR / UL</strong> oder das gesamte Feld direkt auf die gedruckten Tastenränder. Mit den <strong className="text-slate-300">Pfeiltasten</strong> (Shift = größer) justierst du auf den Millimeter genau.
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
};
