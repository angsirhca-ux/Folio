import { jsPDF } from "jspdf";
import type { Book, Chapter } from "@/lib/types";
import {
  applySceneBreakStyle,
  chaptersForCompile,
  compileOptionsForBook,
  backMatterSections,
  estimatePrintPageCount,
  frontMatterSections,
  partDividerForChapter,
  printGeometry,
  kdpInsideMarginPt,
  kdpOuterMarginPt,
  type CompileOptions,
  type PrintPageGeometry,
} from "./compile";
import { syncedChapterTitle } from "@/lib/chapterHeading";
import {
  blockPlainText,
  bookFilename,
  downloadBlob,
  parseChapterBlocks,
  type ManuscriptBlock,
} from "./manuscript";
import {
  BLEED_PT,
  drawInteriorCropMarks,
  interiorPageSizePt,
} from "./printSpec";
import { PDF_FONT, registerFolioPdfFont } from "./pdfFont";

export type PdfTocEntry = {
  title: string;
  folio: number;
};

const COLORS_READING = {
  ink: [45, 42, 38] as [number, number, number],
  muted: [107, 100, 92] as [number, number, number],
  accent: [176, 141, 87] as [number, number, number],
};

/** Warm black ink — prints cleanly on cream or white KDP stock (not pure #000). */
const COLORS_BW = {
  ink: [45, 42, 38] as [number, number, number],
  muted: [45, 42, 38] as [number, number, number],
  accent: [45, 42, 38] as [number, number, number],
};

type PdfColors = typeof COLORS_READING;

/** Aspect of public/ornaments/corner-star.png (w/h). */
const CORNER_STAR_ASPECT = 128 / 118;

function cornerStarUrl(): string {
  if (typeof window === "undefined") return "/ornaments/corner-star.png";
  return new URL("/ornaments/corner-star.png", window.location.origin).href;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Load the hand-drawn corner star as a PNG data URL for jsPDF.addImage. */
async function loadCornerStarDataUrl(): Promise<string> {
  const res = await fetch(cornerStarUrl());
  if (!res.ok) {
    throw new Error("Could not load corner star ornament.");
  }
  const base64 = arrayBufferToBase64(await res.arrayBuffer());
  return `data:image/png;base64,${base64}`;
}

function placeCornerStar(
  doc: jsPDF,
  dataUrl: string,
  cx: number,
  cy: number,
  sizePt: number,
) {
  const w = sizePt;
  const h = sizePt / CORNER_STAR_ASPECT;
  doc.addImage(dataUrl, "PNG", cx - w / 2, cy - h / 2, w, h, undefined, "FAST");
}

/** Header and folio drawing must not leak their type into the next body line. */
function preservingTextState(doc: jsPDF, draw: () => void) {
  const font = doc.getFont();
  const size = doc.getFontSize();
  const color = doc.getTextColor();
  try {
    draw();
  } finally {
    doc.setFont(font.fontName, font.fontStyle);
    doc.setFontSize(size);
    doc.setTextColor(color);
  }
}

function wrapLines(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  fontSize: number,
): string[] {
  doc.setFontSize(fontSize);
  return doc.splitTextToSize(text, maxWidth) as string[];
}

/** Draw a line left-aligned or word-justified to maxWidth (last line stays ragged). */
function drawTextLine(
  doc: jsPDF,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  justify: boolean,
) {
  if (!justify) {
    doc.text(text, x, y);
    return;
  }
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    doc.text(text, x, y);
    return;
  }
  const wordsW = words.reduce((sum, w) => sum + doc.getTextWidth(w), 0);
  const slack = maxWidth - wordsW;
  if (slack <= 0 || slack > maxWidth * 0.35) {
    doc.text(text, x, y);
    return;
  }
  const gap = slack / (words.length - 1);
  let cx = x;
  for (const word of words) {
    doc.text(word, cx, y);
    cx += doc.getTextWidth(word) + gap;
  }
}

/**
 * Split paragraph into lines with a true first-line indent:
 * first line uses a narrower measure; remaining uses full measure.
 */
