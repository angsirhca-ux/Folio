"use client";

import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { Editor } from "@tiptap/react";
import {
  ChevronDown,
  GitCompareArrows,
  Loader2,
  Pin,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useBook } from "@/providers/BookProvider";
import { useClaudeStatus } from "@/hooks/useClaudeEnrichment";
import { CLARENCE } from "@/lib/clarence";
import {
  STYLE_COMPARE_MIN_WORDS,
  countWords,
  emptyReferenceExcerpt,
  emptyStyleCompare,
  formatComparePin,
  joinReferenceExcerpts,
  latestCompareForChapter,
  referenceById,
  wordCountForExcerpts,
} from "@/lib/styleCompare";
import { AI_CHAPTER_TIMEOUT_MS, AI_WINDOW_TIMEOUT_MS } from "@/lib/ai/timeouts";
import { createId, cn } from "@/lib/utils";
import { focusEditorExcerpt } from "@/lib/editorNavigate";
import { formatRelativeDate } from "@/lib/scenes";
import type {
  StyleCompareFlag,
  StyleCompareReview,
  StyleProfile,
  StyleReference,
  StyleReferenceExcerpt,
} from "@/lib/types";

async function learnStyle(reference: StyleReference, signal?: AbortSignal) {
  const res = await fetch("/api/editor/style-compare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "learn",
      reference: {
        id: reference.id,
        title: reference.title,
        author: reference.author,
        sourceText: reference.sourceText,
        wordCount: reference.wordCount,
        excerpts: reference.excerpts ?? [],
      },
    }),
    signal,
  });
  const data = (await res.json()) as {
    profile?: StyleProfile;
    error?: string;
  };
  if (!res.ok || !data.profile) {
    throw new Error(data.error || "Style learn failed.");
  }
  return data.profile;
}

async function compareStyle(args: {
  reference: StyleReference;
  profile: StyleProfile;
  chapter: { id: string; title: string; content: string };
  priorExcerpts?: string[];
  signal?: AbortSignal;
}) {
  const res = await fetch("/api/editor/style-compare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "compare",
      reference: args.reference,
      profile: args.profile,
      chapter: args.chapter,
      priorExcerpts: args.priorExcerpts ?? [],
    }),
    signal: args.signal,
  });
  const data = (await res.json()) as {
    review?: StyleCompareReview;
    error?: string;
  };
  if (!res.ok || !data.review) {
    throw new Error(data.error || "Style compare failed.");
  }
  return data.review;
}

