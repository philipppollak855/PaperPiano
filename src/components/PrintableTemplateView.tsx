import React, { useMemo, useRef, useState } from 'react';
import { Download, FileCode2, FolderArchive, Printer } from 'lucide-react';
import {
  ARUCO_4X4_50,
  getKeyboardSpec,
  midiToNoteName,
  type KeyboardSize,
} from '../logic/keyboardGeometry';
import {
  buildAllTileSvgFiles,
  buildFullPlotterSvg,
  computePrintLayout,
  getKeyboardLengthPresets,
  MAX_KEYBOARD_LENGTH_MM,
  MIN_KEYBOARD_LENGTH_MM,
  type PaperFormat,
  type PrintLayoutSpec,
  type PrintTile,
} from '../logic/printLayout';
import { buildZipArchive } from '../logic/zipBuilder';

function ArucoSvgMarker({
  id,
  x,
  y,
  size,
}: {
  id: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  size: number;
}) {
  const bits = ARUCO_4X4_50[id];
  const cell = size / 6;
  return (
    <g>
      <rect x={x} y={y} width={size} height={size} fill="#000000" />
      {bits.map((row, r) =>
        row.map((val, c) =>
          val === 1 ? (
            <rect
              key={`${r}-${c}`}
              x={x + (c + 1) * cell}
              y={y + (r + 1) * cell}
              width={cell}
              height={cell}
              fill="#FFFFFF"
            />
          ) : null
        )
      )}
      <text
        x={x + size / 2}
        y={y + size + 5.5}
        textAnchor="middle"
        fontSize="4.2"
        fontFamily="monospace"
        fill="#334155"
      >
        ID {id}
      </text>
    </g>
  );
}

