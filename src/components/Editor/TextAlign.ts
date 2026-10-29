import { Extension } from "@tiptap/core";

export type Align = "left" | "center" | "right" | "justify";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    textAlign: {
      setTextAlign: (alignment: Align) => ReturnType;
      unsetTextAlign: () => ReturnType;
    };
  }
}

/**
 * Paragraph / heading text-align — used for centered POV names
 * without turning them into the chapter H1.
 */
export const TextAlign = Extension.create({
  name: "textAlign",

  addOptions() {
    return {
      types: ["heading", "paragraph"] as string[],
      alignments: ["left", "center", "right", "justify"] as Align[],
      defaultAlignment: "left" as Align,
    };
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (element) => {
              const align = (element as HTMLElement).style?.textAlign;
              if (align && this.options.alignments.includes(align as Align)) {
                return align;
              }
              const attr = (element as HTMLElement).getAttribute?.(
                "data-text-align",
              );
              if (attr && this.options.alignments.includes(attr as Align)) {
                return attr;
              }
              return null;
            },
            renderHTML: (attributes) => {
              if (!attributes.textAlign) return {};
              return {
                style: `text-align: ${attributes.textAlign}`,
                "data-text-align": attributes.textAlign,
              };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setTextAlign:
        (alignment) =>
        ({ commands }) => {
          if (!this.options.alignments.includes(alignment)) return false;
          return this.options.types
            .map((type: string) =>
              commands.updateAttributes(type, { textAlign: alignment }),
            )
            .every(Boolean);
        },
      unsetTextAlign:
        () =>
        ({ commands }) =>
          this.options.types
            .map((type: string) => commands.resetAttributes(type, "textAlign"))
            .every(Boolean),
    };
  },
});
