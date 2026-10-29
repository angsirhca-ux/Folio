import { jsPDF } from "jspdf";
import type { Book, Chapter } from "@/lib/types";
import {
  applySceneBreakStyle,
  chaptersForCompile,
  compileOptionsForBook,
  frontMatterSections,
  partDividerForChapter,
  printGeometry,
  type CompileOptions,
  type PrintPageGeometry,
} from "./compile";
import {
  blockPlainText,
  bookFilename,
  downloadBlob,
  parseChapterBlocks,
  type ManuscriptBlock,
} from "./manuscript";
import {
  BLEED_PT,
  CROP_SLUG_PT,
  drawCropMarks,
} from "./printSpec";

const COLORS = {
  ink: [45, 42, 38] as [number, number, number],
  muted: [107, 100, 92] as [number, number, number],
  accent: [176, 141, 87] as [number, number, number],
};

function wrapLines(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  fontSize: number,
): string[] {
  doc.setFontSize(fontSize);
  return doc.splitTextToSize(text, maxWidth) as string[];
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
): { text: string; x: number }[] {
  doc.setFontSize(fontSize);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const result: { text: string; x: number }[] = [];
  let line = "";
  let isFirst = true;

  const flush = () => {
    if (!line) return;
    result.push({
      text: line,
      x: marginLeft + (result.length === 0 ? indent : 0),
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
    result.push({
      text: line,
      x: marginLeft + (result.length === 0 ? indent : 0),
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
  bleed: number;
  slug: number;
  mediaW: number;
  mediaH: number;

  constructor(geom: PrintPageGeometry, opts: {
    runningHeaders: boolean;
    author: string;
    title: string;
    bleed?: boolean;
    cropMarks?: boolean;
    dropCaps?: boolean;
  }) {
    this.geom = geom;
    this.runningHeaders = opts.runningHeaders;
    this.headerAuthor = opts.author;
    this.headerTitle = opts.title;
    this.dropCaps = Boolean(opts.dropCaps);
    this.inBody = false;
    this.bleed = opts.bleed ? BLEED_PT : 0;
    this.slug = opts.cropMarks ? CROP_SLUG_PT : 0;
    this.mediaW = geom.width + this.bleed * 2 + this.slug * 2;
    this.mediaH = geom.height + this.bleed * 2 + this.slug * 2;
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

  /** Left edge of the trim box in media coords. */
  trimLeft(): number {
    return this.slug + this.bleed;
  }

  trimTop(): number {
    return this.slug + this.bleed;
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

  drawPageMarks() {
    if (!this.bleed && !this.slug) return;
    if (this.slug > 0) {
      drawCropMarks(
        this.doc,
        this.trimLeft(),
        this.trimTop(),
        this.geom.width,
        this.geom.height,
        this.bleed,
      );
    }
  }

  drawRunningHeader() {
    if (!this.runningHeaders || !this.inBody || this.folio <= 1) return;
    const { left, right } = this.margins();
    const text =
      this.pageNumber % 2 === 0
        ? this.headerAuthor || this.headerTitle
        : this.headerTitle;
    if (!text) return;
    this.doc.setFont("times", "italic");
    this.doc.setFontSize(8);
    this.doc.setTextColor(...COLORS.muted);
    const maxW = this.contentWidth() * 0.85;
    const clipped =
      this.doc.getTextWidth(text) > maxW
        ? `${text.slice(0, 42).trim()}…`
        : text;
    const w = this.doc.getTextWidth(clipped);
    const x =
      this.pageNumber % 2 === 0
        ? left
        : this.trimLeft() + this.geom.width - right - w;
    this.doc.text(clipped, x, this.trimTop() + this.geom.marginTop - 22);
    this.doc.setTextColor(...COLORS.ink);
  }

  drawChrome() {
    if (!this.inBody || this.folio <= 0) return;
    const label = String(this.folio);
    this.doc.setFont("times", "normal");
    this.doc.setFontSize(9);
    this.doc.setTextColor(...COLORS.muted);
    const w = this.doc.getTextWidth(label);
    this.doc.text(
      label,
      this.trimLeft() + (this.geom.width - w) / 2,
      this.trimTop() + this.geom.height - this.geom.marginBottom / 2,
    );
    this.doc.setTextColor(...COLORS.ink);
  }

  titlePage(title: string, author: string) {
    this.doc.setTextColor(...COLORS.ink);
    const cx = this.trimLeft() + this.geom.width / 2;

    const midY = this.trimTop() + this.geom.height * 0.38;
    this.doc.setFont("times", "bold");
    this.doc.setFontSize(22);
    const titleLines = wrapLines(
      this.doc,
      title,
      this.contentWidth() * 0.9,
      22,
    );
    let ty = midY;
    for (const line of titleLines) {
      const w = this.doc.getTextWidth(line);
      this.doc.text(line, cx - w / 2, ty);
      ty += 28;
    }

    this.doc.setTextColor(...COLORS.accent);
    this.doc.setFont("times", "normal");
    this.doc.setFontSize(14);
    const orn = "*  *  *";
    const ow = this.doc.getTextWidth(orn);
    this.doc.text(orn, cx - ow / 2, ty + 28);

    if (author) {
      this.doc.setTextColor(...COLORS.muted);
      this.doc.setFont("times", "italic");
      this.doc.setFontSize(13);
      const aw = this.doc.getTextWidth(author);
      this.doc.text(author, cx - aw / 2, ty + 60);
    }

    this.doc.setTextColor(...COLORS.ink);
  }

  renderHeading(text: string, level: 1 | 2 | 3) {
    const sizes = { 1: 18, 2: 14, 3: 12 } as const;
    const size = sizes[level];
    const gapBefore = level === 1 ? 40 : 22;
    const gapAfter = level === 1 ? 30 : 16;

    this.ensureSpace(gapBefore + size * 2.5 + gapAfter);
    this.y += gapBefore;

    this.doc.setFont("times", level === 1 ? "bold" : "normal");
    this.doc.setFontSize(size);
    this.doc.setTextColor(...COLORS.ink);

    const lines = wrapLines(this.doc, text, this.contentWidth() * 0.92, size);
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

    this.doc.setFont("times", "normal");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...COLORS.ink);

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
        }));

    for (const line of lines) {
      this.ensureSpace(lineHeight);
      this.doc.text(line.text, line.x, this.y);
      this.y += lineHeight;
    }
  }

  /** Floated initial after a chapter title — matches manuscript / EPUB drop cap. */
  renderDropCapParagraph(text: string) {
    const fontSize = 11;
    const lineHeight = fontSize * 1.7;
    const dropSize = 38;
    const wrapLinesCount = 2;
    const { left } = this.margins();
    const maxW = this.contentWidth();

    const trimmed = text.replace(/^\s+/, "");
    const match = /^([“"‘']*)([A-Za-zÀ-ÖØ-öø-ÿ])([\s\S]*)$/u.exec(trimmed);
    if (!match) {
      this.renderParagraph(text, false, "justify", false);
      return;
    }

    const lead = match[1] ?? "";
    const letter = match[2]!;
    const body = `${lead}${match[3] ?? ""}`.replace(/^\s+/, "");

    this.doc.setFont("times", "normal");
    this.doc.setFontSize(dropSize);
    this.doc.setTextColor(...COLORS.accent);
    const letterW = this.doc.getTextWidth(letter);
    const gutter = 5;
    const dropBoxW = letterW + gutter;

    this.ensureSpace(lineHeight * (wrapLinesCount + 1));
    // Hang the glyph so its top roughly meets the first text line.
    const letterY = this.y + dropSize * 0.72;
    this.doc.text(letter, left, letterY);

    this.doc.setFont("times", "normal");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...COLORS.ink);

    const words = body.split(/\s+/).filter(Boolean);
    let line = "";
    let lineIndex = 0;

    const flush = () => {
      if (!line) return;
      this.ensureSpace(lineHeight);
      const narrow = lineIndex < wrapLinesCount;
      this.doc.text(line, left + (narrow ? dropBoxW : 0), this.y);
      this.y += lineHeight;
      line = "";
      lineIndex += 1;
    };

    for (const word of words) {
      const narrow = lineIndex < wrapLinesCount;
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
      this.doc.setFont("times", "normal");
      this.doc.setFontSize(11);
      this.doc.setTextColor(...COLORS.muted);
      const w = this.doc.getTextWidth(text);
      this.doc.text(
        text,
        this.trimLeft() + this.geom.width / 2 - w / 2,
        this.y,
      );
      this.doc.setTextColor(...COLORS.ink);
    }
    this.y += 26;
  }

  renderBlockquote(text: string) {
    const fontSize = 10.5;
    const lineHeight = fontSize * 1.65;
    const pad = 18;
    const maxW = this.contentWidth() - pad;
    const { left } = this.margins();

    this.doc.setFont("times", "italic");
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...COLORS.muted);

    const lines = wrapLines(this.doc, text, maxW, fontSize);
    this.ensureSpace(lines.length * lineHeight + 16);
    this.y += 8;
    for (const line of lines) {
      this.ensureSpace(lineHeight);
      this.doc.text(line, left + pad, this.y);
      this.y += lineHeight;
    }
    this.y += 8;
    this.doc.setTextColor(...COLORS.ink);
  }

  renderFrontMatterSection(section: {
    title: string;
    paragraphs: string[];
    attribution?: string;
    variant?: "copyright";
  }) {
    this.addPage();
    if (section.variant !== "copyright") {
      this.renderHeading(section.title, 2);
    }
    for (const paragraph of section.paragraphs) {
      this.renderParagraph(
        paragraph,
        false,
        section.variant === "copyright" ? "left" : "center",
      );
    }
    if (section.attribution) {
      this.renderBlockquote(section.attribution);
    }
  }

  renderPartDivider(label: string) {
    this.addPage();
    this.renderHeading(label, 1);
  }

  renderBlocks(blocks: ManuscriptBlock[], afterChapterTitle = false) {
    let previous: ManuscriptBlock["type"] | null = afterChapterTitle
      ? "heading"
      : null;
    let previousHeadingLevel: 1 | 2 | 3 | null = afterChapterTitle ? 1 : null;

    for (const block of blocks) {
      const text = blockPlainText(block);
      if (block.type === "heading") {
        const level = block.level ?? 1;
        this.renderHeading(text, level);
        previousHeadingLevel = level;
      } else if (block.type === "scene-break") {
        this.renderSceneBreak(text);
        previousHeadingLevel = null;
      } else if (block.type === "blockquote") {
        this.renderBlockquote(text);
        previousHeadingLevel = null;
      } else {
        const align = block.align ?? "justify";
        const dropCap =
          this.dropCaps &&
          previous === "heading" &&
          previousHeadingLevel === 1 &&
          align === "justify";
        const shouldIndent =
          !dropCap &&
          align === "justify" &&
          (previous === "paragraph" || previous === "blockquote");
        this.renderParagraph(text, shouldIndent, align, dropCap);
        previousHeadingLevel = null;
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

export async function buildPdf(
  book: Book,
  options: CompileOptions = compileOptionsForBook(book),
): Promise<Blob> {
  const title = book.title.trim() || "Untitled Manuscript";
  const author = book.author.trim();
  const chapters = chaptersForCompile(book, options);
  const geom = printGeometry(options.trimSize);
  const pdf = new NovelPdf(geom, {
    runningHeaders: options.runningHeaders && options.preset === "reading",
    author,
    title,
    bleed: options.bleed && options.preset === "reading",
    cropMarks: options.cropMarks && options.preset === "reading",
    dropCaps: options.preset === "reading",
  });
  const fm = frontMatterSections(book, options);

  if (options.includeTitlePage) {
    pdf.titlePage(title, author);
  }

  for (const section of fm) {
    pdf.renderFrontMatterSection(section);
  }

  chapters.forEach((chapter, index) => {
    if (index === 0) {
      const needsBreak = options.includeTitlePage || fm.length > 0;
      if (needsBreak) pdf.addPage();
      pdf.beginBody();
      pdf.renderChapter(chapter, options, false, chapters, index);
      return;
    }
    pdf.renderChapter(chapter, options, true, chapters, index);
  });

  return pdf.finalize();
}

export async function exportPdf(
  book: Book,
  options?: CompileOptions,
): Promise<void> {
  const opts = options ?? compileOptionsForBook(book);
  const blob = await buildPdf(book, opts);
  downloadBlob(blob, bookFilename(book, "pdf"));
}
