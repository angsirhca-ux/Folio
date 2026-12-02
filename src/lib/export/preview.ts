import type { Book } from "@/lib/types";
import { syncedChapterTitle } from "@/lib/chapterHeading";
import {
  backMatterSections,
  chaptersForCompile,
  frontMatterSections,
  partDividerForChapter,
  type CompileOptions,
} from "./compile";
import {
  chapterToXhtmlBody,
  escapeXml,
  frontMatterSectionToXhtml,
  partDividerXhtml,
} from "./manuscript";

export type BookPreviewSection = {
  id: string;
  title: string;
  html: string;
  kind: "title" | "front" | "toc" | "part" | "chapter" | "back" | "blank";
};

export function buildBookPreviewSections(
  book: Book,
  options: CompileOptions,
): BookPreviewSection[] {
  const sections: BookPreviewSection[] = [];
  const title = book.title.trim() || "Untitled Manuscript";
  const author = book.author.trim();
  const chapters = chaptersForCompile(book, options);

  if (options.includeTitlePage) {
    sections.push({
      id: "title-page",
      title: title,
      kind: "title",
      html: `<section class="title-page" epub:type="titlepage">
  <h1>${escapeXml(title)}</h1>
  <p class="ornament">* * *</p>
  ${author ? `<p class="author">${escapeXml(author)}</p>` : ""}
</section>`,
    });
  }

  for (const fm of frontMatterSections(book, options)) {
    sections.push({
      id: `front-${fm.id}`,
      title: fm.title,
      kind: "front",
      html: frontMatterSectionToXhtml(fm),
    });
  }

  if (options.includeToc && options.preset === "reading" && chapters.length > 0) {
    const items = chapters
      .map((chapter) => {
        const label = escapeXml(syncedChapterTitle(chapter));
        return `    <li><span class="toc-title">${label}</span><span class="toc-folio">—</span></li>`;
      })
      .join("\n");
    sections.push({
      id: "toc",
      title: "Contents",
      kind: "toc",
      html: `<nav class="nav-toc preview-toc" epub:type="toc">
  <h1>Contents</h1>
  <ol>
${items}
  </ol>
  <p class="toc-note">Folio numbers appear in the print PDF export.</p>
</nav>`,
    });
  }

  chapters.forEach((chapter, index) => {
    const part = partDividerForChapter(chapters, index);
    if (part) {
      sections.push({
        id: `part-${chapter.id}`,
        title: part,
        kind: "part",
        html: partDividerXhtml(part),
      });
    }

    const body = chapterToXhtmlBody(chapter, {
      sceneBreak: options.sceneBreak,
      suppressTitle: chapter.compile?.suppressTitle,
    });

    sections.push({
      id: chapter.id,
      title: syncedChapterTitle(chapter),
      kind: "chapter",
      html: `<section class="book-chapter" id="chapter-${escapeXml(chapter.id)}">${body}</section>`,
    });
  });

  for (const bm of backMatterSections(book, options)) {
    sections.push({
      id: `back-${bm.id}`,
      title: bm.title,
      kind: "back",
      html: frontMatterSectionToXhtml(bm),
    });
  }

  if (
    options.preset === "reading" &&
    (sections.some((s) => s.kind === "chapter") ||
      sections.some((s) => s.kind === "back"))
  ) {
    sections.push({
      id: "blank-1",
      title: "Blank",
      kind: "blank",
      html: `<section class="preview-blank-leaf" aria-hidden="true"></section>`,
    });
    sections.push({
      id: "blank-2",
      title: "Blank",
      kind: "blank",
      html: `<section class="preview-blank-leaf" aria-hidden="true"></section>`,
    });
  }

  return sections;
}

export function buildBookPreviewDocument(
  book: Book,
  options: CompileOptions,
): string {
  return buildBookPreviewSections(book, options)
    .map((s) => s.html)
    .join("\n\n");
}
