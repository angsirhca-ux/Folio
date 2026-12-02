import { Extension } from "@tiptap/core";

export type FolioParagraphStyle = "subtitle" | "dropcap";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    folioParagraphStyle: {
      /** Smaller centered italic line under a chapter title. */
      setChapterSubtitle: () => ReturnType;
      unsetChapterSubtitle: () => ReturnType;
      toggleChapterSubtitle: () => ReturnType;
      /** Floated initial on this paragraph. */
      setDropCap: () => ReturnType;
      unsetDropCap: () => ReturnType;
      toggleDropCap: () => ReturnType;
    };
  }
}

/**
 * Novel paragraph variants — chapter subtitle and manual drop caps.
 */
export const ParagraphStyle = Extension.create({
  name: "folioParagraphStyle",

  addGlobalAttributes() {
    return [
      {
        types: ["paragraph"],
        attributes: {
          folioStyle: {
            default: null,
            parseHTML: (element) => {
              const el = element as HTMLElement;
              const data = el.getAttribute?.("data-folio-style");
              if (data === "subtitle" || data === "dropcap") return data;
              if (el.classList?.contains("chapter-subtitle")) return "subtitle";
              if (el.classList?.contains("drop-cap")) return "dropcap";
              return null;
            },
            renderHTML: (attributes) => {
              if (attributes.folioStyle === "subtitle") {
                return {
                  "data-folio-style": "subtitle",
                  class: "chapter-subtitle",
                };
              }
              if (attributes.folioStyle === "dropcap") {
                return {
                  "data-folio-style": "dropcap",
                  class: "drop-cap",
                };
              }
              return {};
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setChapterSubtitle:
        () =>
        ({ editor, commands }) => {
          if (!editor.isActive("paragraph")) {
            commands.setParagraph();
          }
          return commands.updateAttributes("paragraph", {
            folioStyle: "subtitle",
            textAlign: "center",
          });
        },
      unsetChapterSubtitle:
        () =>
        ({ commands }) =>
          commands.updateAttributes("paragraph", {
            folioStyle: null,
            textAlign: null,
          }),
      toggleChapterSubtitle:
        () =>
        ({ editor, commands }) => {
          if (editor.isActive("paragraph", { folioStyle: "subtitle" })) {
            return commands.unsetChapterSubtitle();
          }
          return commands.setChapterSubtitle();
        },
      setDropCap:
        () =>
        ({ editor, commands }) => {
          if (!editor.isActive("paragraph")) {
            commands.setParagraph();
          }
          return commands.updateAttributes("paragraph", {
            folioStyle: "dropcap",
            textAlign: null,
          });
        },
      unsetDropCap:
        () =>
        ({ commands }) =>
          commands.updateAttributes("paragraph", {
            folioStyle: null,
          }),
      toggleDropCap:
        () =>
        ({ editor, commands }) => {
          if (editor.isActive("paragraph", { folioStyle: "dropcap" })) {
            return commands.unsetDropCap();
          }
          return commands.setDropCap();
        },
    };
  },
});
