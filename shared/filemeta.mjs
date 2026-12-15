// Файлы переписки (задача №647): какие бывают, сколько весят и как картинка очищается от метаданных (правило 5: без GPS и данных
// камеры). Без Buffer и Node: код идёт и в воркере go, и в тестах. Очистка — без перекодирования: сжатые данные не трогаются.
// JPEG: убираются сегменты APP1 (Exif, XMP), APP13 (IPTC) и COM. PNG: чанки eXIf, tEXt, zTXt, iTXt. WebP: чанки EXIF и XMP
// переписать без пересчёта флагов VP8X нельзя — такой файл отклоняется, а не правится вслепую (hasWebpMeta).

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Размер текста файла, который отдаётся в ответе file_get целиком; больше — только короткая ссылка. */
export const INLINE_TEXT_BYTES = 200 * 1024;
export const FILE_NAME_MAX = 120;

/** Разрешённые типы: mime → расширение имени. */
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

/** Какой тип у содержимого по первым байтам: mime из FILE_MIMES или null. Текстовые типы по байтам не различаются — их задаёт вызывающий. */
export function sniffMime(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.length > 8 && u32(b, 0) === 0x89504e47) return "image/png";
  if (b.length > 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  if (b.length > 4 && ascii(b, 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]); // APP1, APP13, COM

/** JPEG без сегментов с метаданными; всё с началом скана (SOS) и дальше — как есть. */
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
    if (marker === 0xda || marker === 0xd9) break; // начало скана или конец: дальше сжатые данные
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (end > b.length) throw new Error("JPEG: сегмент выходит за файл");
    if (!JPEG_DROP.has(marker)) kept.push(b.subarray(i, end));
    i = end;
  }
  kept.push(b.subarray(i));
  return concat(kept);
}

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);

/** PNG без текстовых чанков и eXIf. */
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

/** Есть ли в WebP чанки EXIF или XMP (порядок байт в имени чанка RIFF — как записан, регистр важен). */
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
 * Картинка для хранения: { bytes } — очищенная (не картинка — без правок) или { reason: "webp_has_meta" } — отказ. Бросает на битом файле: вызывающий превращает это в отказ «файл повреждён».
 */
export function cleanForStorage(b, mime) {
  if (mime === "image/jpeg") return { bytes: stripJpeg(b) };
  if (mime === "image/png") return { bytes: stripPng(b) };
  if (mime === "image/webp") return hasWebpMeta(b) ? { reason: "webp_has_meta" } : { bytes: b };
  return { bytes: b };
}
