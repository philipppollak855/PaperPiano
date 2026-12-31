import React, { useEffect, useRef } from 'react';
import {
  ARUCO_4X4_50,
  getKeyboardSpec,
  hitTestKeyboard,
  midiToNoteName,
  type KeyboardSize,
} from '../logic/keyboardGeometry';
import {
  applyHomography,
  computeUnitToQuadHomography,
  invertHomography,
  isValidConvexQuad,
  type Point2D,
  type QuadCorners,
} from '../logic/homography';

export interface VisualFingertip {
  id: number;
  label: string;
  u: number;
  v: number;
  z: number;
  pressed: boolean;
}

interface LiveCameraStageProps {
  keyboardSize: KeyboardSize;
  cameraMode: 'studio' | 'webcam';
  ultraWideZoom: boolean;
  focusAeLocked: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  quadCorners: QuadCorners;
  isLocked: boolean;
  activeNotes: ReadonlySet<number>;
  fingertips: readonly VisualFingertip[];
  showOverlay: boolean;
  onCornersChange: (next: QuadCorners) => void;
  onPointerNoteOn: (pointerId: number, midi: number, velocity: number) => void;
  onPointerNoteOff: (pointerId: number) => void;
  onFpsSample: (fps: number) => void;
}

function drawArucoMarker(
  ctx: CanvasRenderingContext2D,
  id: 0 | 1 | 2 | 3,
  cx: number,
  cy: number,
  size: number,
  detected: boolean
) {
  const matrix = ARUCO_4X4_50[id];
  const cell = size / 6;
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;

  // Quiet white margin around marker
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x0 - cell * 0.45, y0 - cell * 0.45, size + cell * 0.9, size + cell * 0.9);

  // Outer solid black 6x6 frame
  ctx.fillStyle = '#090c12';
  ctx.fillRect(x0, y0, size, size);

  // Inner 4x4 bit pattern
  ctx.fillStyle = '#f8fafc';
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      if (matrix[r][c] === 1) {
        ctx.fillRect(x0 + (c + 1) * cell, y0 + (r + 1) * cell, cell + 0.35, cell + 0.35);
      }
    }
  }

  // OpenCV detection contour highlight
  ctx.strokeStyle = detected ? '#10b981' : '#06b6d4';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x0 - 2, y0 - 2, size + 4, size + 4);
}

function drawStudioDeskBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  ultraWide: boolean,
  keyboardSize: KeyboardSize
) {
  // Deep calibrated dark-oak desk surface
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#12151d');
  bg.addColorStop(0.5, '#171b24');
  bg.addColorStop(1, '#0f1219');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal desk grain lines
  ctx.strokeStyle = 'rgba(255,255,255,0.025)';
  ctx.lineWidth = 1;
  for (let y = 18; y < h; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y + (y % 44 === 0 ? 2 : -1));
    ctx.stroke();
  }

  // Printed A3 paper sheet resting slightly tilted in perspective
  const insetX = ultraWide ? 0.032 : 0.015;
  const insetTop = ultraWide ? 0.14 : 0.11;
  const insetBot = ultraWide ? 0.87 : 0.89;
  const paperQuad: QuadCorners = [
    { x: w * (insetX + 0.035), y: h * insetTop },
    { x: w * (1 - insetX - 0.035), y: h * insetTop },
    { x: w * (1 - insetX), y: h * insetBot },
    { x: w * insetX, y: h * insetBot },
  ];

  // Paper drop shadow on desk
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.beginPath();
  ctx.moveTo(paperQuad[0].x + 6, paperQuad[0].y + 10);
  ctx.lineTo(paperQuad[1].x + 6, paperQuad[1].y + 10);
  ctx.lineTo(paperQuad[2].x + 8, paperQuad[2].y + 14);
  ctx.lineTo(paperQuad[3].x + 4, paperQuad[3].y + 14);
  ctx.closePath();
  ctx.fill();

  // Matte A3 paper sheet
  const paperGrad = ctx.createLinearGradient(0, paperQuad[0].y, 0, paperQuad[2].y);
  paperGrad.addColorStop(0, '#e6e9ef');
  paperGrad.addColorStop(1, '#d7dce5');
  ctx.fillStyle = paperGrad;
  ctx.beginPath();
  ctx.moveTo(paperQuad[0].x, paperQuad[0].y);
  ctx.lineTo(paperQuad[1].x, paperQuad[1].y);
  ctx.lineTo(paperQuad[2].x, paperQuad[2].y);
  ctx.lineTo(paperQuad[3].x, paperQuad[3].y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Printed header text on the A3 paper
  ctx.fillStyle = '#334155';
  ctx.font = w < 560 ? '600 9px "IBM Plex Mono", monospace' : '600 11px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(
    w < 560
      ? `PAPERPIANO CV · ${keyboardSize} TASTEN`
      : `PAPERPIANO CV · ${keyboardSize} TASTEN · ${midiToNoteName(getKeyboardSpec(keyboardSize).midiMin)}–${midiToNoteName(getKeyboardSpec(keyboardSize).midiMax)} · DICT_4X4_50`,
    w * 0.5,
    paperQuad[0].y + 22
  );
  ctx.textAlign = 'left';

  // Draw the 4 printed ArUco markers at the paper's inner calibration corners
  const markerSize = Math.max(24, Math.min(36, w * 0.028));
  const mOffsetX = markerSize * 0.72;
  const mOffsetY = markerSize * 0.72;

  drawArucoMarker(ctx, 0, paperQuad[0].x + mOffsetX, paperQuad[0].y + mOffsetY, markerSize, true);
  drawArucoMarker(ctx, 1, paperQuad[1].x - mOffsetX, paperQuad[1].y + mOffsetY, markerSize, true);
  drawArucoMarker(ctx, 2, paperQuad[2].x - mOffsetX, paperQuad[2].y - mOffsetY, markerSize, true);
  drawArucoMarker(ctx, 3, paperQuad[3].x + mOffsetX, paperQuad[3].y - mOffsetY, markerSize, true);
}

