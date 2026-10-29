import { NextResponse } from "next/server";
import {
  STYLE_COMPARE_MAX_TOKENS,
  STYLE_COMPARE_MIN_WORDS,
  STYLE_COMPARE_TOOL,
  STYLE_LEARN_TOOL,
  buildStyleCompareContext,
  buildStyleLearnContext,
  countWords,
  excerptOverlapsPrior,
  joinReferenceExcerpts,
  mergeStyleProfiles,
  normalizeComparePayload,
  normalizeLearnPayload,
  partitionStyleLearnWindows,
  styleCompareSystemPrompt,
  styleCompareTool,
  styleLearnSystemPrompt,
  styleLearnTool,
  wordCountForExcerpts,
  type StyleComparePayload,
  type StyleLearnPayload,
} from "@/lib/styleCompare";
import { chapterToPlainText } from "@/lib/developmentalEditor";
import {
  anthropicModel,
  extractToolInput,
  getAnthropicClient,
} from "@/lib/anthropic";
import type { StyleProfile, StyleReference } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET() {
  const configured = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  return NextResponse.json({
    configured,
    model: configured ? anthropicModel() : null,
  });
}

type LearnBody = {
  mode: "learn";
  reference: Pick<
    StyleReference,
    "id" | "title" | "author" | "sourceText" | "wordCount" | "excerpts"
  >;
};

type CompareBody = {
  mode: "compare";
  reference: StyleReference;
  profile: StyleProfile;
  chapter: {
    id: string;
    title: string;
    content: string;
  };
  /** Excerpts from the last compare for this chapter — ask for fresh flags. */
  priorExcerpts?: string[];
};

type Body = LearnBody | CompareBody;

