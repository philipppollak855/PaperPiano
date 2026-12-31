import { getKeyboardSpec, type KeyboardSize } from './keyboardGeometry';

export type PaperFormat = 'A4' | 'A3';

export interface PaperSpec {
  format: PaperFormat;
  /** Landscape width in mm */
  widthMm: number;
  /** Landscape height in mm */
  heightMm: number;
  /** Printable margin per side in mm */
  marginMm: number;
}

export const PAPER_SPECS: Record<PaperFormat, PaperSpec> = {
  A4: { format: 'A4', widthMm: 297, heightMm: 210, marginMm: 10 },
  A3: { format: 'A3', widthMm: 420, heightMm: 297, marginMm: 10 },
};

export interface PrintTile {
  index: number;
  total: number;
  /** Slice origin in full-template mm coordinates */
  xOffsetMm: number;
  /** Slice width in mm */
  sliceWidthMm: number;
  /** SVG viewBox string covering this tile */
  viewBox: string;
}

export interface PrintLayoutSpec {
  keyboardSize: KeyboardSize;
  whiteKeyCount: number;
  keyboardLengthMm: number;
  whiteKeyWidthMm: number;
  keyboardHeightMm: number;
  markerSizeMm: number;
  /** Keyboard rectangle origin in total SVG mm coordinates */
  kbX: number;
  kbY: number;
  totalWidthMm: number;
  totalHeightMm: number;
  paper: PaperSpec;
  overlapMm: number;
  tiles: PrintTile[];
}

export const KEYBOARD_LENGTH_PRESETS: readonly { label: string; mm: number; note: string }[] = [
  { label: 'A3-Einzelblatt', mm: 348, note: '9.7 mm/Taste · 1× A3' },
  { label: 'Tisch-Kompakt', mm: 600, note: '16.7 mm/Taste · 3× A4' },
  { label: 'Original-Flügel 1:1', mm: 846, note: '23.5 mm/Taste · 4× A4' },
];

const KEYBOARD_LENGTH_PRESETS_88: typeof KEYBOARD_LENGTH_PRESETS = [
  { label: 'A3-Einzelblatt', mm: 348, note: '6.7 mm/Taste · 1× A3' },
  { label: 'Tisch-Kompakt', mm: 850, note: '16.3 mm/Taste · 4× A4' },
  { label: 'Original-Flügel 1:1', mm: 1222, note: '23.5 mm/Taste · 5× A4' },
];

export function getKeyboardLengthPresets(size: KeyboardSize): typeof KEYBOARD_LENGTH_PRESETS {
  return size === 88 ? KEYBOARD_LENGTH_PRESETS_88 : KEYBOARD_LENGTH_PRESETS;
}

export const MIN_KEYBOARD_LENGTH_MM = 200;
export const MAX_KEYBOARD_LENGTH_MM = 1500;

/**
 * Computes exact 1:1 millimeter layout geometry and multi-page A4/A3 poster tiles
 * for a user-specified keyboard length in millimeters.
 */
export function computePrintLayout(
  rawLengthMm: number,
  paperFormat: PaperFormat = 'A4',
  overlapMm = 12,
  keyboardSize: KeyboardSize = 61
): PrintLayoutSpec {
  const safeInput = Number.isFinite(rawLengthMm) ? rawLengthMm : 348;
  const keyboardLengthMm = Math.round(
    Math.min(MAX_KEYBOARD_LENGTH_MM, Math.max(MIN_KEYBOARD_LENGTH_MM, safeInput))
  );

  const paper = PAPER_SPECS[paperFormat];
  const { whiteKeyCount } = getKeyboardSpec(keyboardSize);
  const whiteKeyWidthMm = keyboardLengthMm / whiteKeyCount;

  // Real grand piano white key length is ~150 mm at 23.5 mm key width (ratio ~6.38).
  // Clamp gracefully so compact A3 prints remain easy to press and fit vertically on A4/A3.
  const maxUsableHeight = paper.heightMm - paper.marginMm * 2;
  const rawKbHeight = Math.round(Math.max(105, Math.min(155, whiteKeyWidthMm * 6.4)));
  const markerSizeMm = Math.round(Math.max(18, Math.min(28, rawKbHeight * 0.16)));

  const headerBandMm = 18;
  const footerBandMm = 18;
  const sideMarginMm = markerSizeMm + 7;
  const kbY = headerBandMm + 4;

  // Ensure total height fits comfortably inside one landscape paper height
  const keyboardHeightMm = Math.min(
    rawKbHeight,
    Math.max(90, maxUsableHeight - kbY - footerBandMm)
  );

  const kbX = sideMarginMm;
  const totalWidthMm = Math.round(keyboardLengthMm + sideMarginMm * 2);
  const totalHeightMm = Math.round(kbY + keyboardHeightMm + footerBandMm);

  const printableW = paper.widthMm - paper.marginMm * 2;
  const stepW = Math.max(40, printableW - overlapMm);

  const tiles: PrintTile[] = [];
  if (totalWidthMm <= printableW) {
    tiles.push({
      index: 0,
      total: 1,
      xOffsetMm: 0,
      sliceWidthMm: totalWidthMm,
      viewBox: `0 0 ${totalWidthMm} ${totalHeightMm}`,
    });
  } else {
    const count = Math.ceil((totalWidthMm - overlapMm) / stepW);
    for (let i = 0; i < count; i++) {
      const xOffsetMm = i * stepW;
      const sliceWidthMm = Math.min(printableW, totalWidthMm - xOffsetMm);
      tiles.push({
        index: i,
        total: count,
        xOffsetMm,
        sliceWidthMm,
        viewBox: `${xOffsetMm} 0 ${sliceWidthMm} ${totalHeightMm}`,
      });
    }
  }

  return {
    keyboardSize,
    whiteKeyCount,
    keyboardLengthMm,
    whiteKeyWidthMm,
    keyboardHeightMm,
    markerSizeMm,
    kbX,
    kbY,
    totalWidthMm,
    totalHeightMm,
    paper,
    overlapMm,
    tiles,
  };
}

