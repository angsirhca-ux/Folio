"use client";

import {
  AlignCenter,
  AlignLeft,
  Bold,
  Italic,
  Heading1,
  Heading2,
  Minus,
  Quote,
  Type,
  ALargeSmall,
} from "lucide-react";
import type { Editor } from "@tiptap/react";
import { cn } from "@/lib/utils";

interface ToolbarProps {
  editor: Editor | null;
  /** Hide in fullscreen writing. */
  visible?: boolean;
  /** Sidebar chapter title — restores a missing leading H1. */
  chapterTitle?: string;
}

function ToolButton({
  active,
  onClick,
  label,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-250",
        active
          ? "bg-[var(--accent-soft)] text-[var(--accent)]"
          : "text-[var(--ink-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--ink)]",
      )}
    >
      {children}
    </button>
  );
}

export function Toolbar({
  editor,
  visible = true,
  chapterTitle,
}: ToolbarProps) {
  if (!editor || !visible) return null;

  return (
    <div
      role="toolbar"
      aria-label="Format"
      className="folio-toolbar folio-chrome pointer-events-auto fixed left-1/2 top-4 z-40 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-[var(--border)] bg-[color-mix(in_srgb,var(--paper)_92%,transparent)] px-2 py-1.5 shadow-[0_8px_32px_var(--shadow)] backdrop-blur-md"
    >
      <ToolButton
        label="Bold"
        active={editor.isActive("bold")}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <ToolButton
        label="Italic"
        active={editor.isActive("italic")}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <div className="mx-1 h-4 w-px bg-[var(--border)]" />
      <ToolButton
        label="Chapter heading"
        active={editor.isActive("heading", { level: 1 })}
        onClick={() => {
          const title = chapterTitle?.trim() || "Untitled";
          if (typeof editor.commands.ensureChapterHeading === "function") {
            editor.chain().focus().ensureChapterHeading(title).run();
            return;
          }
          editor.chain().focus().setHeading({ level: 1 }).run();
        }}
      >
        <Heading1 className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <ToolButton
        label="Section heading"
        active={editor.isActive("heading", { level: 2 })}
        onClick={() =>
          editor.chain().focus().toggleHeading({ level: 2 }).run()
        }
      >
        <Heading2 className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <ToolButton
        label="Chapter subtitle — smaller line under the title"
        active={editor.isActive("paragraph", { folioStyle: "subtitle" })}
        onClick={() => editor.chain().focus().toggleChapterSubtitle().run()}
      >
        <Type className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <ToolButton
        label="Drop cap — large first letter"
        active={editor.isActive("paragraph", { folioStyle: "dropcap" })}
        onClick={() => editor.chain().focus().toggleDropCap().run()}
      >
        <ALargeSmall className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <ToolButton
        label="Quote"
        active={editor.isActive("blockquote")}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <div className="mx-1 h-4 w-px bg-[var(--border)]" />
      <ToolButton
        label="Align left"
        active={
          editor.isActive({ textAlign: "left" }) ||
          (!editor.isActive({ textAlign: "center" }) &&
            !editor.isActive({ textAlign: "right" }) &&
            !editor.isActive({ textAlign: "justify" }) &&
            editor.isActive("paragraph"))
        }
        onClick={() => editor.chain().focus().unsetTextAlign().run()}
      >
        <AlignLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <ToolButton
        label="Center — POV name or ornament"
        active={editor.isActive({ textAlign: "center" })}
        onClick={() => editor.chain().focus().setTextAlign("center").run()}
      >
        <AlignCenter className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
      <div className="mx-1 h-4 w-px bg-[var(--border)]" />
      <ToolButton
        label="Scene break"
        onClick={() => editor.chain().focus().setSceneBreak().run()}
      >
        <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
      </ToolButton>
    </div>
  );
}