function linesWithFirstIndent(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  indent: number,
  fontSize: number,
  marginLeft: number,
): { text: string; x: number; measure: number }[] {
  doc.setFontSize(fontSize);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const result: { text: string; x: number; measure: number }[] = [];
  let line = "";
  let isFirst = true;

  const flush = () => {
    if (!line) return;
    const measure = result.length === 0 ? maxWidth - indent : maxWidth;
    result.push({
      text: line,
      x: marginLeft + (result.length === 0 ? indent : 0),
      measure,
    });
    line = "";
    isFirst = false;
  };

  for (const word of words) {
    const measure = isFirst ? maxWidth - indent : maxWidth;
    const trial = line ? `${line} ${word}` : word;
    if (doc.getTextWidth(trial) > measure && line) {
      flush();
      line = word;
    } else {
      line = trial;
    }
  }
  if (line) {
    const measure = result.length === 0 ? maxWidth - indent : maxWidth;
    result.push({
      text: line,
      x: marginLeft + (result.length === 0 ? indent : 0),
      measure,
    });
  }

  return result;
}

class NovelPdf {
  doc: jsPDF;
  y: number;
  /** Physical PDF page index (1-based). */
  pageNumber: number;
  /** Printed folio shown in the footer (skips title/front until body). */
  folio: number;
  geom: PrintPageGeometry;
  runningHeaders: boolean;
  headerAuthor: string;
  headerTitle: string;
  /** True once the first chapter body starts — enables folio + headers. */
  inBody: boolean;
  /** Self-publish reading layout — drop cap after chapter H1. */
  dropCaps: boolean;
  /** Open each chapter on a right-hand (odd / recto) page. */
  chaptersOnRecto: boolean;
  /** Chapter start folios collected during a scout pass. */
  tocEntries: PdfTocEntry[];
  colors: PdfColors;
  bleed: number;
  mediaW: number;
  mediaH: number;
  cornerOrnaments: boolean;
  cornerStarDataUrl: string | null;

  constructor(geom: PrintPageGeometry, opts: {
    runningHeaders: boolean;
    author: string;
    title: string;
    bleed?: boolean;
    cropMarks?: boolean;
    dropCaps?: boolean;
    chaptersOnRecto?: boolean;
    blackAndWhite?: boolean;
    cornerOrnaments?: boolean;
    cornerStarDataUrl?: string | null;
  }) {
    this.geom = geom;
    this.runningHeaders = opts.runningHeaders;
    this.headerAuthor = opts.author;
    this.headerTitle = opts.title;
    this.dropCaps = Boolean(opts.dropCaps);
    this.chaptersOnRecto = Boolean(opts.chaptersOnRecto);
    this.cornerOrnaments = Boolean(opts.cornerOrnaments);
    this.cornerStarDataUrl = opts.cornerStarDataUrl ?? null;
    this.colors = opts.blackAndWhite ? COLORS_BW : COLORS_READING;
    this.tocEntries = [];
    this.inBody = false;
    this.bleed = opts.bleed ? BLEED_PT : 0;
    this.wantCropMarks = Boolean(opts.cropMarks);
    // KDP MediaBox: trim, or trim + outside bleed (width) + top/bottom bleed (height).
    const media = interiorPageSizePt(geom.id, this.bleed > 0);
    this.mediaW = media.width;
    this.mediaH = media.height;
    this.doc = new jsPDF({
      unit: "pt",
      format: [this.mediaW, this.mediaH],
      compress: true,
    });
    this.y = this.trimTop() + geom.marginTop;
    this.pageNumber = 1;
    this.folio = 0;
    this.drawPageMarks();
  }

  wantCropMarks: boolean;

  /**
   * Left edge of the trim box in media coords.
   * KDP puts the 0.125″ width bleed on the outside edge only — left on verso,
   * right on recto — never on the gutter.
   */
  trimLeft(): number {
    if (this.bleed <= 0) return 0;
    return this.pageNumber % 2 === 0 ? this.bleed : 0;
  }

  trimTop(): number {
    return this.bleed;
  }

