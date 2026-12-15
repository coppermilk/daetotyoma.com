// Общие файлы оболочки админки (public/admin/assets/): версия по содержимому не разошлась с файлами, токены проходят контраст
// WCAG 2.2 AA, встроенного CSS в страницах функций нет (этап 1 плана рефакторинга). Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { render, TARGET, contrastFailures, tokens, contrast, pairs } from "../scripts/admin-assets.mjs";
import { ADMIN_CSS_RAW } from "./setup/admin-css.mjs";

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("functions/_lib/assets.gen.mjs не разошёлся с public/admin/assets/ (лечится: npm run admin:assets)", () => {
  assert.equal(
    fs.readFileSync(TARGET, "utf8"),
    render(),
    "версия общих файлов устарела: выполните npm run admin:assets и закоммитьте файл",
  );
});

test("контраст токенов: текст на каждом фоне не ниже 4,5:1, рамки управления — 3:1; провал называет пару", () => {
  assert.deepEqual(contrastFailures(ADMIN_CSS_RAW), []);
  const t = tokens(ADMIN_CSS_RAW);
  assert.ok(pairs().length >= 40 && contrast(t.ctl, t.panel2) >= 3 && contrast(t.mute, t.panel2) >= 4.5);
  const broken = ADMIN_CSS_RAW.replace("--mute:#9096c4", "--mute:#4a505a");
  assert.ok(
    contrastFailures(broken).some((x) => x.fg === "mute" && x.bg === "bg" && x.need === 4.5),
    "тусклый текст не проходит",
  );
});

test("стили — один файл: в отрисовщиках функций нет встроенного CSS, токены типографики и отступов заданы", () => {
  const dir = new URL("../functions/_lib/", import.meta.url);
  const inline = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) => /<style[\s>]|_CSS = `/.test(fs.readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(inline, [], "стили страниц — в public/admin/assets/admin.css, не строкой в модуле");
  const t = tokens(ADMIN_CSS_RAW);
  for (const k of ["s1", "s2", "s3", "s4", "r-s", "r-m", "r-l", "fs", "fs-s", "fs-xs", "tap", "sans", "mono"])
    assert.ok(t[k], `токен --${k}`);
  assert.deepEqual([t.s1, t.s2, t.s3, t.s4], ["4px", "8px", "16px", "24px"], "шаг отступов 4/8/16/24");
  assert.equal(t.tap, "44px", "цель нажатия на телефоне");
  assert.ok(
    !/font-size:(9|10|11)px/.test(ADMIN_CSS_RAW.replace(/\.av\.xs\{[^}]*\}|\.ts-n\{[^}]*\}/g, "")),
    "текст не мельче 12 px (исключения — буква в плитке 16 px и число в клетке часа)",
  );
  assert.ok(/body\{[^}]*font:var\(--fs\)\/1\.5 var\(--sans\)/.test(ADMIN_CSS_RAW), "основной текст — обычным шрифтом");
  assert.ok(/prefers-reduced-motion:reduce/.test(ADMIN_CSS_RAW), "анимации отключаются системной настройкой");
});

test("статические страницы админки и вход MCP подключают тот же файл, а не вшивают стили", () => {
  for (const f of [
    "src/pages/admin/team/docs/start.astro",
    "src/pages/admin/team/docs/index.astro",
    "src/pages/admin/team/docs/[doc].astro",
    "src/pages/admin/content/video/posts.astro",
    "src/pages/admin/content/video/index.astro",
  ]) {
    const src = read(f);
    assert.ok(src.includes("headAssets()") && src.includes("bottomNav(") && !/\$\{CSS\}/.test(src), f);
  }
  assert.ok(
    read("src/pages/developers.astro").includes("STYLE_LINK") &&
      !read("src/pages/developers.astro").includes("header('"),
    "/developers/ — публичная: стили общие, меню админки нет",
  );
  assert.ok(read("functions/_lib/oauth.mjs").includes("${STYLE_LINK}"));
});

test("шрифты оболочки предзагружаются: те же файлы и та же версия, что в @font-face (иначе файл скачается дважды или вторым заходом)", async () => {
  const { HEAD_ASSETS, FONT_FILES, FONT_V } = await import("../functions/_lib/html.mjs");
  const faces = [...ADMIN_CSS_RAW.matchAll(/@font-face\{[^}]*src:url\(([a-z0-9-]+)\.woff2\?v=(\d+)\)/g)].map((m) => [
    m[1],
    m[2],
  ]);
  assert.deepEqual(
    faces.map((f) => f[0]).sort(),
    [...FONT_FILES].sort(),
    "каждый файл из @font-face — в списке предзагрузки",
  );
  assert.ok(
    faces.every((f) => f[1] === FONT_V),
    "версия в адресе шрифта одна и та же в стилях и в предзагрузке",
  );
  for (const f of FONT_FILES) {
    assert.ok(
      HEAD_ASSETS.includes(
        `<link rel="preload" as="font" type="font/woff2" href="/admin/assets/${f}.woff2?v=${FONT_V}" crossorigin>`,
      ),
      `предзагрузка ${f}`,
    );
    assert.ok(fs.existsSync(new URL(`../public/admin/assets/${f}.woff2`, import.meta.url)), `файл ${f}.woff2 на месте`);
  }
  assert.ok(HEAD_ASSETS.indexOf('rel="preload"') < HEAD_ASSETS.indexOf('rel="stylesheet"'), "предзагрузка — до стилей");
  assert.ok(
    !/^html\{--i-/m.test(ADMIN_CSS_RAW) &&
      !/^td\{transition/m.test(ADMIN_CSS_RAW) &&
      !/^body::before/m.test(ADMIN_CSS_RAW),
    "цена отрисовки: значки не в общих переменных, у ячеек нет transition, фон без закреплённого слоя",
  );
  assert.ok(
    !/^\.bar[{:.]/m.test(ADMIN_CSS_RAW) && /^\.chart \.bar:hover\{/m.test(ADMIN_CSS_RAW),
    "правила столбиков графика привязаны к .chart: голое .bar совпадало с нижней панелью телефона nav.bar и делало её прозрачной",
  );
});
