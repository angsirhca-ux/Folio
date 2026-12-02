import type { Book, BookCompileSettings, BookFrontMatter, Chapter } from "@/lib/types";
import { countWords } from "@/lib/utils";
import type { ManuscriptBlock } from "./manuscript";

/** How scene breaks appear in the compiled file. */
export type SceneBreakStyle = "asterisks" | "blank" | "hash" | "none";

/** High-level compile intent — sets sensible defaults; user can still tweak. */
export type CompilePreset = "reading" | "submission";

/** Common self-pub / POD trim sizes (width × height inches). */
export type PrintTrimSize = "5x8" | "5.5x8.5" | "6x9";

/** Canonical trim sizes in inches — PDF / DOCX / UI all derive from this. */
export const TRIM_INCHES: Record<
  PrintTrimSize,
  { width: number; height: number; label: string }
> = {
  "5x8": { width: 5, height: 8, label: "5 × 8″" },
  "5.5x8.5": { width: 5.5, height: 8.5, label: "5.5 × 8.5″" },
  "6x9": { width: 6, height: 9, label: "6 × 9″" },
};

export type CompileOptions = {
  preset: CompilePreset;
  /** Included chapters, in book order (ids only). Empty = nothing ships. */
  chapterIds: string[];
  includeTitlePage: boolean;
  /** EPUB contents list (ignored by other formats). */
  includeToc: boolean;
  sceneBreak: SceneBreakStyle;
  includeDedication: boolean;
  includeCopyright: boolean;
  includeEpigraph: boolean;
  includeToTheReader: boolean;
  includeAboutTheAuthor: boolean;
  /** Print PDF page size — KDP/Ingram-friendly trims. */
  trimSize: PrintTrimSize;
  /** Author / title running header on PDF body pages. */
  runningHeaders: boolean;
  /** 0.125″ bleed on print PDFs. */
  bleed: boolean;
  /** Crop marks outside trim (print PDF + cover wrap). */
  cropMarks: boolean;
  /** Black-ink accents (drop caps, ornaments) — for cream or white POD paper. */
  blackAndWhite: boolean;
  /** Corner star clusters on PDF body pages (self-publish). */
  cornerOrnaments: boolean;
};

/** Page geometry in points (1/72"). Inner margin is the spine/gutter side. */
export type PrintPageGeometry = {
  id: PrintTrimSize;
  label: string;
  hint: string;
  width: number;
  height: number;
  marginTop: number;
  marginBottom: number;
  /** Outer (non-spine) edge. */
  marginOuter: number;
  /** Spine / gutter — slightly roomier for binding. */
  marginInner: number;
};

/**
 * Base print margins (pt). Inner = spine/gutter.
 * Defaults clear KDP’s 701–828 page gutter (0.875″) so a long novel never
 * ships on a too-tight first pass when page-count estimate is low.
 */
export const PRINT_TRIM_OPTIONS: PrintPageGeometry[] = [
  {
    id: "5x8",
    label: TRIM_INCHES["5x8"].label,
    hint: "Compact trade — novellas, cozy print runs",
    width: TRIM_INCHES["5x8"].width * 72,
    height: TRIM_INCHES["5x8"].height * 72,
    marginTop: 54,
    marginBottom: 54,
    marginOuter: 50,
    marginInner: 72, // 1.00″
  },
  {
    id: "5.5x8.5",
    label: TRIM_INCHES["5.5x8.5"].label,
    hint: "Classic trade paperback",
    width: TRIM_INCHES["5.5x8.5"].width * 72,
    height: TRIM_INCHES["5.5x8.5"].height * 72,
    marginTop: 58,
    marginBottom: 54,
    marginOuter: 50,
    marginInner: 72, // 1.00″
  },
  {
    id: "6x9",
    label: TRIM_INCHES["6x9"].label,
    hint: "Most common KDP / Ingram trim",
    width: TRIM_INCHES["6x9"].width * 72,
    height: TRIM_INCHES["6x9"].height * 72,
    marginTop: 64,
    marginBottom: 58,
    marginOuter: 50,
    marginInner: 72, // 1.00″
  },
];

