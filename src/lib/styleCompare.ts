import type Anthropic from "@anthropic-ai/sdk";
import { asObjectArray } from "./asObjectArray";
import { chapterToPlainText } from "./developmentalEditor";
import { createId } from "./utils";
import type {
  Book,
  Chapter,
  StyleCompareContrast,
  StyleCompareFlag,
  StyleCompareReview,
  StyleCompareState,
  StyleProfile,
  StyleReference,
  StyleReferenceExcerpt,
} from "./types";

/** Soft floor so Learn has enough signal — one solid chapter is enough. */
export const STYLE_COMPARE_MIN_WORDS = 1_500;

export const STYLE_COMPARE_MAX_TOKENS = 16_384;
export const STYLE_LEARN_TOOL = "save_style_profile";
export const STYLE_COMPARE_TOOL = "save_style_compare";

/** Cap reference sample sent with a compare call. */
export const STYLE_COMPARE_SAMPLE_CHARS = 12_000;
/** Per-window budget when learning a long paste. */
export const STYLE_LEARN_WINDOW_CHARS = 28_000;

export function countWords(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

export function emptyReferenceExcerpt(
  partial?: Partial<Pick<StyleReferenceExcerpt, "label" | "text">>,
): StyleReferenceExcerpt {
  return {
    id: createId(),
    label: partial?.label?.trim() || "Chapter",
    text: partial?.text ?? "",
  };
}

/** Join labeled excerpts for learn/compare windows. */
export function joinReferenceExcerpts(
  excerpts: StyleReferenceExcerpt[],
): string {
  return excerpts
    .map((e) => {
      const label = e.label.trim() || "Chapter";
      const text = e.text.trim();
      if (!text) return "";
      return `### ${label}\n\n${text}`;
    })
    .filter(Boolean)
    .join("\n\n---\n\n");
}

export function wordCountForExcerpts(
  excerpts: StyleReferenceExcerpt[],
): number {
  return excerpts.reduce((sum, e) => sum + countWords(e.text), 0);
}

function normalizeExcerpt(
  raw: Partial<StyleReferenceExcerpt> | null | undefined,
): StyleReferenceExcerpt | null {
  if (!raw?.text?.trim()) return null;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : createId(),
    label: (raw.label ?? "Chapter").trim().slice(0, 120) || "Chapter",
    text: raw.text.trim(),
  };
}

function excerptsFromReference(
  r: Partial<StyleReference>,
): StyleReferenceExcerpt[] {
  const fromList = asObjectArray<StyleReferenceExcerpt>(r.excerpts)
    .map(normalizeExcerpt)
    .filter(Boolean) as StyleReferenceExcerpt[];
  if (fromList.length > 0) return fromList;
  if (r.sourceText?.trim()) {
    return [
      emptyReferenceExcerpt({
        label: "Paste",
        text: r.sourceText.trim(),
      }),
    ];
  }
  return [];
}

export function emptyStyleCompare(): StyleCompareState {
  return { references: [], reviews: [], activeReferenceId: null };
}

export function ensureStyleCompare(
  book: Omit<Book, "styleCompare" | "dump"> & {
    styleCompare?: StyleCompareState;
    dump?: Book["dump"];
  },
): Book {
  const raw = book.styleCompare;
  return {
    ...book,
    styleCompare: {
      references: Array.isArray(raw?.references)
        ? (raw.references
            .map(normalizeReference)
            .filter(Boolean) as StyleReference[])
        : [],
      reviews: Array.isArray(raw?.reviews)
        ? (raw.reviews.map(normalizeReview).filter(Boolean) as StyleCompareReview[])
        : [],
      activeReferenceId: raw?.activeReferenceId ?? null,
    },
    dump: book.dump ?? { pages: [], activePageId: "" },
  } as Book;
}

