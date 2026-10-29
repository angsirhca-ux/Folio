import { jsPDF } from "jspdf";
import type { Book } from "@/lib/types";
import {
  compileOptionsForBook,
  compileWordCount,
  type CompileOptions,
  type PrintTrimSize,
} from "./compile";
import { bookFilename, downloadBlob } from "./manuscript";
import {
  coverWrapGeometry,
  drawCropMarks,
  estimatePrintPageCount,
  type PrintPaper,
} from "./printSpec";

const PAPER = { r: 247, g: 243, b: 234 };
const INK = { r: 45, g: 42, b: 38 };
const MUTED = { r: 107, g: 100, b: 92 };

export type CoverWrapOptions = {
  trimSize: PrintTrimSize;
  pageCount?: number;
  paper?: PrintPaper;
  bleed?: boolean;
  cropMarks?: boolean;
};

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read cover image."));
    img.src = dataUrl;
  });
}

function wrapText(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  fontSize: number,
): string[] {
  doc.setFontSize(fontSize);
  return doc.splitTextToSize(text, maxWidth) as string[];
}

/**
 * Paperback cover wrap PDF — outside view: back | spine | front.
 * Uses front cover art + blurb, or a full-wrap image when provided.
 */
export async function buildCoverWrapPdf(
  book: Book,
  compile: CompileOptions = compileOptionsForBook(book),
  wrap: CoverWrapOptions = {
    trimSize: compile.trimSize,
    bleed: true,
    cropMarks: true,
  },
): Promise<Blob> {
  const title = book.title.trim() || "Untitled Manuscript";
  const author = book.author.trim() || "";
  const publish = book.publish ?? {};
  const paper: PrintPaper = wrap.paper ?? publish.paper ?? "white";
  const words = compileWordCount(book, compile);
  const pageCount =
    wrap.pageCount ??
    publish.pageCount ??
    estimatePrintPageCount(words, wrap.trimSize);
  const withBleed = wrap.bleed !== false;
  const withCrop = wrap.cropMarks !== false;

  const geo = coverWrapGeometry(
    wrap.trimSize,
    pageCount,
    paper,
    withBleed,
    withCrop,
  );

  const doc = new jsPDF({
    unit: "pt",
    format: [geo.mediaW, geo.mediaH],
    compress: true,
    orientation: geo.mediaW >= geo.mediaH ? "landscape" : "portrait",
  });

  const ox = geo.originX;
  const oy = geo.originY;

  // Full sheet fill (bleed box)
  doc.setFillColor(PAPER.r, PAPER.g, PAPER.b);
  doc.rect(ox, oy, geo.sheetW, geo.sheetH, "F");

  const fullWrap = publish.coverWrapImage;
  const frontArt = publish.coverImage;

  if (fullWrap) {
    try {
      const img = await loadImage(fullWrap);
      // Cover the live area (trim+spine+bleed) — image should already be a wrap.
      doc.addImage(
        img,
        "JPEG",
        ox,
        oy,
        geo.sheetW,
        geo.sheetH,
        undefined,
        "FAST",
      );
    } catch {
      /* fall through to composite */
    }
  } else {
    // —— Back panel ——
    const backPad = 28;
    const backInnerX = ox + geo.backX + backPad;
    const backInnerY = oy + geo.backY + backPad;
    const backInnerW = geo.trimPanelW - backPad * 2;

    doc.setTextColor(INK.r, INK.g, INK.b);
    doc.setFont("times", "bold");
    doc.setFontSize(14);
    doc.text(title, backInnerX, backInnerY + 14);

    if (author) {
      doc.setFont("times", "italic");
      doc.setFontSize(11);
      doc.setTextColor(MUTED.r, MUTED.g, MUTED.b);
      doc.text(author, backInnerX, backInnerY + 32);
    }

    const blurb = (publish.description || "").trim();
    if (blurb) {
      doc.setFont("times", "normal");
      doc.setFontSize(10);
      doc.setTextColor(INK.r, INK.g, INK.b);
      const lines = wrapText(doc, blurb, backInnerW, 10);
      let ty = backInnerY + 56;
      const lineH = 14;
      const maxY = oy + geo.backY + geo.trimPanelH - 70;
      for (const line of lines) {
        if (ty + lineH > maxY) break;
        doc.text(line, backInnerX, ty);
        ty += lineH;
      }
    }

    const isbn = (publish.isbn || "").trim();
    if (isbn) {
      doc.setFont("times", "normal");
      doc.setFontSize(9);
      doc.setTextColor(MUTED.r, MUTED.g, MUTED.b);
      doc.text(
        `ISBN ${isbn}`,
        backInnerX,
        oy + geo.backY + geo.trimPanelH - 28,
      );
    }

    // —— Spine ——
    if (geo.spine >= 12) {
      const spineCx = ox + geo.spineX + geo.spine / 2;
      const spineMidY = oy + geo.frontY + geo.trimPanelH / 2;
      doc.setTextColor(INK.r, INK.g, INK.b);
      doc.setFont("times", "bold");
      const spineSize = Math.min(11, Math.max(7, geo.spine * 0.55));
      doc.setFontSize(spineSize);
      doc.text(title, spineCx, spineMidY - 8, {
        align: "center",
        angle: 90,
      });
      if (author) {
        doc.setFont("times", "normal");
        doc.setFontSize(Math.max(6, spineSize - 1));
        doc.setTextColor(MUTED.r, MUTED.g, MUTED.b);
        doc.text(author, spineCx, spineMidY + 10, {
          align: "center",
          angle: 90,
        });
      }
    }

    // —— Front panel ——
    const frontX = ox + geo.frontX;
    const frontY = oy + geo.frontY;
    // Extend front art into outer/top/bottom bleed
    const artX = frontX - (withBleed ? geo.bleed : 0);
    const artY = frontY - (withBleed ? geo.bleed : 0);
    const artW = geo.trimPanelW + (withBleed ? geo.bleed * 2 : 0);
    const artH = geo.trimPanelH + (withBleed ? geo.bleed * 2 : 0);

    if (frontArt) {
      try {
        const img = await loadImage(frontArt);
        doc.addImage(img, "JPEG", artX, artY, artW, artH, undefined, "FAST");
      } catch {
        drawFrontFallback(doc, frontX, frontY, geo.trimPanelW, geo.trimPanelH, title, author);
      }
    } else {
      drawFrontFallback(doc, frontX, frontY, geo.trimPanelW, geo.trimPanelH, title, author);
    }
  }

  // Fold guides (safe — light, inside live area)
  doc.setDrawColor(200, 190, 175);
  doc.setLineWidth(0.3);
  const g = doc as jsPDF & {
    setLineDashPattern?: (pattern: number[], phase: number) => void;
  };
  g.setLineDashPattern?.([2, 2], 0);
  doc.line(
    ox + geo.spineX,
    oy + geo.bleed,
    ox + geo.spineX,
    oy + geo.sheetH - geo.bleed,
  );
  doc.line(
    ox + geo.frontX,
    oy + geo.bleed,
    ox + geo.frontX,
    oy + geo.sheetH - geo.bleed,
  );
  g.setLineDashPattern?.([], 0);

  if (withCrop) {
    // Crop marks at overall trim box (full wrap trim, not including bleed)
    drawCropMarks(
      doc,
      ox + geo.bleed,
      oy + geo.bleed,
      geo.trimPanelW * 2 + geo.spine,
      geo.trimPanelH,
      geo.bleed,
    );
  }

  // Tiny production note in slug
  if (withCrop) {
    doc.setFont("times", "normal");
    doc.setFontSize(6);
    doc.setTextColor(150, 145, 138);
    doc.text(
      `${wrap.trimSize} · ${pageCount} pp · ${paper} · spine ${geo.spine.toFixed(1)}pt`,
      ox,
      geo.mediaH - 6,
    );
  }

  return doc.output("blob");
}

