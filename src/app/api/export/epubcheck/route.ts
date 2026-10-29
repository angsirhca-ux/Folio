import { NextResponse } from "next/server";
import { validateEpubBytes } from "@/lib/export/validateEpub";

export const runtime = "nodejs";

/** POST raw EPUB bytes — returns EPUBCheck JSON. */
export async function POST(request: Request) {
  try {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength < 64) {
      return NextResponse.json(
        { error: "Empty or invalid EPUB payload." },
        { status: 400 },
      );
    }
    if (buf.byteLength > 80 * 1024 * 1024) {
      return NextResponse.json(
        { error: "EPUB is too large to validate here." },
        { status: 413 },
      );
    }

    const filename =
      request.headers.get("x-folio-filename")?.trim() || "book.epub";
    const result = await validateEpubBytes(buf, filename);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[epubcheck]", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "EPUBCheck failed unexpectedly.",
      },
      { status: 500 },
    );
  }
}