function KeyboardTemplateContent({
  layout,
  showTileGuides,
}: {
  layout: PrintLayoutSpec;
  showTileGuides: boolean;
}) {
  const {
    keyboardLengthMm,
    whiteKeyWidthMm,
    keyboardHeightMm,
    markerSizeMm,
    kbX,
    kbY,
    totalWidthMm,
    totalHeightMm,
    tiles,
    overlapMm,
  } = layout;
  const { whiteKeys, blackKeys, midiMin, midiMax } = getKeyboardSpec(layout.keyboardSize);

  const markerMargin = 4;
  const topMarkerY = kbY;
  const bottomMarkerY = kbY + keyboardHeightMm - markerSizeMm;
  const rightMarkerX = totalWidthMm - markerMargin - markerSizeMm;

  const scaleBarX0 = totalWidthMm / 2 - 50;
  const scaleBarY = kbY + keyboardHeightMm + 9;

  return (
    <>
      <rect x="0" y="0" width={totalWidthMm} height={totalHeightMm} fill="#FFFFFF" />

      {/* Header */}
      <text
        x={totalWidthMm / 2}
        y="9.5"
        textAnchor="middle"
        fontSize="6"
        fontWeight="700"
        fontFamily="sans-serif"
        fill="#0F172A"
      >
        PaperPiano CV — {layout.keyboardSize} Tasten ({midiToNoteName(midiMin)}–{midiToNoteName(midiMax)}) · Klaviatur-Länge: {keyboardLengthMm} mm (Tastenbreite {whiteKeyWidthMm.toFixed(1)} mm)
      </text>
      <text
        x={totalWidthMm / 2}
        y="15.5"
        textAnchor="middle"
        fontSize="4"
        fontFamily="monospace"
        fill="#475569"
      >
        Maßstab 1:1 (100 % ohne „An Seite anpassen“ drucken) · Gesamt: {totalWidthMm} × {totalHeightMm} mm · OpenCV DICT_4X4_50
      </text>

      {/* Four ArUco corner markers */}
      <ArucoSvgMarker id={0} x={markerMargin} y={topMarkerY} size={markerSizeMm} />
      <ArucoSvgMarker id={1} x={rightMarkerX} y={topMarkerY} size={markerSizeMm} />
      <ArucoSvgMarker id={2} x={rightMarkerX} y={bottomMarkerY} size={markerSizeMm} />
      <ArucoSvgMarker id={3} x={markerMargin} y={bottomMarkerY} size={markerSizeMm} />

      {/* Outer keyboard frame */}
      <rect
        x={kbX}
        y={kbY}
        width={keyboardLengthMm}
        height={keyboardHeightMm}
        fill="#FFFFFF"
        stroke="#0F172A"
        strokeWidth="0.9"
      />

      {/* White keys */}
      {whiteKeys.map((key) => {
        const x = kbX + key.u0 * keyboardLengthMm;
        const w = (key.u1 - key.u0) * keyboardLengthMm;
        return (
          <g key={key.midi}>
            <rect
              x={x}
              y={kbY}
              width={w}
              height={keyboardHeightMm}
              fill="#FFFFFF"
              stroke="#0F172A"
              strokeWidth="0.5"
            />
            {key.midi % 12 === 0 && (
              <text
                x={x + w / 2}
                y={kbY + keyboardHeightMm - 5.5}
                textAnchor="middle"
                fontSize={Math.max(4.5, Math.min(6.5, whiteKeyWidthMm * 0.35))}
                fontWeight="600"
                fontFamily="monospace"
                fill="#334155"
              >
                {key.name}
              </text>
            )}
          </g>
        );
      })}

      {/* Black keys */}
      {blackKeys.map((key) => {
        const x = kbX + key.u0 * keyboardLengthMm;
        const w = (key.u1 - key.u0) * keyboardLengthMm;
        const h = key.v1 * keyboardHeightMm;
        return (
          <rect
            key={key.midi}
            x={x}
            y={kbY}
            width={w}
            height={h}
            fill="#0F172A"
          />
        );
      })}

      {/* 100 mm physical verification ruler */}
      <line x1={scaleBarX0} y1={scaleBarY} x2={scaleBarX0 + 100} y2={scaleBarY} stroke="#0F172A" strokeWidth="0.7" />
      <line x1={scaleBarX0} y1={scaleBarY - 2.5} x2={scaleBarX0} y2={scaleBarY + 2.5} stroke="#0F172A" strokeWidth="0.7" />
      <line x1={scaleBarX0 + 100} y1={scaleBarY - 2.5} x2={scaleBarX0 + 100} y2={scaleBarY + 2.5} stroke="#0F172A" strokeWidth="0.7" />
      <text
        x={totalWidthMm / 2}
        y={scaleBarY + 6.5}
        textAnchor="middle"
        fontSize="4"
        fontFamily="monospace"
        fill="#475569"
      >
        Kontrollmaßstab: exakt 100 mm (nach dem Drucken mit Lineal prüfen)
      </text>

      {/* Optional cut & glue alignment guides for multi-page poster printing */}
      {showTileGuides && tiles.length > 1 &&
        tiles.slice(1).map((tile) => {
          const cutX = tile.xOffsetMm + overlapMm / 2;
          return (
            <g key={`tile-guide-${tile.index}`}>
              <line
                x1={cutX}
                y1={2}
                x2={cutX}
                y2={totalHeightMm - 2}
                stroke="#0284C7"
                strokeWidth="0.55"
                strokeDasharray="3 2.5"
              />
              <text
                x={cutX + 2}
                y={kbY + keyboardHeightMm + 7}
                fontSize="3.8"
                fontFamily="monospace"
                fill="#0284C7"
              >
                Klebemarke {tile.index}/{tile.index + 1}
              </text>
            </g>
          );
        })}
    </>
  );
}