/**
 * KDP published minimums (inches).
 * @see https://kdp.amazon.com/en_US/help/topic/GVBQ3CMEQW3W2VL6
 */
export const KDP_MIN_OUTER_MARGIN_IN = 0.25;
/**
 * Extra clear beyond KDP’s published 0.25″ / gutter mins — italic overhang,
 * drop-cap side bearings, and bitmap ornaments otherwise trip “outside margins.”
 */
export const KDP_MARGIN_SAFETY_PT = 9;

/**
 * KDP minimum inside (gutter) margin by total PDF page count.
 * @see https://kdp.amazon.com/en_US/help/topic/GVBQ3CMEQW3W2VL6
 */
export function kdpInsideMarginInches(pageCount: number): number {
  const n = Math.max(0, Math.floor(pageCount));
  if (n <= 150) return 0.375;
  if (n <= 300) return 0.5;
  if (n <= 500) return 0.625;
  if (n <= 700) return 0.75;
  return 0.875; // 701–828
}

export function kdpInsideMarginPt(pageCount: number): number {
  return kdpInsideMarginInches(pageCount) * 72 + KDP_MARGIN_SAFETY_PT;
}

export function kdpOuterMarginPt(): number {
  return KDP_MIN_OUTER_MARGIN_IN * 72 + KDP_MARGIN_SAFETY_PT;
}

export function printGeometry(
  trim: PrintTrimSize,
  /** Total interior PDF pages — bumps gutter to the KDP minimum for that tier. */
  pageCount?: number,
): PrintPageGeometry {
  const base =
    PRINT_TRIM_OPTIONS.find((t) => t.id === trim) ??
    PRINT_TRIM_OPTIONS.find((t) => t.id === "6x9") ??
    PRINT_TRIM_OPTIONS[0]!;
  const minOuter = kdpOuterMarginPt();
  const withOuter = {
    ...base,
    marginOuter: Math.max(base.marginOuter, minOuter),
    marginTop: Math.max(base.marginTop, minOuter),
    marginBottom: Math.max(base.marginBottom, minOuter),
  };
  if (pageCount == null || pageCount <= 0) return withOuter;
  const required = kdpInsideMarginPt(pageCount);
  if (required <= withOuter.marginInner) return withOuter;
  return { ...withOuter, marginInner: required };
}

export type FrontMatterSection = {
  id:
    | "dedication"
    | "copyright"
    | "epigraph"
    | "to-the-reader"
    | "about-the-author";
  title: string;
  paragraphs: string[];
  attribution?: string;
  variant?: "copyright" | "back";
};

export const SCENE_BREAK_OPTIONS: Array<{
  id: SceneBreakStyle;
  label: string;
  hint: string;
}> = [
  {
    id: "asterisks",
    label: "* * *",
    hint: "Ornamental — reading copies",
  },
  {
    id: "blank",
    label: "Blank line",
    hint: "Quiet gap between scenes",
  },
  {
    id: "hash",
    label: "#",
    hint: "Submission / agent style",
  },
  {
    id: "none",
    label: "Omit",
    hint: "Drop scene breaks entirely",
  },
];

export const COMPILE_PRESETS: Array<{
  id: CompilePreset;
  label: string;
  description: string;
}> = [
  {
    id: "reading",
    label: "Self-publish",
    description:
      "Ebook + print-ready layout — ornamental breaks, justified prose, trim PDF.",
  },
  {
    id: "submission",
    label: "Submission draft",
    description:
      "Lean front matter, # scene breaks — Word uses standard manuscript styling.",
  },
];

export function allChapterIds(book: Book): string[] {
  return book.chapters.map((c) => c.id);
}