function normalizeProfile(raw: unknown): StyleProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Partial<StyleProfile>;
  if (!p.summary?.trim()) return null;
  const moves = Array.isArray(p.signatureMoves)
    ? p.signatureMoves
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter(Boolean)
        .map((s) => s.slice(0, 280))
        .slice(0, 12)
    : [];
  return {
    summary: p.summary.trim().slice(0, 1200),
    sentenceRhythm: (p.sentenceRhythm ?? "").trim().slice(0, 600),
    diction: (p.diction ?? "").trim().slice(0, 600),
    povAndTense: (p.povAndTense ?? "").trim().slice(0, 400),
    dialogue: (p.dialogue ?? "").trim().slice(0, 600),
    signatureMoves: moves,
    avoidGeneralities: (p.avoidGeneralities ?? "").trim().slice(0, 600),
  };
}

function normalizeReference(
  r: Partial<StyleReference>,
): StyleReference | null {
  if (!r?.id || !r.title?.trim()) return null;
  const excerpts = excerptsFromReference(r);
  if (excerpts.length === 0) return null;
  const sourceText = joinReferenceExcerpts(excerpts);
  if (!sourceText.trim()) return null;
  return {
    id: r.id,
    title: r.title.trim().slice(0, 200),
    author: r.author?.trim().slice(0, 200) || undefined,
    sourceText,
    excerpts,
    wordCount: wordCountForExcerpts(excerpts),
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
    profile: normalizeProfile(r.profile) ?? null,
  };
}

function normalizeContrast(raw: unknown): StyleCompareContrast | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Partial<StyleCompareContrast>;
  if (!c.dimension?.trim() || !c.referenceDoes?.trim() || !c.youDo?.trim()) {
    return null;
  }
  return {
    dimension: c.dimension.trim().slice(0, 80),
    referenceDoes: c.referenceDoes.trim().slice(0, 500),
    youDo: c.youDo.trim().slice(0, 500),
  };
}

function normalizeFlag(raw: unknown): StyleCompareFlag | null {
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Partial<StyleCompareFlag> & {
    suggestion?: string;
    prose?: string;
    move?: string;
    proseSuggestion?: string;
  };
  const excerpt = f.excerpt?.trim() ?? "";
  const note = f.note?.trim() ?? "";
  if (!excerpt || !note) return null;

  const who = (f.who ?? "").trim().slice(0, 120);
  const legacySuggestion = (f.suggestion ?? "").trim();
  const legacyProse = (f.prose ?? f.proseSuggestion ?? "").trim();
  const legacyMove = (f.move ?? "").trim();
  let rewrite = (f.rewrite ?? "").trim();
  if (!rewrite) {
    // Prefer the behavioral lane, then prose, then old single suggestion.
    rewrite = legacyMove || legacyProse || legacySuggestion;
  }
  if (!rewrite && note.length < 20) return null;

  return {
    id: typeof f.id === "string" && f.id ? f.id : createId(),
    excerpt: excerpt.slice(0, 280),
    note: note.slice(0, 600),
    who,
    rewrite: rewrite.slice(0, 720),
  };
}

function normalizeSeenExcerpts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const t = item.trim().slice(0, 280);
    if (t.length < 8) continue;
    const key = excerptMatchKey(t);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 80) break;
  }
  return out;
}

/** Collapse whitespace for overlap checks between prior and new excerpts. */
export function excerptMatchKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 160);
}

/** True when a new excerpt reuses (or is reused by) a prior flag moment. */
export function excerptOverlapsPrior(
  excerpt: string,
  priors: string[],
): boolean {
  const key = excerptMatchKey(excerpt);
  if (key.length < 16) return false;
  return priors.some((p) => {
    const pk = excerptMatchKey(p);
    if (pk.length < 16) return false;
    if (key === pk) return true;
    // Same beat only when one quote fully contains the other (min length).
    const shorter = key.length <= pk.length ? key : pk;
    const longer = key.length <= pk.length ? pk : key;
    if (shorter.length < 28) return false;
    return longer.includes(shorter);
  });
}

export function accumulateSeenExcerpts(
  previous: StyleCompareReview | undefined,
  flags: StyleCompareFlag[],
): string[] {
  return normalizeSeenExcerpts([
    ...(previous?.seenExcerpts ?? []),
    ...(previous?.flags ?? []).map((f) => f.excerpt),
    ...flags.map((f) => f.excerpt),
  ]);
}