  /** Odd pages (recto) get the gutter on the left; even get it on the right. */
  margins() {
    const odd = this.pageNumber % 2 === 1;
    const left =
      this.trimLeft() +
      (odd ? this.geom.marginInner : this.geom.marginOuter);
    const right = odd ? this.geom.marginOuter : this.geom.marginInner;
    return { left, right };
  }

  contentWidth(): number {
    const { left, right } = this.margins();
    // right is a margin width; left is absolute x
    return this.trimLeft() + this.geom.width - right - left;
  }

  ensureSpace(needed: number) {
    const bottom =
      this.trimTop() + this.geom.height - this.geom.marginBottom;
    if (this.y + needed > bottom) {
      this.addPage();
    }
  }

  addPage() {
    this.drawChrome();
    this.doc.addPage([this.mediaW, this.mediaH]);
    this.pageNumber += 1;
    this.y = this.trimTop() + this.geom.marginTop;
    this.drawPageMarks();
    if (this.inBody) {
      this.folio += 1;
      this.drawRunningHeader();
    }
  }

  beginBody() {
    this.inBody = true;
    this.folio = 1;
    this.drawRunningHeader();
  }

  /**
   * Page 1 is recto (right-hand). Keep inserting pages until the current
   * leaf is odd so chapter openings land on the right side of a spread.
   */
  ensureRecto() {
    while (this.pageNumber % 2 === 0) {
      this.addPage();
    }
  }

  drawPageMarks() {
    if (!this.wantCropMarks || this.bleed <= 0) return;
    drawInteriorCropMarks(
      this.doc,
      this.trimLeft(),
      this.trimTop(),
      this.geom.width,
      this.geom.height,
      this.bleed,
      this.pageNumber % 2 === 1,
    );
  }

  /** Minimum distance from trim to any ink (KDP 0.25″ + safety). */
  liveClearPt(): number {
    return Math.max(this.geom.marginOuter, kdpOuterMarginPt());
  }

  drawRunningHeader() {
    if (!this.runningHeaders || !this.inBody || this.folio <= 1) return;
    const { left, right } = this.margins();
    const text =
      this.pageNumber % 2 === 0
        ? this.headerAuthor || this.headerTitle
        : this.headerTitle;
    if (!text) return;
    preservingTextState(this.doc, () => {
      this.doc.setFont(PDF_FONT, "italic");
      this.doc.setFontSize(8);
      this.doc.setTextColor(...this.colors.muted);
      const maxW = this.contentWidth() * 0.85;
      const clipped =
        this.doc.getTextWidth(text) > maxW
          ? `${text.slice(0, 42).trim()}…`
          : text;
      const w = this.doc.getTextWidth(clipped);
      // Sit in the top margin band but keep italic ascenders ≥ live clear.
      const clear = this.liveClearPt();
      const y = this.trimTop() + Math.max(clear + 10, this.geom.marginTop - 18);
      // Italic leans — nudge off the outer edge a touch.
      const italicPad = 3;
      const verso = this.pageNumber % 2 === 0;
      const x = verso
        ? left + italicPad
        : this.trimLeft() + this.geom.width - right - w - italicPad;
      this.doc.text(clipped, x, y);
    });
  }

  drawChrome() {
    if (!this.inBody || this.folio <= 0) return;
    this.drawCornerOrnaments();
    preservingTextState(this.doc, () => {
      const label = String(this.folio);
      this.doc.setFont(PDF_FONT, "normal");
      this.doc.setFontSize(9);
      this.doc.setTextColor(...this.colors.muted);
      const w = this.doc.getTextWidth(label);
      // Keep digit ink ≥ live clear from the trim (not halfway into a tight margin).
      const clear = this.liveClearPt();
      const y =
        this.trimTop() +
        this.geom.height -
        Math.max(clear + 4, this.geom.marginBottom * 0.45);
      this.doc.text(
        label,
        this.trimLeft() + (this.geom.width - w) / 2,
        y,
      );
    });
  }