export const PrintableTemplateView: React.FC<{
  keyboardSize: KeyboardSize;
  onKeyboardSizeChange: (size: KeyboardSize) => void;
}> = ({ keyboardSize, onKeyboardSizeChange }) => {
  const presets = getKeyboardLengthPresets(keyboardSize);
  const defaultLength = presets[presets.length - 1].mm;
  const [lengths, setLengths] = useState<Partial<Record<KeyboardSize, string>>>({});
  const lengthInput = lengths[keyboardSize] ?? String(defaultLength);
  const setLengthInput = (length: string) => setLengths((current) => ({ ...current, [keyboardSize]: length }));
  const [paperFormat, setPaperFormat] = useState<PaperFormat>('A4');
  const svgRef = useRef<SVGSVGElement | null>(null);

  const parsedLength = Number(lengthInput);
  const layout = useMemo(
    () => computePrintLayout(lengthInput.trim() && Number.isFinite(parsedLength) ? parsedLength : defaultLength, paperFormat, 12, keyboardSize),
    [lengthInput, parsedLength, defaultLength, paperFormat, keyboardSize]
  );

  const handleSelectPreset = (mm: number) => {
    setLengthInput(String(mm));
    if (mm <= 360) setPaperFormat('A3');
  };

  const getInnerSvgMarkup = (): string | null => {
    const svgEl = svgRef.current;
    if (!svgEl) return null;
    const serializer = new XMLSerializer();
    return Array.from(svgEl.childNodes)
      .map((node) => serializer.serializeToString(node))
      .join('\n');
  };

  const triggerBlobDownload = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Exports all tiled 1:1 mm SVG pages as a ZIP (when > 1 sheet) or direct 1:1 SVG (when 1 sheet)
  const handleDownloadTiledSvgBundle = () => {
    const innerMarkup = getInnerSvgMarkup();
    if (!innerMarkup) return;

    const tileFiles = buildAllTileSvgFiles(layout, innerMarkup);
    if (tileFiles.length === 1) {
      const file = tileFiles[0];
      triggerBlobDownload(
        new Blob([file.svgContent], { type: 'image/svg+xml;charset=utf-8' }),
        file.fileName
      );
      return;
    }

    // Multi-page: bundle each sheet as its own 1:1 mm SVG file + full plotter SVG
    const plotterSvg = buildFullPlotterSvg(layout, innerMarkup);
    const zipBytes = buildZipArchive([
      ...tileFiles.map((f) => ({ path: f.fileName, content: f.svgContent })),
      {
        path: `Plotter-Gesamtbahn-${layout.keyboardLengthMm}mm.svg`,
        content: plotterSvg,
      },
    ]);
    triggerBlobDownload(
      new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' }),
      `PaperPiano-${keyboardSize}Tasten-${layout.keyboardLengthMm}mm-${layout.tiles.length}x${layout.paper.format}-SVG.zip`
    );
  };

  const handleDownloadSingleTileSvg = (tile: PrintTile) => {
    const innerMarkup = getInnerSvgMarkup();
    if (!innerMarkup) return;
    const files = buildAllTileSvgFiles(layout, innerMarkup);
    const target = files.find((f) => f.tileIndex === tile.index);
    if (!target) return;
    triggerBlobDownload(
      new Blob([target.svgContent], { type: 'image/svg+xml;charset=utf-8' }),
      target.fileName
    );
  };

  const handleDownloadFullPlotterSvg = () => {
    const innerMarkup = getInnerSvgMarkup();
    if (!innerMarkup) return;
    const plotterSvg = buildFullPlotterSvg(layout, innerMarkup);
    triggerBlobDownload(
      new Blob([plotterSvg], { type: 'image/svg+xml;charset=utf-8' }),
      `PaperPiano-${keyboardSize}Tasten-${layout.keyboardLengthMm}mm-Gesamtbahn.svg`
    );
  };

  return (
    <>
      {/* Screen Interactive Preview & Millimeter Configurator */}
      <div className="no-print flex-1 overflow-y-auto px-4 sm:px-6 py-5">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* Header & Primary Print/Download Actions */}
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
            <div className="space-y-1">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
                1:1-Druckvorlage nach Wunsch-Länge (mm)
              </h1>
              <p className="text-xs sm:text-sm text-slate-400">
                Exakte Millimeter-Ausgabe für {keyboardSize} Tasten mit OpenCV ArUco-Markern (IDs 0–3) &amp; automatischer Seitenaufteilung.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleDownloadTiledSvgBundle}
                className="inline-flex items-center gap-2 rounded-xl border border-white/[0.1] bg-white/[0.05] px-4 py-2 text-xs font-medium text-slate-100 hover:border-sky-400/50 hover:bg-white/[0.09] transition-all whitespace-nowrap shrink-0"
              >
                {layout.tiles.length > 1 ? (
                  <FolderArchive className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                )}
                {layout.tiles.length > 1
                  ? `${layout.tiles.length}× ${paperFormat} SVG-Seiten (.zip)`
                  : `1:1 SVG (${paperFormat})`}
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-sky-400 to-blue-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-[0_0_20px_rgba(56,189,248,0.24)] hover:brightness-110 transition-all whitespace-nowrap shrink-0"
              >
                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                {layout.tiles.length > 1
                  ? `1:1 drucken (${layout.tiles.length}× ${paperFormat})`
                  : `1:1 drucken (1× ${paperFormat})`}
              </button>
            </div>
          </div>

          {/* Millimeter Controls Bar */}
          <section
            aria-label="Druckmaße konfigurieren"
            className="studio-glass flex flex-wrap items-center gap-4 rounded-2xl border border-white/[0.08] px-4 py-3.5"
          >
            <div className="studio-segment" role="group" aria-label="Tastenanzahl der Vorlage">
              {([61, 88] as const).map((size) => (
                <button type="button" key={size} aria-pressed={keyboardSize === size} onClick={() => onKeyboardSizeChange(size)}>
                  {size} Tasten
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2.5">
              <label htmlFor="keyboard-length-mm" className="text-xs font-medium text-slate-200 whitespace-nowrap">
                Klaviatur-Länge (mm)
              </label>
              <input
                id="keyboard-length-mm"
                type="number"
                min={MIN_KEYBOARD_LENGTH_MM}
                max={MAX_KEYBOARD_LENGTH_MM}
                step={1}
                value={lengthInput}
                onChange={(e) => setLengthInput(e.target.value)}
                onBlur={() => setLengthInput(String(layout.keyboardLengthMm))}
                className="h-8 w-24 rounded-lg border border-white/[0.1] bg-[#04060B] px-2.5 font-mono text-xs tabular-nums text-sky-200 focus:border-sky-400 focus:outline-none"
              />
              <input
                type="range"
                aria-label="Klaviatur-Länge in Millimetern"
                min={MIN_KEYBOARD_LENGTH_MM}
                max={MAX_KEYBOARD_LENGTH_MM}
                step={2}
                value={layout.keyboardLengthMm}
                onChange={(e) => setLengthInput(e.target.value)}
                className="studio-slider w-28 sm:w-36"
              />
            </div>

            <div className="h-5 w-px bg-white/[0.08] hidden lg:block" aria-hidden="true" />

            {/* Quick length presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              {presets.map((preset) => {
                const active = layout.keyboardLengthMm === preset.mm;
                return (
                  <button
                    key={preset.mm}
                    type="button"
                    onClick={() => handleSelectPreset(preset.mm)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs transition-all whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-sky-400/50 bg-sky-400/15 text-sky-100 font-medium'
                        : 'border-white/[0.08] bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    {preset.label} · {preset.mm} mm
                  </button>
                );
              })}
            </div>

            <div className="h-5 w-px bg-white/[0.08] hidden xl:block" aria-hidden="true" />

            {/* Printer paper size selector */}
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-slate-400">Druckpapier:</span>
              <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
                {(['A4', 'A3'] as PaperFormat[]).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setPaperFormat(fmt)}
                    aria-pressed={paperFormat === fmt}
                    className={`rounded-md px-2.5 py-1 font-mono text-xs transition-all ${
                      paperFormat === fmt
                        ? 'bg-sky-400/20 text-sky-100 font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            {/* Calculated physical dimensions readout */}
            <div
              data-testid="print-dimensions-readout"
              className="ml-auto flex flex-wrap items-center gap-2.5 font-mono text-xs tabular-nums text-slate-300"
            >
              <span>Taste: {layout.whiteKeyWidthMm.toFixed(1)} mm</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span>Blattmaß: {layout.totalWidthMm} × {layout.totalHeightMm} mm</span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="text-sky-300 font-semibold">
                {layout.tiles.length} {layout.tiles.length === 1 ? 'Seite' : 'Seiten'} ({paperFormat})
              </span>
            </div>
          </section>

          {/* Scaled Full-Width Vector Preview */}
          <div className="studio-glass rounded-2xl border border-white/[0.08] p-5 flex justify-center overflow-x-auto">
            <svg
              ref={svgRef}
              xmlns="http://www.w3.org/2000/svg"
              viewBox={`0 0 ${layout.totalWidthMm} ${layout.totalHeightMm}`}
              className="max-h-[48vh] w-full rounded-xl border border-white/10 bg-white shadow-xl"
              role="img"
              aria-label={`Druckbare ${keyboardSize}-Tasten-Klaviatur mit ${layout.keyboardLengthMm} mm Länge und ArUco-Markern`}
            >
              <KeyboardTemplateContent layout={layout} showTileGuides={true} />
            </svg>
          </div>

          {/* Individual Multi-Page SVG Files Bar (when split across >= 2 sheets) */}
          {layout.tiles.length > 1 && (
            <section
              aria-label="Einzelne SVG-Druckseiten herunterladen"
              className="studio-glass rounded-2xl border border-white/[0.08] px-4 py-3.5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-medium text-slate-100">
                  Einzelne 1:1-SVG-Dateien zum Zusammenkleben ({layout.tiles.length}× {paperFormat} Querformat · {layout.overlapMm} mm Kleberand)
                </div>
                <button
                  type="button"
                  onClick={handleDownloadFullPlotterSvg}
                  className="text-[11px] font-mono text-slate-400 hover:text-sky-300 underline underline-offset-2 transition-colors"
                >
                  Oder Gesamt-SVG für Plotter ({layout.totalWidthMm} mm)
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {layout.tiles.map((tile) => (
                  <button
                    key={tile.index}
                    type="button"
                    onClick={() => handleDownloadSingleTileSvg(tile)}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-left hover:border-sky-400/50 hover:bg-white/[0.07] transition-all"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                        <FileCode2 className="h-3.5 w-3.5 text-sky-300 shrink-0" aria-hidden="true" />
                        Seite {tile.index + 1} von {tile.total} (.svg)
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-400">
                        {paperFormat} ({layout.paper.widthMm}×{layout.paper.heightMm} mm) · {Math.round(tile.xOffsetMm)}–{Math.round(tile.xOffsetMm + tile.sliceWidthMm)} mm
                      </div>
                    </div>
                    <Download className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Tiling & Printing Instructions */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs text-slate-400">
            <div className="border-t border-slate-800 pt-3">
              <p className="font-semibold text-slate-200">01. Exakt 100 % Skalierung im Druckdialog</p>
              <p className="mt-1 leading-relaxed">
                Im Druckdialog „Tatsächliche Größe / 100 %“ wählen und „An Seite anpassen“ deaktivieren. Unten ist ein 100-mm-Kontrollmaßstab aufgedruckt.
              </p>
            </div>
            <div className="border-t border-slate-800 pt-3">
              <p className="font-semibold text-slate-200">02. Einzelne SVG-Seiten ({layout.tiles.length}× {paperFormat} Querformat)</p>
              <p className="mt-1 leading-relaxed">
                Bei {layout.keyboardLengthMm} mm erhältst du {layout.tiles.length} fertige {paperFormat}-SVG-Dateien (als ZIP oder einzeln) mit exakten Seitenmaßen ({layout.paper.widthMm}×{layout.paper.heightMm} mm), Schnittmarken und {layout.overlapMm} mm Kleberand.
              </p>
            </div>
            <div className="border-t border-slate-800 pt-3">
              <p className="font-semibold text-slate-200">03. Plotter / Copyshop (Gesamt-SVG)</p>
              <p className="mt-1 leading-relaxed">
                Zusätzlich liegt im ZIP-Archiv die ungeteilte Gesamt-SVG ({layout.totalWidthMm} × {layout.totalHeightMm} mm) für nahtlosen Großformatdruck auf einer Bahn bei.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Print-only 1:1 Millimeter Tiled Output (renders exact mm dimensions on A4/A3 landscape sheets) */}
      <div className="print-only">
        <style>{`@page { size: ${paperFormat} landscape; margin: ${layout.paper.marginMm}mm; }`}</style>
        {layout.tiles.map((tile) => (
          <div
            key={tile.index}
            className="print-tile-page"
            style={{
              width: `${tile.sliceWidthMm}mm`,
              height: `${layout.totalHeightMm}mm`,
              pageBreakAfter: tile.index < tile.total - 1 ? 'always' : 'auto',
              breakAfter: tile.index < tile.total - 1 ? 'page' : 'auto',
            }}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width={`${tile.sliceWidthMm}mm`}
              height={`${layout.totalHeightMm}mm`}
              viewBox={tile.viewBox}
            >
              <KeyboardTemplateContent layout={layout} showTileGuides={true} />
            </svg>
          </div>
        ))}
      </div>
    </>
  );
};
