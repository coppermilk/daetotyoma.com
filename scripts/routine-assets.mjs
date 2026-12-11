// Выкладывает на сайт самодостаточную сборку scripts/routine-setup.mjs: /routine-setup.mjs (решение Тёмы 07.12.2026: у рутин роли нет
// клона репозитория, строка окружения скачивает скрипт с сайта — что настраивается, меняется здесь, без правки окружений).
// Сборка = исходник + адрес сайта вместо импорта + вшитый хук токенов (usage-hook.mjs вместе с shared/tokens.mjs): сборка сама пишет
// его в ~/.claude/usage-hook.mjs. Файл генерируется (public/routine-setup.mjs в .gitignore), идёт в prebuild; тест строит его же.
// node scripts/routine-assets.mjs [--out <файл>]
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(resolve(root, f), "utf8");
// Убираем только импорты своих файлов (./, ../): их текст вклеивается в сборку. Импорты встроенных модулей Node (node:fs) остаются —
// без них хук падал на readFileSync, ошибку глотал catch, и от рутин не приходило ни одного отчёта о токенах (№476).
const dropImports = (src) => src.replace(/^import .* from ["']\.{1,2}\/[^"']*["'];\n/gm, "");
const must = (src, from, to) => {
  if (!src.includes(from)) throw new Error(`routine-assets: в исходнике нет «${from}»`);
  return src.replace(from, to);
};

/** Хук токенов одним файлом: адрес сайта, shared/tokens.mjs и сам хук без импортов. */
export const hookBundle = () =>
  `#!/usr/bin/env node\nconst SITE_URL = ${JSON.stringify(SITE_URL)};\n${dropImports(read("shared/tokens.mjs"))}\n${dropImports(read("scripts/usage-hook.mjs")).replace(/^#!.*\n/, "")}`;

/** Сборка routine-setup.mjs для сайта. */
export function routineSetupBundle() {
  let s = read("scripts/routine-setup.mjs");
  s = must(s, 'import { SITE_URL } from "../shared/site.mjs";', `const SITE_URL = ${JSON.stringify(SITE_URL)};`);
  s = must(s, "const EMBEDDED_HOOK = null;", `const EMBEDDED_HOOK = ${JSON.stringify(hookBundle())};`);
  return s;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--out");
  const out =
    at >= 0 && process.argv[at + 1] ? resolve(process.argv[at + 1]) : resolve(root, "public/routine-setup.mjs");
  writeFileSync(out, routineSetupBundle());
  console.log(`routine-assets: ${out}`);
}
