/** Plain text of the first H1 in chapter HTML, or null if none. */
export function extractChapterHeading(html: string): string | null {
  const match = /<h1(\s[^>]*)?>([\s\S]*?)<\/h1>/i.exec(html);
  if (!match) return null;
  return stripInline(match[2]);
}

/**
 * Canonical chapter title: prefer the manuscript H1 so sidebar / outline
 * always match what appears on the page.
 */
export function syncedChapterTitle(
  chapter: Pick<{ title: string; content: string }, "title" | "content">,
): string {
  const heading = extractChapterHeading(chapter.content);
  if (heading != null && heading !== "") return heading;
  return chapter.title?.trim() || "Untitled";
}

/** Keep `chapter.title` aligned with the leading H1 when present. */
export function syncChapterTitleField<
  T extends { title: string; content: string },
>(chapter: T): T {
  const heading = extractChapterHeading(chapter.content);
  if (heading == null || heading === "" || heading === chapter.title) {
    return chapter;
  }
  return { ...chapter, title: heading };
}

/** Replace (or prepend) the first H1 so it matches the sidebar title. */
export function replaceChapterHeading(html: string, title: string): string {
  const safe = escapeHtml(title);
  if (/<h1(\s[^>]*)?>[\s\S]*?<\/h1>/i.test(html)) {
    return html.replace(
      /<h1(\s[^>]*)?>[\s\S]*?<\/h1>/i,
      `<h1$1>${safe}</h1>`,
    );
  }
  if (!html.trim()) return `<h1>${safe}</h1><p></p>`;
  return `<h1>${safe}</h1>${html}`;
}

/**
 * Fold a chapter's prose into another one: its H1 is no longer a title.
 * A number Folio generated ("Chapter 4") is dropped; anything the author
 * wrote ("Chapter Two", "The Long Dark") is kept as a line of prose.
 */
export function demoteLeadingChapterHeading(html: string): string {
  const match = /^\s*<h1(\s[^>]*)?>([\s\S]*?)<\/h1>/i.exec(html);
  if (!match) return html;
  const rest = html.slice(match.index + match[0].length);
  const text = stripInline(match[2]);
  if (!text || GENERATED_CHAPTER_RE.test(text)) return rest;
  return `<p>${match[2]}</p>${rest}`;
}

/** Put a title above existing body HTML — for halves a split left headless. */
export function prependChapterHeading(html: string, title: string): string {
  const safe = escapeHtml(title);
  if (!html.trim()) return `<h1>${safe}</h1><p></p>`;
  return `<h1>${safe}</h1>${html}`;
}

/** True when the HTML already has an H1 element (even if empty). */
export function hasChapterHeadingElement(html: string): boolean {
  return /<h1(\s[^>]*)?>[\s\S]*?<\/h1>/i.test(html);
}

/**
 * If the manuscript lost its leading H1, put the sidebar title back at the top.
 * Empty `<h1></h1>` counts as present so the author can clear and retype.
 */
export function ensureLeadingChapterHeading(
  html: string,
  title: string,
): string {
  if (hasChapterHeadingElement(html)) return html;
  return prependChapterHeading(html, title.trim() || "Untitled");
}

function stripInline(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/?(strong|b|em|i|span|a)[^>]*>/gi, "")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&lsquo;/g, "‘")
    .replace(/&rsquo;/g, "’")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCharCode(parseInt(n, 16)),
    );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** “Chapter 3”, “Chapter One”, “Chapter III — Dawn”, etc. */
const CHAPTER_NUMBER_TOKEN =
  "\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|thirty(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|forty(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|fifty(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|sixty(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|seventy(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|eighty(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|ninety(?:-?(?:one|two|three|four|five|six|seven|eight|nine))?|hundred|xx|xix|xviii|xvii|xvi|xv|xiv|xiii|xii|xi|x|ix|viii|vii|vi|v|iv|iii|ii|i";

const NUMBERED_CHAPTER_RE = new RegExp(
  `^chapter\\s+(${CHAPTER_NUMBER_TOKEN})\\b(.*)$`,
  "i",
);

/** Folio-generated bare titles: “Chapter 3” or “Chapter Three”. */
const GENERATED_CHAPTER_RE = new RegExp(
  `^chapter\\s+(${CHAPTER_NUMBER_TOKEN})$`,
  "i",
);

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
] as const;

const TENS = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
] as const;

/** Title-case English word for a chapter index (1 → One). Falls back to digits past 999. */
export function chapterNumberWord(n: number): string {
  const num = Math.floor(n);
  if (!Number.isFinite(num) || num < 1) return String(n);
  if (num < 20) return ONES[num]!;
  if (num < 100) {
    const ten = TENS[Math.floor(num / 10)]!;
    const one = ONES[num % 10]!;
    return one ? `${ten}-${one}` : ten;
  }
  if (num < 1000) {
    const hundred = ONES[Math.floor(num / 100)]!;
    const rest = num % 100;
    if (rest === 0) return `${hundred} Hundred`;
    return `${hundred} Hundred ${chapterNumberWord(rest)}`;
  }
  return String(num);
}

/** Default sidebar / H1 title for chapter index n (1-based). */
export function defaultChapterTitle(n: number): string {
  return `Chapter ${chapterNumberWord(n)}`;
}

/**
 * If title looks like a numbered chapter, rewrite the number (keep any suffix).
 * Returns null when the title should be left alone (custom names).
 */
export function applyChapterNumber(title: string, n: number): string | null {
  const trimmed = title.trim();
  if (!trimmed) return null;
  const match = NUMBERED_CHAPTER_RE.exec(trimmed);
  if (!match) return null;
  const rawSuffix = match[2] ?? "";
  const suffix = rawSuffix.trim()
    ? rawSuffix.match(/^\s*[-–—:]/)
      ? ` ${rawSuffix.trim()}`
      : rawSuffix.startsWith(" ")
        ? rawSuffix
        : ` ${rawSuffix.trim()}`
    : "";
  return `${defaultChapterTitle(n)}${suffix}`;
}

/**
 * Retitle numbered “Chapter …” entries to match list order, and sync each H1.
 * Accepts digits, English words (One…Twenty…), and roman numerals.
 * Custom titles are left alone.
 */
export function renumberNumberedChapters<
  T extends { title: string; content: string; updatedAt?: number },
>(chapters: T[]): T[] {
  const now = Date.now();
  let changed = false;
  const next = chapters.map((chapter, index) => {
    const n = index + 1;
    const heading = extractChapterHeading(chapter.content);
    const resolved =
      applyChapterNumber(chapter.title, n) ??
      (heading ? applyChapterNumber(heading, n) : null);
    if (!resolved) return chapter;

    const content = replaceChapterHeading(chapter.content, resolved);
    if (resolved === chapter.title && content === chapter.content) {
      return chapter;
    }
    changed = true;
    return {
      ...chapter,
      title: resolved,
      content,
      updatedAt: now,
    };
  });
  return changed ? next : chapters;
}
