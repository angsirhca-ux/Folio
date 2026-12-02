import { Extension } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

declare module "@tiptap/core" {
  interface Storage {
    chapterHeadingGuard: {
      enabled: boolean;
      title: string;
    };
  }
  interface Commands<ReturnType> {
    chapterHeadingGuard: {
      /**
       * Guarantee a leading H1 at the top of the manuscript.
       * Never toggles the chapter title off — fills or inserts from `title`.
       */
      ensureChapterHeading: (title: string) => ReturnType;
    };
  }
}

type GuardStorage = {
  enabled: boolean;
  title: string;
};

/**
 * Keeps the chapter title block from vanishing on Backspace / toggle accidents.
 */
export const ChapterHeadingGuard = Extension.create({
  name: "chapterHeadingGuard",

  addStorage() {
    return {
      enabled: true,
      title: "",
    } satisfies GuardStorage;
  },

  addCommands() {
    return {
      ensureChapterHeading:
        (title: string) =>
        ({ state, dispatch, tr }) => {
          const label = title.trim() || "Untitled";
          const { doc, schema } = state;
          const headingType = schema.nodes.heading;
          const textNode = label ? schema.text(label) : null;
          if (!headingType) return false;

          const first = doc.firstChild;
          if (
            first &&
            first.type.name === "heading" &&
            first.attrs.level === 1
          ) {
            // Already have a leading H1 — only refill when it's empty.
            if (first.textContent.trim() !== "") return true;
            if (!dispatch || !textNode) return true;
            const next = headingType.create({ level: 1 }, textNode);
            tr.replaceWith(0, first.nodeSize, next);
            tr.setSelection(TextSelection.near(tr.doc.resolve(1)));
            dispatch(tr);
            return true;
          }

          if (!dispatch) return true;
          const next = headingType.create(
            { level: 1 },
            textNode ?? undefined,
          );
          tr.insert(0, next);
          tr.setSelection(TextSelection.near(tr.doc.resolve(1)));
          dispatch(tr);
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => {
        const guard = editor.storage.chapterHeadingGuard as GuardStorage;
        if (!guard?.enabled) return false;
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;

        // Empty leading H1 — keep the node so the title can be retyped.
        if (
          $from.parent.type.name === "heading" &&
          $from.parent.attrs.level === 1 &&
          $from.before() === 0 &&
          $from.parent.textContent === ""
        ) {
          return true;
        }

        // At the start of a leading H1 with text — don't lift/delete the node.
        if (
          $from.parent.type.name === "heading" &&
          $from.parent.attrs.level === 1 &&
          $from.before() === 0 &&
          $from.parentOffset === 0
        ) {
          return true;
        }

        return false;
      },

      // Don't let the chapter title become a body paragraph via Enter edge cases
      // at an empty leading H1 — create a body paragraph below instead.
      Enter: ({ editor }) => {
        const guard = editor.storage.chapterHeadingGuard as GuardStorage;
        if (!guard?.enabled) return false;
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;
        if (
          $from.parent.type.name === "heading" &&
          $from.parent.attrs.level === 1 &&
          $from.before() === 0 &&
          $from.parent.textContent === ""
        ) {
          return editor.commands.command(({ tr, dispatch, state: s }) => {
            const paragraph = s.schema.nodes.paragraph?.create();
            if (!paragraph) return false;
            const insertAt = $from.after();
            if (dispatch) {
              tr.insert(insertAt, paragraph);
              tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 1)));
              dispatch(tr);
            }
            return true;
          });
        }
        return false;
      },
    };
  },
});