  /** Three stars on the outer edge only (verso left / recto right). */
  drawCornerOrnaments() {
    if (
      !this.cornerOrnaments ||
      !this.cornerStarDataUrl ||
      !this.inBody ||
      this.folio <= 0
    ) {
      return;
    }
    // Place stars in the margin band but keep the full PNG inside live clear.
    const primary = 8;
    const companion = 6.5;
    const clear = this.liveClearPt();
    const primaryH = primary / CORNER_STAR_ASPECT;
    const companionH = companion / CORNER_STAR_ASPECT;
    const insetX = clear + primary / 2 + 2;
    const insetTop = clear + primaryH / 2 + 2;
    const insetBottom = clear + companionH / 2 + 2;
    const left = this.trimLeft();
    const top = this.trimTop();
    const right = left + this.geom.width;
    const bottom = top + this.geom.height;
    const star = this.cornerStarDataUrl;
    // Even pageNumber = verso (left-hand); odd = recto (right-hand).
    // Three stars on the outside edge only — never the gutter.
    const verso = this.pageNumber % 2 === 0;
    const edgeX = verso ? left + insetX : right - insetX;
    const towardX: 1 | -1 = verso ? 1 : -1;
    const spread = 11;
    placeCornerStar(this.doc, star, edgeX, top + insetTop, primary);
    placeCornerStar(
      this.doc,
      star,
      edgeX + towardX * spread,
      top + insetTop + spread * 0.35,
      5.5,
    );
    placeCornerStar(
      this.doc,
      star,
      edgeX,
      bottom - insetBottom,
      companion,
    );
  }

  titlePage(title: string, author: string) {
    this.doc.setTextColor(...this.colors.ink);
    const cx = this.trimLeft() + this.geom.width / 2;

    const midY = this.trimTop() + this.geom.height * 0.38;
    // Same regular Garamond as chapter openings — bold looks wrong in print.
    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(26);
    const titleLines = wrapLines(
      this.doc,
      title,
      this.contentWidth() * 0.9,
      26,
    );
    let ty = midY;
    for (const line of titleLines) {
      const w = this.doc.getTextWidth(line);
      this.doc.text(line, cx - w / 2, ty);
      ty += 32;
    }

    this.doc.setTextColor(...this.colors.accent);
    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(14);
    const orn = "*  *  *";
    const ow = this.doc.getTextWidth(orn);
    this.doc.text(orn, cx - ow / 2, ty + 28);

    if (author) {
      this.doc.setTextColor(...this.colors.muted);
      this.doc.setFont(PDF_FONT, "italic");
      this.doc.setFontSize(13);
      const aw = this.doc.getTextWidth(author);
      this.doc.text(author, cx - aw / 2, ty + 60);
    }

    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setTextColor(...this.colors.ink);
  }

  renderHeading(text: string, level: 1 | 2 | 3) {
    const sizes = { 1: 22, 2: 16, 3: 13 } as const;
    const size = sizes[level];
    const gapBefore = level === 1 ? 36 : 22;
    const gapAfter = level === 1 ? 28 : 16;

    this.ensureSpace(gapBefore + size * 2.5 + gapAfter);
    this.y += gapBefore;

    // Same face as the manuscript: Adobe Garamond at regular weight, not bold.
    // No letter-spacing here — tracking makes getTextWidth lie and titles spill
    // past the live margin (KDP “text outside the margins”).
    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(size);
    this.doc.setTextColor(...this.colors.ink);
    this.doc.setCharSpace(0);

    const lines = wrapLines(this.doc, text, this.contentWidth() * 0.88, size);
    const cx = this.trimLeft() + this.geom.width / 2;
    for (const line of lines) {
      this.ensureSpace(size * 1.35);
      const w = this.doc.getTextWidth(line);
      this.doc.text(line, cx - w / 2, this.y);
      this.y += size * 1.35;
    }
    this.y += gapAfter;
  }

  renderParagraph(
    text: string,
    indent: boolean,
    align: "left" | "center" | "right" | "justify" = "justify",
    dropCap = false,
  ) {
    if (dropCap && align === "justify" && this.dropCaps) {
      this.renderDropCapParagraph(text);
      return;
    }

    const fontSize = 11;
    const lineHeight = fontSize * 1.7;
    const maxW = this.contentWidth();
    const { left } = this.margins();

    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...this.colors.ink);

