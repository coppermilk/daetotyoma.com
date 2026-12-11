// Ключи верхнего уровня wrangler.toml воркера go (workers/go/wrangler.toml) стоят ДО первой таблицы.
// В TOML всё после заголовка [таблицы] принадлежит ей: пока workers_dev, keep_vars и routes стояли под [version_metadata], wrangler их
// не видел — деплой 25.11.2026 оставил включённым адрес *.workers.dev и не опубликовал домены (лог сборки: «Deployed … triggers»
// с адресом workers.dev и без доменов). Запуск: npm test.
// У воркера social раскладка исправлена 11.12.2026 (workers/social/wrangler.toml); оба файла сверяет и tests/trust.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const toml = readFileSync(new URL("../workers/go/wrangler.toml", import.meta.url), "utf8");
const firstTable = toml.search(/^\[/m); // начало первой таблицы: «[build]», «[[d1_databases]]» и т. п.
const top = toml.slice(0, firstTable);
const section = (name) => {
  const m = new RegExp(`^\\[${name}\\]\\s*\\n([^\\[]*)`, "m").exec(toml);
  return m ? m[1] : null;
};

test("workers_dev, keep_vars и routes — верхнего уровня, до первой таблицы", () => {
  assert.ok(firstTable > 0, "в файле нет таблиц?");
  assert.match(top, /^workers_dev\s*=\s*false\b/m);
  assert.match(top, /^keep_vars\s*=\s*true\b/m);
  assert.match(top, /^routes\s*=\s*\[/m);
});

test("под [version_metadata] — только binding: ни workers_dev, ни keep_vars, ни routes", () => {
  const vm = section("version_metadata");
  assert.ok(vm !== null, "нет [version_metadata]");
  assert.match(vm, /^binding\s*=\s*"CF_VERSION_METADATA"/m);
  assert.doesNotMatch(vm, /^\s*(workers_dev|keep_vars|routes)\s*=/m);
});

test("домены воркера: те же восемь записей, что стоят в панели Cloudflare (7 custom domains и wildcard-маршрут)", () => {
  const custom = [...top.matchAll(/\{\s*pattern\s*=\s*"([^"]+)",\s*custom_domain\s*=\s*true\s*\}/g)]
    .map((m) => m[1])
    .sort();
  assert.deepEqual(
    custom,
    ["go", "instagram", "letterboxd", "pinterest", "telegram", "tiktok", "youtube"].map((w) => `${w}.daetotyoma.com`),
  );
  assert.match(top, /\{\s*pattern\s*=\s*"\*\.daetotyoma\.com\/\*",\s*zone_name\s*=\s*"daetotyoma\.com"\s*\}/);
});