export interface TileSvgFile {
  fileName: string;
  tileIndex: number;
  totalTiles: number;
  svgContent: string;
}

/**
 * Generates a standalone 1:1 millimeter print-ready SVG document sized to the exact
 * physical paper sheet (e.g. 420mm x 297mm for A3 landscape or 297mm x 210mm for A4 landscape),
 * containing one clipped tile slice with corner crop marks and glue-overlap guides.
 */
export function buildTiledPageSvg(
  layout: PrintLayoutSpec,
  tile: PrintTile,
  innerContentMarkup: string
): string {
  const { paper, totalHeightMm, overlapMm, keyboardLengthMm, keyboardSize } = layout;
  const printableW = paper.widthMm - paper.marginMm * 2;
  const offsetX = Number((paper.marginMm + Math.max(0, (printableW - tile.sliceWidthMm) / 2)).toFixed(2));
  const offsetY = Number(Math.max(paper.marginMm, (paper.heightMm - totalHeightMm) / 2).toFixed(2));
  const sliceW = Number(tile.sliceWidthMm.toFixed(2));
  const clipId = `paperpiano-tile-clip-${tile.index}`;

  const cropLen = 4;
  const hasLeftNeighbor = tile.index > 0;
  const hasRightNeighbor = tile.index < tile.total - 1;

  const leftOverlapMarkup = hasLeftNeighbor
    ? `
  <rect x="${offsetX}" y="${offsetY}" width="${overlapMm}" height="${totalHeightMm}" fill="#0284C7" fill-opacity="0.06" />
  <line x1="${(offsetX + overlapMm / 2).toFixed(2)}" y1="${Math.max(4, offsetY - 4).toFixed(2)}" x2="${(offsetX + overlapMm / 2).toFixed(2)}" y2="${Math.min(paper.heightMm - 4, offsetY + totalHeightMm + 4).toFixed(2)}" stroke="#0284C7" stroke-width="0.45" stroke-dasharray="3 2" />
  <text x="${(offsetX + 1.5).toFixed(2)}" y="${Math.max(7, offsetY - 2).toFixed(2)}" font-size="3.4" font-family="monospace" fill="#0369A1">← Kleberand ${overlapMm} mm (an Seite ${tile.index} anlegen)</text>`
    : '';

  const rightOverlapX = offsetX + sliceW - overlapMm;
  const rightOverlapMarkup = hasRightNeighbor
    ? `
  <rect x="${rightOverlapX.toFixed(2)}" y="${offsetY}" width="${overlapMm}" height="${totalHeightMm}" fill="#0284C7" fill-opacity="0.06" />
  <line x1="${(offsetX + sliceW - overlapMm / 2).toFixed(2)}" y1="${Math.max(4, offsetY - 4).toFixed(2)}" x2="${(offsetX + sliceW - overlapMm / 2).toFixed(2)}" y2="${Math.min(paper.heightMm - 4, offsetY + totalHeightMm + 4).toFixed(2)}" stroke="#0284C7" stroke-width="0.45" stroke-dasharray="3 2" />
  <text x="${(offsetX + sliceW - 1.5).toFixed(2)}" y="${Math.max(7, offsetY - 2).toFixed(2)}" text-anchor="end" font-size="3.4" font-family="monospace" fill="#0369A1">Kleberand ${overlapMm} mm (Seite ${tile.index + 2} hier aufkleben) →</text>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${paper.widthMm}mm" height="${paper.heightMm}mm" viewBox="0 0 ${paper.widthMm} ${paper.heightMm}">
  <rect x="0" y="0" width="${paper.widthMm}" height="${paper.heightMm}" fill="#FFFFFF" />
  <text x="${paper.marginMm}" y="7" font-size="4.2" font-weight="700" font-family="sans-serif" fill="#0F172A">PaperPiano CV · ${keyboardSize} Tasten · Seite ${tile.index + 1} von ${tile.total} · ${paper.format} Querformat (100 % Maßstab)</text>
  <text x="${paper.widthMm - paper.marginMm}" y="12" text-anchor="end" font-size="3.8" font-family="monospace" fill="#475569">Klaviatur ${keyboardLengthMm} mm · Ausschnitt ${Math.round(tile.xOffsetMm)}–${Math.round(tile.xOffsetMm + tile.sliceWidthMm)} mm</text>
  <defs>
    <clipPath id="${clipId}">
      <rect x="0" y="0" width="${sliceW}" height="${totalHeightMm}" />
    </clipPath>
  </defs>
  <svg x="${offsetX}" y="${offsetY}" width="${sliceW}" height="${totalHeightMm}" viewBox="${tile.viewBox}" clip-path="url(#${clipId})">
    ${innerContentMarkup}
  </svg>${leftOverlapMarkup}${rightOverlapMarkup}
  <g stroke="#64748B" stroke-width="0.35" fill="none">
    <path d="M ${(offsetX - cropLen).toFixed(2)} ${offsetY} H ${offsetX} M ${offsetX} ${(offsetY - cropLen).toFixed(2)} V ${offsetY}" />
    <path d="M ${(offsetX + sliceW).toFixed(2)} ${offsetY} H ${(offsetX + sliceW + cropLen).toFixed(2)} M ${(offsetX + sliceW).toFixed(2)} ${(offsetY - cropLen).toFixed(2)} V ${offsetY}" />
    <path d="M ${(offsetX - cropLen).toFixed(2)} ${(offsetY + totalHeightMm).toFixed(2)} H ${offsetX} M ${offsetX} ${(offsetY + totalHeightMm).toFixed(2)} V ${(offsetY + totalHeightMm + cropLen).toFixed(2)}" />
    <path d="M ${(offsetX + sliceW).toFixed(2)} ${(offsetY + totalHeightMm).toFixed(2)} H ${(offsetX + sliceW + cropLen).toFixed(2)} M ${(offsetX + sliceW).toFixed(2)} ${(offsetY + totalHeightMm).toFixed(2)} V ${(offsetY + totalHeightMm + cropLen).toFixed(2)}" />
  </g>
  <text x="${paper.widthMm / 2}" y="${paper.heightMm - 4.5}" text-anchor="middle" font-size="3.6" font-family="monospace" fill="#475569">Ohne Skalierung (100 % / Tatsächliche Größe) auf ${paper.format} Querformat drucken${tile.total > 1 ? ` · Blatt ${tile.index + 1}/${tile.total} an der blauen Linie zusammenkleben` : ''}</text>
</svg>`;
}