    if (align === "center" || align === "right") {
      if (align === "center") this.y += 6;
      const lines = wrapLines(this.doc, text, maxW, fontSize);
      for (const line of lines) {
        this.ensureSpace(lineHeight);
        const w = this.doc.getTextWidth(line);
        const { right } = this.margins();
        const x =
          align === "center"
            ? this.trimLeft() + this.geom.width / 2 - w / 2
            : this.trimLeft() + this.geom.width - right - w;
        this.doc.text(line, x, this.y);
        this.y += lineHeight;
      }
      if (align === "center") this.y += 6;
      return;
    }

    const justify = align === "justify";
    const lines = indent
      ? linesWithFirstIndent(
          this.doc,
          text,
          maxW,
          fontSize * 1.5,
          fontSize,
          left,
        )
      : wrapLines(this.doc, text, maxW, fontSize).map((t) => ({
          text: t,
          x: left,
          measure: maxW,
        }));

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      this.ensureSpace(lineHeight);
      const isLast = i === lines.length - 1;
      drawTextLine(
        this.doc,
        line.text,
        line.x,
        this.y,
        line.measure,
        justify && !isLast,
      );
      this.y += lineHeight;
    }
  }

  /** Floated initial after a chapter title — matches manuscript / EPUB drop cap. */
  renderDropCapParagraph(text: string) {
    const fontSize = 11;
    const lineHeight = fontSize * 1.7;
    const linesBeside = 2;
    // Optical two-line drop: Garamond cap height is ~68% of the em, so size the
    // face so the glyph spans first-line caps → second-line baseline (not the
    // full CSS 4.6em em-box, which overshoots badly in jsPDF).
    const dropSize = fontSize * 3.55;
    const { left } = this.margins();
    const maxW = this.contentWidth();

    const trimmed = text.replace(/^\s+/, "");
    const match = /^([“"‘']*)([A-Za-zÀ-ÖØ-öø-ÿ])([\s\S]*)$/u.exec(trimmed);
    if (!match) {
      this.renderParagraph(text, false, "justify", false);
      return;
    }

    // Keep opening quotes with the initial (CSS ::first-letter does too).
    const drop = `${match[1] ?? ""}${match[2]!}`;
    const body = (match[3] ?? "").replace(/^\s+/, "");

    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(dropSize);
    this.doc.setTextColor(...this.colors.accent);
    const letterW = Math.max(this.doc.getTextWidth(drop), dropSize * 0.42);
    // Tight float margin so letters like T don’t leave a dead gap under the bar.
    const gutter = Math.max(4, dropSize * 0.08);
    const dropBoxW = letterW + gutter;
    // Serifs / side bearings can hang left of the advance width — keep ink
    // inside the live margin (especially on verso where left = outer edge).
    const dropPad = Math.max(2, dropSize * 0.04);

    this.ensureSpace(lineHeight * linesBeside + fontSize);
    const firstBaseline = this.y;
    // Sit the initial on the second body baseline so it drops beside two lines.
    const letterY = firstBaseline + lineHeight * (linesBeside - 1);
    this.doc.text(drop, left + dropPad, letterY);

    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...this.colors.ink);

    const words = body.split(/\s+/).filter(Boolean);
    let line = "";
    let lineIndex = 0;

    const flush = () => {
      if (!line) return;
      this.ensureSpace(lineHeight);
      const narrow = lineIndex < linesBeside;
      const x = left + (narrow ? dropBoxW : 0);
      // Keep drop-cap lines left-aligned — justifying beside a float looks gappy.
      this.doc.text(line, x, this.y);
      this.y += lineHeight;
      line = "";
      lineIndex += 1;
    };

    for (const word of words) {
      const narrow = lineIndex < linesBeside;
      const measure = narrow ? maxW - dropBoxW : maxW;
      const trial = line ? `${line} ${word}` : word;
      if (this.doc.getTextWidth(trial) > measure && line) {
        flush();
        line = word;
      } else {
        line = trial;
      }
    }
    flush();
  }

  renderSceneBreak(text: string) {
    this.ensureSpace(44);
    this.y += 18;
    if (text) {
      this.doc.setFont(PDF_FONT, "normal");
      this.doc.setFontSize(11);
      this.doc.setTextColor(...this.colors.muted);
      const w = this.doc.getTextWidth(text);
      this.doc.text(
        text,
        this.trimLeft() + this.geom.width / 2 - w / 2,
        this.y,
      );
      this.doc.setTextColor(...this.colors.ink);
    }
    this.y += 26;
  }

  renderBlockquote(text: string) {
    const fontSize = 10.5;
    const lineHeight = fontSize * 1.65;
    const pad = 18;
    const maxW = this.contentWidth() - pad * 2;
    const { left } = this.margins();
    const paras = text
      .split(/\n+/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter(Boolean);

    this.y += 8;
    for (let p = 0; p < paras.length; p++) {
      this.doc.setFont(PDF_FONT, "italic");
      this.doc.setFontSize(fontSize);
      this.doc.setTextColor(...this.colors.muted);
      const lines = wrapLines(this.doc, paras[p]!, maxW, fontSize);
      for (const line of lines) {
        // Break across pages line-by-line — never eject the whole quote.
        this.ensureSpace(lineHeight);
        this.doc.setFont(PDF_FONT, "italic");
        this.doc.setFontSize(fontSize);
        this.doc.setTextColor(...this.colors.muted);
        this.doc.text(line, left + pad, this.y);
        this.y += lineHeight;
      }
      if (p < paras.length - 1) this.y += lineHeight * 0.35;
    }
    this.y += 8;
    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setTextColor(...this.colors.ink);
  }

  renderFrontMatterSection(section: {
    title: string;
    paragraphs: string[];
    attribution?: string;
    variant?: "copyright" | "back";
  }) {
    this.addPage();
    if (section.variant === "back" && this.chaptersOnRecto) {
      this.ensureRecto();
    }
    if (section.variant !== "copyright") {
      this.renderHeading(section.title, section.variant === "back" ? 1 : 2);
    }
    for (const paragraph of section.paragraphs) {
      this.renderParagraph(
        paragraph,
        false,
        section.variant === "copyright" || section.variant === "back"
          ? "left"
          : "center",
      );
    }
    if (section.attribution) {
      this.renderBlockquote(section.attribution);
    }
  }

  /** Quiet blank leaves after the last end-matter page — no folio or header. */
  renderTrailingBlankPages(count = 2) {
    for (let i = 0; i < count; i++) {
      this.drawChrome();
      this.inBody = false;
      this.doc.addPage([this.mediaW, this.mediaH]);
      this.pageNumber += 1;
      this.y = this.trimTop() + this.geom.marginTop;
      this.drawPageMarks();
    }
  }

  renderPartDivider(label: string) {
    this.addPage();
    if (this.chaptersOnRecto) this.ensureRecto();
    this.renderHeading(label, 1);
  }

  /** Print TOC with folio numbers — lives in front matter (before body folios). */
  renderTableOfContents(entries: PdfTocEntry[]) {
    if (entries.length === 0) return;
    this.addPage();
    this.renderHeading("Contents", 2);

    const fontSize = 11;
    const lineHeight = fontSize * 1.85;
    const { left } = this.margins();
    const maxW = this.contentWidth();
    const pageColW = 28;
    const gap = 10;
    const titleMax = maxW - pageColW - gap;

    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...this.colors.ink);

    for (const entry of entries) {
      const titleLines = wrapLines(this.doc, entry.title, titleMax, fontSize);
      const pageLabel = String(entry.folio);
      for (let i = 0; i < titleLines.length; i++) {
        this.ensureSpace(lineHeight);
        const line = titleLines[i]!;
        const isLast = i === titleLines.length - 1;
        this.doc.setFont(PDF_FONT, "normal");
        this.doc.setFontSize(fontSize);
        this.doc.setTextColor(...this.colors.ink);
        this.doc.text(line, left, this.y);

        if (isLast) {
          const titleW = this.doc.getTextWidth(line);
          this.doc.setFontSize(fontSize);
          const pageW = this.doc.getTextWidth(pageLabel);
          const dotsStart = left + titleW + 6;
          const dotsEnd = left + maxW - pageW - 4;
          if (dotsEnd > dotsStart + 8) {
            this.doc.setTextColor(...this.colors.muted);
            let x = dotsStart;
            while (x < dotsEnd) {
              this.doc.text(".", x, this.y);
              x += 4.2;
            }
            this.doc.setTextColor(...this.colors.ink);
          }
          this.doc.text(pageLabel, left + maxW - pageW, this.y);
        }
        this.y += lineHeight;
      }
      this.y += 4;
    }
  }

  renderSubtitle(text: string) {
    const fontSize = 10;
    const lineHeight = fontSize * 1.55;
    const maxW = this.contentWidth() * 0.92;
    const cx = this.trimLeft() + this.geom.width / 2;

    this.doc.setFont(PDF_FONT, "italic");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...this.colors.muted);

    const lines = wrapLines(this.doc, text, maxW, fontSize);
    this.y += 2;
    for (const line of lines) {
      this.ensureSpace(lineHeight);
      this.doc.setFont(PDF_FONT, "italic");
      this.doc.setFontSize(fontSize);
      this.doc.setTextColor(...this.colors.muted);
      const w = this.doc.getTextWidth(line);
      this.doc.text(line, cx - w / 2, this.y);
      this.y += lineHeight;
    }
    this.y += 14;
    this.doc.setFont(PDF_FONT, "normal");
    this.doc.setTextColor(...this.colors.ink);
  }

  renderBlocks(blocks: ManuscriptBlock[], afterChapterTitle = false) {
    let previous: ManuscriptBlock["type"] | null = afterChapterTitle
      ? "heading"
      : null;
    /** Drop cap waits for the first body paragraph after the chapter H1. */
    let pendingDropCap = afterChapterTitle;

    for (const block of blocks) {
      const text = blockPlainText(block);
      if (block.type === "heading") {
        const level = block.level ?? 1;
        this.renderHeading(text, level);
        pendingDropCap = level === 1;
      } else if (block.type === "scene-break") {
        this.renderSceneBreak(text);
        pendingDropCap = false;
      } else if (block.type === "blockquote") {
        this.renderBlockquote(text);
        pendingDropCap = false;
      } else if (block.style === "subtitle") {
        this.renderSubtitle(text);
        // Keep pendingDropCap — the body paragraph still gets the initial.
      } else {
        const align = block.align ?? "justify";
        const ornament = align === "center" || align === "right";
        const dropCap =
          this.dropCaps &&
          align === "justify" &&
          (block.style === "dropcap" || pendingDropCap);
        const shouldIndent =
          !dropCap &&
          align === "justify" &&
          (previous === "paragraph" || previous === "blockquote");
        this.renderParagraph(text, shouldIndent, align, dropCap);
        if (!ornament || block.style === "dropcap") pendingDropCap = false;
      }
      previous = block.type;
    }
  }

  renderChapter(
    chapter: Chapter,
    options: CompileOptions,
    startNewPage: boolean,
    chapters: Chapter[],
    index: number,
  ) {
    const part = partDividerForChapter(chapters, index);
    if (part) {
      this.renderPartDivider(part);
    } else if (startNewPage || chapter.compile?.pageBreakBefore) {
      this.addPage();
      if (this.chaptersOnRecto) this.ensureRecto();
    } else if (this.chaptersOnRecto && this.inBody) {
      this.ensureRecto();
    }

    if (this.inBody) {
      this.tocEntries.push({
        title: syncedChapterTitle(chapter),
        folio: this.folio,
      });
    }

    const blocks = applySceneBreakStyle(
      parseChapterBlocks(chapter.content),
      options.sceneBreak,
    );
    const hasH1 = blocks.some((b) => b.type === "heading" && b.level === 1);
    let afterTitle = false;
    if (!hasH1 && !chapter.compile?.suppressTitle) {
      this.renderHeading(chapter.title || "Chapter", 1);
      afterTitle = true;
    }
    this.renderBlocks(blocks, afterTitle);
  }

  finalize(): Blob {
    this.drawChrome();
    return this.doc.output("blob");
  }
}