function normalizeReview(
  r: Partial<StyleCompareReview>,
): StyleCompareReview | null {
  if (!r?.id || !r.referenceId || !r.chapterId) return null;
  const flags = asObjectArray(r.flags)
    .map(normalizeFlag)
    .filter(Boolean)
    .slice(0, 40) as StyleCompareFlag[];
  const seenExcerpts =
    flags.length === 0
      ? undefined
      : normalizeSeenExcerpts([
          ...(Array.isArray(r.seenExcerpts) ? r.seenExcerpts : []),
          ...flags.map((f) => f.excerpt),
        ]);
  return {
    id: r.id,
    referenceId: r.referenceId,
    chapterId: r.chapterId,
    chapterTitle: (r.chapterTitle ?? "").trim().slice(0, 200),
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
    summary: (r.summary ?? "").trim().slice(0, 1200),
    contrasts: asObjectArray(r.contrasts)
      .map(normalizeContrast)
      .filter(Boolean)
      .slice(0, 16) as StyleCompareContrast[],
    flags,
    seenExcerpts: seenExcerpts?.length ? seenExcerpts : undefined,
  };
}

export function referenceById(
  state: StyleCompareState | undefined,
  id: string | null | undefined,
): StyleReference | null {
  if (!id) return null;
  return (state?.references ?? []).find((r) => r.id === id) ?? null;
}

export function latestCompareForChapter(
  state: StyleCompareState | undefined,
  referenceId: string,
  chapterId: string,
): StyleCompareReview | undefined {
  return (state?.reviews ?? []).find(
    (r) => r.referenceId === referenceId && r.chapterId === chapterId,
  );
}

export function upsertStyleReference(
  state: StyleCompareState,
  reference: StyleReference,
): StyleCompareState {
  const existing = state.references.findIndex((r) => r.id === reference.id);
  const references =
    existing >= 0
      ? state.references.map((r, i) => (i === existing ? reference : r))
      : [reference, ...state.references];
  return {
    ...state,
    references,
    activeReferenceId: reference.id,
  };
}

export function removeStyleReference(
  state: StyleCompareState,
  referenceId: string,
): StyleCompareState {
  const references = state.references.filter((r) => r.id !== referenceId);
  const reviews = state.reviews.filter((r) => r.referenceId !== referenceId);
  const activeReferenceId =
    state.activeReferenceId === referenceId
      ? (references[0]?.id ?? null)
      : state.activeReferenceId;
  return { references, reviews, activeReferenceId };
}

export function applyStyleProfile(
  state: StyleCompareState,
  referenceId: string,
  profile: StyleProfile,
): StyleCompareState {
  return {
    ...state,
    references: state.references.map((r) =>
      r.id === referenceId
        ? { ...r, profile, updatedAt: Date.now() }
        : r,
    ),
    activeReferenceId: referenceId,
  };
}

export function mergeStyleCompareReview(
  state: StyleCompareState,
  review: StyleCompareReview,
): StyleCompareState {
  const previous = state.reviews.find(
    (r) =>
      r.referenceId === review.referenceId &&
      r.chapterId === review.chapterId,
  );
  // Empty flag runs reset history so the next Compare isn't blocked forever.
  const seenExcerpts =
    review.flags.length === 0
      ? undefined
      : accumulateSeenExcerpts(previous, review.flags);
  const withHistory: StyleCompareReview = {
    ...review,
    seenExcerpts,
  };
  const reviews = [
    withHistory,
    ...state.reviews.filter(
      (r) =>
        !(
          r.referenceId === review.referenceId &&
          r.chapterId === review.chapterId
        ),
    ),
  ];
  return {
    ...state,
    reviews,
    activeReferenceId: review.referenceId,
  };
}