function drawFrontFallback(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  title: string,
  author: string,
) {
  doc.setFillColor(45, 42, 38);
  doc.rect(x, y, w, h, "F");
  doc.setTextColor(247, 243, 234);
  doc.setFont("times", "bold");
  doc.setFontSize(22);
  const lines = wrapText(doc, title, w * 0.75, 22);
  let ty = y + h * 0.4;
  for (const line of lines) {
    const tw = doc.getTextWidth(line);
    doc.text(line, x + (w - tw) / 2, ty);
    ty += 28;
  }
  if (author) {
    doc.setFont("times", "italic");
    doc.setFontSize(12);
    const aw = doc.getTextWidth(author);
    doc.text(author, x + (w - aw) / 2, ty + 24);
  }
}

export async function exportCoverWrap(
  book: Book,
  compile?: CompileOptions,
  wrap?: CoverWrapOptions,
): Promise<void> {
  const opts = compile ?? compileOptionsForBook(book);
  const blob = await buildCoverWrapPdf(book, opts, {
    trimSize: wrap?.trimSize ?? opts.trimSize,
    pageCount: wrap?.pageCount,
    paper: wrap?.paper,
    bleed: wrap?.bleed ?? opts.bleed,
    cropMarks: wrap?.cropMarks ?? opts.cropMarks,
  });
  const base = bookFilename(book, "pdf").replace(/\.pdf$/i, "");
  downloadBlob(blob, `${base}-cover-wrap.pdf`);
}
