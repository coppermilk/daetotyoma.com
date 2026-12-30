// Charset of the site's responses (docs/DEPLOY.md, «Response charset»). Pages serves a file from dist with its own type:
// text/* with charset=utf-8, but application/json, application/xml, manifest+json, image/svg+xml and JS without it, and a
// phone reads Cyrillic as latin-1 ("Ð¡Ð°Ð¹Ñ‚"). A header from an Astro endpoint's Response does not reach the static
// build, so there is one rule — "/*.<extension>" blocks in public/_headers for each text type below. This module is its
// only description: the build check (scripts/charset-check.mjs), the live check (scripts/charset-live.mjs) and the local
// server (scripts/lib/server.mjs).

/**
 * Text extensions → type without parameters. Each has a "/*.<ext>" block in public/_headers with
 * "Content-Type: <type>; charset=utf-8".
 */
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
/** HTML cannot be covered by an extension rule (pages live at "/folder/" addresses); Pages serves it as text/html; charset=utf-8 itself. */
export const HTML_TYPE = "text/html; charset=utf-8";
/** Binary files: they have no charset. An extension in neither this list nor TEXT_TYPES fails the build until it is added. */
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
/**
 * Files served under a fixed name without an extension, so no "/*.<ext>" rule can reach them: each has its own block in
 * public/_headers with "Content-Type: text/plain; charset=utf-8". Today — the key the MCP Registry reads (docs/MCP.md).
 */
export const NAMED_TEXT = new Set([".well-known/mcp-registry-auth"]);
/** Pages service files in the dist root: they are not served, Pages reads them itself. */
export const PAGES_CONFIG = new Set(["_headers", "_redirects", "_routes.json", "_worker.js"]);

export const UTF8 = "; charset=utf-8";
export const contentTypeOf = (ext) => (ext === "html" ? HTML_TYPE : TEXT_TYPES[ext] ? TEXT_TYPES[ext] + UTF8 : null);
/** The type of a file by its path: a named text file is plain text, the rest go by extension. */
export const contentTypeOfPath = (rel) => (NAMED_TEXT.has(rel) ? TEXT_TYPES.txt + UTF8 : contentTypeOf(extOf(rel)));
export const extOf = (p) => (p.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();

/**
 * public/_headers → [{ pattern, headers: [[lowercase name, value]] }] in the Cloudflare Pages format: the path from the
 * start of the line, headers indented.
 */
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

/** Path pattern as in Pages: "*" is any tail (in the middle or at the end), ":name" is one path segment; the rest is literal. */
export function patternRe(pattern) {
  const src = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/:[A-Za-z]\w*/g, "[^/]+");
  return new RegExp(`^${src}$`);
}

/** Values of header name for a path: over all matching rules in order (Pages appends a second value after a comma). */
export function headerValues(rules, urlPath, name) {
  return rules
    .filter((r) => patternRe(r.pattern).test(urlPath))
    .flatMap((r) => r.headers.filter(([n]) => n === name).map(([, v]) => v));
}

/** The text looks like UTF-8 read as latin-1: "Ð"/"Ñ"/"Ã" followed by a character U+0080–U+00BF (a second UTF-8 byte). */
export const MOJIBAKE = /[ÃÐÑ][\u0080-¿]/;

/** The body as UTF-8: { text } or { error } (broken bytes or mojibake inside the file). */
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
