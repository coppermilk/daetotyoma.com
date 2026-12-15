// Conversation files: which types exist, how large they may be and how an image is stripped of metadata (rule 5: no GPS and no
// camera data). No Buffer or Node: the code runs both in the go worker and in tests. Stripping does not re-encode: compressed
// data is left alone. JPEG: APP1 (Exif, XMP), APP13 (IPTC) and COM segments are removed. PNG: eXIf, tEXt, zTXt, iTXt chunks.
// WebP: EXIF and XMP chunks cannot be rewritten without recomputing the VP8X flags — such a file is rejected rather than
// edited blindly (hasWebpMeta).

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Text file size that file_get returns in full; anything larger gets only a short link. */
export const INLINE_TEXT_BYTES = 200 * 1024;
export const FILE_NAME_MAX = 120;

/** Allowed types: mime → file name extension. */
export const FILE_MIMES = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "application/json": "json",
  "text/markdown": "md",
});
export const isTextMime = (mime) => mime === "text/plain" || mime === "application/json" || mime === "text/markdown";
export const isImageMime = (mime) => mime.startsWith("image/");

const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const ascii = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Content type by its first bytes: a mime from FILE_MIMES or null. Text types cannot be told apart by bytes — the caller sets them. */
export function sniffMime(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.length > 8 && u32(b, 0) === 0x89504e47) return "image/png";
  if (b.length > 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  if (b.length > 4 && ascii(b, 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]); // APP1, APP13, COM

/** JPEG without metadata segments; everything from the start of scan (SOS) on stays as is. */
export function stripJpeg(b) {
  const kept = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) throw new Error(`JPEG: нет маркера на смещении ${i}`);
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break; // start of scan or end: compressed data follows
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (end > b.length) throw new Error("JPEG: сегмент выходит за файл");
    if (!JPEG_DROP.has(marker)) kept.push(b.subarray(i, end));
    i = end;
  }
  kept.push(b.subarray(i));
  return concat(kept);
}

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);

/** PNG without text chunks and eXIf. */
export function stripPng(b) {
  const kept = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const end = i + 12 + u32(b, i);
    if (end > b.length) throw new Error("PNG: чанк выходит за файл");
    if (!PNG_DROP.has(ascii(b, i + 4, i + 8))) kept.push(b.subarray(i, end));
    i = end;
  }
  return concat(kept);
}

/** Whether a WebP has EXIF or XMP chunks (RIFF chunk name bytes as written; case matters). */
export function hasWebpMeta(b) {
  let i = 12;
  while (i + 8 <= b.length) {
    const name = ascii(b, i, i + 4);
    if (name === "EXIF" || name === "XMP ") return true;
    const size = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24);
    i += 8 + size + (size & 1);
  }
  return false;
}

/**
 * An image for storage: { bytes } — stripped (a non-image is left unchanged) or { reason: "webp_has_meta" } — a refusal.
 * Throws on a broken file: the caller turns that into a "file is damaged" refusal.
 */
export function cleanForStorage(b, mime) {
  if (mime === "image/jpeg") return { bytes: stripJpeg(b) };
  if (mime === "image/png") return { bytes: stripPng(b) };
  if (mime === "image/webp") return hasWebpMeta(b) ? { reason: "webp_has_meta" } : { bytes: b };
  return { bytes: b };
}
