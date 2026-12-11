// Проверка кодировки сборки (postbuild — значит и на Cloudflare Pages: без правила сайт не деплоится; отдельно — npm run charset).
// Каждый файл dist: текстовый получает ровно одно «Content-Type: …; charset=utf-8» из dist/_headers и читается как UTF-8 без
// кракозябр; новое расширение без класса в scripts/lib/charset.mjs — ошибка. Правило и почему — docs/DEPLOY.md, «Кодировка ответов».
import fs from "node:fs";
import path from "node:path";
import {
  BINARY,
  PAGES_CONFIG,
  TEXT_TYPES,
  contentTypeOf,
  decodeUtf8,
  extOf,
  headerValues,
  parseHeaders,
} from "./lib/charset.mjs";

const walk = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** Проблемы кодировки сборки в папке dist: [строка], пусто — всё в порядке. */
export function checkDist(dist) {
  const headersFile = path.join(dist, "_headers");
  if (!fs.existsSync(headersFile)) return ["_headers: файла в сборке нет — правила кодировки не дойдут до Pages"];
  const rules = parseHeaders(fs.readFileSync(headersFile, "utf8"));
  const problems = [];
  for (const ext of Object.keys(TEXT_TYPES)) {
    const own = headerValues(rules, `/x.${ext}`, "content-type");
    if (own.length !== 1 || own[0] !== contentTypeOf(ext))
      problems.push(
        `_headers: для /*.${ext} нужно ровно одно «Content-Type: ${contentTypeOf(ext)}», сейчас ${JSON.stringify(own)}`,
      );
  }
  for (const file of walk(dist)) {
    const rel = path.relative(dist, file).split(path.sep).join("/");
    if (PAGES_CONFIG.has(rel)) continue;
    const ext = extOf(rel);
    if (BINARY.has(ext)) continue;
    if (ext !== "html" && !TEXT_TYPES[ext]) {
      problems.push(
        `/${rel}: расширение «${ext}» не описано — впишите его в TEXT_TYPES (и блок в public/_headers) или BINARY в scripts/lib/charset.mjs`,
      );
      continue;
    }
    if (ext !== "html") {
      const got = headerValues(rules, `/${rel}`, "content-type");
      if (got.length !== 1 || got[0] !== contentTypeOf(ext))
        problems.push(`/${rel}: Content-Type из _headers ${JSON.stringify(got)}, нужно «${contentTypeOf(ext)}»`);
    }
    const body = decodeUtf8(fs.readFileSync(file));
    if (body.error) problems.push(`/${rel}: ${body.error}`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const problems = checkDist(path.resolve("dist"));
  if (problems.length) {
    console.error(
      `[charset-check] ${problems.length} проблем(ы) кодировки — сборка остановлена:\n${problems.join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    "[charset-check] ок: у каждого текстового файла dist один Content-Type с charset=utf-8, тела читаются как UTF-8 без кракозябр",
  );
}