/**
 * Generates the single un-tiled full-width 1:1 millimeter SVG for copyshop/plotter banners.
 */
export function buildFullPlotterSvg(
  layout: PrintLayoutSpec,
  innerContentMarkup: string
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${layout.totalWidthMm}mm" height="${layout.totalHeightMm}mm" viewBox="0 0 ${layout.totalWidthMm} ${layout.totalHeightMm}">
  ${innerContentMarkup}
</svg>`;
}

/**
 * Returns one standalone 1:1 mm SVG file per print sheet (e.g., 2x A3 -> 2 separate SVG files).
 */
export function buildAllTileSvgFiles(
  layout: PrintLayoutSpec,
  innerContentMarkup: string
): TileSvgFile[] {
  return layout.tiles.map((tile) => ({
    fileName:
      tile.total === 1
        ? `PaperPiano-${layout.keyboardSize}Tasten-${layout.keyboardLengthMm}mm-${layout.paper.format}.svg`
        : `PaperPiano-${layout.keyboardSize}Tasten-${layout.keyboardLengthMm}mm-${layout.paper.format}-Seite-${tile.index + 1}-von-${tile.total}.svg`,
    tileIndex: tile.index,
    totalTiles: tile.total,
    svgContent: buildTiledPageSvg(layout, tile, innerContentMarkup),
  }));
}
