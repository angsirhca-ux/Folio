import type {
  Book,
  Chapter,
  Character,
  DevelopmentalEditorState,
  DevelopmentalFlag,
  DevelopmentalFlagCategory,
  DevelopmentalMemoryNote,
  DevelopmentalPass,
  DevelopmentalPassKind,
  DevelopmentalSeverity,
  DevelopmentalVoiceLock,
  NarrativePersonLock,
  NarrativeTenseLock,
} from "./types";
import { DEVELOPMENTAL_CATEGORY_META } from "./types";
import { asObjectArray } from "./asObjectArray";
import { createId } from "./utils";
import { continuityNotesForPrompt } from "./continuity";
import { getSceneHtmlParts } from "./manuscriptScenes";

export { asObjectArray } from "./asObjectArray";

export const REVIEW_TOOL_NAME = "save_editorial_review";

export const CHAPTER_PLAIN_BUDGET = 90_000;
export const MAX_MEMORY_NOTES = 40;
export const MAX_PASSES_KEPT = 24;
/**
 * Runaway guard after windows merge — not a quota. Prompts must not tell
 * the model to stop at a round number.
 */
export const MAX_FLAGS_PER_PASS = 800;
/** Per Claude window (one HTTP call). Windows add up; this is not a chapter quota. */
export const MAX_FLAGS_PER_WINDOW = 200;
/** Flags-first tool output needs headroom so a dense window isn’t truncated. */
export const REVIEW_MAX_TOKENS = 16_384;
/**
 * Long chapters are reviewed in windows of this size so each Claude call
 * finishes within a single client request (~2k words per window).
 */
export const REVIEW_WINDOW_CHARS = 10_000;

