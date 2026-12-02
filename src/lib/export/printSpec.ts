import {
  printGeometry,
  TRIM_INCHES,
  type PrintTrimSize,
} from "./compile";

/** KDP / Ingram standard bleed — 0.125″. */
export const BLEED_IN = 0.125;
export const BLEED_PT = BLEED_IN * 72; // 9pt

export {
  kdpInsideMarginInches,
  kdpInsideMarginPt,
} from "./compile";

/** Extra slug outside bleed — legacy; interiors never expand MediaBox with this. */
export const CROP_SLUG_PT = 18;

/** Crop mark tick length. */
export const CROP_MARK_PT = 14;

export type PrintPaper = "white" | "cream";

export { TRIM_INCHES };

/**
 * KDP interior page size (MediaBox).
 * No bleed → exact trim.
 * With bleed → +0.125″ on the outside edge only (not the gutter), +0.125″ top and bottom.
 * @see https://kdp.amazon.com/en_US/help/topic/GVBQ3CMEQW3W2VL6
 */
export function interiorPageSizeInches(
  trim: PrintTrimSize,
  withBleed: boolean,
): { width: number; height: number } {
  const t = TRIM_INCHES[trim];
  if (!withBleed) return { width: t.width, height: t.height };
  return {
    width: t.width + BLEED_IN,
    height: t.height + BLEED_IN * 2,
  };
}

export function interiorPageSizePt(
  trim: PrintTrimSize,
  withBleed: boolean,
): { width: number; height: number } {
  const inches = interiorPageSizeInches(trim, withBleed);
  return {
    width: inches.width * 72,
    height: inches.height * 72,
  };
}

/** Short label for Export UI — e.g. "5.625×8.75″". */
export function interiorPageSizeLabel(
  trim: PrintTrimSize,
  withBleed: boolean,
): string {
  const { width, height } = interiorPageSizeInches(trim, withBleed);
  const fmt = (n: number) =>
    Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
  return `${fmt(width)}×${fmt(height)}″`;
}

/** @deprecated Prefer estimatePrintPageCount(book, options) from compile. */
export { estimatePrintPageCount } from "./compile";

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

/**
 * Flat cover wrap geometry in points (outside view: back | spine | front).
 * Covers use bleed on all four sides. MediaBox = live area + bleed (no slug)
 * so uploads match KDP / Ingram cover calculators.
 */
export function coverWrapGeometry(
  trim: PrintTrimSize,
  pageCount: number,
  paper: PrintPaper = "white",
  withBleed = true,
  withCropMarks = false,
) {
  const g = printGeometry(trim);
  const bleed = withBleed ? BLEED_PT : 0;
  const spine = spineWidthPt(pageCount, paper);

  const trimPanelW = g.width;
  const trimPanelH = g.height;
  const liveW = trimPanelW * 2 + spine;
  const liveH = trimPanelH;
  const sheetW = liveW + bleed * 2;
  const sheetH = liveH + bleed * 2;

  return {
    trim,
    pageCount,
    paper,
    spine,
    bleed,
    slug: 0,
    wantCropMarks: withCropMarks,
    trimPanelW,
    trimPanelH,
    sheetW,
    sheetH,
    mediaW: sheetW,
    mediaH: sheetH,
    originX: 0,
    originY: 0,
    backX: bleed,
    backY: bleed,
    spineX: bleed + trimPanelW,
    frontX: bleed + trimPanelW + spine,
    frontY: bleed,
  };
}

/**
 * Draw crop marks at the four corners of a trim rectangle.
 * When `inBleed` is true, ticks stay inside the bleed zone (KDP page boxes).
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
  inBleed = false,
) {
  const gap = Math.max(1.5, bleed * 0.2);
  const len = inBleed
    ? Math.max(4, Math.min(CROP_MARK_PT, bleed - gap - 1))
    : CROP_MARK_PT;
  if (len < 3) return;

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
    if (inBleed) {
      doc.line(
        left ? cx - bleed + gap : cx + gap,
        cy,
        left ? cx - gap : cx + bleed - gap,
        cy,
      );
      doc.line(
        cx,
        top ? cy - bleed + gap : cy + gap,
        cx,
        top ? cy - gap : cy + bleed - gap,
      );
    } else {
      doc.line(
        left ? cx - bleed - gap - len : cx + bleed + gap,
        cy,
        left ? cx - bleed - gap : cx + bleed + gap + len,
        cy,
      );
      doc.line(
        cx,
        top ? cy - bleed - gap - len : cy + bleed + gap,
        cx,
        top ? cy - bleed - gap : cy + bleed + gap + len,
      );
    }
  }
}

/**
 * Interior crop marks for KDP asymmetric bleed — ticks only where bleed exists
 * (top, bottom, and the outside edge).
 */
export function drawInteriorCropMarks(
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
  /** True when outside edge is on the right (recto / odd page). */
  outerOnRight: boolean,
) {
  if (bleed <= 0) return;
  const gap = Math.max(1.5, bleed * 0.2);
  const len = Math.max(4, Math.min(CROP_MARK_PT, bleed - gap - 1));
  if (len < 3) return;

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
    const onOuter = outerOnRight ? !left : left;

    // Vertical ticks — top/bottom always have bleed
    doc.line(
      cx,
      top ? cy - bleed + gap : cy + gap,
      cx,
      top ? cy - gap : cy + bleed - gap,
    );

    // Horizontal ticks — only on the outside edge
    if (onOuter) {
      doc.line(
        left ? cx - bleed + gap : cx + gap,
        cy,
        left ? cx - gap : cx + bleed - gap,
        cy,
      );
    }
  }
}
