/**
 * Compress an image for card covers / small bible art (localStorage-friendly).
 */

export type CoverImagePrepareResult = {
  dataUrl: string;
  width: number;
  height: number;
  name: string;
};

const COVER_MAX_EDGE = 900;
const COVER_MAX_CHARS = 1_200_000;
/** Storefront / EPUB covers — taller edge for KDP-friendly uploads. */
const PUBLISH_COVER_MAX_EDGE = 1600;
const PUBLISH_COVER_MAX_CHARS = 2_400_000;

export async function prepareCoverImage(
  file: File,
): Promise<CoverImagePrepareResult> {
  return prepareImageFile(file, COVER_MAX_EDGE, COVER_MAX_CHARS);
}

/** Full-bleed ebook cover — larger than wiki card art. */
export async function preparePublishCover(
  file: File,
): Promise<CoverImagePrepareResult> {
  return prepareImageFile(file, PUBLISH_COVER_MAX_EDGE, PUBLISH_COVER_MAX_CHARS);
}

async function prepareImageFile(
  file: File,
  maxEdge: number,
  maxChars: number,
): Promise<CoverImagePrepareResult> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Choose an image file (PNG, JPEG, or WebP).");
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error("That image is too large — try one under 12 MB.");
  }

  const bitmap = await loadImageElement(file);
  const scale = Math.min(
    1,
    maxEdge / Math.max(bitmap.width, bitmap.height),
  );
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmapClose(bitmap);
    throw new Error("Could not prepare the image.");
  }
  ctx.fillStyle = "#F3EEE4";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmapClose(bitmap);

  let dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  if (dataUrl.length > maxChars * 0.7) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.68);
  }
  if (dataUrl.length > maxChars) {
    throw new Error(
      "That image is still too large after compressing. Try a smaller file.",
    );
  }

  const name = (file.name || "Cover").replace(/\.[^.]+$/, "") || "Cover";
  return { dataUrl, width, height, name };
}

/** Split a data-URL cover into bytes + EPUB media type. */
export function coverDataUrlParts(dataUrl: string): {
  bytes: Uint8Array;
  mediaType: string;
  extension: string;
} | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i.exec(
    dataUrl.trim(),
  );
  if (!match) return null;
  let mediaType = match[1].toLowerCase();
  if (mediaType === "image/jpg") mediaType = "image/jpeg";
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const extension =
    mediaType === "image/png" ? "png" : mediaType === "image/webp" ? "webp" : "jpg";
  return { bytes, mediaType, extension };
}

function loadImageElement(
  file: File,
): Promise<HTMLImageElement | ImageBitmap> {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(file);
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that image."));
    };
    img.src = url;
  });
}

function bitmapClose(bitmap: HTMLImageElement | ImageBitmap) {
  if ("close" in bitmap && typeof bitmap.close === "function") {
    bitmap.close();
  }
}