/** Soft-dedupe flags by category + excerpt stem (shared by API + client). */
export function dedupeDevelopmentalFlags(
  flags: DevelopmentalFlag[],
  max = MAX_FLAGS_PER_PASS,
): DevelopmentalFlag[] {
  const seen = new Set<string>();
  const out: DevelopmentalFlag[] = [];
  for (const f of flags) {
    const key = `${f.category}:${f.excerpt.toLowerCase().slice(0, 96)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

export function emptyDevelopmentalEditor(): DevelopmentalEditorState {
  return { memory: [], passes: [] };
}

/** Map legacy Line Edit / show-dont-tell into Style & Story. */
function migratePassKind(kind: string | undefined): DevelopmentalPassKind {
  if (
    kind === "copy" ||
    kind === "story" ||
    kind === "continuity" ||
    kind === "style" ||
    kind === "action"
  ) {
    return kind;
  }
  if (kind === "line" || kind === "tense" || kind === "pov") return "copy";
  return "style";
}

function migrateFlagCategory(
  raw: string | undefined,
): DevelopmentalFlagCategory | null {
  if (!raw) return null;
  if (raw === "show-dont-tell") return "telling";
  if (
    (
      [
        "filter-words",
        "weak-verbs",
        "repetition",
        "dialogue-tags",
        "adverbs",
        "flow-rhythm",
        "redundancy",
        "word-choice",
        "dialogue-polish",
        "wrong-tense",
        "tense-shift",
        "flashback-tense",
        "sequence-of-tenses",
        "head-hop",
        "knowledge-slip",
        "outside-access",
        "person-shift",
        "telling",
        "pacing",
        "plot-holes",
        "character-voice",
        "summarized-action",
        "static-description",
        "talking-heads",
        "blurred-sequence",
        "named-emotion-action",
        "name-variants",
        "cast-mismatch",
        "location-jump",
        "timeline",
        "forgotten-detail",
        "orphan-tag",
      ] as string[]
    ).includes(raw)
  ) {
    return raw as DevelopmentalFlagCategory;
  }
  return null;
}

export function ensureDevelopmentalEditor(
  book: Omit<Book, "developmentalEditor" | "betaReaders" | "dump"> & {
    developmentalEditor?: DevelopmentalEditorState;
    betaReaders?: Book["betaReaders"];
    dump?: Book["dump"];
  },
): Book {
  const raw = book.developmentalEditor;
  const memory = (Array.isArray(raw?.memory) ? raw.memory : []).map((m) => ({
    ...m,
    kind:
      m.kind === "general" || m.kind === "preference"
        ? m.kind
        : migratePassKind(String(m.kind)),
  }));
  const passes = (Array.isArray(raw?.passes) ? raw.passes : []).map((p) => ({
    ...p,
    kind: migratePassKind(String(p.kind)),
    flags: asObjectArray<DevelopmentalFlag>(p.flags)
      .map((f) => {
        const category = migrateFlagCategory(f.category);
        if (!category) return null;
        return { ...f, category };
      })
      .filter(Boolean) as DevelopmentalFlag[],
  }));

  return {
    ...book,
    developmentalEditor: { memory, passes },
    betaReaders: book.betaReaders ?? {
      readers: [],
      memory: [],
      reviews: [],
    },
    critique: book.critique ?? {
      memory: [],
      reviews: [],
    },
    styleCompare: book.styleCompare ?? {
      references: [],
      reviews: [],
      activeReferenceId: null,
    },
    dump: book.dump ?? { pages: [], activePageId: "" },
  };
}

/** TipTap HTML → plain text for editorial review. */
export function chapterToPlainText(html: string): string {
  return html
    .replace(/<h1[^>]*>[\s\S]*?<\/h1>/gi, (m) => {
      const t = m.replace(/<[^>]+>/g, "").trim();
      return t ? `\n\n# ${t}\n\n` : "\n\n";
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<p[^>]*>/gi, "")
    .replace(/class="scene-break"[^>]*>[\s\S]*?<\/p>/gi, "\n\n* * *\n\n")
    .replace(/data-type="scene-break"[^>]*>[\s\S]*?<\/[^>]+>/gi, "\n\n* * *\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&lsquo;/g, "‘")
    .replace(/&rsquo;/g, "’")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function truncateChapterPlain(plain: string, max = CHAPTER_PLAIN_BUDGET): string {
  if (plain.length <= max) return plain;
  return `${plain.slice(0, max)}\n\n[…chapter truncated for length…]`;
}

export type ReviewTextWindow = {
  index: number;
  total: number;
  label: string;
  plain: string;
};

export type NarrativePerson = "first" | "second" | "third" | "mixed";
export type NarrativeTense = "past" | "present" | "mixed";

export const DEFAULT_VOICE_LOCK: DevelopmentalVoiceLock = {
  person: "auto",
  tense: "auto",
};

export function normalizeVoiceLock(
  raw: DevelopmentalEditorState["voice"] | null | undefined,
): DevelopmentalVoiceLock {
  const person: NarrativePersonLock =
    raw?.person === "first" ||
    raw?.person === "second" ||
    raw?.person === "third" ||
    raw?.person === "auto"
      ? raw.person
      : "auto";
  const tense: NarrativeTenseLock =
    raw?.tense === "past" || raw?.tense === "present" || raw?.tense === "auto"
      ? raw.tense
      : "auto";
  return { person, tense };
}

/**
 * Heuristic narrative person from a prose sample — used so EXAMPLE suggestions
 * stay in the chapter’s grammatical person across review windows.
 */
export function detectNarrativePerson(plain: string): NarrativePerson {
  const sample = plain.slice(0, 12_000);
  // Prefer word-boundary pronouns outside obvious dialogue when possible;
  // a simple count is enough for a strong prior.
  const first =
    (sample.match(/\bI\b/g) ?? []).length +
    (sample.match(/\bme\b/gi) ?? []).length +
    (sample.match(/\bmy\b/gi) ?? []).length +
    (sample.match(/\bmyself\b/gi) ?? []).length;
  const second =
    (sample.match(/\byou\b/gi) ?? []).length +
    (sample.match(/\byour\b/gi) ?? []).length;
  const third =
    (sample.match(/\bhe\b/gi) ?? []).length +
    (sample.match(/\bshe\b/gi) ?? []).length +
    (sample.match(/\bthey\b/gi) ?? []).length +
    (sample.match(/\bhis\b/gi) ?? []).length +
    (sample.match(/\bher\b/gi) ?? []).length +
    (sample.match(/\btheir\b/gi) ?? []).length;

  const total = first + second + third;
  if (total < 8) return "mixed";

  const firstShare = first / total;
  const secondShare = second / total;
  const thirdShare = third / total;

  if (firstShare >= 0.45 && firstShare >= thirdShare && firstShare >= secondShare) {
    return "first";
  }
  if (secondShare >= 0.4 && secondShare >= firstShare) return "second";
  if (thirdShare >= 0.45 && thirdShare >= firstShare) return "third";
  return "mixed";
}

/**
 * Heuristic narrative tense — past vs present — for rewrite locking.
 */
export function detectNarrativeTense(plain: string): NarrativeTense {
  const sample = plain.slice(0, 12_000);
  const past =
    (sample.match(/\b(was|were|had|did|said|went|came|looked|felt|thought|knew|saw|heard|walked|turned|asked|replied|whispered|smiled|opened|closed)\b/gi) ??
      []).length;
  const present =
    (sample.match(/\b(am|is|are|do|does|say|says|go|goes|come|comes|look|looks|feel|feels|think|thinks|know|knows|see|sees|hear|hears|walk|walks|turn|turns|ask|asks)\b/gi) ??
      []).length;
  const total = past + present;
  if (total < 10) return "mixed";
  const pastShare = past / total;
  const presentShare = present / total;
  if (pastShare >= 0.55 && pastShare > presentShare) return "past";
  if (presentShare >= 0.55 && presentShare > pastShare) return "present";
  return "mixed";
}

export function narrativePersonLabel(person: NarrativePerson): string {
  if (person === "first") return "FIRST PERSON (I / me / my)";
  if (person === "second") return "SECOND PERSON (you / your)";
  if (person === "third") return "THIRD PERSON (he / she / they)";
  return "MIXED or unclear — match whatever person the flagged excerpt uses";
}

export function narrativeTenseLabel(tense: NarrativeTense): string {
  if (tense === "past") return "PAST TENSE (was / said / walked)";
  if (tense === "present") return "PRESENT TENSE (am / say / walk)";
  return "MIXED or unclear — match whatever tense the flagged excerpt uses";
}

export function resolveNarrativeVoice(
  plain: string,
  lock?: DevelopmentalVoiceLock | null,
): {
  person: NarrativePerson;
  tense: NarrativeTense;
  personLocked: boolean;
  tenseLocked: boolean;
} {
  const normalized = normalizeVoiceLock(lock);
  const personLocked = normalized.person !== "auto";
  const tenseLocked = normalized.tense !== "auto";
  return {
    person: personLocked
      ? (normalized.person as NarrativePerson)
      : detectNarrativePerson(plain),
    tense: tenseLocked
      ? (normalized.tense as NarrativeTense)
      : detectNarrativeTense(plain),
    personLocked,
    tenseLocked,
  };
}

/** Reminder block injected into every review call (esp. later windows). */
export function suggestionQualityRules(
  person: NarrativePerson,
  tense: NarrativeTense = "mixed",
  opts?: { personLocked?: boolean; tenseLocked?: boolean },
): string {
  const personLine = narrativePersonLabel(person);
  const tenseLine = narrativeTenseLabel(tense);
  const personHard =
    person === "first"
      ? "HARD LOCK: rewrites MUST use I / me / my. Do NOT switch to she/he/they/the protagonist. Third-person rewrites are INVALID."
      : person === "second"
        ? "HARD LOCK: rewrites MUST use you / your. Do NOT switch to I or she/he/they."
        : person === "third"
          ? "HARD LOCK: rewrites MUST stay in third person (he/she/they). Do NOT switch to I/me/my."
          : "Match the grammatical person of the flagged excerpt exactly — never invent a different person.";
  const tenseHard =
    tense === "past"
      ? "HARD LOCK: rewrites MUST stay in past tense. Do NOT flip to present."
      : tense === "present"
        ? "HARD LOCK: rewrites MUST stay in present tense. Do NOT flip to past."
        : "Match the tense of the flagged excerpt exactly.";
  const lockNote = [
    opts?.personLocked ? "Author locked narrative person." : null,
    opts?.tenseLocked ? "Author locked narrative tense." : null,
  ]
    .filter(Boolean)
    .join(" ");

  return `SUGGESTION FORMAT (same bar for every window of a long chapter):
- Exactly ONE suggestion per flag. Commit to a single concrete rewrite the author could insert in place of the excerpt.
- EXCERPT ↔ SUGGESTION PAIRING (critical for Insert): the excerpt must be the FULL contiguous span the rewrite replaces — usually a complete sentence or independent clause, not a 2–5 word stub. If the suggestion rewrites a sentence, excerpt that whole sentence (or the whole clause). A short keyword highlight with a long rewrite is INVALID.
- Aim for excerpts of ~40–320 characters when the prose supports it. Prefer too much of the sentence over too little.
- Write the rewrite IN THE AUTHOR'S VOICE — match their diction, rhythm, sentence length, and tone. Do not clean up their style or make it "better writing." Match it.
- Narrative person: ${personLine}. ${personHard}
- Narrative tense: ${tenseLine}. ${tenseHard}
${lockNote ? `- ${lockNote}` : ""}
- Be specific: name the gesture, the image, the sensory detail. Never "show the emotion" or "reveal the tension" — actually write what that looks like on the page.
- Do NOT hedge. No "perhaps consider," no "you might try," no "something like." Just write the line.
- Keep the rewrite tight — a sentence or two, rarely three. It should drop cleanly in place of the excerpt with no leftover words.
- Same commitment and specificity in every window. Don't go vague in window 2+.`;
}


function splitOversizedPlain(plain: string, maxChars: number): string[] {
  if (plain.length <= maxChars) return [plain];
  const paras = plain.split(/\n{2,}/);
  const chunks: string[] = [];
  let buf = "";
  for (const p of paras) {
    if (!p.trim()) continue;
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

/**
 * Split a long chapter into review windows (by scene, then by paragraphs)
 * so each Claude call finishes within timeout on ~5k+ word chapters.
 */
export function partitionChapterReviewWindows(
  chapter: Pick<Chapter, "content" | "scenes" | "title">,
  maxChars = REVIEW_WINDOW_CHARS,
): ReviewTextWindow[] {
  const parts = getSceneHtmlParts(chapter.content ?? "");
  const scenes = chapter.scenes ?? [];
  const sceneBlocks: { title: string; plain: string }[] = [];

  const count = Math.max(parts.length, scenes.length, 1);
  for (let i = 0; i < count; i++) {
    const html = parts[i] ?? (i === 0 ? chapter.content ?? "" : "");
    const plain = chapterToPlainText(html);
    if (!plain.trim()) continue;
    sceneBlocks.push({
      title: scenes[i]?.title?.trim() || `Scene ${i + 1}`,
      plain,
    });
  }

  if (sceneBlocks.length === 0) {
    const plain = truncateChapterPlain(chapterToPlainText(chapter.content ?? ""));
    return [{ index: 0, total: 1, label: chapter.title || "Chapter", plain }];
  }

  type Pack = { labels: string[]; plains: string[]; size: number };
  const packs: Pack[] = [];
  let current: Pack | null = null;

  const flush = () => {
    if (!current) return;
    packs.push(current);
    current = null;
  };

  for (const block of sceneBlocks) {
    const pieces = splitOversizedPlain(block.plain, maxChars);
    for (let pi = 0; pi < pieces.length; pi++) {
      const piece = pieces[pi]!;
      const label =
        pieces.length > 1 ? `${block.title} (${pi + 1}/${pieces.length})` : block.title;
      if (!current) {
        current = { labels: [label], plains: [piece], size: piece.length };
        continue;
      }
      if (current.size + piece.length + 12 > maxChars) {
        flush();
        current = { labels: [label], plains: [piece], size: piece.length };
      } else {
        current.labels.push(label);
        current.plains.push(piece);
        current.size += piece.length + 12;
      }
    }
  }
  flush();

  // Single short chapter — one window
  if (packs.length <= 1) {
    const only = packs[0];
    const plain = only
      ? only.plains.join("\n\n* * *\n\n")
      : truncateChapterPlain(chapterToPlainText(chapter.content ?? ""));
    return [
      {
        index: 0,
        total: 1,
        label: only?.labels.join(", ") || chapter.title || "Chapter",
        plain,
      },
    ];
  }

  return packs.map((p, i) => ({
    index: i,
    total: packs.length,
    label: p.labels.join(", "),
    plain: p.plains.join("\n\n* * *\n\n"),
  }));
}

/**
 * Review windows for a single scene (optionally split if the scene is huge).
 * Returns [] when the scene index is out of range or empty.
 */
export function partitionSceneReviewWindows(
  chapter: Pick<Chapter, "content" | "scenes" | "title">,
  sceneIndex: number,
  maxChars = REVIEW_WINDOW_CHARS,
): ReviewTextWindow[] {
  if (sceneIndex < 0 || !Number.isFinite(sceneIndex)) return [];

  const parts = getSceneHtmlParts(chapter.content ?? "");
  if (sceneIndex >= parts.length) return [];

  const html = parts[sceneIndex] ?? "";
  const plain = chapterToPlainText(html);
  if (!plain.trim()) return [];

  const scenes = chapter.scenes ?? [];
  const title =
    scenes[sceneIndex]?.title?.trim() || `Scene ${sceneIndex + 1}`;
  const pieces = splitOversizedPlain(plain, maxChars);

  return pieces.map((piece, i) => ({
    index: i,
    total: pieces.length,
    label:
      pieces.length > 1 ? `${title} (${i + 1}/${pieces.length})` : title,
    plain: piece,
  }));
}

export type ReviewPayload = {
  summary: string;
  flags: Array<{
    category: DevelopmentalFlagCategory;
    severity?: DevelopmentalSeverity;
    excerpt: string;
    note: string;
    suggestions: string[];
  }>;
  memoryUpdates?: Array<{
    kind?: DevelopmentalPassKind | "general";
    text: string;
  }>;
};

function normalizeSuggestions(
  raw: unknown,
): string[] {
  const list = Array.isArray(raw)
    ? raw
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter(Boolean)
        .map((s) => s.slice(0, 420))
    : [];
  if (list.length === 0) {
    list.push("Consider what a concrete beat of action or sensory detail might do here.");
  }
  return list.slice(0, 2);
}

/** Strip AI wrapping quotes / ellipsis so the excerpt can still locate on the page. */
function normalizeExcerpt(raw: string): string {
  return raw
    .trim()
    .replace(/^#\s+/, "")
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 520);
}

const COPY_CATEGORIES: DevelopmentalFlagCategory[] = [
  "filter-words",
  "weak-verbs",
  "dialogue-tags",
  "adverbs",
  "redundancy",
];

const STYLE_CATEGORIES: DevelopmentalFlagCategory[] = [
  "repetition",
  "flow-rhythm",
  "word-choice",
  "dialogue-polish",
];

const TENSE_CATEGORIES: DevelopmentalFlagCategory[] = [
  "wrong-tense",
  "tense-shift",
  "flashback-tense",
  "sequence-of-tenses",
];

const POV_CATEGORIES: DevelopmentalFlagCategory[] = [
  "head-hop",
  "knowledge-slip",
  "outside-access",
  "person-shift",
];

const STORY_CATEGORIES: DevelopmentalFlagCategory[] = [
  "telling",
  "pacing",
  "plot-holes",
  "character-voice",
];

const ACTION_CATEGORIES: DevelopmentalFlagCategory[] = [
  "summarized-action",
  "static-description",
  "talking-heads",
  "blurred-sequence",
  "named-emotion-action",
];

export function categoriesForPass(
  kind: DevelopmentalPassKind,
): DevelopmentalFlagCategory[] {
  if (kind === "copy") {
    return [...COPY_CATEGORIES, ...TENSE_CATEGORIES, ...POV_CATEGORIES];
  }
  if (kind === "style") return STYLE_CATEGORIES;
  if (kind === "story") return STORY_CATEGORIES;
  if (kind === "action") return ACTION_CATEGORIES;
  return [
    "name-variants",
    "cast-mismatch",
    "location-jump",
    "timeline",
    "forgotten-detail",
    "orphan-tag",
  ];
}

export function chapterPassLabel(kind: DevelopmentalPassKind): string {
  if (kind === "copy") return "Copy";
  if (kind === "style") return "Style";
  if (kind === "story") return "Story & Structure";
  if (kind === "action") return "Action";
  return "Continuity";
}

/** Map near-miss categories so a pass still keeps useful flags. */
export function coerceFlagCategory(
  kind: DevelopmentalPassKind,
  raw: string | undefined,
): DevelopmentalFlagCategory | null {
  const allowed = categoriesForPass(kind);
  const normalized = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
  if (normalized && (allowed as string[]).includes(normalized)) {
    return normalized as DevelopmentalFlagCategory;
  }
  // Legacy Line Edit category
  if (normalized === "show-dont-tell" || normalized === "show-vs-tell") {
    if (kind === "action") return "summarized-action";
    if (kind === "story") return "telling";
    return null;
  }
  if (kind === "story") {
    if (
      normalized === "dialogue-polish" ||
      normalized === "dialogue-tags" ||
      normalized === "voice"
    ) {
      return "character-voice";
    }
    if (normalized === "flow-rhythm" || normalized === "redundancy") {
      return "pacing";
    }
    if (normalized === "plot" || normalized === "logic" || normalized === "hole") {
      return "plot-holes";
    }
  }
  if (kind === "action") {
    if (
      normalized === "telling" ||
      normalized === "summary" ||
      normalized === "summarized" ||
      normalized === "action" ||
      normalized === "kinetic" ||
      normalized === "dramatize" ||
      normalized === "dramatisation" ||
      normalized === "dramatization"
    ) {
      return "summarized-action";
    }
    if (
      normalized === "static" ||
      normalized === "description" ||
      normalized === "inert" ||
      normalized === "static-desc"
    ) {
      return "static-description";
    }
    if (
      normalized === "dialogue" ||
      normalized === "talking-head" ||
      normalized === "talkingheads" ||
      normalized === "heads"
    ) {
      return "talking-heads";
    }
    if (
      normalized === "pacing" ||
      normalized === "blur" ||
      normalized === "fight" ||
      normalized === "chase" ||
      normalized === "sequence"
    ) {
      return "blurred-sequence";
    }
    if (
      normalized === "emotion" ||
      normalized === "named-emotion" ||
      normalized === "feeling" ||
      normalized === "gesture"
    ) {
      return "named-emotion-action";
    }
  }
  if (kind === "copy") {
    if (normalized === "filters" || normalized === "filter") {
      return "filter-words";
    }
    if (normalized === "verbs" || normalized === "passive") {
      return "weak-verbs";
    }
    if (normalized === "tags") return "dialogue-tags";
    if (normalized === "ly" || normalized === "adverb") return "adverbs";
    if (normalized === "redundant" || normalized === "repeat-info") {
      return "redundancy";
    }
    if (
      normalized === "tense" ||
      normalized === "wrong" ||
      normalized === "past" ||
      normalized === "present" ||
      normalized === "verb-tense" ||
      normalized === "grammar"
    ) {
      return "wrong-tense";
    }
    if (
      normalized === "shift" ||
      normalized === "switch" ||
      normalized === "slip" ||
      normalized === "inconsistent"
    ) {
      return "tense-shift";
    }
    if (
      normalized === "flashback" ||
      normalized === "memory" ||
      normalized === "analepsis"
    ) {
      return "flashback-tense";
    }
    if (
      normalized === "sequence" ||
      normalized === "reported" ||
      normalized === "indirect" ||
      normalized === "sequence-of-tense"
    ) {
      return "sequence-of-tenses";
    }
    if (
      normalized === "pov" ||
      normalized === "hop" ||
      normalized === "headhop" ||
      normalized === "head-hopping" ||
      normalized === "viewpoint"
    ) {
      return "head-hop";
    }
    if (
      normalized === "knowledge" ||
      normalized === "knows" ||
      normalized === "telepathy" ||
      normalized === "author-intrusion" ||
      normalized === "info"
    ) {
      return "knowledge-slip";
    }
    if (
      normalized === "camera" ||
      normalized === "outside" ||
      normalized === "access" ||
      normalized === "sensory" ||
      normalized === "omniscient"
    ) {
      return "outside-access";
    }
    if (
      normalized === "person" ||
      normalized === "first-person" ||
      normalized === "third-person" ||
      normalized === "i-vs-she" ||
      normalized === "we"
    ) {
      return "person-shift";
    }
  }
  if (kind === "style") {
    if (normalized === "repeat" || normalized === "repeats") {
      return "repetition";
    }
    if (normalized === "rhythm" || normalized === "flow") return "flow-rhythm";
    if (normalized === "diction" || normalized === "wordchoice") {
      return "word-choice";
    }
    if (normalized === "dialogue" || normalized === "tags") {
      return "dialogue-polish";
    }
  }
  return null;
}

/** Last-resort bucket when Claude invents a category we don't recognize. */
export function defaultCategoryForPass(
  kind: DevelopmentalPassKind,
): DevelopmentalFlagCategory {
  if (kind === "copy") return "filter-words";
  if (kind === "style") return "word-choice";
  if (kind === "story") return "telling";
  if (kind === "action") return "summarized-action";
  return "forgotten-detail";
}

export function normalizeReviewPayload(
  kind: DevelopmentalPassKind,
  payload: ReviewPayload,
  chapter: Pick<Chapter, "id" | "title">,
): { pass: DevelopmentalPass; memoryUpdates: DevelopmentalMemoryNote[] } {
  const flags: DevelopmentalFlag[] = asObjectArray<{
    category?: string;
    severity?: string;
    excerpt?: string;
    note?: string;
    suggestions?: unknown;
  }>(payload?.flags)
    .map((f) => {
      if (!f?.excerpt?.trim() || !f.note?.trim()) return null;
      const category =
        coerceFlagCategory(kind, f.category) ?? defaultCategoryForPass(kind);
      return {
        id: createId(),
        category,
        severity:
          f.severity === "issue" || f.severity === "watch" || f.severity === "note"
            ? f.severity
            : ("watch" as DevelopmentalSeverity),
        excerpt: normalizeExcerpt(f.excerpt),
        note: f.note.trim().slice(0, 600),
        suggestions: normalizeSuggestions(f.suggestions),
        verdict: null,
        closed: false,
      };
    })
    .filter(Boolean)
    .slice(0, MAX_FLAGS_PER_WINDOW) as DevelopmentalFlag[];

  const pass: DevelopmentalPass = {
    id: createId(),
    kind,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    createdAt: Date.now(),
    summary: (payload?.summary ?? "").trim().slice(0, 1200),
    flags,
  };

  const memoryUpdates: DevelopmentalMemoryNote[] = asObjectArray<{
    kind?: string;
    text?: string;
  }>(payload?.memoryUpdates)
    .filter((m) => m?.text?.trim())
    .slice(0, 8)
    .map((m) => ({
      id: createId(),
      at: Date.now(),
      kind:
        m.kind === "copy" ||
        m.kind === "style" ||
        m.kind === "story" ||
        m.kind === "action" ||
        m.kind === "continuity"
          ? m.kind
          : String(m.kind) === "line" || String(m.kind) === "tense" || String(m.kind) === "pov"
            ? "copy"
            : "general",
      text: m.text!.trim().slice(0, 400),
    }));

  return { pass, memoryUpdates };
}

export function mergeDevelopmentalPass(
  state: DevelopmentalEditorState,
  pass: DevelopmentalPass,
  memoryUpdates: DevelopmentalMemoryNote[],
): DevelopmentalEditorState {
  const memory = [...memoryUpdates, ...(state.memory ?? [])]
    .filter(
      (note, i, arr) =>
        arr.findIndex(
          (n) => n.text.toLowerCase() === note.text.toLowerCase(),
        ) === i,
    )
    .slice(0, MAX_MEMORY_NOTES);

  const passes = [pass, ...(state.passes ?? [])].slice(0, MAX_PASSES_KEPT);

  return { memory, passes };
}

export function latestPassForChapter(
  state: DevelopmentalEditorState | undefined,
  chapterId: string,
  kind?: DevelopmentalPassKind,
): DevelopmentalPass | undefined {
  const passes = state?.passes ?? [];
  // Continuity is book-scoped — latest continuity pass, any chapter key.
  if (kind === "continuity") {
    return passes.find((p) => p.kind === "continuity");
  }
  return passes.find(
    (p) =>
      p.chapterId === chapterId &&
      p.kind !== "continuity" &&
      (kind == null || p.kind === kind),
  );
}

export function patchDevelopmentalFlag(
  state: DevelopmentalEditorState,
  passId: string,
  flagId: string,
  partial: Partial<Pick<DevelopmentalFlag, "verdict" | "closed">>,
): DevelopmentalEditorState {
  return {
    ...state,
    passes: (state.passes ?? []).map((pass) => {
      if (pass.id !== passId) return pass;
      return {
        ...pass,
        flags: asObjectArray<DevelopmentalFlag>(pass.flags).map((flag) =>
          flag.id === flagId ? { ...flag, ...partial } : flag,
        ),
      };
    }),
  };
}

/** Preference note when the author ✓ likes or ✕ dislikes a flag. */
export function createPreferenceMemoryNote(
  flag: DevelopmentalFlag,
  verdict: "liked" | "disliked",
  passKind: DevelopmentalPassKind,
): DevelopmentalMemoryNote {
  const label =
    DEVELOPMENTAL_CATEGORY_META[flag.category]?.label ?? flag.category;
  const excerpt = flag.excerpt.trim().slice(0, 100);
  const note = flag.note.trim().slice(0, 160);
  const polarity = verdict === "liked" ? "LIKED" : "DISLIKED";
  const guidance =
    verdict === "liked"
      ? "Prefer similar precise flags in this category when they recur."
      : "Soften or skip similar nags in this category; still flag genuine issues.";
  return {
    id: createId(),
    at: Date.now(),
    kind: "preference",
    text: `Author ${polarity} ${label} (${passKind}): “${excerpt}” — ${note} — ${guidance}`.slice(
      0,
      400,
    ),
  };
}

export function applyDevelopmentalFlagPatch(
  state: DevelopmentalEditorState,
  passId: string,
  flagId: string,
  partial: Partial<Pick<DevelopmentalFlag, "verdict" | "closed">>,
): DevelopmentalEditorState {
  const pass = (state.passes ?? []).find((p) => p.id === passId);
  const flag = asObjectArray<DevelopmentalFlag>(pass?.flags).find(
    (f) => f.id === flagId,
  );
  let next = patchDevelopmentalFlag(state, passId, flagId, partial);

  if (
    flag &&
    pass &&
    partial.verdict != null &&
    (partial.verdict === "liked" || partial.verdict === "disliked")
  ) {
    const pref = createPreferenceMemoryNote(flag, partial.verdict, pass.kind);
    next = {
      ...next,
      memory: [pref, ...(next.memory ?? [])]
        .filter(
          (note, i, arr) =>
            arr.findIndex(
              (n) => n.text.toLowerCase() === note.text.toLowerCase(),
            ) === i,
        )
        .slice(0, MAX_MEMORY_NOTES),
    };
  }

  return next;
}

export function splitEditorMemory(memory: DevelopmentalMemoryNote[]): {
  preferences: DevelopmentalMemoryNote[];
  general: DevelopmentalMemoryNote[];
} {
  const preferences: DevelopmentalMemoryNote[] = [];
  const general: DevelopmentalMemoryNote[] = [];
  for (const m of memory) {
    if (m.kind === "preference" || /^Author (LIKED|DISLIKED)\b/.test(m.text)) {
      preferences.push(m);
    } else {
      general.push(m);
    }
  }
  return { preferences, general };
}

export function formatMemoryBlocks(memory: DevelopmentalMemoryNote[]): {
  preferencesBlock: string;
  generalBlock: string;
} {
  const { preferences, general } = splitEditorMemory(memory);
  return {
    preferencesBlock:
      preferences.length === 0
        ? "(none yet)"
        : preferences
            .slice(0, 16)
            .map((m) => `- ${m.text}`)
            .join("\n"),
    generalBlock:
      general.length === 0
        ? "(none yet)"
        : general
            .slice(0, 24)
            .map((m) => `- [${m.kind}] ${m.text}`)
            .join("\n"),
  };
}

/** Match roster characters named as POV or cast on this chapter's scenes. */
export function buildCharacterVoiceSnippets(
  characters: Character[],
  chapter: Chapter,
  maxChars = 2800,
): string {
  const wanted = new Set<string>();
  for (const s of chapter.scenes ?? []) {
    if (s.pov?.trim()) wanted.add(s.pov.trim().toLowerCase());
    for (const name of s.characters ?? []) {
      if (name.trim()) wanted.add(name.trim().toLowerCase());
    }
  }
  if (wanted.size === 0) return "";

  const matched = (characters ?? []).filter((c) => {
    const names = [c.name, ...(c.aliases ?? [])]
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);
    return names.some((n) => wanted.has(n));
  });

  if (matched.length === 0) return "";

  const chunks: string[] = [];
  let used = 0;
  for (const c of matched.slice(0, 12)) {
    const bits = [
      c.shortBio?.trim() ? `blurb: ${c.shortBio.trim().slice(0, 160)}` : "",
      c.voice?.speechNotes?.trim()
        ? `speech: ${c.voice.speechNotes.trim().slice(0, 220)}`
        : "",
      c.voice?.mannerisms?.trim()
        ? `manner: ${c.voice.mannerisms.trim().slice(0, 160)}`
        : "",
      c.voice?.sample?.trim()
        ? `sample: ${c.voice.sample.trim().slice(0, 200)}`
        : "",
      c.psychology?.wants?.trim()
        ? `wants: ${c.psychology.wants.trim().slice(0, 120)}`
        : "",
      c.psychology?.fears?.trim()
        ? `fears: ${c.psychology.fears.trim().slice(0, 120)}`
        : "",
      continuityNotesForPrompt(c.continuityNotes, 4)
        ? `as-of:\n    ${continuityNotesForPrompt(c.continuityNotes, 4).split("\n").join("\n    ")}`
        : "",
    ].filter(Boolean);
    if (bits.length === 0) continue;
    const block = `- ${c.name}\n  ${bits.join("\n  ")}`;
    if (used + block.length > maxChars) break;
    chunks.push(block);
    used += block.length;
  }

  return chunks.join("\n");
}

/** Append a try-next pin into private notes (never manuscript content). */
export function formatTryNextPin(args: {
  suggestion: string;
  excerpt: string;
  note?: string;
}): string {
  const lines = [
    "— Try next —",
    args.suggestion.trim(),
    args.excerpt.trim() ? `re: “${args.excerpt.trim().slice(0, 120)}”` : "",
  ].filter(Boolean);
  return lines.join("\n");
}

export function appendPrivateNote(
  existing: string,
  addition: string,
): string {
  const base = (existing ?? "").trimEnd();
  const add = addition.trim();
  if (!add) return existing ?? "";
  if (!base) return add;
  return `${base}\n\n${add}`;
}

export function buildReviewContext(args: {
  book: Pick<Book, "title" | "author" | "characters" | "locations" | "chapters">;
  chapter: Chapter;
  kind: DevelopmentalPassKind;
  memory: DevelopmentalMemoryNote[];
  /** Prior editorial passes — used for cross-chapter memory digests. */
  passes?: DevelopmentalPass[];
  /** When reviewing a window of a long chapter. */
  plainOverride?: string;
  windowNote?: string;
  /** Whole-chapter person prior (prefer over window-only detection). */
  narrativePerson?: NarrativePerson;
  narrativeTense?: NarrativeTense;
  personLocked?: boolean;
  tenseLocked?: boolean;
}): string {
  const plain =
    args.plainOverride?.trim() ||
    truncateChapterPlain(chapterToPlainText(args.chapter.content));
  const fullPlain = chapterToPlainText(args.chapter.content ?? "");
  const detected = resolveNarrativeVoice(fullPlain || plain);
  const person = args.narrativePerson ?? detected.person;
  const tense = args.narrativeTense ?? detected.tense;
  const personLocked = Boolean(args.personLocked);
  const tenseLocked = Boolean(args.tenseLocked);
  const cast = (args.book.characters ?? [])
    .slice(0, 40)
    .map((c) => {
      const asOf = continuityNotesForPrompt(c.continuityNotes, 3);
      return `- ${c.name}${c.shortBio ? `: ${c.shortBio}` : ""}${
        asOf ? `\n  ${asOf.split("\n").join("\n  ")}` : ""
      }`;
    })
    .join("\n");
  const places = (args.book.locations ?? [])
    .slice(0, 40)
    .map((l) => {
      const asOf = continuityNotesForPrompt(l.continuityNotes, 3);
      return `- ${l.name}${l.shortBio ? `: ${l.shortBio}` : ""}${
        asOf ? `\n  ${asOf.split("\n").join("\n  ")}` : ""
      }`;
    })
    .join("\n");
  const { preferencesBlock, generalBlock } = formatMemoryBlocks(args.memory);
  const voiceBible =
    args.kind === "story" ||
    args.kind === "style" ||
    args.kind === "copy" ||
    args.kind === "action"
      ? buildCharacterVoiceSnippets(
          args.book.characters ?? [],
          args.chapter,
        )
      : "";

  const chapterIndex = (args.book.chapters ?? []).findIndex(
    (c) => c.id === args.chapter.id,
  );
  const priorPasses = args.passes ?? [];
  const priorDigests =
    args.kind === "continuity"
      ? ""
      : (args.book.chapters ?? [])
          .slice(0, Math.max(0, chapterIndex))
          .map((c, i) => {
            const priorPass = priorPasses.find(
              (p) => p.chapterId === c.id && p.kind === args.kind,
            );
            const openFlags = asObjectArray<DevelopmentalFlag>(priorPass?.flags)
              .filter((f) => !f.closed)
              .slice(0, 3)
              .map((f) => `${f.category}: ${f.note.slice(0, 100)}`)
              .join("; ");
            const bits = [
              (c.summary || "").trim().slice(0, 160),
              priorPass?.summary
                ? `Earlier ${chapterPassLabel(args.kind)}: ${priorPass.summary.slice(0, 200)}`
                : "",
              openFlags ? `Open notes: ${openFlags}` : "",
            ].filter(Boolean);
            return `- Ch ${i + 1} “${c.title}”: ${bits.join(" — ") || "(no prior pass yet)"}`;
          })
          .slice(-10)
          .join("\n");

  return [
    `Book: ${args.book.title || "Untitled"}`,
    args.book.author ? `Author: ${args.book.author}` : "",
    `Pass: ${chapterPassLabel(args.kind)}`,
    `Chapter under review ONLY: ${args.chapter.title}`,
    `NARRATIVE PERSON for this chapter: ${narrativePersonLabel(person)}${
      personLocked ? " (AUTHOR LOCK — do not override)" : ""
    }`,
    `NARRATIVE TENSE for this chapter: ${narrativeTenseLabel(tense)}${
      tenseLocked ? " (AUTHOR LOCK — do not override)" : ""
    }`,
    args.windowNote ? args.windowNote : "",
    "",
    suggestionQualityRules(person, tense, { personLocked, tenseLocked }),
    "",
    "AUTHOR PREFERENCES (from ✓ liked / ✕ not useful on prior flags — respect tone; do not suppress real issues solely because of dislike):",
    preferencesBlock,
    "",
    "EDITOR MEMORY (durable notes from prior passes — stay consistent; do not re-lecture the same pattern unless it recurs freshly here):",
    generalBlock,
    "",
    priorDigests
      ? `PRIOR CHAPTER DIGESTS (what this pass already saw earlier in the book):\n${priorDigests}`
      : args.kind === "continuity"
        ? ""
        : "PRIOR CHAPTER DIGESTS: (opening / first chapter — no earlier passes yet)",
    "",
    cast ? `Cast roster (names only — for voice/consistency checks):\n${cast}` : "",
    places ? `Places (names only):\n${places}` : "",
    voiceBible
      ? `\nCHARACTER VOICE BIBLE (from this book's wiki for POV/cast in this chapter — check dialogue/interiority against these notes; DIRECTION may ask a question, EXAMPLE may sketch a tiny sample beat in the correct narrative person — never a paste-ready monologue):\n${voiceBible}`
      : "",
    "",
    args.windowNote
      ? "CHAPTER TEXT FOR THIS WINDOW (flag issues in THIS window only — excerpts must appear below):"
      : "CHAPTER TEXT (flag issues in THIS chapter only):",
    plain || "(empty chapter)",
  ]
    .filter(Boolean)
    .join("\n");
}


export function reviewSystemPrompt(kind: DevelopmentalPassKind): string {
  const shared = `You are a developmental editor who has read this entire manuscript. You have taste. You have opinions. You are not a workshop handout or a checklist \u2014 you are a reader with a trained eye who flags the moments that pulled you out and tells the author why, plainly.

YOUR VOICE:
- Direct, warm, specific. Say what you actually think. "This doesn't land" is better than "perhaps consider whether\u2026"
- Name what works too \u2014 but only when it genuinely surprised or moved you. Skip the cheerleading.
- Talk about the story, not about craft terminology. "I lost her here" beats "filter word detected."
- When something is good, say so in 3 words, not a paragraph. When something is wrong, say why it matters to the reading experience.

HARD RULES:
- You never write into the manuscript yourself. Return suggestions in this review so the author can insert a rewrite in place of an excerpt when they choose.
- The summary alone is NOT enough. You MUST return discrete flags for concrete moments in the text.
- Emit the flags array BEFORE writing the summary. Keep the summary to ONE or TWO short sentences \u2014 an honest take on this chapter's biggest strengths and weaknesses on THIS pass. Never a laundry list.
- Every flag needs: a verbatim excerpt the author can find on the page, a diagnostic note explaining why it matters, and ONE concrete suggestion — a rewrite in the author's voice that they could insert in place of the excerpt. No hedging, no "perhaps consider." Just write the line.
- The suggestion MUST match the chapter's grammatical person AND tense (see NARRATIVE PERSON / NARRATIVE TENSE). First-person chapters get I/me/my rewrites — never she/he/they. Do not drift person or tense.
- When a long chapter is split into windows, maintain the same editorial voice and specificity in every window.
- EXCERPT is the replace target AND the page highlight — copy the FULL contiguous span the rewrite will replace, EXACTLY as it appears in the chapter text (complete sentence or clause; typically ~40–320 characters). Do NOT quote only a keyword or a few words when the suggestion rewrites the surrounding sentence. No paraphrase, no mid-quote ellipsis, no "...", no invented words. If you cannot copy it verbatim, do not flag it.

SEVERITY \u2014 use these deliberately:
- "issue" \u2014 this actively hurts the reading experience. Pulls the reader out. Breaks trust, voice, or logic. Worth fixing before anything else.
- "watch" \u2014 a real concern that weakens the prose or the scene, but the chapter can survive it. Worth a revision look.
- "note" \u2014 a small thing. A nit, a pattern to be aware of, a place where a little polish would help. Fine to skip if the author is busy.
Default to "watch" only when you genuinely can't decide. Don't mark everything "watch" \u2014 differentiate.

WHAT NOT TO FLAG:
- Do not flag every instance of a recurring pattern. Flag 2\u20133 representative examples and note the pattern.
- Do not flag things that are clearly intentional style. If the author uses fragments for rhythm, that's a choice. If every sentence is a fragment, that's a problem.
- Do not flag things outside this pass's scope (see pass-specific instructions below).
- Prefer fewer, sharper flags over comprehensive coverage. 5 flags that matter more than 30 nits.

FLAG COUNT:
- There is no target. Dense chapters with real problems should produce many flags. Clean chapters should produce few.
- If you're flagging filter words just to have something to say, stop. Only flag patterns that actually hurt the reading.

MEMORY & PREFERENCES:
- Use AUTHOR PREFERENCES to calibrate: lean into patterns they liked; back off categories they disliked \u2014 but still flag genuine issues that hurt the read.
- Use EDITOR MEMORY for continuity. Don't re-lecture the same pattern chapter after chapter unless it's freshly bad.
- Flag ONLY the current chapter text provided. Other chapters are out of scope for flags.
- memoryUpdates: only durable patterns worth remembering later (max 4). Skip one-off nits.`;

  if (kind === "copy") {
    return `${shared}

COPY \u2014 mechanical polish for this chapter.

Infer the governing tense and POV first. Name both in the summary (e.g. "Past tense, close third through Mara."). Then flag real slips \u2014 patterns that hurt the read, not every minor filter.

WHAT TO FLAG:
- Filter-word patterns that flatten prose (filter-words) \u2014 one "she felt" is not a flag; a cluster that muffles every beat is.
- Weak verbs propped up by empty scaffolding (weak-verbs)
- Adverbs diluting a moment that needs a stronger verb (adverbs)
- Dialogue tags that are wrong or distracting \u2014 not "said" vs "replied" taste fights (dialogue-tags)
- Redundant restatement that adds no rhythm or emphasis (redundancy)
- Tense breaks that aren't earned (wrong-tense, tense-shift, flashback-tense, sequence-of-tenses)
- POV violations that break trust (head-hop, knowledge-slip, outside-access, person-shift)

Categories (use only these ids): filter-words, weak-verbs, dialogue-tags, adverbs, redundancy, wrong-tense, tense-shift, flashback-tense, sequence-of-tenses, head-hop, knowledge-slip, outside-access, person-shift.

Do NOT flag: flow/rhythm craft, diction taste, dialogue voice polish, plot, show-vs-tell, kinetic dramatization, or book-wide continuity. Deliberate omniscient is not a hop. Dialogue from other characters is not a POV break.`;
  }

  if (kind === "style") {
    return `${shared}

STYLE \u2014 craft of the line: how this prose sounds and moves.

Focus on moments where the writing itself stalls, flattens, or sounds off \u2014 not grammar drills (those belong to Copy).

WHAT TO FLAG:
- Flow and rhythm problems where the prose actually stalls or lurches (flow-rhythm)
- Word choices that are genuinely weak, wrong, or tone-deaf for this book (word-choice)
- Dialogue that doesn't sound like the person speaking it (dialogue-polish)
- Repetition a reader would actually notice \u2014 echo that dulls the page, not every repeated "the" (repetition)

Categories (use only these ids): repetition, flow-rhythm, word-choice, dialogue-polish.

Do NOT flag: filter-word lists, adverb counts, tense/POV mechanics, plot holes, show-vs-tell, kinetic dramatization, or book-wide continuity.`;
  }

  if (kind === "action") {
    return `${shared}

ACTION \u2014 find the moments that want to be dramatized and aren't.

This pass is about kinetic energy. Where does the prose tell you something happened instead of putting you in the room? Where does the camera pull back when it should push in?

Categories (use only these ids):
1. summarized-action \u2014 a beat told or summarized instead of lived in sequence. Stakes, confrontation, arrival, departure, violence, intimacy with physical consequence.
2. static-description \u2014 inert description where motion, choice, or consequence would serve the scene.
3. talking-heads \u2014 dialogue or pure interior with no physical grounding when the scene needs embodied beats.
4. blurred-sequence \u2014 fight, chase, labor, travel, or ritual as blur rather than clear action beats.
5. named-emotion-action \u2014 emotion labeled ("she was angry") where a gesture or physical beat could carry it. Be selective \u2014 not every named emotion needs dramatizing.

WHAT MATTERS:
- Flag the moments where dramatization would actually change the reading experience. Skip small tell-beats that serve pacing.
- "She crossed the room" is fine. "The battle raged for hours" is a flag.
- Rewrites should name a concrete beat — hand, weight, timing, consequence. Not "make it more active."

Ignore filter words, tense, POV, and book-wide continuity. Do not rewrite the manuscript.`;
  }

  if (kind === "story") {
    return `${shared}

STORY & STRUCTURE \u2014 the big-picture read of this chapter.

Categories (use only these ids):
1. telling \u2014 narrative summary where a scene could play out moment-to-moment. The broad show-vs-tell pass. (Leave purely kinetic missed-action to the Action pass.)
2. pacing \u2014 sections that drag without earning their weight, or rush past moments that needed room.
3. plot-holes \u2014 logic gaps, broken world rules, or timeline slips visible in this chapter.
4. character-voice \u2014 dialogue or interiority that doesn't sound like this specific person, or collapses distinct characters into one voice. Use the CHARACTER VOICE BIBLE when provided.

WHAT MATTERS:
- Flag the structural problems that change how the chapter reads, not prose-level nits (those belong to Copy or Style).
- For character-voice: DIRECTION can be a question ("Does this sound like her when she's scared?"). EXAMPLE can sketch a tiny beat in their register \u2014 never a paste-ready monologue.
- For pacing: be specific about WHY something drags or rushes. "This paragraph is slow" is not a flag. "This paragraph recaps information the reader already has from the scene two pages ago" is.

Ignore filter words, tense, adverb counts, and rhythm on this pass. Voice here is about character identity, not POV mechanics.`;
  }

  return `${shared}

CONTINUITY \u2014 whole-book consistency (handled by a separate continuity route when used).`;
}

export function reviewToolForKind(kind: DevelopmentalPassKind) {
  const categories = categoriesForPass(kind);
  return {
    name: REVIEW_TOOL_NAME,
    description: `Save editorial flags for this ${chapterPassLabel(kind)} pass. Flags first, summary last. Flag what actually matters \u2014 fewer sharp observations over comprehensive nit-picking. Each suggestion is an optional rewrite the author may insert in place of the excerpt.`,
    input_schema: {
      type: "object" as const,
      properties: {
        flags: {
          type: "array",
          description: `Concrete issues with verbatim excerpts. Fill this FIRST. Only flag moments that genuinely affect the reading experience for this pass. Empty array only if this chapter is clean on this pass's concerns.`,
          items: {
            type: "object",
            properties: {
              category: {
                type: "string",
                enum: [...categories],
              },
              severity: {
                type: "string",
                enum: ["note", "watch", "issue"],
                description: "issue = hurts the read, fix first. watch = real concern, revision-worthy. note = small nit, fine to skip.",
              },
              excerpt: {
                type: "string",
                description:
                  "Full contiguous verbatim span the rewrite replaces — usually a complete sentence or clause (~40–320 chars), copied exactly from the chapter. Not a 2–5 word stub. No paraphrase, no mid-quote ellipsis.",
              },
              note: {
                type: "string",
                description: "Why this matters to the reading experience \u2014 not craft jargon, but what it does to the reader (1\u20132 sentences).",
              },
              suggestions: {
                type: "array",
                description:
                  "One concrete rewrite in the author's voice that drops in place of the excerpt (same span of meaning). No hedging. Match person and tense.",
                items: { type: "string" },
                minItems: 1,
                maxItems: 1,
              },
            },
            required: ["category", "severity", "excerpt", "note", "suggestions"],
          },
        },
        memoryUpdates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: ["copy", "style", "story", "action", "general"],
              },
              text: {
                type: "string",
                description: "Durable pattern to remember across future passes.",
              },
            },
            required: ["text"],
          },
        },
        summary: {
          type: "string",
          description:
            "ONE or TWO honest sentences \u2014 what's working and what's not on this pass. Not a list of issues.",
        },
      },
      required: ["flags", "summary"],
    },
  };
}
/** @deprecated Prefer reviewToolForKind — kept for any legacy imports. */
export const reviewTool = reviewToolForKind("style");