export function StyleComparePanel({
  open,
  onClose,
  editor,
  activeFlagId = null,
  onActiveFlagChange,
}: {
  open: boolean;
  onClose: () => void;
  editor: Editor | null;
  activeFlagId?: string | null;
  onActiveFlagChange?: (id: string | null) => void;
}) {
  const {
    book,
    activeChapter,
    upsertStyleReference,
    removeStyleReference,
    setActiveStyleReference,
    applyStyleCompareLearn,
    applyStyleCompareReview,
    appendChapterNotes,
  } = useBook();
  const claude = useClaudeStatus();
  const state = book.styleCompare ?? emptyStyleCompare();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftAuthor, setDraftAuthor] = useState("");
  const [draftExcerpts, setDraftExcerpts] = useState<StyleReferenceExcerpt[]>([
    emptyReferenceExcerpt({ label: "Opening" }),
  ]);
  const [refsOpen, setRefsOpen] = useState(true);
  const [profileOpen, setProfileOpen] = useState(false);
  const [busy, setBusy] = useState<"learn" | "compare" | null>(null);
  const [busyElapsedSec, setBusyElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pinFlashId, setPinFlashId] = useState<string | null>(null);

  const activeRef = useMemo(
    () => referenceById(state, state.activeReferenceId) ?? state.references[0] ?? null,
    [state],
  );

  const review = useMemo(() => {
    if (!activeRef) return undefined;
    return latestCompareForChapter(state, activeRef.id, activeChapter.id);
  }, [state, activeRef, activeChapter.id]);

  const draftWords = wordCountForExcerpts(draftExcerpts);
  const draftReady =
    draftTitle.trim().length > 0 && draftWords >= STYLE_COMPARE_MIN_WORDS;

  function openAddDialog() {
    setEditId(null);
    setDraftTitle("");
    setDraftAuthor("");
    setDraftExcerpts([
      emptyReferenceExcerpt({ label: "Opening" }),
      emptyReferenceExcerpt({ label: "Later chapter" }),
    ]);
    setDialogOpen(true);
  }

  function openEditDialog(ref: StyleReference) {
    setEditId(ref.id);
    setDraftTitle(ref.title);
    setDraftAuthor(ref.author ?? "");
    setDraftExcerpts(
      ref.excerpts?.length
        ? ref.excerpts.map((e) => ({ ...e }))
        : [emptyReferenceExcerpt({ label: "Paste", text: ref.sourceText })],
    );
    setDialogOpen(true);
  }

  function updateDraftExcerpt(
    id: string,
    partial: Partial<Pick<StyleReferenceExcerpt, "label" | "text">>,
  ) {
    setDraftExcerpts((list) =>
      list.map((e) => (e.id === id ? { ...e, ...partial } : e)),
    );
  }

  function addDraftExcerpt() {
    setDraftExcerpts((list) => [
      ...list,
      emptyReferenceExcerpt({
        label: `Chapter ${list.length + 1}`,
      }),
    ]);
  }

  function removeDraftExcerpt(id: string) {
    setDraftExcerpts((list) =>
      list.length <= 1 ? list : list.filter((e) => e.id !== id),
    );
  }

  function saveReference() {
    if (!draftReady) return;
    const now = Date.now();
    const existing = editId
      ? state.references.find((r) => r.id === editId)
      : null;
    const excerpts = draftExcerpts
      .map((e) => ({
        ...e,
        label: e.label.trim() || "Chapter",
        text: e.text.trim(),
      }))
      .filter((e) => e.text.length > 0);
    if (excerpts.length === 0) return;
    const sourceText = joinReferenceExcerpts(excerpts);
    const reference: StyleReference = {
      id: existing?.id ?? createId(),
      title: draftTitle.trim(),
      author: draftAuthor.trim() || undefined,
      sourceText,
      excerpts,
      wordCount: wordCountForExcerpts(excerpts),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      // Changing any paste clears the learned profile until Learn runs again.
      profile:
        existing && existing.sourceText.trim() === sourceText.trim()
          ? existing.profile
          : null,
    };
    upsertStyleReference(reference);
    setDialogOpen(false);
    setProfileOpen(true);
  }

  function revealFlag(flag: StyleCompareFlag) {
    onActiveFlagChange?.(flag.id);
    if (editor && !editor.isDestroyed && flag.excerpt.trim()) {
      focusEditorExcerpt(editor, flag.excerpt);
    }
  }

  function pinFlag(flag: StyleCompareFlag) {
    if (!activeRef) return;
    appendChapterNotes(
      activeChapter.id,
      formatComparePin({
        referenceTitle: activeRef.title,
        excerpt: flag.excerpt,
        note: flag.note,
        who: flag.who,
        rewrite: flag.rewrite,
      }),
    );
    setPinFlashId(flag.id);
    window.setTimeout(() => setPinFlashId(null), 1200);
  }

  async function runLearn() {
    if (!activeRef || claude?.configured === false) return;
    setBusy("learn");
    setBusyElapsedSec(0);
    setError(null);
    const controller = new AbortController();
    const windowsGuess = Math.max(
      1,
      Math.ceil(activeRef.sourceText.length / 28_000),
    );
    const timeout = window.setTimeout(
      () => controller.abort(),
      AI_WINDOW_TIMEOUT_MS * windowsGuess + AI_CHAPTER_TIMEOUT_MS,
    );
    const tick = window.setInterval(() => {
      setBusyElapsedSec((s) => s + 1);
    }, 1000);
    try {
      const profile = await learnStyle(activeRef, controller.signal);
      applyStyleCompareLearn(activeRef.id, profile);
      setProfileOpen(false);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        setError("That learn pass took too long and was stopped. Try again.");
      } else {
        setError(e instanceof Error ? e.message : "Style learn failed.");
      }
    } finally {
      window.clearTimeout(timeout);
      window.clearInterval(tick);
      setBusy(null);
      setBusyElapsedSec(0);
    }
  }

  async function runCompare() {
    if (!activeRef?.profile || claude?.configured === false) return;
    setBusy("compare");
    setBusyElapsedSec(0);
    setError(null);
    onActiveFlagChange?.(null);
    const controller = new AbortController();
    const timeout = window.setTimeout(
      () => controller.abort(),
      AI_CHAPTER_TIMEOUT_MS,
    );
    const tick = window.setInterval(() => {
      setBusyElapsedSec((s) => s + 1);
    }, 1000);
    try {
      const next = await compareStyle({
        reference: activeRef,
        profile: activeRef.profile,
        chapter: {
          id: activeChapter.id,
          title: activeChapter.title,
          content: activeChapter.content,
        },
        priorExcerpts:
          // Only steer away from moments when the last pass actually flagged some.
          // Empty-flag reviews must not carry a long seenExcerpts block that
          // filters everything on the next run.
          (review?.flags?.length ?? 0) > 0
            ? [
                ...(review?.seenExcerpts ?? []),
                ...review!.flags.map((f) => f.excerpt),
              ]
                .map((e) => e.trim())
                .filter(Boolean)
                .slice(-24)
            : [],
        signal: controller.signal,
      });
      applyStyleCompareReview(next);
      setRefsOpen(false);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        setError("That compare took too long and was stopped. Try again.");
      } else {
        setError(e instanceof Error ? e.message : "Style compare failed.");
      }
    } finally {
      window.clearTimeout(timeout);
      window.clearInterval(tick);
      setBusy(null);
      setBusyElapsedSec(0);
    }
  }

  return (
    <>
      <AnimatePresence>
        {open ? (
          <motion.aside
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ duration: 0.4, ease: [0.25, 0.1, 0.25, 1] }}
            className="pointer-events-none fixed bottom-0 right-0 top-0 z-50 flex w-[min(100vw,26rem)] flex-col"
          >
            <div className="pointer-events-auto flex h-full flex-col border-l border-[var(--border)] bg-[var(--sidebar)] shadow-[-12px_0_40px_var(--shadow)]">
              <div className="shrink-0 border-b border-[rgba(45,42,38,0.08)] px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-[family-name:var(--font-display)] text-[0.65rem] uppercase tracking-[0.3em] text-[var(--ink-faint)]">
                      Style compare
                    </p>
                    <h2 className="mt-1 truncate font-[family-name:var(--font-display)] text-lg font-medium tracking-wide text-[var(--ink)]">
                      {activeChapter.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={onClose}
                    className="rounded-full p-1.5 text-[var(--ink-faint)] transition-colors hover:text-[var(--ink)]"
                  >
                    <X className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </div>

                <button
                  type="button"
                  aria-expanded={refsOpen}
                  onClick={() => setRefsOpen((v) => !v)}
                  className="mt-4 flex w-full items-center justify-between gap-2 rounded-xl border border-[rgba(45,42,38,0.08)] bg-[rgba(247,243,234,0.45)] px-3 py-2.5 text-left transition-colors hover:border-[rgba(176,141,87,0.28)]"
                >
                  <span className="min-w-0">
                    <span className="block font-[family-name:var(--font-ui)] text-[0.65rem] uppercase tracking-[0.16em] text-[var(--ink-faint)]">
                      References
                    </span>
                    <span className="mt-0.5 block truncate font-[family-name:var(--font-ui)] text-sm text-[var(--ink)]">
                      {activeRef
                        ? `${activeRef.title}${activeRef.profile ? " · learned" : " · not learned"}`
                        : "Paste ~two chapters from another book"}
                    </span>
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-4 w-4 shrink-0 text-[var(--ink-faint)] transition-transform duration-300",
                      refsOpen && "rotate-180",
                    )}
                    strokeWidth={1.5}
                  />
                </button>

                <AnimatePresence initial={false}>
                  {refsOpen ? (
                    <motion.div
                      key="refs"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.28, ease: [0.25, 0.1, 0.25, 1] }}
                      className="overflow-hidden"
                    >
                      <p className="mt-3 font-[family-name:var(--font-ui)] text-xs leading-relaxed text-[var(--ink-muted)]">
                        Paste full chapters from different parts of another book
                        (opening, middle, ending). No upper limit — paste as much
                        as you need. Soft floor: about{" "}
                        {STYLE_COMPARE_MIN_WORDS.toLocaleString()} words total
                        before Learn. Clarence only uses these pastes.
                      </p>

                      <ul className="mt-3 space-y-2">
                        {state.references.map((ref) => {
                          const selected = activeRef?.id === ref.id;
                          return (
                            <li key={ref.id}>
                              <button
                                type="button"
                                onClick={() => setActiveStyleReference(ref.id)}
                                className={cn(
                                  "flex w-full items-start gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors",
                                  selected
                                    ? "border-[rgba(176,141,87,0.35)] bg-[rgba(176,141,87,0.08)]"
                                    : "border-[rgba(45,42,38,0.08)] hover:border-[rgba(176,141,87,0.22)]",
                                )}
                              >
                                <GitCompareArrows
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                  strokeWidth={1.5}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-[family-name:var(--font-ui)] text-sm text-[var(--ink)]">
                                    {ref.title}
                                  </span>
                                  <span className="mt-0.5 block font-[family-name:var(--font-ui)] text-[0.7rem] text-[var(--ink-faint)]">
                                    {ref.wordCount.toLocaleString()} words
                                    {(ref.excerpts?.length ?? 0) > 1
                                      ? ` · ${ref.excerpts.length} sections`
                                      : ""}
                                    {ref.profile ? " · learned" : ""}
                                    {ref.author ? ` · ${ref.author}` : ""}
                                  </span>
                                </span>
                              </button>
                              <div className="mt-1 flex gap-2 pl-6">
                                <button
                                  type="button"
                                  onClick={() => openEditDialog(ref)}
                                  className="font-[family-name:var(--font-ui)] text-[0.7rem] text-[var(--ink-faint)] hover:text-[var(--ink)]"
                                >
                                  Edit paste
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeStyleReference(ref.id)}
                                  className="inline-flex items-center gap-1 font-[family-name:var(--font-ui)] text-[0.7rem] text-[var(--ink-faint)] hover:text-[#6B3A2A]"
                                >
                                  <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                                  Remove
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>

                      <div className="mt-3 flex flex-col gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={openAddDialog}
                          className="justify-start gap-2"
                        >
                          <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                          Add reference
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            !activeRef ||
                            busy != null ||
                            claude?.configured === false
                          }
                          onClick={() => void runLearn()}
                          className="justify-start gap-2"
                        >
                          {busy === "learn" ? (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              strokeWidth={1.5}
                            />
                          ) : (
                            <GitCompareArrows
                              className="h-3.5 w-3.5"
                              strokeWidth={1.5}
                            />
                          )}
                          {busy === "learn"
                            ? `Learning style…${busyElapsedSec ? ` ${busyElapsedSec}s` : ""}`
                            : activeRef?.profile
                              ? "Re-learn style"
                              : "Learn style"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            !activeRef?.profile ||
                            busy != null ||
                            claude?.configured === false
                          }
                          onClick={() => void runCompare()}
                          className="justify-start gap-2"
                        >
                          {busy === "compare" ? (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              strokeWidth={1.5}
                            />
                          ) : null}
                          {busy === "compare"
                            ? `Comparing chapter…${busyElapsedSec ? ` ${busyElapsedSec}s` : ""}`
                            : review
                              ? "Compare again · fresh suggestions"
                              : "Compare this chapter"}
                        </Button>
                      </div>

                      {claude?.configured === false ? (
                        <p className="mt-3 font-[family-name:var(--font-ui)] text-xs text-[var(--ink-faint)]">
                          {CLARENCE.needsKeyHint}
                        </p>
                      ) : null}
                    </motion.div>
                  ) : null}
                </AnimatePresence>

                {error ? (
                  <p className="mt-3 font-[family-name:var(--font-ui)] text-xs text-[#6B3A2A]">
                    {error}
                  </p>
                ) : null}
              </div>

              <div className="folio-scroll min-h-0 flex-1 overflow-y-auto px-5 py-5">
                {busy ? (
                  <div className="mb-5 flex items-start gap-3 rounded-xl border border-[rgba(176,141,87,0.28)] bg-[rgba(247,243,234,0.55)] px-3 py-3">
                    <Loader2
                      className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--accent)]"
                      strokeWidth={1.5}
                    />
                    <div className="min-w-0">
                      <p className="font-[family-name:var(--font-ui)] text-sm text-[var(--ink)]">
                        {busy === "learn"
                          ? "Hard-learning the paste…"
                          : "Comparing this chapter…"}
                      </p>
                      <p className="mt-1 font-[family-name:var(--font-ui)] text-xs text-[var(--ink-muted)]">
                        Long pastes can take a few minutes
                        {busyElapsedSec > 0 ? ` · ${busyElapsedSec}s` : ""}.
                      </p>
                    </div>
                  </div>
                ) : null}

                {!activeRef ? (
                  <EmptyState
                    title="Add a reference"
                    body="Paste at least two chapters from another book. Clarence will learn only that text."
                    actionLabel="Add reference"
                    onAction={openAddDialog}
                  />
                ) : !activeRef.profile ? (
                  <EmptyState
                    title="Learn this paste"
                    body={`“${activeRef.title}” is saved (${activeRef.wordCount.toLocaleString()} words). Run Learn style before comparing.`}
                    actionLabel="Learn style"
                    onAction={() => void runLearn()}
                    disabled={busy != null || claude?.configured === false}
                  />
                ) : (
                  <div className="space-y-6">
                    <section>
                      <button
                        type="button"
                        onClick={() => setProfileOpen((v) => !v)}
                        className="flex w-full items-center justify-between gap-2 text-left"
                      >
                        <h3 className="font-[family-name:var(--font-ui)] text-[0.65rem] uppercase tracking-[0.18em] text-[var(--ink-faint)]">
                          Learned profile · {activeRef.title}
                        </h3>
                        <ChevronDown
                          className={cn(
                            "h-3.5 w-3.5 text-[var(--ink-faint)] transition-transform",
                            profileOpen && "rotate-180",
                          )}
                          strokeWidth={1.5}
                        />
                      </button>
                      {profileOpen ? (
                        <ProfileCard profile={activeRef.profile} />
                      ) : null}
                    </section>

                    {review ? (
                      <section>
                        <h3 className="font-[family-name:var(--font-ui)] text-[0.65rem] uppercase tracking-[0.18em] text-[var(--ink-faint)]">
                          Flags · {review.flags.length}
                          <span className="ml-2 font-normal normal-case tracking-normal text-[var(--ink-faint)] opacity-70">
                            · {formatRelativeDate(review.createdAt)}
                          </span>
                        </h3>
                        {review.flags.length === 0 ? (
                          <p className="mt-3 font-[family-name:var(--font-ui)] text-sm italic text-[var(--ink-faint)]">
                            No page flags this run. Re-run Compare for locatable
                            moments.
                          </p>
                        ) : (
                          <ul className="mt-3 space-y-4">
                            {review.flags.map((flag) => (
                              <li
                                key={flag.id}
                                className={cn(
                                  "rounded-xl border px-3 py-3 transition-colors",
                                  activeFlagId === flag.id
                                    ? "border-[rgba(176,141,87,0.35)] bg-[rgba(176,141,87,0.08)]"
                                    : "border-[rgba(45,42,38,0.06)]",
                                )}
                              >
                                <button
                                  type="button"
                                  onClick={() => revealFlag(flag)}
                                  className="w-full text-left font-[family-name:var(--font-body)] text-sm italic leading-relaxed text-[var(--ink)] transition-colors hover:text-[color-mix(in_srgb,var(--accent)_70%,var(--ink))]"
                                  title="Jump to this passage"
                                >
                                  “{flag.excerpt}”
                                </button>
                                {flag.who ? (
                                  <p className="mt-2 font-[family-name:var(--font-ui)] text-[0.6rem] uppercase tracking-[0.14em] text-[var(--accent)]">
                                    {flag.who}
                                  </p>
                                ) : null}
                                <p className="mt-2 font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink-muted)]">
                                  {flag.note}
                                </p>
                                {flag.rewrite ? (
                                  <div className="mt-3 rounded-lg border border-[rgba(45,42,38,0.06)] bg-[rgba(247,243,234,0.45)] px-3 py-3">
                                    <div className="flex items-start justify-between gap-2">
                                      <p className="font-[family-name:var(--font-ui)] text-[0.6rem] uppercase tracking-[0.16em] text-[var(--ink-faint)]">
                                        Try this beat · panel only
                                      </p>
                                      <button
                                        type="button"
                                        aria-label="Pin rewrite to chapter notes"
                                        title="Pin to chapter notes — never inserts into the manuscript"
                                        onClick={() => pinFlag(flag)}
                                        className={cn(
                                          "rounded-lg p-1.5 transition-colors",
                                          pinFlashId === flag.id
                                            ? "bg-[rgba(176,141,87,0.18)] text-[var(--accent)]"
                                            : "text-[var(--ink-faint)] hover:bg-[rgba(45,42,38,0.04)] hover:text-[var(--ink)]",
                                        )}
                                      >
                                        <Pin
                                          className="h-3.5 w-3.5"
                                          strokeWidth={1.5}
                                        />
                                      </button>
                                    </div>
                                    <p className="mt-2 whitespace-pre-wrap font-[family-name:var(--font-ui)] text-sm italic leading-relaxed text-[var(--ink)]">
                                      {flag.rewrite}
                                    </p>
                                  </div>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    ) : (
                      <EmptyState
                        title="Compare this chapter"
                        body={`Profile for “${activeRef.title}” is ready. Run Compare for page flags — each one offers a single rewritten beat with the matching reference FMC/MMC’s energy.`}
                        actionLabel="Compare this chapter"
                        onAction={() => void runCompare()}
                        disabled={busy != null || claude?.configured === false}
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          </motion.aside>
        ) : null}
      </AnimatePresence>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogContent className="w-[min(92vw,32rem)] max-w-[32rem] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editId ? "Edit reference" : "Add reference"}
            </DialogTitle>
            <DialogDescription>
              Paste full chapters from anywhere in the book. Add as many
              sections as you want — there is no maximum length. Soft floor
              of about {STYLE_COMPARE_MIN_WORDS.toLocaleString()} words total
              before Learn will run. Clarence only uses these pastes.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="font-[family-name:var(--font-ui)] text-[0.65rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
                Title
              </span>
              <input
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder="Book title"
                className="mt-1.5 w-full rounded-lg border border-[rgba(45,42,38,0.12)] bg-transparent px-3 py-2 font-[family-name:var(--font-ui)] text-sm text-[var(--ink)] outline-none focus:border-[rgba(176,141,87,0.45)]"
              />
            </label>
            <label className="block">
              <span className="font-[family-name:var(--font-ui)] text-[0.65rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
                Author · optional
              </span>
              <input
                value={draftAuthor}
                onChange={(e) => setDraftAuthor(e.target.value)}
                placeholder="Author name"
                className="mt-1.5 w-full rounded-lg border border-[rgba(45,42,38,0.12)] bg-transparent px-3 py-2 font-[family-name:var(--font-ui)] text-sm text-[var(--ink)] outline-none focus:border-[rgba(176,141,87,0.45)]"
              />
            </label>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-[family-name:var(--font-ui)] text-[0.65rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
                  Chapters / sections
                </span>
                <button
                  type="button"
                  onClick={addDraftExcerpt}
                  className="inline-flex items-center gap-1 font-[family-name:var(--font-ui)] text-[0.7rem] text-[var(--accent)] hover:underline"
                >
                  <Plus className="h-3 w-3" strokeWidth={1.5} />
                  Add section
                </button>
              </div>
              {draftExcerpts.map((excerpt, index) => (
                <div
                  key={excerpt.id}
                  className="rounded-xl border border-[rgba(45,42,38,0.1)] px-3 py-3"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={excerpt.label}
                      onChange={(e) =>
                        updateDraftExcerpt(excerpt.id, {
                          label: e.target.value,
                        })
                      }
                      placeholder={
                        index === 0 ? "Opening" : `Chapter ${index + 1}`
                      }
                      className="min-w-0 flex-1 rounded-lg border border-[rgba(45,42,38,0.12)] bg-transparent px-2.5 py-1.5 font-[family-name:var(--font-ui)] text-xs text-[var(--ink)] outline-none focus:border-[rgba(176,141,87,0.45)]"
                    />
                    <span className="shrink-0 font-[family-name:var(--font-ui)] text-[0.65rem] text-[var(--ink-faint)]">
                      {countWords(excerpt.text).toLocaleString()} w
                    </span>
                    {draftExcerpts.length > 1 ? (
                      <button
                        type="button"
                        aria-label="Remove section"
                        onClick={() => removeDraftExcerpt(excerpt.id)}
                        className="rounded-lg p-1.5 text-[var(--ink-faint)] hover:text-[#6B3A2A]"
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    ) : null}
                  </div>
                  <textarea
                    value={excerpt.text}
                    onChange={(e) =>
                      updateDraftExcerpt(excerpt.id, { text: e.target.value })
                    }
                    rows={8}
                    placeholder="Paste this chapter or section…"
                    className="mt-2 w-full resize-y rounded-lg border border-[rgba(45,42,38,0.12)] bg-transparent px-3 py-2 font-[family-name:var(--font-body)] text-sm leading-relaxed text-[var(--ink)] outline-none focus:border-[rgba(176,141,87,0.45)]"
                  />
                </div>
              ))}
            </div>

            <p
              className={cn(
                "font-[family-name:var(--font-ui)] text-xs",
                draftReady ? "text-[var(--ink-muted)]" : "text-[#6B3A2A]",
              )}
            >
              {draftWords.toLocaleString()} words pasted
              {draftReady
                ? " · ready to save"
                : draftWords > 0
                  ? ` · ${Math.max(0, STYLE_COMPARE_MIN_WORDS - draftWords).toLocaleString()} more to reach the Learn floor`
                  : ` · soft floor ${STYLE_COMPARE_MIN_WORDS.toLocaleString()} words`}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!draftReady}
                onClick={saveReference}
              >
                Save reference
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ProfileCard({ profile }: { profile: StyleProfile }) {
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-[rgba(45,42,38,0.06)] px-3 py-3">
      <p className="font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink)]">
        {profile.summary}
      </p>
      {[
        ["Rhythm", profile.sentenceRhythm],
        ["Diction", profile.diction],
        ["POV & tense", profile.povAndTense],
        ["Dialogue", profile.dialogue],
      ].map(([label, text]) =>
        text ? (
          <div key={label}>
            <p className="font-[family-name:var(--font-ui)] text-[0.6rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
              {label}
            </p>
            <p className="mt-1 font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink-muted)]">
              {text}
            </p>
          </div>
        ) : null,
      )}
      {profile.signatureMoves.length > 0 ? (
        <div>
          <p className="font-[family-name:var(--font-ui)] text-[0.6rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
            Signature moves
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {profile.signatureMoves.map((m, i) => (
              <li
                key={`${i}-${m.slice(0, 24)}`}
                className="font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink-muted)]"
              >
                {m}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {profile.avoidGeneralities ? (
        <div>
          <p className="font-[family-name:var(--font-ui)] text-[0.6rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">
            Won’t invent
          </p>
          <p className="mt-1 font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink-muted)]">
            {profile.avoidGeneralities}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function EmptyState({
  title,
  body,
  actionLabel,
  onAction,
  disabled,
}: {
  title: string;
  body: string;
  actionLabel: string;
  onAction: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="py-8 text-center">
      <GitCompareArrows
        className="mx-auto h-6 w-6 text-[var(--ink-faint)]"
        strokeWidth={1.25}
      />
      <p className="mt-4 font-[family-name:var(--font-display)] text-lg text-[var(--ink)]">
        {title}
      </p>
      <p className="mx-auto mt-2 max-w-[16rem] font-[family-name:var(--font-ui)] text-sm leading-relaxed text-[var(--ink-muted)]">
        {body}
      </p>
      <Button
        type="button"
        size="sm"
        className="mt-4"
        disabled={disabled}
        onClick={onAction}
      >
        {actionLabel}
      </Button>
    </div>
  );
}
