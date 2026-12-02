"use client";

import { useEffect, useRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Typography from "@tiptap/extension-typography";
import CharacterCount from "@tiptap/extension-character-count";
import { SceneBreak } from "@/components/Editor/SceneBreak";
import { TextAlign } from "@/components/Editor/TextAlign";
import { ParagraphStyle } from "@/components/Editor/ParagraphStyle";
import { FocusModeDecorations } from "@/components/Editor/FocusModeDecorations";
import { ReviewHighlight } from "@/components/Editor/ReviewHighlight";
import type { ReviewHighlightItem } from "@/components/Editor/ReviewHighlight";
import { ResumeMarker } from "@/components/Editor/ResumeMarker";
import { FindHighlight } from "@/components/Editor/FindHighlight";
import {
  MentionHint,
  type MentionActivate,
} from "@/components/Editor/MentionHint";
import type { MentionTerm } from "@/lib/mentionHints";
import { focusEditorScene } from "@/lib/focusEditorScene";
import { scrollEditorPosIntoView } from "@/lib/editorNavigate";
import { extractChapterHeading } from "@/lib/chapterHeading";
import { ChapterHeadingGuard } from "@/components/Editor/ChapterHeadingGuard";
import { registerManuscriptPendingFlush } from "@/lib/manuscriptPendingFlush";
import {
  clearResumePoint,
  peekResumePoint,
  stashResumePoint,
} from "@/lib/resumeMarkerStore";
import { cn } from "@/lib/utils";

const CONTENT_DEBOUNCE_MS = 550;
/** Mentions are mapped while typing; full rescan only after a longer idle. */
const MENTION_REFRESH_MS = 1400;

/** Soft hyphens (from old CSS auto-hyphenation) break Chromium spellcheck. */
function stripSoftHyphens(html: string): string {
  return html.replace(/\u00AD/g, "");
}

/** True when a transaction inserts or deletes a scene-break node (range-local). */
function transactionAffectsSceneBreaks(tr: Transaction): boolean {
  if (!tr.docChanged) return false;
  for (const step of tr.steps) {
    if (!(step instanceof ReplaceStep)) continue;
    if (sliceHasSceneBreak(step.slice)) return true;
    if (rangeHasSceneBreak(tr.before, step.from, step.to)) return true;
  }
  return false;
}

function sliceHasSceneBreak(slice: Slice): boolean {
  let hit = false;
  slice.content.descendants((node) => {
    if (node.type.name === "sceneBreak") {
      hit = true;
      return false;
    }
  });
  return hit;
}

function rangeHasSceneBreak(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): boolean {
  if (from === to) return false;
  let hit = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.type.name === "sceneBreak") {
      hit = true;
      return false;
    }
  });
  return hit;
}

interface ManuscriptEditorProps {
  content: string;
  /** Active chapter or dump page — so Save can flush pending prose. */
  documentId: string;
  onChange: (html: string) => void;
  /**
   * Sidebar chapter title — used to restore a deleted leading H1.
   * Omit for dump pages (no chapter heading).
   */
  chapterTitle?: string;
  /** When false, skip chapter-title guard (dump / scratch pads). Default true when chapterTitle is set. */
  protectChapterHeading?: boolean;
  focusMode?: boolean;
  editable?: boolean;
  className?: string;
  onEditorReady?: (editor: Editor | null) => void;
  /** When token changes, jump to this scene index (*** breaks). */
  sceneFocus?: { sceneIndex: number; token: number } | null;
  /** Developmental-editor excerpts to gently highlight. */
  reviewHighlights?: ReviewHighlightItem[];
  activeReviewFlagId?: string | null;
  /** Click a yellow highlight to open that Clarence note. */
  onReviewFlagActivate?: (flagId: string) => void;
  /** Bible titles to soft-underline in prose. */
  mentionTerms?: MentionTerm[];
  onMentionActivate?: (hit: MentionActivate) => void;
}

