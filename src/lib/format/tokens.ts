import type { CompilePreset } from "@/lib/export/compile";

/** Shared typography tokens — screen CSS, EPUB, DOCX, and PDF pull from here. */
export type FormatTypography = {
  bodyFontFamily: string;
  bodyFontDocx: string;
  headingFontFamily: string;
  bodySizePt: number;
  /** DOCX font size in half-points (22 = 11pt). */
  bodySizeDocx: number;
  heading1SizeDocx: number;
  lineHeight: number;
  /** Paragraph first-line indent in em. */
  paragraphIndentEm: number;
  ink: string;
  muted: string;
  accent: string;
};

export const FORMAT_TYPOGRAPHY: Record<CompilePreset, FormatTypography> = {
  reading: {
    bodyFontFamily:
      '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif',
    bodyFontDocx: "Georgia",
    headingFontFamily:
      '"Palatino Linotype", Palatino, Georgia, serif',
    bodySizePt: 11,
    bodySizeDocx: 22,
    heading1SizeDocx: 32,
    lineHeight: 1.7,
    paragraphIndentEm: 1.5,
    ink: "#2d2a26",
    muted: "#6b645c",
    accent: "#b08d57",
  },
  submission: {
    bodyFontFamily: '"Times New Roman", Times, serif',
    bodyFontDocx: "Times New Roman",
    headingFontFamily: '"Times New Roman", Times, serif',
    bodySizePt: 12,
    bodySizeDocx: 24,
    heading1SizeDocx: 24,
    lineHeight: 2,
    paragraphIndentEm: 0.5,
    ink: "#2d2a26",
    muted: "#2d2a26",
    accent: "#2d2a26",
  },
};

export function typographyForPreset(preset: CompilePreset): FormatTypography {
  return FORMAT_TYPOGRAPHY[preset];
}

/**
 * Accent → ink for black-ink POD interiors (cream or white stock).
 * Keeps the warm ink token — not pure #000 — so cream paper still reads soft.
 */
export function typographyForExport(
  preset: CompilePreset,
  blackAndWhite = false,
): FormatTypography {
  const t = typographyForPreset(preset);
  if (!blackAndWhite) return t;
  return { ...t, accent: t.ink, muted: t.ink };
}

/** Generate EPUB stylesheet from shared tokens. */
export function epubStylesheet(
  preset: CompilePreset,
  blackAndWhite = false,
): string {
  const t = typographyForExport(preset, blackAndWhite);
  const justify = preset === "reading" ? "justify" : "left";

  return `/* Folio — novel stylesheet for EPUB */
@namespace epub "http://www.idpf.org/2007/ops";

html {
  font-size: 100%;
}

body {
  font-family: ${t.bodyFontFamily};
  line-height: ${t.lineHeight};
  margin: 0;
  padding: 0;
  color: ${t.ink};
  widows: 2;
  orphans: 2;
}

h1, h2, h3 {
  font-family: ${t.headingFontFamily};
  font-weight: normal;
  text-align: center;
  line-height: 1.25;
  page-break-after: avoid;
  margin: 2.5em 0 1.5em;
}

h1 {
  font-size: 1.65em;
  letter-spacing: 0.04em;
  font-variant: small-caps;
  margin-top: 3em;
}

h2 { font-size: 1.3em; }
h3 { font-size: 1.15em; }

p {
  margin: 0;
  text-align: ${justify};
  text-indent: ${t.paragraphIndentEm}em;
  hyphens: auto;
  -webkit-hyphens: auto;
}

h1 + p, h2 + p, h3 + p, .scene-break + p, blockquote + p, .front-matter + p {
  text-indent: 0;
}

p.chapter-subtitle,
p[data-folio-style="subtitle"] {
  font-family: ${t.headingFontFamily};
  font-size: 0.95em;
  font-style: italic;
  text-align: center !important;
  text-align-last: center !important;
  text-indent: 0 !important;
  color: ${t.muted};
  margin: 0 0 1.6em !important;
}

p.drop-cap,
p[data-folio-style="dropcap"] {
  text-indent: 0 !important;
}

${
  preset === "reading"
    ? `/* Drop cap — manual mark, or first body paragraph after the chapter title */
p.drop-cap::first-letter,
p[data-folio-style="dropcap"]::first-letter,
h1 + p:not([data-text-align="center"]):not([data-text-align="right"]):not(.scene-break):not(.chapter-subtitle):not([data-folio-style="subtitle"])::first-letter,
h1 + p.chapter-subtitle + p:not([data-text-align="center"]):not(.chapter-subtitle)::first-letter,
h1 + p[data-folio-style="subtitle"] + p:not([data-text-align="center"]):not([data-folio-style="subtitle"])::first-letter,
h1 + p[data-text-align="center"] + p:not([data-text-align="center"]):not(.chapter-subtitle)::first-letter {
  font-family: ${t.headingFontFamily};
  float: left;
  /* Tall enough to cover ~2 body lines so the second line stays beside the cap. */
  font-size: 4.6em;
  line-height: 0.72;
  margin: 0 0.12em 0 0;
  padding: 0.02em 0.02em 0 0;
  color: ${t.accent};
  font-weight: normal;
}
`
    : ""
}
strong, b { font-weight: bold; }
em, i { font-style: italic; }

blockquote {
  margin: 1.4em 1.5em;
  font-style: italic;
  color: ${t.muted};
}

blockquote p { text-indent: 0; }

p[data-text-align="center"],
p[style*="text-align: center"] {
  text-align: center !important;
  text-align-last: center !important;
  text-indent: 0 !important;
}

p[data-text-align="right"],
p[style*="text-align: right"] {
  text-align: right !important;
  text-align-last: right !important;
  text-indent: 0 !important;
}

.scene-break {
  display: block;
  text-align: center;
  text-align-last: center;
  text-indent: 0 !important;
  letter-spacing: normal;
  margin: 2em 0 !important;
  color: ${t.muted};
}

.scene-break .scene-break-mark {
  display: inline;
  letter-spacing: normal;
  white-space: pre;
}

.scene-break-blank {
  letter-spacing: normal;
  margin: 1.25em 0 !important;
  color: transparent;
}

.cover-page {
  margin: 0;
  padding: 0;
  text-align: center;
}

.cover-page img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 100vh;
  margin: 0 auto;
  object-fit: contain;
}

.title-page {
  text-align: center;
  margin-top: 35%;
}

.title-page h1 {
  font-size: 2em;
  font-variant: normal;
  letter-spacing: 0.02em;
  margin: 0 0 1em;
}

.title-page .author {
  font-style: italic;
  font-size: 1.1em;
  color: ${t.muted};
}

.title-page .ornament {
  margin: 2em auto;
  letter-spacing: 0.5em;
  color: ${t.accent};
}

.front-matter {
  text-align: center;
  margin: 20% 1.5em 0;
}

.front-matter p {
  text-align: center;
  text-indent: 0;
}

.front-matter .attribution {
  margin-top: 1.5em;
  font-style: italic;
  color: ${t.muted};
}

.front-matter.copyright {
  margin-top: 60%;
  text-align: left;
}

.front-matter.copyright p {
  text-align: left;
  font-size: 0.85em;
}

.back-matter {
  text-align: left;
  margin: 12% 0.5em 0;
}

.back-matter h1 {
  margin-top: 0;
  margin-bottom: 1.75em;
}

.back-matter p {
  text-align: left;
  text-indent: 0;
  margin: 0 0 1em;
}

.nav-toc ol {
  list-style: none;
  padding: 0;
}

.nav-toc a {
  text-decoration: none;
  color: inherit;
}

.part-divider {
  text-align: center;
  margin: 3em 0 2em;
  page-break-before: always;
}

.book-chapter.page-break-before {
  page-break-before: always;
}
`;
}