export async function POST(request: Request) {
  const client = getAnthropicClient();
  if (!client) {
    return NextResponse.json(
      { error: "Anthropic API key is not configured." },
      { status: 503 },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.mode === "learn") {
    return handleLearn(client, body);
  }
  if (body.mode === "compare") {
    return handleCompare(client, body);
  }

  return NextResponse.json(
    { error: 'mode must be "learn" or "compare".' },
    { status: 400 },
  );
}

async function handleLearn(
  client: NonNullable<ReturnType<typeof getAnthropicClient>>,
  body: LearnBody,
) {
  const excerpts = Array.isArray(body.reference?.excerpts)
    ? body.reference.excerpts
        .map((e) => ({
          id: typeof e?.id === "string" ? e.id : "",
          label: (e?.label ?? "Chapter").trim() || "Chapter",
          text: (e?.text ?? "").trim(),
        }))
        .filter((e) => e.text.length > 0)
    : [];
  const sourceText =
    excerpts.length > 0
      ? joinReferenceExcerpts(excerpts)
      : (body.reference?.sourceText?.trim() ?? "");
  const words =
    excerpts.length > 0
      ? wordCountForExcerpts(excerpts)
      : countWords(sourceText);
  if (words < STYLE_COMPARE_MIN_WORDS) {
    return NextResponse.json(
      {
        error: `Paste at least ${STYLE_COMPARE_MIN_WORDS.toLocaleString()} words (about one full chapter). This paste has ${words.toLocaleString()}.`,
      },
      { status: 422 },
    );
  }
  if (!body.reference?.id || !body.reference.title?.trim()) {
    return NextResponse.json(
      { error: "reference id and title are required." },
      { status: 400 },
    );
  }

  const windows = partitionStyleLearnWindows(
    sourceText,
    undefined,
    excerpts.length > 0 ? excerpts : undefined,
  );
  if (windows.length === 0) {
    return NextResponse.json(
      {
        error:
          "Couldn’t find usable prose in the paste. Check that each section has chapter text, then save and try Learn again.",
      },
      { status: 422 },
    );
  }

  const tool = styleLearnTool();
  const system = styleLearnSystemPrompt();
  const profiles: StyleProfile[] = [];

  try {
    for (const window of windows) {
      const userContent = `Build a hard-learned style profile from this paste window only.

${buildStyleLearnContext({
  title: body.reference.title,
  author: body.reference.author,
  windowPlain: window.plain,
  windowIndex: window.index,
  windowTotal: window.total,
  sectionLabel: window.label,
})}

Remember: title/author are labels. Do not invent style from memory of this book.
This window contains pasted prose — never reply that the window is empty.`;

      const message = await client.messages.create({
        model: anthropicModel(),
        max_tokens: STYLE_COMPARE_MAX_TOKENS,
        tools: [tool],
        tool_choice: { type: "tool", name: STYLE_LEARN_TOOL },
        system,
        messages: [{ role: "user", content: userContent }],
      });

      const raw = extractToolInput<StyleLearnPayload>(message, STYLE_LEARN_TOOL);
      const profile = normalizeLearnPayload(raw);
      if (!profile) {
        return NextResponse.json(
          {
            error:
              windows.length > 1
                ? `Style learn failed on part ${window.index + 1} of ${window.total}${window.label ? ` (${window.label})` : ""}.`
                : "Style learn returned an empty profile.",
          },
          { status: 502 },
        );
      }
      profiles.push(profile);
    }

    const merged = mergeStyleProfiles(profiles);
    if (!merged) {
      return NextResponse.json(
        { error: "Style learn returned an empty profile." },
        { status: 502 },
      );
    }

    return NextResponse.json({
      profile: merged,
      referenceId: body.reference.id,
      windows: windows.length,
      wordCount: words,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Style learn failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

async function handleCompare(
  client: NonNullable<ReturnType<typeof getAnthropicClient>>,
  body: CompareBody,
) {
  if (!body.reference?.id || !body.profile?.summary || !body.chapter?.id) {
    return NextResponse.json(
      { error: "reference, profile, and chapter are required." },
      { status: 400 },
    );
  }

  const plain = chapterToPlainText(body.chapter.content ?? "");
  if (plain.replace(/\s+/g, "").length < 40) {
    return NextResponse.json(
      {
        error:
          "This chapter doesn’t have enough prose yet to compare. Write a little more first.",
      },
      { status: 422 },
    );
  }

  const priorExcerpts = Array.isArray(body.priorExcerpts)
    ? body.priorExcerpts
        .filter((e): e is string => typeof e === "string" && e.trim().length > 0)
        .map((e) => e.trim().slice(0, 200))
        .slice(0, 60)
    : [];
  const isRerun = priorExcerpts.length > 0;

  const tool = styleCompareTool();
  const system = styleCompareSystemPrompt();

  const buildUserContent = (extraForbidden: string[] = []) => {
    const forbidden = [...priorExcerpts, ...extraForbidden];
    return `Compare the author's chapter to the hard-learned reference style.${
      isRerun || extraForbidden.length
        ? " This is a RE-RUN — prior excerpts listed in the context are FORBIDDEN. Give NEW page moments and NEW suggestions."
        : ""
    }

${buildStyleCompareContext({
  reference: body.reference,
  profile: body.profile,
  chapter: body.chapter,
  chapterPlain: plain,
  priorExcerpts: forbidden,
})}

Fill flags for the AUTHOR chapter. Each flag needs excerpt + note + who + rewrite.
who = cast match ("Your FMC ← their FMC", "Your MMC ← their MMC", etc.).
note = diagnosis only (what's soft).
rewrite = REPLACEMENT PROSE for the excerpt — manuscript lines, not coaching.
The reference character's harder choice and register must already be happening in those lines.
Ban "would / should / try / instead" in rewrite. First-person chapters use I/me.
Do not write POV/contrast essays — flags are the deliverable.
If FAR: 12–20 flags across early/mid/late. If close: 3–8.${
      isRerun || extraForbidden.length
        ? "\nDo not repeat any prior excerpt. Fresh rewrites only."
        : ""
    }`;
  };

  try {
    const runOnce = async (
      temperature: number,
      extraForbidden: string[] = [],
    ) => {
      const message = await client.messages.create({
        model: anthropicModel(),
        max_tokens: STYLE_COMPARE_MAX_TOKENS,
        temperature,
        tools: [tool],
        tool_choice: { type: "tool", name: STYLE_COMPARE_TOOL },
        system,
        messages: [{ role: "user", content: buildUserContent(extraForbidden) }],
      });
      return extractToolInput<StyleComparePayload>(message, STYLE_COMPARE_TOOL);
    };

    let raw = await runOnce(isRerun ? 0.75 : 0.35);
    const rawFlagCount = Array.isArray(raw?.flags) ? raw.flags.length : 0;
    let review = normalizeComparePayload(raw, {
      referenceId: body.reference.id,
      chapter: body.chapter,
      priorExcerpts,
    });

    // If a re-run mostly cloned prior moments, ask once more with the clones forbidden.
    if (
      isRerun &&
      review &&
      rawFlagCount > 0 &&
      review.flags.length < Math.max(4, Math.ceil(rawFlagCount * 0.45))
    ) {
      const rejected = (raw?.flags ?? [])
        .map((f) => (typeof f?.excerpt === "string" ? f.excerpt.trim() : ""))
        .filter(
          (e) => e.length > 0 && excerptOverlapsPrior(e, priorExcerpts),
        );
      raw = await runOnce(1, rejected);
      review = normalizeComparePayload(raw, {
        referenceId: body.reference.id,
        chapter: body.chapter,
        priorExcerpts: [...priorExcerpts, ...rejected],
      });
    }

    if (!review) {
      return NextResponse.json(
        { error: "Style compare returned an empty review." },
        { status: 502 },
      );
    }

    return NextResponse.json({ review });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Style compare failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