async function renderNovelPdf(
  book: Book,
  options: CompileOptions,
  tocEntries: PdfTocEntry[] | null,
  /** Hint for KDP gutter tier — use estimated or prior-pass page count. */
  pageCountHint?: number,
): Promise<{ blob: Blob; tocEntries: PdfTocEntry[]; pageCount: number }> {
  const title = book.title.trim() || "Untitled Manuscript";
  const author = book.author.trim();
  const chapters = chaptersForCompile(book, options);
  const geom = printGeometry(options.trimSize, pageCountHint);
  const reading = options.preset === "reading";
  const wantOrnaments = reading && options.cornerOrnaments;
  const cornerStarDataUrl = wantOrnaments
    ? await loadCornerStarDataUrl()
    : null;
  const pdf = new NovelPdf(geom, {
    runningHeaders: options.runningHeaders && reading,
    author,
    title,
    bleed: options.bleed && reading,
    cropMarks: options.cropMarks && reading,
    dropCaps: reading,
    chaptersOnRecto: reading,
    blackAndWhite: options.blackAndWhite,
    cornerOrnaments: wantOrnaments,
    cornerStarDataUrl,
  });
  await registerFolioPdfFont(pdf.doc);
  const fm = frontMatterSections(book, options);

  if (options.includeTitlePage) {
    pdf.titlePage(title, author);
  }

  for (const section of fm) {
    pdf.renderFrontMatterSection(section);
  }

  if (tocEntries && tocEntries.length > 0) {
    pdf.renderTableOfContents(tocEntries);
  }

  chapters.forEach((chapter, index) => {
    if (index === 0) {
      const needsBreak =
        options.includeTitlePage ||
        fm.length > 0 ||
        Boolean(tocEntries && tocEntries.length > 0);
      if (needsBreak) pdf.addPage();
      if (pdf.chaptersOnRecto) pdf.ensureRecto();
      pdf.beginBody();
      pdf.renderChapter(chapter, options, false, chapters, index);
      return;
    }
    pdf.renderChapter(chapter, options, true, chapters, index);
  });

  const bm = backMatterSections(book, options);
  for (const section of bm) {
    pdf.renderFrontMatterSection(section);
  }
  if (reading && (bm.length > 0 || chapters.length > 0)) {
    pdf.renderTrailingBlankPages(2);
  }

  const blob = pdf.finalize();
  return {
    blob,
    tocEntries: pdf.tocEntries,
    pageCount: pdf.pageNumber,
  };
}

