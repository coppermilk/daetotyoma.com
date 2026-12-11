// Кодировка ответов сайта (docs/DEPLOY.md, «Кодировка ответов»). Pages отдаёт файл из dist со своим типом: text/* — с
// charset=utf-8, а application/json, application/xml, manifest+json, image/svg+xml и JS — без него, и телефон читает кириллицу как
// latin-1 («Ð¡Ð°Ð¹Ñ‚»). Заголовок из Response эндпоинта Astro в статическую сборку не попадает, поэтому правило одно — блоки
// «/*.<расширение>» в public/_headers на каждый текстовый тип ниже. Этот модуль — его единственное описание: проверка сборки
// (scripts/charset-check.mjs), проверка живьём (scripts/charset-live.mjs) и локальный сервер (scripts/lib/server.mjs).

/** Текстовые расширения → тип без параметров. У каждого — блок «/*.<ext>» в public/_headers с «Content-Type: <тип>; charset=utf-8». */
export const TEXT_TYPES = {
  json: "application/json",
  webmanifest: "application/manifest+json",
  xml: "application/xml",
  svg: "image/svg+xml",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  vtt: "text/vtt",
  srt: "text/plain",
};
/** HTML правилом по расширению не накрыть (страницы живут по адресам «/папка/»); Pages отдаёт его как text/html; charset=utf-8 сам. */
export const HTML_TYPE = "text/html; charset=utf-8";
/** Двоичные файлы: кодировки у них нет. Расширения нет ни здесь, ни в TEXT_TYPES — сборка падает, пока его не впишут. */
export const BINARY = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "avif",
  "gif",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "mp4",
  "webm",
  "mp3",
  "m4a",
  "pdf",
]);
/** Служебные файлы Pages в корне dist: их не отдают, их читает сам Pages. */
export const PAGES_CONFIG = new Set(["_headers", "_redirects", "_routes.json", "_worker.js"]);

export const UTF8 = "; charset=utf-8";
export const contentTypeOf = (ext) => (ext === "html" ? HTML_TYPE : TEXT_TYPES[ext] ? TEXT_TYPES[ext] + UTF8 : null);
export const extOf = (p) => (p.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();

/** public/_headers → [{ pattern, headers: [[имя в нижнем регистре, значение]] }] в формате Cloudflare Pages: путь с начала строки, заголовки с отступом. */
export function parseHeaders(text) {
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const m = line.trim().match(/^([^:]+):\s*(.*)$/);
    if (m && rules.length) rules.at(-1).headers.push([m[1].trim().toLowerCase(), m[2]]);
  }
  return rules;
}

/** Шаблон пути как у Pages: «*» — любой хвост (и в середине, и в конце), «:имя» — один сегмент пути; остальное — буквально. */
export function patternRe(pattern) {
  const src = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/:[A-Za-z]\w*/g, "[^/]+");
  return new RegExp(`^${src}$`);
}

/** Значения заголовка name для пути: по всем подошедшим правилам по порядку (Pages второе значение дописывает через запятую). */
export function headerValues(rules, urlPath, name) {
  return rules
    .filter((r) => patternRe(r.pattern).test(urlPath))
    .flatMap((r) => r.headers.filter(([n]) => n === name).map(([, v]) => v));
}

/** Текст похож на UTF-8, прочитанный как latin-1: «Ð»/«Ñ»/«Ã» и следом символ U+0080–U+00BF (второй байт UTF-8). */
export const MOJIBAKE = /[ÃÐÑ][\u0080-¿]/;

/** Тело как UTF-8: { text } или { error } (битые байты или кракозябры внутри файла). */
export function decodeUtf8(bytes) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { error: "не UTF-8" };
  }
  const m = text.match(MOJIBAKE);
  return m ? { error: `кракозябры внутри: «${text.slice(Math.max(0, m.index - 10), m.index + 20)}»` } : { text };
}
