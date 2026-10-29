import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    focusModeDecorations: {
      setFocusModeDecorations: (enabled: boolean) => ReturnType;
    };
  }
}

const focusModeKey = new PluginKey("folioFocusMode");

/**
 * Like TipTap Focus, but only paints while focus mode is on.
 * Keeps selection/click cheap during normal drafting.
 */
export const FocusModeDecorations = Extension.create({
  name: "focusModeDecorations",

  addStorage() {
    return {
      enabled: false,
    };
  },

  addCommands() {
    return {
      setFocusModeDecorations:
        (enabled: boolean) =>
        ({ tr, dispatch }) => {
          this.storage.enabled = enabled;
          if (dispatch) {
            dispatch(tr.setMeta(focusModeKey, { type: "toggle" }));
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    const extension = this;
    return [
      new Plugin({
        key: focusModeKey,
        props: {
          decorations(state) {
            if (!extension.storage.enabled) {
              return DecorationSet.empty;
            }
            const { selection } = state;
            const { anchor } = selection;
            const decorations: Decoration[] = [];

            state.doc.descendants((node, pos) => {
              if (!node.isTextblock) return;
              const isCurrent =
                anchor >= pos && anchor <= pos + node.nodeSize - 1;
              if (!isCurrent) return false;
              decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  class: "has-focus",
                }),
              );
              return false;
            });

            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});