export function ManuscriptEditor({
  content,
  documentId,
  onChange,
  chapterTitle,
  protectChapterHeading,
  focusMode = false,
  editable = true,
  className,
  onEditorReady,
  sceneFocus,
  reviewHighlights = [],
  activeReviewFlagId = null,
  onReviewFlagActivate,
  mentionTerms = [],
  onMentionActivate,
}: ManuscriptEditorProps) {
  const guardHeading =
    protectChapterHeading ?? chapterTitle != null;
  const chapterTitleRef = useRef(chapterTitle ?? "");
  chapterTitleRef.current = chapterTitle ?? "";
  const guardHeadingRef = useRef(guardHeading);
  guardHeadingRef.current = guardHeading;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const chapterIdRef = useRef(documentId);
  chapterIdRef.current = documentId;
  const onMentionRef = useRef(onMentionActivate);
  onMentionRef.current = onMentionActivate;
  const onReviewFlagActivateRef = useRef(onReviewFlagActivate);
  onReviewFlagActivateRef.current = onReviewFlagActivate;
  const reviewHighlightsRef = useRef(reviewHighlights);
  reviewHighlightsRef.current = reviewHighlights;
  const appliedHighlightsRef = useRef<ReviewHighlightItem[] | null>(null);
  const activeReviewFlagIdRef = useRef(activeReviewFlagId);
  activeReviewFlagIdRef.current = activeReviewFlagId;

  const mentionTermsRef = useRef(mentionTerms);
  mentionTermsRef.current = mentionTerms;
  const latestHtmlRef = useRef(stripSoftHyphens(content));
  const debounceRef = useRef<number | null>(null);
  const mentionRefreshRef = useRef<number | null>(null);
  const focusedRef = useRef(false);
  const applyingExternalRef = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  const dirtyRef = useRef(false);
  const lastCaretRef = useRef({ documentId, pos: 1 });

  function captureHtml(ed: Editor | null | undefined): string {
    if (ed && !ed.isDestroyed) {
      latestHtmlRef.current = stripSoftHyphens(ed.getHTML());
      dirtyRef.current = false;
    }
    return latestHtmlRef.current;
  }

  function flushToParent() {
    if (debounceRef.current != null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    onChangeRef.current(captureHtml(editorRef.current));
  }

  function scheduleToParent(ed: Editor) {
    dirtyRef.current = true;
    if (debounceRef.current != null) {
      window.clearTimeout(debounceRef.current);
    }
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      onChangeRef.current(captureHtml(ed));
    }, CONTENT_DEBOUNCE_MS);
  }

  // Let Save / unload pull live TipTap HTML (scene breaks, last keystrokes).
  useEffect(() => {
    registerManuscriptPendingFlush(() => {
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return null;
      if (debounceRef.current != null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      const html = captureHtml(ed);
      onChangeRef.current(html);
      return { documentId: chapterIdRef.current, html };
    });
    return () => registerManuscriptPendingFlush(null);
  }, []);

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: false,
        code: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
      }),
      ChapterHeadingGuard,
      Placeholder.configure({
        placeholder: "Begin writing…",
        emptyEditorClass: "is-empty",
      }),
      Typography,
      TextAlign.configure({
        types: ["heading", "paragraph"],
      }),
      ParagraphStyle,
      FocusModeDecorations,
      CharacterCount,
      SceneBreak,
      ReviewHighlight.configure({
        onFlagActivate: (id) => onReviewFlagActivateRef.current?.(id),
      }),
      ResumeMarker,
      FindHighlight,
      MentionHint.configure({
        onActivate: (hit) => onMentionRef.current?.(hit),
      }),
    ],
    content: stripSoftHyphens(content),
    editable,
    editorProps: {
      attributes: {
        class: "outline-none",
        spellcheck: "true",
        lang: "en",
      },
      handleDOMEvents: {
        focus: () => {
          focusedRef.current = true;
          return false;
        },
        blur: () => {
          focusedRef.current = false;
          const ed = editorRef.current;
          if (
            ed &&
            !ed.isDestroyed &&
            guardHeadingRef.current
          ) {
            ed.commands.ensureChapterHeading(
              chapterTitleRef.current || "Untitled",
            );
          }
          flushToParent();
          return false;
        },
      },
    },
    onUpdate: ({ editor: ed, transaction }) => {
      if (applyingExternalRef.current) return;
      // Scene breaks are structural — flush immediately so Save / storyboard
      // don't miss them while the prose debounce is still pending.
      if (transactionAffectsSceneBreaks(transaction)) {
        if (debounceRef.current != null) {
          window.clearTimeout(debounceRef.current);
          debounceRef.current = null;
        }
        onChangeRef.current(captureHtml(ed));
        scheduleMentionRefresh(ed);
        return;
      }
      scheduleToParent(ed);
      scheduleMentionRefresh(ed);
    },
  });

  function scheduleMentionRefresh(ed: Editor) {
    // No bible terms → nothing to rescan.
    if (!mentionTermsRef.current.length) return;
    if (mentionRefreshRef.current != null) {
      window.clearTimeout(mentionRefreshRef.current);
    }
    mentionRefreshRef.current = window.setTimeout(() => {
      mentionRefreshRef.current = null;
      if (!ed.isDestroyed) ed.commands.refreshMentionHints();
    }, MENTION_REFRESH_MS);
  }
  editorRef.current = editor;

  // TipTap attributes can lag; force spellcheck on the live contenteditable.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom as HTMLElement;
    dom.setAttribute("spellcheck", "true");
    dom.setAttribute("lang", "en");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (dom as any).spellcheck = true;
  }, [editor]);

  useEffect(() => {
    if (editor && onEditorReady) onEditorReady(editor);
    return () => {
      onEditorReady?.(null);
    };
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const guard = editor.storage.chapterHeadingGuard as {
      enabled: boolean;
      title: string;
    };
    guard.enabled = guardHeading;
    guard.title = chapterTitle ?? "";
  }, [editor, guardHeading, chapterTitle]);

  // Flush pending prose to the document this instance was editing.
  // Capture onChange at effect setup time so a chapter switch can't
  // attribute this HTML to the newly active chapter.
  useEffect(() => {
    const flush = onChange;
    return () => {
      if (debounceRef.current != null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      if (mentionRefreshRef.current != null) {
        window.clearTimeout(mentionRefreshRef.current);
        mentionRefreshRef.current = null;
      }
      if (dirtyRef.current) {
        captureHtml(editorRef.current);
      }
      flush(latestHtmlRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount/unmount only; flush must bind the opening onChange
  }, []);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    // While typing, TipTap is source of truth — don't reset the doc from React.
    // Exception: H1/title resync (e.g. Renumber) must win even while focused.
    const incoming = stripSoftHyphens(content);
    if (incoming === latestHtmlRef.current) return;
    const incomingHeading = extractChapterHeading(incoming);
    const liveHeading = extractChapterHeading(latestHtmlRef.current);
    const headingResync =
      incomingHeading != null &&
      incomingHeading !== "" &&
      incomingHeading !== liveHeading;
    if (
      !headingResync &&
      (focusedRef.current || debounceRef.current != null || dirtyRef.current)
    ) {
      return;
    }
    applyingExternalRef.current = true;
    editor.commands.setContent(incoming, { emitUpdate: false });
    latestHtmlRef.current = incoming;
    dirtyRef.current = false;
    applyingExternalRef.current = false;
    // Full doc replace drops mapped decorations — re-paint review marks.
    editor.commands.setReviewHighlights(reviewHighlightsRef.current);
    editor.commands.setActiveReviewHighlight(activeReviewFlagIdRef.current);
    editor.commands.refreshMentionHints();
  }, [content, editor]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
  }, [editable, editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.setFocusModeDecorations(Boolean(focusMode));
  }, [editor, focusMode]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const prev = appliedHighlightsRef.current;
    if (
      reviewHighlights.length === 0 &&
      (prev == null || prev.length === 0)
    ) {
      appliedHighlightsRef.current = reviewHighlights;
      return;
    }
    appliedHighlightsRef.current = reviewHighlights;
    editor.commands.setReviewHighlights(reviewHighlights);
  }, [editor, reviewHighlights]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.setActiveReviewHighlight(activeReviewFlagId);
  }, [editor, activeReviewFlagId]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.setMentionTerms(mentionTerms);
  }, [editor, mentionTerms]);

  useEffect(() => {
    if (!editor || !sceneFocus) return;

    let cancelled = false;
    const delays = [30, 120, 320, 560];
    const timers: number[] = [];

    delays.forEach((ms) => {
      timers.push(
        window.setTimeout(() => {
          if (cancelled || editor.isDestroyed) return;
          focusEditorScene(editor, sceneFocus.sceneIndex);
        }, ms),
      );
    });

    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [editor, sceneFocus]);

  // Remember caret when leaving (tab hide, sleep, navigate away).
  useEffect(() => {
    if (!editor) return;

    const trackCaret = () => {
      if (editor.isDestroyed) return;
      lastCaretRef.current = {
        documentId: chapterIdRef.current,
        pos: editor.state.selection.from,
      };
    };
    trackCaret();
    editor.on("selectionUpdate", trackCaret);

    const stashFromEditor = () => {
      const { documentId: id, pos } = lastCaretRef.current;
      stashResumePoint(id, pos);
    };

    const showStashed = () => {
      if (editor.isDestroyed) return;
      const pos = peekResumePoint(documentId);
      if (pos == null) return;
      editor.commands.setResumeMarker(pos);
      requestAnimationFrame(() => {
        if (!editor.isDestroyed) scrollEditorPosIntoView(editor, pos);
      });
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        stashFromEditor();
      } else {
        showStashed();
      }
    };

    const onPageHide = () => stashFromEditor();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);

    const restoreTimer = window.setTimeout(showStashed, 80);

    return () => {
      window.clearTimeout(restoreTimer);
      editor.off("selectionUpdate", trackCaret);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      stashFromEditor();
    };
  }, [editor, documentId]);

  // Typing clears persisted point as well as the decoration
  useEffect(() => {
    if (!editor) return;
    const onTransaction = ({
      transaction,
    }: {
      transaction: { docChanged: boolean };
    }) => {
      if (!transaction.docChanged) return;
      clearResumePoint(chapterIdRef.current);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor]);

  return (
    <div
      className={cn(
        "manuscript-editor",
        focusMode && "focus-mode",
        className,
      )}
    >
      <EditorContent editor={editor} />
    </div>
  );
}
