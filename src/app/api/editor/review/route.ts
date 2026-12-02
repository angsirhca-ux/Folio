import { NextResponse } from "next/server";
import type Anthropic from "@anthropic-ai/sdk";
import {
  REVIEW_TOOL_NAME,
  REVIEW_MAX_TOKENS,
  buildReviewContext,
  chapterPassLabel,
  chapterToPlainText,
  dedupeDevelopmentalFlags,
  narrativePersonLabel,
  narrativeTenseLabel,
  normalizeReviewPayload,
  normalizeVoiceLock,
  partitionChapterReviewWindows,
  resolveNarrativeVoice,
  reviewSystemPrompt,
  reviewToolForKind,
  suggestionQualityRules,
  type ReviewPayload,
  type ReviewTextWindow,
} from "@/lib/developmentalEditor";
import { asObjectArray } from "@/lib/asObjectArray";
import {
  anthropicModel,
  extractToolInput,
  getAnthropicClient,
} from "@/lib/anthropic";
import { createId } from "@/lib/utils";
import type {
  Book,
  Chapter,
  DevelopmentalMemoryNote,
  DevelopmentalPass,
  DevelopmentalPassKind,
  DevelopmentalVoiceLock,
} from "@/lib/types";

export const runtime = "nodejs";
/** One window (or a short chapter) should finish well under this. */
export const maxDuration = 300;

/** Coerce Claude tool JSON so flags/memoryUpdates are always arrays. */
function coerceReviewPayload(raw: ReviewPayload): ReviewPayload {
  return {
    ...raw,
    summary:
      typeof raw?.summary === "string"
        ? raw.summary
        : String(raw?.summary ?? ""),
    flags: asObjectArray(raw?.flags),
    memoryUpdates: asObjectArray(raw?.memoryUpdates),
  };
}

/** True when the model wrote an overview but emitted no usable flags. */
function isSummaryOnlyPass(pass: DevelopmentalPass): boolean {
  const flags = Array.isArray(pass.flags) ? pass.flags : [];
  return flags.length === 0 && pass.summary.trim().length >= 80;
}

function quotedPhrasesFromSummary(summary: string): string[] {
  const out: string[] = [];
  const re = /[“"]([^”"]{8,120})[”"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(summary)) != null) {
    const phrase = m[1].trim();
    if (phrase && !out.includes(phrase)) out.push(phrase);
    if (out.length >= 12) break;
  }
  return out;
}

export async function GET() {
  const configured = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  return NextResponse.json({
    configured,
    model: configured ? anthropicModel() : null,
  });
}

type ReviewBody = {
  kind: DevelopmentalPassKind;
  book: Pick<
    Book,
    "title" | "author" | "characters" | "locations" | "chapters"
  >;
  chapter: Pick<Chapter, "id" | "title" | "content" | "scenes">;
  memory?: DevelopmentalMemoryNote[];
  /** Prior passes for cross-chapter digests (same book). */
  passes?: Book["developmentalEditor"]["passes"];
  /**
   * When set, run only this window (preferred — client loops windows so each
   * HTTP request stays under timeout). When omitted, server partitions and
   * runs every window in one request (legacy / short chapters).
   */
  window?: ReviewTextWindow;
  /** Client scene-scoped runs send only that scene’s text in `window`. */
  reviewScope?: "scene" | "chapter";
  /** Author-locked POV / tense for rewrites. */
  voice?: DevelopmentalVoiceLock;
};

function dedupeMemory(
  notes: DevelopmentalMemoryNote[],
): DevelopmentalMemoryNote[] {
  const seen = new Set<string>();
  const out: DevelopmentalMemoryNote[] = [];
  for (const n of notes) {
    const key = n.text.toLowerCase().slice(0, 120);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
    if (out.length >= 12) break;
  }
  return out;
}

async function callReviewTool(
  client: Anthropic,
  args: {
    tool: ReturnType<typeof reviewToolForKind>;
    system: string;
    userContent: string;
  },
): Promise<ReviewPayload | null> {
  const message = await client.messages.create({
    model: anthropicModel(),
    max_tokens: REVIEW_MAX_TOKENS,
    tools: [args.tool],
    tool_choice: { type: "tool", name: REVIEW_TOOL_NAME },
    system: args.system,
    messages: [{ role: "user", content: args.userContent }],
  });
  return extractToolInput<ReviewPayload>(message, REVIEW_TOOL_NAME);
}