/** Split a long paste into windows. Prefer one window stream per labeled excerpt. */
export function partitionStyleLearnWindows(
  text: string,
  maxChars = STYLE_LEARN_WINDOW_CHARS,
  excerpts?: StyleReferenceExcerpt[],
): Array<{ index: number; total: number; plain: string; label?: string }> {
  const filled = (excerpts ?? [])
    .map((e) => ({
      label: e.label.trim() || "Chapter",
      text: e.text.replace(/\r\n/g, "\n").trim(),
    }))
    .filter((e) => e.text.length >= 40);

  if (filled.length > 0) {
    const parts: Array<{ plain: string; label: string }> = [];
    for (const ex of filled) {
      const labeled = `### ${ex.label}\n\n${ex.text}`;
      const slices = splitPlainIntoWindows(labeled, maxChars);
      for (const slice of slices) {
        if (proseSignal(slice) < 40) continue;
        parts.push({ plain: slice, label: ex.label });
      }
    }
    if (parts.length > 0) {
      return parts.map((p, i) => ({
        index: i,
        total: parts.length,
        plain: p.plain,
        label: p.label,
      }));
    }
  }

  const plain = text.replace(/\r\n/g, "\n").trim();
  if (!plain) return [];
  if (plain.length <= maxChars) {
    return proseSignal(plain) < 40
      ? []
      : [{ index: 0, total: 1, plain }];
  }
  const slices = splitPlainIntoWindows(plain, maxChars).filter(
    (s) => proseSignal(s) >= 40,
  );
  const parts = slices.length ? slices : [plain.slice(0, maxChars)];
  return parts.map((c, i) => ({
    index: i,
    total: parts.length,
    plain: c,
  }));
}

/** Real letters/digits — skips windows that are only ### headers / --- separators. */
function proseSignal(text: string): number {
  return (text.match(/[A-Za-z0-9]/g) ?? []).length;
}