export function chaptersForCompile(
  book: Book,
  options: CompileOptions,
): Chapter[] {
  const want = new Set(options.chapterIds);
  return book.chapters.filter(
    (c) => want.has(c.id) && !c.compile?.omitFromExport,
  );
}

export function chapterIdsForCompile(book: Book): string[] {
  return book.chapters
    .filter((c) => !c.compile?.omitFromExport)
    .map((c) => c.id);
}

export function defaultCompileOptions(book: Book): CompileOptions {
  return {
    preset: "reading",
    chapterIds: chapterIdsForCompile(book),
    includeTitlePage: true,
    includeToc: true,
    sceneBreak: "asterisks",
    includeDedication: false,
    includeCopyright: true,
    includeEpigraph: false,
    includeToTheReader: true,
    includeAboutTheAuthor: true,
    trimSize: "6x9",
    runningHeaders: true,
    // Off by default — KDP “no bleed” expects exact trim (e.g. 5.5×8.5). Bleed
    // expands the MediaBox to 5.625×8.75 and must be matched in KDP’s Bleed setting.
    bleed: false,
    // Off by default — only meaningful with bleed, and marks can confuse uploads.
    cropMarks: false,
    blackAndWhite: true,
    cornerOrnaments: true,
  };
}

/** Merge persisted book settings with current chapter list. */
export function compileOptionsForBook(book: Book): CompileOptions {
  const base = defaultCompileOptions(book);
  const saved = book.compileSettings;
  if (!saved) return base;

  return {
    preset: saved.preset ?? base.preset,
    chapterIds: base.chapterIds,
    includeTitlePage: saved.includeTitlePage ?? base.includeTitlePage,
    includeToc: saved.includeToc ?? base.includeToc,
    sceneBreak: saved.sceneBreak ?? base.sceneBreak,
    includeDedication: saved.includeDedication ?? base.includeDedication,
    includeCopyright: saved.includeCopyright ?? base.includeCopyright,
    includeEpigraph: saved.includeEpigraph ?? base.includeEpigraph,
    includeToTheReader: saved.includeToTheReader ?? base.includeToTheReader,
    includeAboutTheAuthor:
      saved.includeAboutTheAuthor ?? base.includeAboutTheAuthor,
    trimSize: saved.trimSize ?? base.trimSize,
    runningHeaders: saved.runningHeaders ?? base.runningHeaders,
    bleed: saved.bleed ?? base.bleed,
    cropMarks: saved.cropMarks ?? base.cropMarks,
    blackAndWhite: saved.blackAndWhite ?? base.blackAndWhite,
    cornerOrnaments: saved.cornerOrnaments ?? base.cornerOrnaments,
  };
}

/** Persistable subset — chapter ids refreshed when dialog opens. */
export function compileSettingsFromOptions(
  options: CompileOptions,
): BookCompileSettings {
  return {
    preset: options.preset,
    includeTitlePage: options.includeTitlePage,
    includeToc: options.includeToc,
    sceneBreak: options.sceneBreak,
    includeDedication: options.includeDedication,
    includeCopyright: options.includeCopyright,
    includeEpigraph: options.includeEpigraph,
    includeToTheReader: options.includeToTheReader,
    includeAboutTheAuthor: options.includeAboutTheAuthor,
    trimSize: options.trimSize,
    runningHeaders: options.runningHeaders,
    bleed: options.bleed,
    cropMarks: options.cropMarks,
    blackAndWhite: options.blackAndWhite,
    cornerOrnaments: options.cornerOrnaments,
  };
}

export function emptyFrontMatter(): BookFrontMatter {
  return {};
}

