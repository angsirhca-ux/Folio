"use client";

import { useCallback, useMemo } from "react";
import { motion } from "framer-motion";
import type { Editor } from "@tiptap/react";
import { ManuscriptEditor } from "@/components/Editor/ManuscriptEditor";
import type { ReviewHighlightItem } from "@/components/Editor/ReviewHighlight";
import type { MentionActivate } from "@/components/Editor/MentionHint";
import { useBook } from "@/providers/BookProvider";
import { latestPassForChapter } from "@/lib/developmentalEditor";
import {
  emptyStyleCompare,
  latestCompareForChapter,
  referenceById,
} from "@/lib/styleCompare";
import { collectMentionTerms } from "@/lib/mentionHints";
import type { DevelopmentalPassKind } from "@/lib/types";

const EMPTY_HIGHLIGHTS: ReviewHighlightItem[] = [];

interface BookPageProps {
  onEditorReady?: (editor: Editor | null) => void;
  activeReviewFlagId?: string | null;
  /** When false, hide developmental flag decorations on the page. */
  showReviewHighlights?: boolean;
  /** Only highlight flags from this pass tab. */
  reviewPassKind?: DevelopmentalPassKind | null;
  /** Style Compare panel open — highlight compare flags instead. */
  showCompareHighlights?: boolean;
  activeCompareFlagId?: string | null;
  onReviewFlagActivate?: (flagId: string) => void;
  onMentionActivate?: (hit: MentionActivate) => void;
}

export function BookPage({
  onEditorReady,
  activeReviewFlagId = null,
  showReviewHighlights = false,
  reviewPassKind = null,
  showCompareHighlights = false,
  activeCompareFlagId = null,
  onReviewFlagActivate,
  onMentionActivate,
}: BookPageProps) {
  const {
    book,
    activeChapter,
    settings,
    updateChapterContent,
    setTitle,
    sceneFocus,
  } = useBook();

  const editorSceneFocus = useMemo(() => {
    if (!sceneFocus) return null;
    if (sceneFocus.chapterId !== activeChapter.id) return null;
    return {
      sceneIndex: sceneFocus.sceneIndex,
      token: sceneFocus.token,
    };
  }, [sceneFocus, activeChapter.id]);

  const onChapterChange = useCallback(
    (html: string) => updateChapterContent(html, activeChapter.id),
    [updateChapterContent, activeChapter.id],
  );

  const reviewHighlights = useMemo((): ReviewHighlightItem[] => {
    if (showCompareHighlights) {
      const state = book.styleCompare ?? emptyStyleCompare();
      const ref =
        referenceById(state, state.activeReferenceId) ??
        state.references[0] ??
        null;
      if (!ref) return EMPTY_HIGHLIGHTS;
      const review = latestCompareForChapter(
        state,
        ref.id,
        activeChapter.id,
      );
      if (!review) return EMPTY_HIGHLIGHTS;
      return review.flags
        .filter((f) => f.excerpt?.trim())
        .map((f) => ({
          id: f.id,
          excerpt: f.excerpt,
          category: "style-compare",
        }));
    }

    if (!showReviewHighlights || !reviewPassKind) return EMPTY_HIGHLIGHTS;
    const state = book.developmentalEditor;
    if (!state) return EMPTY_HIGHLIGHTS;
    const pass = latestPassForChapter(
      state,
      activeChapter.id,
      reviewPassKind,
    );
    if (!pass) return EMPTY_HIGHLIGHTS;
    const items: ReviewHighlightItem[] = [];
    for (const flag of Array.isArray(pass.flags) ? pass.flags : []) {
      if (flag.closed) continue;
      if (!flag.excerpt?.trim()) continue;
      if (
        pass.kind === "continuity" &&
        flag.chapterId &&
        flag.chapterId !== activeChapter.id
      ) {
        continue;
      }
      items.push({
        id: flag.id,
        excerpt: flag.excerpt,
        category: flag.category,
      });
    }
    return items;
  }, [
    showCompareHighlights,
    showReviewHighlights,
    reviewPassKind,
    book.developmentalEditor,
    book.styleCompare,
    activeChapter.id,
  ]);

  const activeHighlightId = showCompareHighlights
    ? activeCompareFlagId
    : showReviewHighlights
      ? activeReviewFlagId
      : null;

  const mentionTerms = useMemo(
    () =>
      settings.focusMode
        ? []
        : collectMentionTerms({
            characters: book.characters,
            locations: book.locations,
            encyclopedia: book.encyclopedia,
          }),
    // Content edits must not rebuild mention decorations — only bible roster changes.
    [
      settings.focusMode,
      book.characters,
      book.locations,
      book.encyclopedia,
    ],
  );

  return (
    <motion.article
      key={activeChapter.id}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: [0.25, 0.1, 0.25, 1] }}
      className="relative mx-auto w-full max-w-[var(--page-width)] px-8 pb-36 pt-20 sm:px-10 md:px-12 lg:px-14"
    >
      <header className="mb-16 text-center">
        <input
          value={book.title}
          onChange={(e) => setTitle(e.target.value)}
          aria-label="Manuscript title"
          placeholder="Untitled Manuscript"
          className="w-full bg-transparent text-center font-[family-name:var(--font-display)] text-[0.7rem] font-medium uppercase tracking-[0.35em] text-[var(--ink-faint)] placeholder:text-[var(--ink-faint)] transition-colors focus:text-[var(--ink-muted)]"
        />
        {book.author ? (
          <p className="mt-3 font-[family-name:var(--font-ui)] text-sm italic text-[var(--ink-muted)]">
            {book.author}
          </p>
        ) : null}
        <div
          className="mx-auto mt-9 h-px w-10 bg-[var(--accent)] opacity-45"
          aria-hidden
        />
      </header>

      <ManuscriptEditor
        key={activeChapter.id}
        documentId={activeChapter.id}
        content={activeChapter.content}
        chapterTitle={activeChapter.title}
        onChange={onChapterChange}
        focusMode={settings.focusMode}
        onEditorReady={onEditorReady}
        sceneFocus={editorSceneFocus}
        reviewHighlights={reviewHighlights}
        activeReviewFlagId={activeHighlightId}
        onReviewFlagActivate={onReviewFlagActivate}
        mentionTerms={mentionTerms}
        onMentionActivate={onMentionActivate}
      />
    </motion.article>
  );
}
