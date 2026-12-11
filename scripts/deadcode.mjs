// Функции без вызовов — кандидаты на удаление (задача №342, слова Тёмы в №269 п.6: «автоматический поиск мертвых функций»).
// Статический поиск по исходникам при сборке (src/pages/admin/deadcode.json.ts → команда usage → «Команда» → «Табель» → «Вызовы»):
// экспорт, имя которого не встречается ни в одном другом файле кода и ни разу больше в своём. Имя ищется словом во всём тексте —
// и в строках, и в комментариях, поэтому поиск осторожный: лишнего не найдёт, а пропустить может. Это список кандидатов,
// а не приговор: удалять — только задачей, после проверки руками.
import fs from "node:fs";
import path from "node:path";

/** Где лежит код сайта, функций и воркеров; tests — только чтобы отметить «вызывается лишь в тестах». */
export const CODE_DIRS = [
  "src",
  "functions",
  "shared",
  "scripts",
  "public",
  "workers/go/src",
  "workers/social/src",
  "tests",
];
/** Файлы конфигурации, которые называют экспорты по имени (классы Workflows и Durable Objects в wrangler.toml, конфиг Astro). */
export const CONFIG_FILES = ["astro.config.mjs", "workers/go/wrangler.toml", "workers/social/wrangler.toml"];
const EXT = /\.(?:mjs|js|ts|astro)$/;
/** Имена, которые зовёт не наш код, а Astro, Pages Functions или Workers. */
const FRAMEWORK = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "ALL",
  "OPTIONS",
  "prerender",
  "getStaticPaths",
  "partial",
  "onRequest",
  "onRequestGet",
  "onRequestPost",
  "onRequestPut",
  "onRequestPatch",
  "onRequestDelete",
  "onRequestOptions",
  "onRequestHead",
]);
const EXPORT_RE = /^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
const WORD_RE = /[A-Za-z_$][\w$]*/g;
const isTest = (file) => file.startsWith("tests/");

/** Сколько раз каждое слово встречается в тексте. */
function wordCounts(text) {
  const counts = new Map();
  for (const w of text.match(WORD_RE) || []) counts.set(w, (counts.get(w) || 0) + 1);
  return counts;
}

/**
 * files — [{ file: путь от корня, text }] → кандидаты [{ file, name, line, tests }], по файлам и строкам.
 * Кандидат — экспорт не из тестов, имени нет ни в одном другом файле, кроме тестов, и в своём файле оно ровно одно (объявление).
 * tests — в скольких файлах тестов имя есть: «живёт только ради теста».
 */
export function deadExports(files) {
  const words = files.map((f) => ({ file: f.file, counts: wordCounts(f.text) }));
  const found = [];
  for (const f of files) {
    if (isTest(f.file) || !EXT.test(f.file)) continue;
    const own = words.find((w) => w.file === f.file).counts;
    for (const m of f.text.matchAll(EXPORT_RE)) {
      const name = m[1];
      if (FRAMEWORK.has(name) || own.get(name) > 1) continue;
      const elsewhere = words.filter((w) => w.file !== f.file && w.counts.has(name));
      if (elsewhere.some((w) => !isTest(w.file))) continue;
      found.push({ file: f.file, name, line: f.text.slice(0, m.index).split("\n").length, tests: elsewhere.length });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** Файлы кода из CODE_DIRS и CONFIG_FILES от корня root (без node_modules, сборки и данных). */
export function codeFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(path.join(root, dir))) return;
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(rel);
      } else if (EXT.test(e.name)) out.push(rel);
    }
  };
  CODE_DIRS.forEach(walk);
  const files = [...out, ...CONFIG_FILES.filter((f) => fs.existsSync(path.join(root, f)))];
  return files.map((file) => ({ file, text: fs.readFileSync(path.join(root, file), "utf8") }));
}

/** Итог для сборки: сколько файлов и экспортов просмотрено и кандидаты. */
export function deadcodeReport(root) {
  const files = codeFiles(root);
  const exports = files
    .filter((f) => !isTest(f.file) && EXT.test(f.file))
    .reduce((n, f) => n + [...f.text.matchAll(EXPORT_RE)].length, 0);
  return { files: files.length, exports, candidates: deadExports(files) };
}

// node scripts/deadcode.mjs — тот же список в терминал
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = deadcodeReport(process.cwd());
  for (const c of r.candidates)
    console.log(`${c.file}:${c.line}\t${c.name}${c.tests ? `\t(только в тестах: ${c.tests})` : ""}`);
  console.log(`файлов ${r.files}, экспортов ${r.exports}, кандидатов ${r.candidates.length}`);
}