function splitPlainIntoWindows(plain: string, maxChars: number): string[] {
  if (plain.length <= maxChars) return [plain];
  const paras = plain.split(/\n{2,}/);
  const chunks: string[] = [];
  let buf = "";
  for (const p of paras) {
    if (!p.trim()) continue;
    // Don't start a window with only a section rule / header.
    if (!buf && proseSignal(p) < 20 && p.length < 80) continue;
    if (p.length > maxChars) {
      if (buf) {
        chunks.push(buf);
        buf = "";
      }
      for (let i = 0; i < p.length; i += maxChars) {
        chunks.push(p.slice(i, i + maxChars));
      }
      continue;
    }
    if (!buf) {
      buf = p;
    } else if (buf.length + p.length + 2 > maxChars) {
      chunks.push(buf);
      buf = p;
    } else {
      buf = `${buf}\n\n${p}`;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.length ? chunks : [plain.slice(0, maxChars)];
}

/** Evenly sample chunks from the full paste (or across labeled excerpts). */
export function sampleReferenceText(
  sourceText: string,
  maxChars = STYLE_COMPARE_SAMPLE_CHARS,
  excerpts?: StyleReferenceExcerpt[],
): string {
  if (excerpts && excerpts.length > 1) {
    const parts = excerpts
      .map((e) => {
        const text = e.text.trim();
        if (!text) return "";
        const budget = Math.max(800, Math.floor(maxChars / excerpts.length));
        const slice =
          text.length <= budget
            ? text
            : `${text.slice(0, Math.floor(budget * 0.55))}\n[…]\n${text.slice(-Math.floor(budget * 0.35))}`;
        return `### ${e.label.trim() || "Chapter"}\n\n${slice}`;
      })
      .filter(Boolean);
    const joined = parts.join("\n\n---\n\n");
    if (joined.length <= maxChars) return joined;
    return joined.slice(0, maxChars);
  }

  const plain = sourceText.replace(/\r\n/g, "\n").trim();
  if (plain.length <= maxChars) return plain;
  const third = Math.floor(maxChars / 3);
  const midStart = Math.max(0, Math.floor(plain.length / 2) - Math.floor(third / 2));
  const endStart = Math.max(0, plain.length - third);
  return [
    plain.slice(0, third),
    plain.slice(midStart, midStart + third),
    plain.slice(endStart),
  ].join("\n\n[…]\n\n");
}

export function formatStyleProfileBlock(profile: StyleProfile): string {
  const moves =
    profile.signatureMoves.length === 0
      ? "(none)"
      : profile.signatureMoves.map((m) => `- ${m}`).join("\n");
  return [
    `SUMMARY: ${profile.summary}`,
    `SENTENCE RHYTHM: ${profile.sentenceRhythm}`,
    `DICTION: ${profile.diction}`,
    `POV & TENSE: ${profile.povAndTense}`,
    `DIALOGUE: ${profile.dialogue}`,
    `SIGNATURE MOVES:\n${moves}`,
    `DO NOT INVENT BEYOND THE PASTE: ${profile.avoidGeneralities}`,
  ].join("\n");
}

export function mergeStyleProfiles(
  parts: StyleProfile[],
): StyleProfile | null {
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  const moves = Array.from(
    new Set(parts.flatMap((p) => p.signatureMoves)),
  ).slice(0, 12);
  const last = parts[parts.length - 1]!;
  return {
    summary: parts
      .map((p) => p.summary)
      .join(" ")
      .slice(0, 1200),
    sentenceRhythm: parts.map((p) => p.sentenceRhythm).filter(Boolean).join(" ").slice(0, 600) || last.sentenceRhythm,
    diction: parts.map((p) => p.diction).filter(Boolean).join(" ").slice(0, 600) || last.diction,
    povAndTense: last.povAndTense || parts.find((p) => p.povAndTense)?.povAndTense || "",
    dialogue: parts.map((p) => p.dialogue).filter(Boolean).join(" ").slice(0, 600) || last.dialogue,
    signatureMoves: moves,
    avoidGeneralities:
      parts.map((p) => p.avoidGeneralities).filter(Boolean).join(" ").slice(0, 600) ||
      last.avoidGeneralities,
  };
}

export type StyleLearnPayload = {
  summary?: string;
  sentenceRhythm?: string;
  diction?: string;
  povAndTense?: string;
  dialogue?: string;
  signatureMoves?: string[];
  avoidGeneralities?: string;
};

export type StyleComparePayload = {
  summary?: string;
  contrasts?: Array<{
    dimension?: string;
    referenceDoes?: string;
    youDo?: string;
  }>;
  flags?: Array<{
    excerpt?: string;
    note?: string;
    who?: string;
    rewrite?: string;
    /** @deprecated */
    prose?: string;
    /** @deprecated */
    move?: string;
    /** @deprecated */
    suggestion?: string;
  }>;
};

export function normalizeLearnPayload(
  payload: StyleLearnPayload | null,
): StyleProfile | null {
  return normalizeProfile(payload);
}

export function normalizeComparePayload(
  payload: StyleComparePayload | null,
  args: {
    referenceId: string;
    chapter: Pick<Chapter, "id" | "title">;
    /** Drop flags that reuse moments from earlier Compare passes. */
    priorExcerpts?: string[];
  },
): StyleCompareReview | null {
  if (!payload) return null;
  const contrasts = asObjectArray(payload.contrasts)
    .map(normalizeContrast)
    .filter(Boolean)
    .slice(0, 16) as StyleCompareContrast[];
  const priors = normalizeSeenExcerpts(args.priorExcerpts ?? []);
  const parsed = (
    asObjectArray(payload.flags)
      .map(normalizeFlag)
      .filter(Boolean) as StyleCompareFlag[]
  ).slice(0, 40);
  const fresh =
    priors.length === 0
      ? parsed
      : parsed.filter((f) => !excerptOverlapsPrior(f.excerpt, priors));
  // Never leave the panel with zero flags when the model returned some —
  // over-aggressive prior filtering was wiping whole Compare runs.
  const flags = fresh.length > 0 ? fresh : parsed;
  if (!payload.summary?.trim() && contrasts.length === 0 && flags.length === 0) {
    return null;
  }
  return {
    id: createId(),
    referenceId: args.referenceId,
    chapterId: args.chapter.id,
    chapterTitle: args.chapter.title,
    createdAt: Date.now(),
    summary: (payload.summary ?? "").trim().slice(0, 1200),
    contrasts,
    flags,
    seenExcerpts: priors.length ? priors : undefined,
  };
}

const HARD_LEARN_RULES = `HARD RULES — NON-NEGOTIABLE:
- You may ONLY use the pasted REFERENCE TEXT provided in this request (and, for compare, the author's CHAPTER TEXT).
- If the user named a famous book or author, do NOT fill gaps from training knowledge of that book. If the paste does not show a trait, say you cannot tell from the excerpt.
- Prefer short verbatim quotes from the paste as evidence.
- Never invent plot, characters, or style traits from outside the paste.
- Do NOT insert, paste, or apply anything into the author's manuscript. Suggestions exist only in this response.`;

export function styleLearnSystemPrompt(): string {
  return `You are a prose stylist building a hard-learned STYLE PROFILE from a pasted excerpt of another book.

${HARD_LEARN_RULES}

Your job: describe how THIS paste actually writes — sentence rhythm, diction, POV/tense, dialogue habits, and signature moves — with concrete quotes from the paste.

DICTION / REGISTER — call out explicitly when present in the paste:
- Modern slang, colloquialisms, curse words (including interior/profane thought), casual vs formal address
- How often and how casually those land (one sharp curse vs a steady register)
Quote them. Do not sanitize the profile — if the paste swears or slang-talks, say so.

CHARACTER ENERGY — call out explicitly when present in the paste (put in signatureMoves AND summary):
- How people act under pressure (impulse, body, decision, confrontation vs watching)
- Appetite, impatience, rudeness, physicality — concrete habits with quotes
- Signature behavioral moves (what they DO, not only how sentences sound)
- When clear, name the FMC vs MMC habits separately (how she pushes vs how he pushes)

When the paste includes labeled sections (### Opening, ### Ch 12, etc.), treat them as different areas of the same book — learn habits that hold across sections, and note register shifts between early/late material when they appear.

When the paste is split into windows, profile only what appears in THIS window; later windows will be merged. Each window you receive contains real prose — never claim a window is empty or refuse to profile it. Stay specific; do not pad with generic MFA advice.`;
}

export function styleCompareSystemPrompt(): string {
  return `You are a prose stylist and character coach comparing the author's chapter to a hard-learned reference style profile (built only from a paste).

${HARD_LEARN_RULES}

AUTHOR CHAPTER GRAMMAR — READ BEFORE YOU WRITE (non-negotiable):
- Detect PERSON and TENSE from the AUTHOR CHAPTER TEXT only (pronouns: I/me/my = first person; he/she/they as narrated other = third). Do NOT copy the reference profile's POV/tense onto the author.
- If the chapter is first person, every rewrite uses I/me/my (or we). If past tense, stay past. Never "she would…" for a first-person narrator beat — use "I wouldn't… I'd…".
- Getting person wrong is a failure.

CAST — FMC / MMC (both books):
- Infer the author's FMC and MMC from the chapter (who the scene centers; gendered names/pronouns). Infer the reference FMC/MMC from the paste/profile when visible.
- Each flag names the match in \`who\` (examples: "Your FMC ← their FMC", "Your MMC ← their MMC", "Your FMC ← their MMC" when the energy borrow crosses).
- Rewrites borrow the matching reference character's appetite, impulse, body, and register — not a generic "reference voice."

YOUR JOB (flags only matter in the UI):
1) Internally notice voice + character-energy gaps (tiny summary ok; no essays).
2) Flag concrete moments in the AUTHOR chapter that are flatter / safer / more passive than the reference.
3) ONE \`rewrite\` per flag — replacement prose for that excerpt, not coaching:
   - Write the beat as finished manuscript lines the author could aim at.
   - The matching reference character's impulse is ALREADY happening in the prose (body, decision, edge, register) — do not narrate advice about what they "would" do.
   - Same scene moment and facts; change what the person does/says and how it sounds.
   - Length: roughly the excerpt (1–4 sentences). AUTHOR person + tense only.
   - Never paste a sentence from the reference.

BANNED in rewrite (put diagnosis in \`note\` instead):
- "he would / she would / I would / they'd / instead / try / perhaps / consider"
- Synonym swaps of the same passive beat
- Stage directions outside the voice ("[she stands up]")

GOOD rewrite: the quieter beat becomes a lived action in the author's POV — diction + choice fused.
Example shape (first-person past): not "I wouldn't sit there — I'd shove the chair back."
But: "I shoved the chair back before the apology finished leaving his mouth."

REGISTER: if the reference swears / slangs / thinks dirty, the rewrite carries that while the harder action happens.

COVERAGE:
- Far from reference → 12–20 flags across early/mid/late chapter.
- Close → 3–8.
- Empty flags with a "far" summary is a failure.
- Re-run: prior excerpts forbidden; fresh moments only.`;
}

export function styleLearnTool(): Anthropic.Tool {
  return {
    name: STYLE_LEARN_TOOL,
    description:
      "Save a hard-learned style profile grounded only in the pasted reference text.",
    input_schema: {
      type: "object" as const,
      properties: {
        summary: {
          type: "string",
          description: "3–6 sentences: how this paste actually writes.",
        },
        sentenceRhythm: {
          type: "string",
          description: "Length, cadence, fragments, parallelism — with evidence.",
        },
        diction: {
          type: "string",
          description: "Word choice, register, sensory vs abstract — with quotes.",
        },
        povAndTense: {
          type: "string",
          description: "Governing POV and tense as visible in the paste.",
        },
        dialogue: {
          type: "string",
          description: "How dialogue is tagged, paced, and voiced in the paste.",
        },
        signatureMoves: {
          type: "array",
          items: { type: "string" },
          description:
            "Concrete habits from the paste — include character behavior (what people DO under pressure) with a short verbatim quote, not only sentence craft.",
        },
        avoidGeneralities: {
          type: "string",
          description:
            "What you refuse to claim because the paste does not show it.",
        },
      },
      required: [
        "summary",
        "sentenceRhythm",
        "diction",
        "povAndTense",
        "dialogue",
        "signatureMoves",
        "avoidGeneralities",
      ],
    },
  };
}

export function styleCompareTool(): Anthropic.Tool {
  return {
    name: STYLE_COMPARE_TOOL,
    description:
      "Save style-compare flags: each flag is one rewrite of the beat as the matching reference FMC/MMC would live it — panel only, never manuscript edits.",
    input_schema: {
      type: "object" as const,
      properties: {
        summary: {
          type: "string",
          description:
            "Optional 1 short sentence on distance/gap. Do not write POV lectures — person/tense belong in the rewrites.",
        },
        contrasts: {
          type: "array",
          description: "Optional; usually empty. UI does not show these.",
          items: {
            type: "object",
            properties: {
              dimension: { type: "string" },
              referenceDoes: { type: "string" },
              youDo: { type: "string" },
            },
            required: ["dimension", "referenceDoes", "youDo"],
          },
        },
        flags: {
          type: "array",
          description:
            "Locatable moments in the AUTHOR chapter. When far: 12–20 spanning early/mid/late. When close: 3–8. One rewrite each.",
          items: {
            type: "object",
            properties: {
              excerpt: {
                type: "string",
                description:
                  "Short contiguous verbatim quote from the AUTHOR's chapter.",
              },
              note: {
                type: "string",
                description:
                  "1–2 lines of diagnosis only (what's soft / which cast energy is missing). Not the rewrite.",
              },
              who: {
                type: "string",
                description:
                  "Cast match, e.g. \"Your FMC ← their FMC\" or \"Your MMC ← their MMC\".",
              },
              rewrite: {
                type: "string",
                description:
                  "REQUIRED: replacement prose for the excerpt (1–4 sentences), same scene, AUTHOR person/tense. The reference character's harder action and register are already in the lines — no 'would/should/try' coaching. Never paste from the reference.",
              },
            },
            required: ["excerpt", "note", "who", "rewrite"],
          },
        },
      },
      required: ["flags"],
    },
  };
}

export function buildStyleLearnContext(args: {
  title: string;
  author?: string;
  windowPlain: string;
  windowIndex: number;
  windowTotal: number;
  sectionLabel?: string;
}): string {
  const label = [
    `REFERENCE TITLE (label only — do not invent style from memory): ${args.title}`,
    args.author ? `ATTRIBUTED AUTHOR (label only): ${args.author}` : "",
    args.sectionLabel
      ? `SECTION IN THE PASTE: ${args.sectionLabel}`
      : "",
    args.windowTotal > 1
      ? `WINDOW ${args.windowIndex + 1} of ${args.windowTotal} of the paste. This window has real prose below — profile it. Do not claim the window is empty.`
      : "Full pasted reference text follows.",
  ]
    .filter(Boolean)
    .join("\n");

  return `${label}

REFERENCE TEXT (only source of truth):
---
${args.windowPlain}
---`;
}

/** Cheap pronoun skim so the model is nudged toward the AUTHOR's person. */
export function detectAuthorPersonHint(plain: string): string {
  const sample = plain.slice(0, 12_000);
  const words = sample.match(/[A-Za-z']+/g) ?? [];
  if (words.length < 40) return "Person unclear from sample — inspect pronouns carefully.";
  let first = 0;
  let third = 0;
  for (const w of words) {
    const lower = w.toLowerCase();
    if (
      lower === "i" ||
      lower === "i'm" ||
      lower === "i'd" ||
      lower === "i'll" ||
      lower === "i've" ||
      lower === "me" ||
      lower === "my" ||
      lower === "myself"
    ) {
      first += 1;
    } else if (
      lower === "he" ||
      lower === "she" ||
      lower === "him" ||
      lower === "her" ||
      lower === "his" ||
      lower === "hers" ||
      lower === "himself" ||
      lower === "herself"
    ) {
      third += 1;
    }
  }
  if (first >= third * 1.2 && first >= 8) {
    return "Likely FIRST PERSON (I/me/my dominate). Rewrites MUST use I/me/my — never she/he for the narrator.";
  }
  if (third >= first * 1.2 && third >= 8) {
    return "Likely THIRD PERSON (he/she dominate). Match the chapter's gendered pronouns and tense.";
  }
  return "Mixed pronouns — decide person from the flagged beat's narrator, not from the reference profile.";
}

export function buildStyleCompareContext(args: {
  reference: StyleReference;
  profile: StyleProfile;
  chapter: Pick<Chapter, "id" | "title" | "content">;
  chapterPlain?: string;
  /** Excerpts from a previous compare — re-runs should avoid these. */
  priorExcerpts?: string[];
}): string {
  const sample = sampleReferenceText(
    args.reference.sourceText,
    STYLE_COMPARE_SAMPLE_CHARS,
    args.reference.excerpts,
  );
  const chapterPlain =
    args.chapterPlain ?? chapterToPlainText(args.chapter.content ?? "");
  const personHint = detectAuthorPersonHint(chapterPlain);

  const prior = (args.priorExcerpts ?? [])
    .map((e) => e.trim())
    .filter(Boolean)
    .slice(0, 60);
  const priorBlock =
    prior.length === 0
      ? ""
      : `
FRESH PASS — this is a re-run. The following excerpts were already flagged on earlier passes. They are FORBIDDEN — do not flag them again, even with lightly different wording. Pick DIFFERENT moments from other parts of the chapter (especially sections you have not covered yet) and write NEW rewrites:
${prior.map((e) => `- “${e.slice(0, 140)}”`).join("\n")}
`;

  return `REFERENCE: “${args.reference.title}”${
    args.reference.author ? ` — ${args.reference.author}` : ""
  }
(Title is a label. Style evidence comes only from the profile + sample below.)

HARD-LEARNED PROFILE:
${formatStyleProfileBlock(args.profile)}

REFERENCE SAMPLE (from the paste — not the whole book):
---
${sample}
---
${priorBlock}
AUTHOR CHAPTER: “${args.chapter.title || "Untitled"}”
AUTHOR PERSON HINT (from this chapter's pronouns — trust the chapter over the reference profile): ${personHint}
---
${chapterPlain}
---`;
}

export function formatComparePin(args: {
  referenceTitle: string;
  excerpt: string;
  note: string;
  who?: string;
  rewrite?: string;
}): string {
  const lines = [
    `Style compare · ${args.referenceTitle}`,
    args.who?.trim() ? args.who.trim() : "",
    args.excerpt.trim() ? `re: “${args.excerpt.trim().slice(0, 120)}”` : "",
    args.note.trim(),
    args.rewrite?.trim() ? `try: ${args.rewrite.trim()}` : "",
  ].filter(Boolean);
  return `\n\n—\n${lines.join("\n")}\n`;
}