export async function POST(request: Request) {
  const client = getAnthropicClient();
  if (!client) {
    return NextResponse.json(
      {
        error:
          "ANTHROPIC_API_KEY is not set. Add it to .env.local and restart the dev server.",
      },
      { status: 503 },
    );
  }

  let body: ReviewBody;
  try {
    body = (await request.json()) as ReviewBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const kindRaw = String(body.kind);
  if (kindRaw === "line" || kindRaw === "tense" || kindRaw === "pov") {
    body.kind = "copy";
  } else if (
    kindRaw !== "copy" &&
    kindRaw !== "style" &&
    kindRaw !== "story" &&
    kindRaw !== "action"
  ) {
    return NextResponse.json(
      { error: 'kind must be "copy", "style", "story", or "action".' },
      { status: 400 },
    );
  }

  if (!body.chapter?.id || body.chapter.content == null) {
    return NextResponse.json(
      { error: "chapter with id and content is required." },
      { status: 400 },
    );
  }

  const plain = chapterToPlainText(body.chapter.content);
  if (plain.replace(/\s+/g, "").length < 40) {
    return NextResponse.json(
      {
        error:
          "This chapter doesn’t have enough prose yet to review. Write a little more first.",
      },
      { status: 422 },
    );
  }

  const chapter = {
    ...body.chapter,
    scenes: body.chapter.scenes ?? [],
  } as Chapter;

  const bookSlice = {
    title: body.book?.title ?? "",
    author: body.book?.author ?? "",
    characters: body.book?.characters ?? [],
    locations: body.book?.locations ?? [],
    chapters: body.book?.chapters ?? [chapter],
  };

  const passLabel = chapterPassLabel(body.kind);
  const windows: ReviewTextWindow[] = body.window
    ? [body.window]
    : partitionChapterReviewWindows(chapter);
  const tool = reviewToolForKind(body.kind);
  const system = reviewSystemPrompt(body.kind);
  const multi = (body.window?.total ?? windows.length) > 1;
  const windowTotal = body.window?.total ?? windows.length;
  // Resolve person/tense from author lock, else detect on the WHOLE chapter
  // so later windows don't flip to third / present.
  const voiceLock = normalizeVoiceLock(body.voice);
  const resolvedVoice = resolveNarrativeVoice(plain, voiceLock);
  const narrativePerson = resolvedVoice.person;
  const narrativeTense = resolvedVoice.tense;

  try {
    const allFlags: DevelopmentalPass["flags"] = [];
    const summaries: string[] = [];
    const allMemory: DevelopmentalMemoryNote[] = [];

    for (const window of windows) {
      const windowParts = [
        multi || windowTotal > 1
          ? `WINDOW ${window.index + 1} of ${windowTotal} — covering: ${window.label}. Flag ONLY issues whose excerpts appear in this window’s text. Flag every distinct issue in this window — this is not a fraction of a chapter quota.`
          : "",
        `NARRATIVE PERSON (whole chapter): ${narrativePersonLabel(narrativePerson)}${
          resolvedVoice.personLocked ? " — AUTHOR LOCK" : ""
        }. Suggestions MUST stay in this person — never switch first ↔ third.`,
        `NARRATIVE TENSE (whole chapter): ${narrativeTenseLabel(narrativeTense)}${
          resolvedVoice.tenseLocked ? " — AUTHOR LOCK" : ""
        }. Suggestions MUST stay in this tense.`,
        window.index > 0
          ? `QUALITY LOCK: This is not the opening window. Keep rewrites as concrete and person/tense-faithful as window 1. No generic “show more / deepen / reveal” padding.`
          : "",
      ]
        .filter(Boolean)
        .join("\n");

      const context = buildReviewContext({
        book: bookSlice,
        chapter,
        kind: body.kind,
        memory: body.memory ?? [],
        passes: body.passes ?? [],
        plainOverride: window.plain,
        windowNote: windowParts || undefined,
        narrativePerson,
        narrativeTense,
        personLocked: resolvedVoice.personLocked,
        tenseLocked: resolvedVoice.tenseLocked,
      });

      const sceneScoped = body.reviewScope === "scene";
      const scopeLine = sceneScoped
        ? `Run a ${passLabel} pass on this ONE scene only (“${window.label}”)${
            windowTotal > 1
              ? ` (part ${window.index + 1}/${windowTotal} of a long scene)`
              : ""
          }. Flag ONLY issues in the scene text below — do not invent problems from the rest of the chapter.`
        : `Run a ${passLabel} pass on the current chapter${
            windowTotal > 1
              ? ` (window ${window.index + 1}/${windowTotal})`
              : ""
          }.`;

      const baseUser = `${scopeLine}

Remember:
- Fill the flags array FIRST (verbatim excerpts the author can find on the page), then a 1–2 sentence summary last.
- Flag real issues — don’t drop problems to keep the list short. Collapse identical repeats into representative moments; keep different moments as separate flags. There is no maximum count.
- Never put flaggable moments only in the summary. Empty flags + a long overview is invalid.
- For Action: every kinetic opportunity (summarized beat, static block, talking-heads stretch, blurred fumble, labeled emotion wanting a gesture) must be its own flag.
- For Copy: name governing tense and POV in the summary; flag mechanical nits, tense slips, and viewpoint hops as discrete excerpts.
- For Style: flag craft-of-the-line issues (flow, diction, dialogue polish, noticeable repetition) — not filter-word lists or tense drills.
- Return suggestions as optional rewrites the author may insert in place of the excerpt — you never write into the manuscript yourself.
- Each excerpt must be the FULL sentence or clause the rewrite replaces (not a few words). Insert swaps excerpt → suggestion 1:1.

${suggestionQualityRules(narrativePerson, narrativeTense, {
  personLocked: resolvedVoice.personLocked,
  tenseLocked: resolvedVoice.tenseLocked,
})}

${context}`;

      let raw = await callReviewTool(client, {
        tool,
        system,
        userContent: baseUser,
      });
      if (!raw) {
        return NextResponse.json(
          {
            error:
              windowTotal > 1
                ? `Claude returned no structured review for window ${window.index + 1} of ${windowTotal}. Try again.`
                : "Claude returned no structured review payload.",
          },
          { status: 502 },
        );
      }

      let { pass, memoryUpdates } = normalizeReviewPayload(
        body.kind,
        coerceReviewPayload(raw),
        chapter,
      );

      // Common failure: long overview, zero flags (token starvation or model habit).
      if (isSummaryOnlyPass(pass)) {
        const quotes = quotedPhrasesFromSummary(pass.summary);
        const quoteHint =
          quotes.length > 0
            ? `Turn these quoted phrases into flags (excerpt = the quote):\n${quotes.map((q) => `- "${q}"`).join("\n")}`
            : "Pull at least 4–8 verbatim excerpts from the chapter text that match the issues in that overview.";

        raw = await callReviewTool(client, {
          tool,
          system,
          userContent: `RETRY — your previous ${passLabel} response was INVALID.

You returned a long overview and ZERO flags. That is not allowed.

Previous overview (convert its issues into flags; keep overview to 1–2 sentences):
${pass.summary.slice(0, 1200)}

${quoteHint}

Call ${REVIEW_TOOL_NAME} again with:
1) flags array FIRST — each flag needs category, verbatim excerpt from the chapter, note, and two suggestions
2) brief summary LAST (1–2 sentences only)

${suggestionQualityRules(narrativePerson, narrativeTense, {
  personLocked: resolvedVoice.personLocked,
  tenseLocked: resolvedVoice.tenseLocked,
})}

${context}`,
        });

        if (raw) {
          const retried = normalizeReviewPayload(
            body.kind,
            coerceReviewPayload(raw),
            chapter,
          );
          if (
            Array.isArray(retried.pass.flags) &&
            retried.pass.flags.length > 0
          ) {
            pass = retried.pass;
            memoryUpdates = [...memoryUpdates, ...retried.memoryUpdates];
          }
        }
      }

      allFlags.push(...(Array.isArray(pass.flags) ? pass.flags : []));
      if (pass.summary.trim()) {
        summaries.push(
          windowTotal > 1
            ? `[Part ${window.index + 1}] ${pass.summary.trim()}`
            : pass.summary.trim(),
        );
      }
      allMemory.push(...memoryUpdates);
    }

    const pass = {
      id: createId(),
      kind: body.kind,
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      createdAt: Date.now(),
      summary: summaries.join("\n\n").slice(0, 1600),
      flags: dedupeDevelopmentalFlags(allFlags),
    };

    return NextResponse.json({
      pass,
      memoryUpdates: dedupeMemory(allMemory),
      windows: windowTotal,
      windowIndex: body.window?.index ?? 0,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unknown Anthropic error";
    return NextResponse.json({ error: detail }, { status: 502 });
  }
}