export async function buildPdf(
  book: Book,
  options: CompileOptions = compileOptionsForBook(book),
): Promise<Blob> {
  const wantToc =
    options.includeToc && options.preset === "reading";
  let pageHint = estimatePrintPageCount(book, options);

  // Wider gutters slightly raise page count — retry until the KDP tier sticks.
  // If the estimate is already in long-novel territory, jump straight to the
  // 701+ gutter tier so the first pass isn’t rejected in KDP preview.
  if (pageHint >= 500) pageHint = Math.max(pageHint, 701);
  pageHint = Math.max(pageHint, 24);
  let blob: Blob | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const scout = await renderNovelPdf(book, options, null, pageHint);
    const result =
      wantToc && scout.tocEntries.length > 0
        ? await renderNovelPdf(
            book,
            options,
            scout.tocEntries,
            pageHint,
          )
        : scout;
    blob = result.blob;
    const used = printGeometry(options.trimSize, pageHint).marginInner;
    const needed = kdpInsideMarginPt(result.pageCount);
    if (needed <= used && result.pageCount <= pageHint + 2) {
      return result.blob;
    }
    // Re-render with the measured count (and a small headroom) so the gutter
    // matches the PDF KDP will actually count.
    pageHint = Math.max(pageHint, result.pageCount + 2);
  }
  return blob!;
}

export async function exportPdf(
  book: Book,
  options?: CompileOptions,
): Promise<void> {
  const opts = options ?? compileOptionsForBook(book);
  const blob = await buildPdf(book, opts);
  downloadBlob(blob, bookFilename(book, "pdf"));
}