/** In-app book preview — scopes EPUB rules under discrete page sheets. */
export function previewStylesheet(
  preset: CompilePreset,
  blackAndWhite = false,
  /** KDP interior stock — preview only; print PDFs stay unfilled. */
  paper: "white" | "cream" = "white",
): string {
  const t = typographyForExport(preset, blackAndWhite);
  const pageBg = paper === "cream" ? "#f3ebd9" : "#fffdf8";
  const base = epubStylesheet(preset, blackAndWhite)
    .replace(/\bbody\b/g, ".book-preview-page")
    .replace(/html\s*\{[^}]*\}/g, "");

  return `${base}

.book-preview-root {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1.75rem;
  padding: 2rem 1rem 3.5rem;
}

.book-preview-page {
  width: min(100%, 36rem);
  min-height: 52rem;
  box-sizing: border-box;
  margin: 0;
  padding: 3.25rem 2.25rem 3.5rem;
  background: ${pageBg};
  box-shadow:
    0 0 0 1px rgba(45, 42, 38, 0.06),
    0 18px 40px rgba(45, 42, 38, 0.1);
}

.book-preview-page .title-page {
  margin-top: 0;
  min-height: 42rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.book-preview-page .title-page h1 {
  margin-top: 0;
}

.book-preview-page .front-matter {
  margin-top: 0;
  padding-top: 30%;
}

.book-preview-page .front-matter.copyright {
  margin-top: 0;
  padding-top: 45%;
}

.book-preview-page .back-matter {
  margin-top: 0;
  padding-top: 18%;
}

.book-preview-page .back-matter h1 {
  margin-top: 0;
}

.book-preview-page.preview-blank {
  min-height: 52rem;
}

.book-preview-page .book-chapter > h1:first-child {
  margin-top: 4.5rem;
}

.book-preview-page .part-divider {
  text-align: center;
  margin: 0;
  padding-top: 40%;
}

.book-preview-page .part-divider h1 {
  margin-top: 0;
  font-variant: small-caps;
  letter-spacing: 0.12em;
}

.book-preview-page .preview-toc h1 {
  margin-top: 2rem;
}

.book-preview-page .preview-toc ol {
  margin: 2rem 0 0;
}

.book-preview-page .preview-toc li {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
  margin: 0.65em 0;
  padding-bottom: 0.15em;
  border-bottom: 1px dotted rgba(45, 42, 38, 0.18);
}

.book-preview-page .preview-toc .toc-title {
  flex: 1;
  min-width: 0;
}

.book-preview-page .preview-toc .toc-folio {
  flex-shrink: 0;
  color: ${t.muted};
  font-variant-numeric: tabular-nums;
}

.book-preview-page .preview-toc .toc-note {
  margin-top: 2rem;
  text-indent: 0;
  font-size: 0.8em;
  font-style: italic;
  color: ${t.muted};
}
`;
}
