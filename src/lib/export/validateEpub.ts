import { EpubCheck } from "@likecoin/epubcheck-ts";
import type {
  EpubValidationIssue,
  EpubValidationResult,
} from "@/lib/export/epubCheckTypes";

export type { EpubValidationIssue, EpubValidationResult };

function severityOf(raw: string): EpubValidationIssue["severity"] {
  const s = raw.toLowerCase();
  if (s.includes("fatal")) return "fatal";
  if (s.includes("error")) return "error";
  if (s.includes("warning")) return "warning";
  if (s.includes("usage")) return "usage";
  return "info";
}

/**
 * Run EPUBCheck (TypeScript port) on an EPUB buffer.
 * Server-only — libxml2-wasm cannot ship in the browser bundle.
 */
export async function validateEpubBytes(
  buffer: Uint8Array,
  filename = "book.epub",
): Promise<EpubValidationResult> {
  const result = await EpubCheck.validate(buffer, undefined, filename);

  const issues: EpubValidationIssue[] = (result.messages ?? []).map((msg) => {
    const severity = severityOf(String(msg.severity ?? "info"));
    const locRaw = msg.location as
      | { path?: string; file?: string; line?: number }
      | string
      | undefined;
    let location: string | undefined;
    if (typeof locRaw === "string") location = locRaw;
    else if (locRaw) {
      location = [
        locRaw.path || locRaw.file,
        locRaw.line != null ? `L${locRaw.line}` : null,
      ]
        .filter(Boolean)
        .join(" ");
    }
    return {
      severity,
      message: String(msg.message ?? msg.id ?? "Issue"),
      location: location || undefined,
    };
  });

  const errorCount =
    result.errorCount ??
    issues.filter((i) => i.severity === "error" || i.severity === "fatal")
      .length;
  const warningCount =
    result.warningCount ??
    issues.filter((i) => i.severity === "warning").length;
  const valid = Boolean(result.valid) && errorCount === 0;

  const summary = valid
    ? warningCount
      ? `EPUBCheck passed with ${warningCount} warning${warningCount === 1 ? "" : "s"}.`
      : "EPUBCheck passed — no errors."
    : `EPUBCheck found ${errorCount} error${errorCount === 1 ? "" : "s"}${
        warningCount
          ? ` and ${warningCount} warning${warningCount === 1 ? "" : "s"}`
          : ""
      }.`;

  return { valid, errorCount, warningCount, issues, summary };
}
