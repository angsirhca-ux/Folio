import type { Editor } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { escapeRegExp, foldSearchChar } from "@/lib/textSearch";

function flattenDoc(doc: ProseMirrorNode): {
  text: string;
  map: number[];
} {
  let text = "";
  const map: number[] = [];

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i++) {
        const folded = foldSearchChar(node.text[i]!);
        for (let k = 0; k < folded.length; k++) {
          map.push(pos + i);
          text += folded[k];
        }
      }
    } else if (node.isBlock && text.length > 0 && !text.endsWith("\n")) {
      map.push(pos);
      text += "\n";
    }
  });

  return { text, map };
}

function excerptCandidates(
  raw: string,
  opts?: { allowShortPrefixes?: boolean },
): string[] {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const allowShortPrefixes = opts?.allowShortPrefixes !== false;

  const folded = cleaned
    .split("")
    .map((c) => foldSearchChar(c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();

  const bases = [folded, cleaned].filter(
    (c, i, arr) => c.length >= 2 && arr.indexOf(c) === i,
  );

  const out: string[] = [];
  for (const base of bases) {
    out.push(base);
    // Drop wrapping quotes/punctuation that Claude sometimes adds
    const stripped = base
      .replace(/^#\s+/, "")
      .replace(/^["'`“”‘’]+|["'`“”‘’.,;:!?]+$/g, "")
      .trim();
    if (stripped.length >= 2) out.push(stripped);
    // Mid-quote ellipsis / "[…]" from paraphrased AI excerpts — try each contiguous chunk
    for (const chunk of base.split(/\u2026|\.{3}|\[[^\]]*\]/)) {
      const part = chunk
        .replace(/^["'`“”‘’.,;:!\s]+|["'`“”‘’.,;:!\s]+$/g, "")
        .trim();
      if (part.length >= 8) out.push(part);
    }
    // Short prefixes help navigate a drifted highlight — never for Insert.
    if (allowShortPrefixes) {
      const lengths = [base.length, 96, 64, 40, 24, 16];
      for (const len of lengths) {
        if (base.length > len) out.push(base.slice(0, len).trim());
      }
    }
  }

  return out.filter((c, i, arr) => c.length >= 2 && arr.indexOf(c) === i);
}

/** Fallback when the full excerpt drifted: match the longest leading word run. */
function findByLeadingWords(
  text: string,
  map: number[],
  excerpt: string,
): { from: number; to: number } | null {
  const words = excerpt
    .split("")
    .map((c) => foldSearchChar(c))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 0);
  if (words.length < 3) return null;

  const max = Math.min(words.length, 14);
  for (let n = max; n >= 3; n--) {
    const phrase = words.slice(0, n).join(" ");
    if (phrase.length < 10) continue;
    const pattern = escapeRegExp(phrase).replace(/\\ /g, "\\s+");
    const re = new RegExp(pattern, "i");
    const match = re.exec(text);
    if (!match || match.index == null) continue;
    const start = match.index;
    const end = start + match[0].length - 1;
    if (map[start] == null || map[Math.min(end, map.length - 1)] == null) {
      continue;
    }
    return {
      from: map[start]!,
      to: map[Math.min(end, map.length - 1)]! + 1,
    };
  }
  return null;
}

export type FindExcerptOptions = {
  /**
   * When false (Insert), refuse short prefix / leading-word fallbacks so we
   * don’t replace three words with a full rewrite.
   */
  allowPartial?: boolean;
};

/** Locate an AI-flag excerpt in the ProseMirror doc (whitespace + punctuation tolerant). */
export function findExcerptRange(
  doc: ProseMirrorNode,
  excerpt: string,
  options?: FindExcerptOptions,
): { from: number; to: number } | null {
  const raw = excerpt.replace(/\s+/g, " ").trim();
  if (raw.length < 2) return null;
  const allowPartial = options?.allowPartial !== false;
  const minChars = allowPartial
    ? 2
    : Math.min(Math.max(24, Math.floor(raw.length * 0.75)), raw.length);

  const { text, map } = flattenDoc(doc);
  if (!text) return null;

  for (const candidate of excerptCandidates(raw, {
    allowShortPrefixes: allowPartial,
  })) {
    if (candidate.length < minChars) continue;
    const pattern = escapeRegExp(candidate).replace(/\\ /g, "\\s+");
    const re = new RegExp(pattern, "i");
    const match = re.exec(text);
    if (!match || match.index == null) continue;
    const start = match.index;
    const end = start + match[0].length - 1;
    if (map[start] == null || map[Math.min(end, map.length - 1)] == null) {
      continue;
    }
    return {
      from: map[start]!,
      to: map[Math.min(end, map.length - 1)]! + 1,
    };
  }

  if (!allowPartial) return null;
  return findByLeadingWords(text, map, raw);
}

/**
 * If the matched span is much shorter than the rewrite, grow it to the
 * surrounding sentence/clause inside the same paragraph so Insert is clean.
 */
function expandRangeForRewrite(
  doc: ProseMirrorNode,
  range: { from: number; to: number },
  excerpt: string,
  replacement: string,
): { from: number; to: number } {
  const excerptLen = excerpt.replace(/\s+/g, " ").trim().length;
  const replLen = replacement.replace(/\s+/g, " ").trim().length;
  if (excerptLen >= 80 && excerptLen >= replLen * 0.55) return range;

  try {
    const $from = doc.resolve(range.from);
    if (!$from.parent.isTextblock) return range;
    const blockFrom = $from.start();
    const blockTo = $from.end();
    const blockText = doc.textBetween(blockFrom, blockTo, " ", " ");
    if (blockText.length < 8) return range;

    const localFrom = Math.max(0, range.from - blockFrom);
    const localTo = Math.min(blockText.length, range.to - blockFrom);
    if (localTo <= localFrom) return range;

    const isBoundary = (i: number) => {
      if (i <= 0 || i >= blockText.length) return true;
      const ch = blockText[i - 1]!;
      if (!/[.!?…]/.test(ch)) return false;
      const next = blockText[i];
      return !next || /\s/.test(next) || /["”']/.test(next);
    };

    let start = localFrom;
    while (start > 0 && !isBoundary(start)) start -= 1;
    while (start < localFrom && /\s/.test(blockText[start]!)) start += 1;

    let end = localTo;
    while (end < blockText.length && !isBoundary(end)) end += 1;
    // Include trailing sentence punctuation.
    while (end < blockText.length && /[.!?…"”']/.test(blockText[end]!)) {
      end += 1;
    }

    const expandedLen = end - start;
    if (expandedLen < excerptLen) return range;
    // Don’t swallow the whole paragraph when the rewrite is a short fix.
    if (expandedLen > Math.max(replLen * 2.5, 420)) return range;
    if (expandedLen > 520) return range;

    return { from: blockFrom + start, to: blockFrom + end };
  } catch {
    return range;
  }
}

function findScrollParent(from: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = from;
  while (node && node !== document.body) {
    const style = window.getComputedStyle(node);
    const oy = style.overflowY;
    if (
      (oy === "auto" || oy === "scroll" || oy === "overlay") &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return (
    document.querySelector<HTMLElement>("[data-folio-scroll].folio-scroll") ??
    document.querySelector<HTMLElement>("main.folio-scroll") ??
    null
  );
}

/** Scroll a document position into the manuscript pane (not the window). */
export function scrollEditorPosIntoView(editor: Editor, pos: number) {
  if (!editor || editor.isDestroyed) return;
  const safe = Math.min(Math.max(1, pos), editor.state.doc.content.size);
  try {
    const coords = editor.view.coordsAtPos(safe);
    const scroller =
      findScrollParent(editor.view.dom) ??
      editor.view.dom.closest<HTMLElement>("[data-folio-scroll]");

    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      const top =
        scroller.scrollTop +
        coords.top -
        rect.top -
        scroller.clientHeight * 0.28;
      scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      return;
    }

    window.scrollTo({
      top: Math.max(0, window.scrollY + coords.top - window.innerHeight * 0.28),
      behavior: "smooth",
    });
  } catch {
    /* ignore */
  }
}

/**
 * Jump the manuscript to an AI note's excerpt: highlight, select, and scroll.
 * Does not steal focus from the panel (selection only).
 */
export function focusEditorExcerpt(
  editor: Editor,
  excerpt: string,
): { from: number; to: number } | null {
  if (!editor || editor.isDestroyed || !excerpt.trim()) return null;

  const range = findExcerptRange(editor.state.doc, excerpt);
  if (!range) return null;

  try {
    const selection = TextSelection.create(
      editor.state.doc,
      range.from,
      range.to,
    );
    const tr = editor.state.tr.setSelection(selection).scrollIntoView();
    editor.view.dispatch(tr);
  } catch {
    try {
      editor.commands.setTextSelection({ from: range.from, to: range.to });
    } catch {
      /* ignore */
    }
  }

  requestAnimationFrame(() => {
    scrollEditorPosIntoView(editor, range.from);
    window.setTimeout(() => scrollEditorPosIntoView(editor, range.from), 80);
  });

  return range;
}

/**
 * Replace a findable excerpt with Clarence’s suggested rewrite.
 * Returns false if the excerpt can’t be located in the open editor.
 */
export function replaceEditorExcerpt(
  editor: Editor,
  excerpt: string,
  replacement: string,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const next = replacement.replace(/\s+/g, " ").trim();
  if (!excerpt.trim() || !next) return false;

  const found = findExcerptRange(editor.state.doc, excerpt, {
    allowPartial: false,
  });
  if (!found) return false;

  const range = expandRangeForRewrite(
    editor.state.doc,
    found,
    excerpt,
    next,
  );

  const ok = editor
    .chain()
    .focus()
    .insertContentAt(
      { from: range.from, to: range.to },
      next,
      { updateSelection: true },
    )
    .run();

  if (!ok) return false;

  requestAnimationFrame(() => {
    scrollEditorPosIntoView(editor, range.from);
  });
  return true;
}
