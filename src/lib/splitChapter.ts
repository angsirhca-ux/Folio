import type { Editor } from "@tiptap/react";
import {
  DOMSerializer,
  Fragment,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";

export type ChapterSplit = {
  /** Prose above the cursor — stays in the chapter being split. */
  before: string;
  /** Prose from the cursor down — moves into the new chapter. */
  after: string;
  /** Heading the moved half already carried, when it had one. */
  afterTitle: string | null;
};

/** “Chapter Two”, “Prologue”, “Part III” — lines an import left as body text. */
const HEADING_LINE = /^(chapter|prologue|epilogue|interlude|part|book)\b/i;
const HEADING_MAX = 80;

function isBlankBlock(node: ProseMirrorNode): boolean {
  return node.isTextblock && node.content.size === 0;
}

function htmlFromNodes(nodes: ProseMirrorNode[], schema: Schema): string {
  if (nodes.length === 0) return "";
  const dom = DOMSerializer.fromSchema(schema).serializeFragment(
    Fragment.fromArray(nodes),
  );
  const holder = document.createElement("div");
  holder.appendChild(dom);
  return holder.innerHTML;
}

/**
 * A one-chapter import often carries its own “Chapter Two” line as a plain
 * paragraph. Promote it so the new chapter opens with a real title.
 */
function liftLeadingHeading(
  nodes: ProseMirrorNode[],
  schema: Schema,
): { nodes: ProseMirrorNode[]; title: string | null } {
  const first = nodes[0];
  if (!first) return { nodes, title: null };

  if (first.type.name === "heading" && first.attrs.level === 1) {
    return { nodes, title: first.textContent.trim() || null };
  }

  const heading = schema.nodes.heading;
  const text = first.textContent.trim();
  if (
    !heading ||
    !first.isTextblock ||
    !text ||
    text.length > HEADING_MAX ||
    !HEADING_LINE.test(text)
  ) {
    return { nodes, title: null };
  }

  try {
    const lifted = heading.createChecked({ level: 1 }, first.content);
    return { nodes: [lifted, ...nodes.slice(1)], title: text };
  } catch {
    return { nodes, title: null };
  }
}

/**
 * Cut the open chapter in two at `at` (defaults to the caret).
 * The head half is left in the live editor so the debounced save and the
 * unmount flush both write the same trimmed prose back to the chapter.
 * Returns null when either half would be empty.
 */
export function splitChapterAtCursor(
  editor: Editor | null,
  at?: number,
): ChapterSplit | null {
  if (!editor || editor.isDestroyed || !editor.isEditable) return null;

  const { state } = editor;
  const { doc, schema } = state;
  const end = doc.content.size;
  const pos = Math.min(Math.max(at ?? state.selection.from, 0), end);
  if (pos <= 0 || pos >= end) return null;

  const tail: ProseMirrorNode[] = [];
  doc.cut(pos, end).content.forEach((node) => tail.push(node));
  while (tail.length > 0 && isBlankBlock(tail[0]!)) tail.shift();
  if (!tail.some((node) => node.textContent.trim())) return null;
  if (!doc.cut(0, pos).textContent.trim()) return null;

  const { nodes, title } = liftLeadingHeading(tail, schema);
  const after = htmlFromNodes(nodes, schema);
  if (!after) return null;

  const tr = state.tr.delete(pos, end);
  // Cutting at a line start leaves the emptied block behind — drop it.
  const last = tr.doc.lastChild;
  if (last && tr.doc.childCount > 1 && isBlankBlock(last)) {
    const size = tr.doc.content.size;
    tr.delete(size - last.nodeSize, size);
  }
  tr.setSelection(Selection.atEnd(tr.doc));
  editor.view.dispatch(tr);

  return { before: editor.getHTML(), after, afterTitle: title };
}
