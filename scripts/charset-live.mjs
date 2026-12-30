// Charset check of the live site after deploy: npm run charset:live [-- https://address]. The addresses are not a hand
// list but what the site serves: the sitemap (sitemap.xml and every page in it), text files of public/ and the endpoints
// src/pages/*.<ext>.ts (without /admin/ — it is behind the password, the admin function sets the type). Each gets the
// type from scripts/lib/charset.mjs and a UTF-8 body without mojibake.
// Failure — exit 1 and the list; whoever ran it writes version_report (the site project, event=error, message — the
// first line of the list).
import fs from "node:fs";
import path from "node:path";
import { SITE_URL } from "../shared/site.mjs";
import { BINARY, PAGES_CONFIG, contentTypeOf, contentTypeOfPath, decodeUtf8, extOf } from "./lib/charset.mjs";

const base = (process.argv[2] || SITE_URL).replace(/\/$/, "");
const walk = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const rel = (root, f) => path.relative(root, f).split(path.sep).join("/");

const fromPublic = walk("public")
  .map((f) => rel("public", f))
  .filter((p) => !PAGES_CONFIG.has(p) && !p.startsWith("admin/") && !BINARY.has(extOf(p)));
const fromEndpoints = walk("src/pages")
  .map((f) => rel("src/pages", f))
  .filter((p) => /^[^[\]]+\.[a-z]+\.ts$/.test(p) && !p.startsWith("admin/"))
  .map((p) => p.replace(/\.ts$/, ""));

const problems = [];
async function check(urlPath) {
  const url = base + urlPath;
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) }).catch((e) => ({
    error: e.message,
  }));
  if (res.error || res.status !== 200) return (problems.push(`${url}: ${res.error || `ответ ${res.status}`}`), null);
  // a page has no extension and is HTML; a named text file (the registry's key) has none either and is plain text
  const want = contentTypeOfPath(urlPath.replace(/^\//, "")) ?? contentTypeOf("html");
  const type = res.headers.get("content-type") || "";
  if (type.toLowerCase() !== want) problems.push(`${url}: Content-Type «${type}», нужно «${want}»`);
  const body = decodeUtf8(new Uint8Array(await res.arrayBuffer()));
  if (body.error) problems.push(`${url}: ${body.error}`);
  return body.text ?? null;
}
const locs = (xml) => [...(xml || "").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);

const pages = locs(await check("/sitemap.xml"));
const rest = [...new Set([...fromPublic, ...fromEndpoints].map((p) => "/" + p))];
await Promise.all([...pages, ...rest].map(check));

const total = 1 + pages.length + rest.length;
if (problems.length) {
  console.error(
    `[charset-live] ${base}: ${problems.length} из ${total} адресов с проблемой кодировки:\n${problems.join("\n")}`,
  );
  process.exit(1);
}
console.log(
  `[charset-live] ок: ${base} — ${total} адресов (карта сайта, public/, эндпоинты), у всех тип с charset=utf-8 и тело в UTF-8`,
);