function paragraphsFromText(text: string | undefined): string[] {
  if (!text?.trim()) return [];
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** Front-matter sections to render before chapter spine. */
export function frontMatterSections(
  book: Book,
  options: CompileOptions,
): FrontMatterSection[] {
  const fm = book.frontMatter ?? {};
  const sections: FrontMatterSection[] = [];

  if (options.includeEpigraph) {
    const paragraphs = paragraphsFromText(fm.epigraph);
    if (paragraphs.length) {
      sections.push({
        id: "epigraph",
        title: "Epigraph",
        paragraphs,
        attribution: fm.epigraphAttribution?.trim() || undefined,
      });
    }
  }

  if (options.includeDedication) {
    const paragraphs = paragraphsFromText(fm.dedication);
    if (paragraphs.length) {
      sections.push({
        id: "dedication",
        title: "Dedication",
        paragraphs,
      });
    }
  }

  if (options.includeCopyright) {
    const paragraphs = paragraphsFromText(
      fm.copyright?.trim() || defaultCopyrightNotice(book),
    );
    if (paragraphs.length) {
      sections.push({
        id: "copyright",
        title: "Copyright",
        paragraphs,
        variant: "copyright",
      });
    }
  }

  return sections;
}

/** End-matter pages after the last chapter (reading / self-pub). */
export function backMatterSections(
  book: Book,
  options: CompileOptions,
): FrontMatterSection[] {
  const fm = book.frontMatter ?? {};
  const sections: FrontMatterSection[] = [];

  if (options.includeToTheReader) {
    const paragraphs = paragraphsFromText(
      fm.toTheReader?.trim() || defaultToTheReader(book),
    );
    if (paragraphs.length) {
      sections.push({
        id: "to-the-reader",
        title: "To the Reader",
        paragraphs,
        variant: "back",
      });
    }
  }

  if (options.includeAboutTheAuthor) {
    const paragraphs = paragraphsFromText(
      fm.aboutTheAuthor?.trim() || defaultAboutTheAuthor(book),
    );
    if (paragraphs.length) {
      sections.push({
        id: "about-the-author",
        title: "About the Author",
        paragraphs,
        variant: "back",
      });
    }
  }

  return sections;
}

/** Fallback copyright page when the field is empty but the toggle is on. */
export function defaultCopyrightNotice(book: Book): string {
  const year = new Date().getFullYear();
  const author = book.author.trim() || "the author";
  const title = book.title.trim() || "this work";
  return [
    `Copyright © ${year} ${author}.`,
    "",
    `All rights reserved. No part of ${title} may be reproduced or used in any manner without written permission, except for brief quotations in a review.`,
  ].join("\n");
}

/** Fallback closing note when the field is empty but the toggle is on. */
export function defaultToTheReader(book: Book): string {
  const title = book.title.trim() || "this book";
  return [
    `Thank you for reading ${title}.`,
    "",
    "If these pages meant something to you, a short review — or a word to a friend who might need this story — means more than you know.",
  ].join("\n");
}

/** Fallback author bio when the field is empty but the toggle is on. */
export function defaultAboutTheAuthor(book: Book): string {
  const author = book.author.trim() || "The author";
  const title = book.title.trim() || "this book";
  return `${author} is the author of ${title}.`;
}

/** Apply a preset while keeping the current chapter selection. */
export function applyCompilePreset(
  preset: CompilePreset,
  current: CompileOptions,
): CompileOptions {
  if (preset === "submission") {
    return {
      ...current,
      preset,
      includeTitlePage: true,
      includeToc: false,
      sceneBreak: "hash",
      includeDedication: false,
      includeCopyright: false,
      includeEpigraph: false,
      includeToTheReader: false,
      includeAboutTheAuthor: false,
    };
  }
  return {
    ...current,
    preset,
    includeTitlePage: true,
    includeToc: true,
    sceneBreak: "asterisks",
    includeCopyright: true,
    includeToTheReader: true,
    includeAboutTheAuthor: true,
    blackAndWhite: current.blackAndWhite ?? true,
  };
}

/** Whether to show a part divider before this chapter in compile order. */
export function partDividerForChapter(
  chapters: Chapter[],
  index: number,
): string | null {
  const label = chapters[index]?.compile?.partLabel?.trim();
  if (!label) return null;
  const prev = index > 0 ? chapters[index - 1]?.compile?.partLabel?.trim() : null;
  if (prev === label) return null;
  return label;
}

export function compileWordCount(book: Book, options: CompileOptions): number {
  return chaptersForCompile(book, options).reduce(
    (n, c) => n + countWords(c.content ?? ""),
    0,
  );
}

/** Words in included front- and back-matter sections (not chapter body). */
export function matterWordCount(book: Book, options: CompileOptions): number {
  const sections = [
    ...frontMatterSections(book, options),
    ...backMatterSections(book, options),
  ];
  return sections.reduce(
    (n, s) =>
      n +
      countWords(s.paragraphs.join("\n\n")) +
      countWords(s.attribution ?? ""),
    0,
  );
}

function pagesForMatterSection(
  section: FrontMatterSection,
  wordsPerPage: number,
): number {
  const words =
    countWords(section.paragraphs.join("\n\n")) +
    countWords(section.attribution ?? "");
  return Math.max(1, Math.ceil(words / Math.max(1, wordsPerPage)));
}

/**
 * Estimated total interior PDF pages for spine / KDP gutter — chapters plus
 * title page, front matter, TOC, part dividers, recto blanks, back matter,
 * and trailing blanks. Always even; minimum 24.
 */
export function estimatePrintPageCount(
  book: Book,
  options: CompileOptions,
): number {
  const chapters = chaptersForCompile(book, options);
  const trim = options.trimSize;
  const wpp = trim === "6x9" ? 280 : trim === "5.5x8.5" ? 250 : 220;
  const reading = options.preset === "reading";

  let pages = 0;

  if (options.includeTitlePage) pages += 1;

  for (const section of frontMatterSections(book, options)) {
    pages += pagesForMatterSection(section, wpp);
  }

  if (reading && options.includeToc && chapters.length > 0) {
    // ~28 chapter rows fit a trade TOC page.
    pages += Math.max(1, Math.ceil(chapters.length / 28));
  }

  let partPages = 0;
  for (let i = 0; i < chapters.length; i++) {
    if (partDividerForChapter(chapters, i)) partPages += 1;
  }
  pages += partPages;

  const bodyWords = chapters.reduce(
    (n, c) => n + countWords(c.content ?? ""),
    0,
  );
  let bodyPages = Math.ceil(bodyWords / wpp);
  // At least one page per chapter when content is short.
  bodyPages = Math.max(bodyPages, chapters.length);
  // Chapters open on recto — roughly every other chapter needs a blank.
  if (reading && chapters.length > 1) {
    bodyPages += Math.floor(chapters.length / 2);
  }
  pages += bodyPages;

  const back = backMatterSections(book, options);
  for (const section of back) {
    pages += pagesForMatterSection(section, wpp);
  }

  if (reading && (back.length > 0 || chapters.length > 0)) {
    pages += 2; // trailing blanks
  }

  if (pages % 2 === 1) pages += 1;
  return Math.max(24, pages);
}

export function sceneBreakText(style: SceneBreakStyle): string | null {
  if (style === "asterisks") return "* * *";
  if (style === "hash") return "#";
  if (style === "blank") return "";
  return null;
}

/** Rewrite scene-break blocks according to compile options. */
export function applySceneBreakStyle(
  blocks: ManuscriptBlock[],
  style: SceneBreakStyle,
): ManuscriptBlock[] {
  if (style === "asterisks") {
    return blocks.map((b) =>
      b.type === "scene-break" ? { ...b, text: "* * *" } : b,
    );
  }
  if (style === "hash") {
    return blocks.map((b) =>
      b.type === "scene-break" ? { ...b, text: "#" } : b,
    );
  }
  if (style === "blank") {
    return blocks.map((b) =>
      b.type === "scene-break" ? { ...b, text: "" } : b,
    );
  }
  // none — drop
  return blocks.filter((b) => b.type !== "scene-break");
}
