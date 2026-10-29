import type { PrintTrimSize } from "./compile";
import { printGeometry } from "./compile";

/** KDP / Ingram standard bleed — 0.125″. */
export const BLEED_PT = 9;

/** Extra slug outside bleed so crop marks have room. */
export const CROP_SLUG_PT = 18;

/** Crop mark tick length. */
export const CROP_MARK_PT = 14;

export type PrintPaper = "white" | "cream";

/**
 * Rough interior page count for spine width — trade ~250–280 wpp + front matter.
 * Always even (paperback signatures). Override in publish meta when known.
 */
export function estimatePrintPageCount(
  wordCount: number,
  trim: PrintTrimSize,
): number {
  const wpp = trim === "6x9" ? 280 : trim === "5.5x8.5" ? 250 : 220;
  let pages = Math.ceil(Math.max(0, wordCount) / wpp) + 4;
  if (pages % 2 === 1) pages += 1;
  return Math.max(24, pages);
}

/** KDP paperback spine width in inches (white / cream stock). */
export function spineWidthInches(
  pageCount: number,
  paper: PrintPaper = "white",
): number {
  const perPage = paper === "cream" ? 0.0025 : 0.002252;
  return Math.max(0.06, pageCount * perPage);
}

export function spineWidthPt(
  pageCount: number,
  paper: PrintPaper = "white",
): number {
  return spineWidthInches(pageCount, paper) * 72;
}

/** Flat cover wrap geometry in points (outside view: back | spine | front). */
export function coverWrapGeometry(
  trim: PrintTrimSize,
  pageCount: number,
  paper: PrintPaper = "white",
  withBleed = true,
  withCropMarks = true,
) {
  const g = printGeometry(trim);
  const bleed = withBleed ? BLEED_PT : 0;
  const slug = withCropMarks ? CROP_SLUG_PT : 0;
  const spine = spineWidthPt(pageCount, paper);

  const trimPanelW = g.width;
  const trimPanelH = g.height;
  const liveW = trimPanelW * 2 + spine;
  const liveH = trimPanelH;

  return {
    trim,
    pageCount,
    paper,
    spine,
    bleed,
    slug,
    trimPanelW,
    trimPanelH,
    /** Content / bleed box width (no slug). */
    sheetW: liveW + bleed * 2,
    sheetH: liveH + bleed * 2,
    /** Full PDF media including crop-mark slug. */
    mediaW: liveW + bleed * 2 + slug * 2,
    mediaH: liveH + bleed * 2 + slug * 2,
    /** Origin of the bleed box inside the media. */
    originX: slug,
    originY: slug,
    /** Back panel trim origin (inside bleed box). */
    backX: bleed,
    backY: bleed,
    spineX: bleed + trimPanelW,
    frontX: bleed + trimPanelW + spine,
    frontY: bleed,
  };
}

/**
 * Draw crop marks at the four corners of a trim rectangle.
 * Marks sit in the slug, just outside the bleed edge when present.
 */
export function drawCropMarks(
  doc: {
    setDrawColor: (r: number, g: number, b: number) => void;
    setLineWidth: (w: number) => void;
    line: (x1: number, y1: number, x2: number, y2: number) => void;
  },
  trimX: number,
  trimY: number,
  trimW: number,
  trimH: number,
  bleed: number,
) {
  const gap = Math.max(2, bleed * 0.35);
  const len = CROP_MARK_PT;
  doc.setDrawColor(40, 40, 40);
  doc.setLineWidth(0.4);

  const corners: Array<[number, number]> = [
    [trimX, trimY],
    [trimX + trimW, trimY],
    [trimX, trimY + trimH],
    [trimX + trimW, trimY + trimH],
  ];

  for (const [cx, cy] of corners) {
    const left = cx <= trimX + 1;
    const top = cy <= trimY + 1;
    // Horizontal tick
    doc.line(
      left ? cx - bleed - gap - len : cx + bleed + gap,
      cy,
      left ? cx - bleed - gap : cx + bleed + gap + len,
      cy,
    );
    // Vertical tick
    doc.line(
      cx,
      top ? cy - bleed - gap - len : cy + bleed + gap,
      cx,
      top ? cy - bleed - gap : cy + bleed + gap + len,
    );
  }
}