export const LiveCameraStage: React.FC<LiveCameraStageProps> = ({
  keyboardSize,
  cameraMode,
  ultraWideZoom,
  focusAeLocked,
  videoRef,
  quadCorners,
  isLocked,
  activeNotes,
  fingertips,
  showOverlay,
  onCornersChange,
  onPointerNoteOn,
  onPointerNoteOff,
  onFpsSample,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragCornerRef = useRef<number>(-1);
  const activePointerMidiRef = useRef<Map<number, number>>(new Map());
  const latestPropsRef = useRef({
    keyboardSize,
    cameraMode,
    ultraWideZoom,
    focusAeLocked,
    quadCorners,
    isLocked,
    activeNotes,
    fingertips,
    showOverlay,
  });

  latestPropsRef.current = {
    keyboardSize,
    cameraMode,
    ultraWideZoom,
    focusAeLocked,
    quadCorners,
    isLocked,
    activeNotes,
    fingertips,
    showOverlay,
  };

  const drawCanvasRef = useRef<() => void>(() => {});

  drawCanvasRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    const w = rect.width;
    const h = rect.height;
    const props = latestPropsRef.current;
    const { whiteKeys, blackKeys } = getKeyboardSpec(props.keyboardSize);

    // 1. Draw camera feed or deterministic studio paper desk
    const video = videoRef.current;
    if (props.cameraMode === 'webcam' && video && video.readyState >= 2) {
      const zoomScale = props.ultraWideZoom ? 1.0 : 1.18;
      const vw = video.videoWidth || w;
      const vh = video.videoHeight || h;
      const cover = Math.max(w / vw, h / vh) * zoomScale;
      const dw = vw * cover;
      const dh = vh * cover;
      ctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      drawStudioDeskBackdrop(ctx, w, h, props.ultraWideZoom, props.keyboardSize);
    }

    // 2. Compute pixel quad and 3x3 homography H (unit keyboard -> screen pixels)
    const pxQuad: QuadCorners = [
      { x: props.quadCorners[0].x * w, y: props.quadCorners[0].y * h },
      { x: props.quadCorners[1].x * w, y: props.quadCorners[1].y * h },
      { x: props.quadCorners[2].x * w, y: props.quadCorners[2].y * h },
      { x: props.quadCorners[3].x * w, y: props.quadCorners[3].y * h },
    ];
    const H = computeUnitToQuadHomography(pxQuad);

    if (H && props.showOverlay) {
      const drawPoly = (pts: Point2D[]) => {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
      };

      // White keys layer
      for (const key of whiteKeys) {
        const isPressed = props.activeNotes.has(key.midi);
        const poly = [
          applyHomography(H, { x: key.u0, y: 0 }),
          applyHomography(H, { x: key.u1, y: 0 }),
          applyHomography(H, { x: key.u1, y: 1 }),
          applyHomography(H, { x: key.u0, y: 1 }),
        ];
        drawPoly(poly);
        if (isPressed) {
          ctx.fillStyle = 'rgba(6, 182, 212, 0.72)';
        } else {
          ctx.fillStyle =
            props.cameraMode === 'webcam'
              ? 'rgba(248, 250, 252, 0.24)'
              : 'rgba(255, 255, 255, 0.90)';
        }
        ctx.fill();
        ctx.strokeStyle = isPressed ? '#67e8f9' : 'rgba(15, 23, 42, 0.42)';
        ctx.lineWidth = isPressed ? 1.5 : 0.9;
        ctx.stroke();

        // C-octave label near bottom edge of every C key
        if (key.midi % 12 === 0) {
          const labelPt = applyHomography(H, { x: (key.u0 + key.u1) / 2, y: 0.91 });
          ctx.fillStyle = isPressed ? '#090c12' : '#475569';
          ctx.font = '600 10px "IBM Plex Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(key.name, labelPt.x, labelPt.y);
        }
      }

      // Black keys layer (higher hit priority)
      for (const key of blackKeys) {
        const isPressed = props.activeNotes.has(key.midi);
        const poly = [
          applyHomography(H, { x: key.u0, y: 0 }),
          applyHomography(H, { x: key.u1, y: 0 }),
          applyHomography(H, { x: key.u1, y: key.v1 }),
          applyHomography(H, { x: key.u0, y: key.v1 }),
        ];
        drawPoly(poly);
        ctx.fillStyle = isPressed
          ? 'rgba(245, 158, 11, 0.94)'
          : props.cameraMode === 'webcam'
          ? 'rgba(9, 12, 18, 0.78)'
          : 'rgba(15, 23, 42, 0.94)';
        ctx.fill();
        ctx.strokeStyle = isPressed ? '#fde68a' : 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Outer calibrated keyboard frame
      drawPoly([...pxQuad]);
      ctx.strokeStyle = props.isLocked ? '#10b981' : '#06b6d4';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Corner calibration handles (IDs 0..3)
      const cornerLabels = ['ID 0 · TL', 'ID 1 · TR', 'ID 2 · BR', 'ID 3 · BL'];
      pxQuad.forEach((pt, idx) => {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, props.isLocked ? 6 : 11, 0, Math.PI * 2);
        ctx.fillStyle = props.isLocked
          ? 'rgba(16, 185, 129, 0.25)'
          : 'rgba(6, 182, 212, 0.22)';
        ctx.fill();
        ctx.strokeStyle = props.isLocked ? '#10b981' : '#06b6d4';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Crosshair center
        ctx.beginPath();
        ctx.moveTo(pt.x - 4, pt.y);
        ctx.lineTo(pt.x + 4, pt.y);
        ctx.moveTo(pt.x, pt.y - 4);
        ctx.lineTo(pt.x, pt.y + 4);
        ctx.stroke();

        // High-contrast label tag
        const label = cornerLabels[idx];
        ctx.font = '600 10px "IBM Plex Mono", monospace';
        const textW = ctx.measureText(label).width;
        const alignRight = idx === 1 || idx === 2;
        const bx = alignRight ? pt.x - 16 - textW - 8 : pt.x + 16;
        const by = idx < 2 ? pt.y - 22 : pt.y + 8;

        ctx.fillStyle = 'rgba(9, 12, 18, 0.88)';
        ctx.fillRect(bx, by, textW + 8, 16);
        ctx.strokeStyle = props.isLocked ? 'rgba(16, 185, 129, 0.55)' : 'rgba(6, 182, 212, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, by, textW + 8, 16);

        ctx.fillStyle = '#f1f5f9';
        ctx.textAlign = 'left';
        ctx.fillText(label, bx + 4, by + 11.5);
      });

      // 3. Draw projected MediaPipe fingertip markers (Landmarks 4, 8, 12, 16, 20)
      for (const tip of props.fingertips) {
        const pt = applyHomography(H, { x: tip.u, y: tip.v });
        const radius = tip.pressed ? 12 : 8;

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = tip.pressed
          ? 'rgba(245, 158, 11, 0.35)'
          : 'rgba(6, 182, 212, 0.25)';
        ctx.fill();
        ctx.strokeStyle = tip.pressed ? '#f59e0b' : '#22d3ee';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();

        ctx.font = '600 9px "IBM Plex Mono", monospace';
        const tw = ctx.measureText(tip.label).width;
        const tx = pt.x - tw / 2 - 4;
        const ty = pt.y - 28;
        ctx.fillStyle = 'rgba(9, 12, 18, 0.90)';
        ctx.fillRect(tx, ty, tw + 8, 14);
        ctx.fillStyle = tip.pressed ? '#fcd34d' : '#67e8f9';
        ctx.textAlign = 'center';
        ctx.fillText(tip.label, pt.x, ty + 10);
      }
    }

    // Subtle focus/AE indicator inside viewfinder corner
    ctx.textAlign = 'left';
    ctx.font = '500 11px "IBM Plex Mono", monospace';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
    const camTag = props.cameraMode === 'webcam' ? 'CAM LIVE' : 'STUDIO SIM';
    const lensTag = props.ultraWideZoom ? '0.5x UW' : '1.0x STD';
    const lockTag = props.isLocked ? 'HOMOGRAPHY LOCKED' : '4-ECKEN-DRAG AKTIV';
    const aeTag = props.focusAeLocked ? 'AE/AF LOCK' : 'AE/AF AUTO';
    ctx.fillText(`${camTag} · ${lensTag} · ${aeTag} · ${lockTag}`, 16, h - 14);

    ctx.restore();
  };

  // On-demand redraw whenever any visual state changes
  useEffect(() => {
    drawCanvasRef.current();
  }, [cameraMode, ultraWideZoom, focusAeLocked, quadCorners, isLocked, activeNotes, fingertips, showOverlay, keyboardSize]);

  // Redraw when container resizes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => {
      drawCanvasRef.current();
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  // Continuous loop only while live webcam video is streaming
  useEffect(() => {
    if (cameraMode !== 'webcam') {
      onFpsSample(60);
      return;
    }
    let rafId = 0;
    let frameCount = 0;
    let lastWindow = performance.now();

    const tick = (now: number) => {
      drawCanvasRef.current();
      frameCount++;
      if (now - lastWindow >= 600) {
        const measured = Math.round((frameCount * 1000) / (now - lastWindow));
        onFpsSample(Math.min(60, Math.max(1, measured)));
        frameCount = 0;
        lastWindow = now;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [cameraMode, onFpsSample]);

  const getNormalizedCoords = (e: React.PointerEvent<HTMLCanvasElement>): Point2D => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / Math.max(1, rect.width),
      y: (e.clientY - rect.top) / Math.max(1, rect.height),
    };
  };

  const resolveKeyFromPointer = (normPt: Point2D): number | null => {
    if (!isValidConvexQuad(quadCorners)) return null;
    const H = computeUnitToQuadHomography(quadCorners);
    if (!H) return null;
    const Hinv = invertHomography(H);
    if (!Hinv) return null;
    const kb = applyHomography(Hinv, normPt);
    const key = hitTestKeyboard(kb.x, kb.y, keyboardSize);
    return key ? key.midi : null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const norm = getNormalizedCoords(e);
    const rect = e.currentTarget.getBoundingClientRect();

    // Check 4 draggable calibration handles when unlocked (generous 44px touch radius, picks closest)
    if (!isLocked) {
      let bestIdx = -1;
      let bestDistSq = 44 * 44;
      quadCorners.forEach((corner, idx) => {
        const dx = (corner.x - norm.x) * rect.width;
        const dy = (corner.y - norm.y) * rect.height;
        const distSq = dx * dx + dy * dy;
        if (distSq <= bestDistSq) {
          bestDistSq = distSq;
          bestIdx = idx;
        }
      });
      if (bestIdx !== -1) {
        dragCornerRef.current = bestIdx;
        return;
      }
    }

    // Otherwise play the hit key through the inverse homography!
    const midi = resolveKeyFromPointer(norm);
    if (midi !== null) {
      activePointerMidiRef.current.set(e.pointerId, midi);
      onPointerNoteOn(e.pointerId, midi, e.pointerType !== 'mouse' && e.pressure > 0 ? e.pressure : 0.82);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const norm = getNormalizedCoords(e);
    if (dragCornerRef.current !== -1 && !isLocked) {
      const idx = dragCornerRef.current;
      const clamped: Point2D = {
        x: Math.max(0.02, Math.min(0.98, norm.x)),
        y: Math.max(0.06, Math.min(0.94, norm.y)),
      };
      const candidate: [Point2D, Point2D, Point2D, Point2D] = [
        quadCorners[0],
        quadCorners[1],
        quadCorners[2],
        quadCorners[3],
      ];
      candidate[idx] = clamped;
      if (isValidConvexQuad(candidate)) {
        onCornersChange(candidate);
      }
      return;
    }

    // Glissando support while holding pointer down on keys
    if (activePointerMidiRef.current.has(e.pointerId)) {
      const prevMidi = activePointerMidiRef.current.get(e.pointerId);
      const nextMidi = resolveKeyFromPointer(norm);
      if (nextMidi !== prevMidi) {
        onPointerNoteOff(e.pointerId);
        if (nextMidi !== null) {
          activePointerMidiRef.current.set(e.pointerId, nextMidi);
          onPointerNoteOn(e.pointerId, nextMidi, e.pointerType !== 'mouse' && e.pressure > 0 ? e.pressure : 0.78);
        } else {
          activePointerMidiRef.current.delete(e.pointerId);
        }
      }
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragCornerRef.current !== -1) {
      dragCornerRef.current = -1;
      return;
    }
    if (activePointerMidiRef.current.has(e.pointerId)) {
      activePointerMidiRef.current.delete(e.pointerId);
      onPointerNoteOff(e.pointerId);
    }
  };

  return (
    <div className="relative flex-1 min-h-[340px] w-full overflow-hidden bg-[#090C12]">
      <video
        ref={videoRef}
        playsInline
        muted
        className="hidden"
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        data-testid="paper-piano-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        className={`h-full w-full block touch-none ${isLocked ? 'cursor-pointer' : 'cursor-crosshair'}`}
      />
    </div>
  );
};
