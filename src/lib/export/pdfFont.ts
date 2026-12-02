import type { jsPDF } from "jspdf";

/** Adobe Garamond Pro — the same face as the manuscript page. */
export const PDF_FONT = "AdobeGaramondPro";

const FACES = [
  ["AGaramondPro-Regular.ttf", "normal"],
  ["AGaramondPro-Italic.ttf", "italic"],
  ["AGaramondPro-Bold.ttf", "bold"],
  ["AGaramondPro-BoldItalic.ttf", "bolditalic"],
] as const;

function fontUrl(file: string): string {
  if (typeof window === "undefined") return `/fonts/${file}`;
  return new URL(`/fonts/${file}`, window.location.origin).href;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Embed Folio's Garamond into this PDF. Call once before any text is drawn. */
export async function registerFolioPdfFont(doc: jsPDF): Promise<void> {
  for (const [file, style] of FACES) {
    const res = await fetch(fontUrl(file));
    if (!res.ok) {
      throw new Error(`Could not load Adobe Garamond (${file}).`);
    }
    const base64 = arrayBufferToBase64(await res.arrayBuffer());
    doc.addFileToVFS(file, base64);
    doc.addFont(file, PDF_FONT, style);
  }
  doc.setFont(PDF_FONT, "normal");
}
