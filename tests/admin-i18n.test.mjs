// The admin speaks from catalogs (docs/ARCHITECTURE.md, phase 3, step M5): the words of its pages, menus and scripts are
// phrases of shared/phrases/<language>/admin/<area>.mjs, read with t("area.name"). This test keeps the catalogs whole (every
// key the code asks for exists, with the placeholders the call fills, and every phrase is asked for), checks the
// pseudo-locale and the language of a request, and holds two counts that may only go down until both are zero: Russian lines
// in the admin's code, and Russian words on the preview's pages rendered in the pseudo-locale (step M5 is done when no page
// shows one).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freezeTime } from "../scripts/lib/frozen-time.mjs";
import { placeholders } from "../shared/i18n.mjs";
import {
  ADMIN,
  t,
  inLocale,
  chooseLocale,
  adminLocaleOf,
  adminLocale,
  adminIntl,
  htmlLang,
  hasPhrase,
} from "../shared/phrases/admin.mjs";
import {
  PSEUDO,
  PSEUDO_TAG,
  pseudo,
  markContent,
  withoutContent,
  CONTENT_START,
  CONTENT_END,
} from "../shared/pseudo.mjs";
import { REFUSALS, refusalPhrase } from "../shared/phrases/refusals.mjs";
import { SECTIONS, PAGES, SUBPAGES, SUBPAGE_NAMES, navName } from "../functions/_lib/nav.mjs";
import {
  COMMANDS,
  COMMAND_WORDS,
  MCP_WORDS,
  RESOURCES,
  LIVE_RESOURCES,
  PROMPTS,
  SIGNS,
  fieldKey,
  fieldHint,
} from "../functions/_lib/commands.mjs";
import { when, fmtN } from "../functions/_lib/html.mjs";
import { keysOfObject } from "./setup/source.mjs";
import { adminFiles, russianLines, codeWords } from "../scripts/lib/admin-i18n.mjs";
import { isClientArea } from "../functions/_lib/client-phrases.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const walk = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

// ---------- the catalogs ----------

/** Every phrase of the Russian catalogs: [key, phrase]. */
const phrases = () =>
  Object.entries(ADMIN.ru).flatMap(([area, catalog]) =>
    Object.entries(catalog).map(([name, p]) => [`${area}.${name}`, p]),
  );
const formsOf = (p) => (typeof p === "string" ? [p] : Object.values(p));

test("каталоги админки: только фразы — строка или формы числа; разметка только у ключей на Html", () => {
  for (const [key, p] of phrases()) {
    if (typeof p !== "string") {
      assert.ok(typeof p.one === "string" && typeof p.other === "string", `${key}: формы числа — one и other`);
      for (const [form, v] of Object.entries(p))
        assert.ok(["one", "few", "many", "other"].includes(form) && typeof v === "string", `${key}.${form}`);
    }
    for (const f of formsOf(p)) {
      assert.ok(f.trim(), `${key}: пустая фраза`);
      // a phrase goes into a page as it is: without markup it must not need escaping (a quote would end an attribute)
      if (!key.endsWith("Html"))
        assert.doesNotMatch(f, /[<>&"]/, `${key}: «${f}» — разметка и кавычки только в ключах на Html`);
    }
  }
});

/** Files of the admin that read its catalogs: they import shared/phrases/admin.mjs. */
const ADMIN_CODE_DIRS = ["functions", "shared", "src/pages/admin", "src/components/admin", "src/lib", "public/admin"];
const codeFiles = () =>
  ADMIN_CODE_DIRS.flatMap(walk)
    .filter((f) => /\.(m?js|ts|astro)$/.test(f) && !f.startsWith("shared/phrases/"))
    .sort();
// a module of shared/ names the catalog from next door: ./phrases/admin.mjs
const speakers = () => codeFiles().filter((f) => /(shared|\.)\/phrases\/admin\.mjs/.test(read(f)));

test("каждый t() в коде админки — ключ каталога, и вызов передаёт ровно подстановки фразы", () => {
  const files = speakers();
  assert.ok(files.includes("functions/_lib/html.mjs"), "оболочка страниц говорит словами каталога");
  let calls = 0;
  for (const file of files) {
    const src = read(file);
    // the build's pages (Astro) write keys in single quotes, the functions in double
    for (const m of src.matchAll(/\bt\(\s*(["'])([a-z]\w*)\.([\w.-]+)\1\s*(,\s*\{)?/g)) {
      calls++;
      const [, , area, name, withValues] = m;
      const key = `${area}.${name}`;
      assert.ok(ADMIN.ru[area] && Object.hasOwn(ADMIN.ru[area], name), `${file}: t("${key}") — такого ключа нет`);
      const p = ADMIN.ru[area][name];
      const wanted = [
        ...new Set([...formsOf(p).flatMap(placeholders), ...(typeof p === "string" ? [] : ["n"])]),
      ].sort();
      const given = withValues ? keysOfObject(src, m.index + m[0].length - 1) : [];
      assert.deepEqual(given, wanted, `${file}: t("${key}") — подстановки`);
    }
  }
  assert.ok(calls > 20, `вызовов t() найдено ${calls}`);
});

// Areas whose keys the code builds from an id (nav: `nav.${id}`; commands: `commands.${name}.${word}`; registryMcp:
// `registryMcp.resource.${name}.${word}`, `registryMcp.prompt.${name}.${word}`): their keys are checked against the ids, not
// the code.

const BY_ID = {
  nav: () => [...SECTIONS.map((s) => s.id), ...PAGES.map((p) => p.id), ...Object.keys(SUBPAGES)],
  commands: () => COMMANDS.flatMap((c) => COMMAND_WORDS.map((word) => `${c.name}.${word}`)),
  registryMcp: () => [
    ...[...RESOURCES, ...LIVE_RESOURCES].flatMap((r) => MCP_WORDS.map((word) => `resource.${r.name}.${word}`)),
    ...PROMPTS.flatMap((p) => [
      ...MCP_WORDS.map((word) => `prompt.${p.name}.${word}`),
      ...(p.arguments || []).map((a) => `prompt.${p.name}.arg.${a.name}`),
    ]),
  ],
};

test("каждая фраза каталога кому-то нужна: ключ назван в коде (или это id из карты админки)", () => {
  const code = speakers().map(read).join("\n");
  for (const [key] of phrases()) {
    const area = key.slice(0, key.indexOf("."));
    if (Object.hasOwn(BY_ID, area)) continue;
    if (isClientArea(area)) continue; // the client scripts ask for these: tests/admin-i18n-client.test.mjs
    assert.ok(code.includes(`"${key}"`) || code.includes(`'${key}'`), `${key}: в коде админки нет ни одного "${key}"`);
  }
  assert.deepEqual(
    Object.keys(ADMIN.ru.nav).sort(),
    [...new Set(BY_ID.nav())].sort(),
    "nav: по ключу на раздел и страницу",
  );
  assert.deepEqual(
    Object.keys(ADMIN.ru.commands).sort(),
    [...new Set(BY_ID.commands())].sort(),
    "commands: название, короткое и полное описание у каждой команды реестра, и ничего сверх",
  );
  assert.deepEqual(
    Object.keys(ADMIN.ru.registryMcp).sort(),
    [...new Set(BY_ID.registryMcp())].sort(),
    "registryMcp: название и описание у каждого ресурса и промпта MCP, описание у аргумента промпта, и ничего сверх",
  );
});

test("слова реестра — из каталогов: команда, подсказки её полей, на языке запроса", () => {
  // every word of every command is read from the catalog through a getter of the registry
  for (const c of COMMANDS)
    for (const word of COMMAND_WORDS)
      assert.ok(
        Object.getOwnPropertyDescriptor(c, word)?.get,
        `${c.name}.${word}: слово команды — из каталога commands`,
      );
  // a placeholder of a command's phrase is a sign or a value the command gives in `fill`, nothing else
  for (const c of COMMANDS)
    for (const word of COMMAND_WORDS) {
      const own = placeholders(ADMIN.ru.commands[`${c.name}.${word}`]).filter((n) => !Object.hasOwn(SIGNS, n));
      assert.deepEqual(
        own,
        Object.keys(c.fill?.[word] || {}).sort(),
        `commands.${c.name}.${word}: подстановки — из fill`,
      );
    }
  // every hint a schema carries is a phrase of `fields`, and every phrase is the hint of some field; one text — one key
  const used = new Set();
  const walkSchema = (name, s) => {
    if (!s || typeof s !== "object") return;
    if (s.description) {
      const found = fieldKey(s.description);
      assert.ok(found, `${name}: подсказка «${s.description}» — не фраза каталога fields`);
      used.add(found.key);
    }
    for (const v of Object.values(s.properties || {})) walkSchema(name, v);
    walkSchema(name, s.items);
  };
  for (const c of COMMANDS) walkSchema(c.name, c.input);
  assert.deepEqual([...used].sort(), Object.keys(ADMIN.ru.fields).sort(), "fields: у каждой фразы есть поле");
  const texts = Object.values(ADMIN.ru.fields);
  assert.equal(new Set(texts).size, texts.length, "fields: одна подсказка — один ключ");
  // the language of the request: the words of a command and the hint of its field
  const plan = COMMANDS.find((c) => c.name === "content_plan_set");
  const { title: field, weeks } = plan.input.properties;
  assert.equal(plan.title, "Править контент-план");
  assert.equal(fieldHint(field.description), field.description);
  assert.equal(fieldHint(weeks.description), weeks.description, "знаки фразы возвращаются как были");
  inLocale(PSEUDO, () => {
    assert.equal(plan.title, "[Právítʹ kóńtéńt-pláń]");
    assert.match(plan.description, /^\[.*content_plan.*\]$/s);
    assert.equal(fieldHint(field.description), "[Ńádpísʹ vvérkhú lístá, dó 60 zńákóv]");
    assert.match(RESOURCES.find((r) => r.name === "admin").title, /^\[.+\]$/, "ресурс MCP — тоже из каталога");
  });
  assert.equal(plan.title, "Править контент-план", "после страницы на псевдоязыке — снова по-русски");
});

test("названия разделов и страниц — из каталога, на языке запроса", () => {
  assert.equal(SECTIONS[0].name, "Контент");
  assert.equal(PAGES.find((p) => p.id === "team.board").name, "Доска");
  assert.equal(SUBPAGE_NAMES["team.commands.access"], "Матрица прав");
  assert.equal(navName("settings.site-pages"), "Страницы сайта");
  inLocale(PSEUDO, () => {
    assert.equal(SECTIONS[0].name, "[Kóńtéńt]");
    assert.equal(PAGES.find((p) => p.id === "team.board").name, "[Dóská]");
    assert.equal(SUBPAGE_NAMES["team.commands.access"], "[Mátrítsá práv]");
  });
  assert.equal(SECTIONS[0].name, "Контент", "после страницы на псевдоязыке — снова по-русски");
});

// ---------- the pseudo-locale ----------

test("псевдоязык: транслитерация в скобках, подстановки, теги и сущности не трогает", () => {
  assert.equal(pseudo("Задачи"), "[Zádáchí]");
  assert.equal(pseudo("Ещё"), "[Éshchë]");
  assert.equal(pseudo("Страницы раздела «{section}»"), "[Stráńítsý rázdélá «{section}»]");
  assert.equal(pseudo("да это Тёма<span> · админка</span>"), "[dá ètó Tëmá<span> · ádmíńká</span>]");
  assert.equal(pseudo("&nbsp;и&mdash;"), "[&nbsp;í&mdash;]");
  assert.equal(pseudo('<a href="/x">ок</a> <id роли>'), '[<a href="/x">ók</a> <id rólí>]');
  assert.equal(pseudo(""), "");
  for (const [key, p] of phrases()) for (const f of formsOf(p)) assert.doesNotMatch(pseudo(f), /[А-Яа-яЁё]/, key);
  for (const [area, catalog] of Object.entries(REFUSALS.ru))
    for (const [name, p] of Object.entries(catalog))
      for (const f of formsOf(p)) assert.doesNotMatch(pseudo(f), /[А-Яа-яЁё]/, `${area}.${name}`);
});

test("псевдоязык меняет фразу, а не то, что её заполняет: название из данных остаётся как пришло", () => {
  const phrase = inLocale(PSEUDO, () => t("shell.sectionPages", { section: "Команда" }));
  assert.equal(phrase, "[Stráńítsý rázdélá «Команда»]");
  // a refusal of a worker, spoken at the edge, the same way
  const [area, name] = Object.entries(REFUSALS.ru)
    .flatMap(([a, c]) => Object.entries(c).map(([n, p]) => [a, n, p]))
    .find(([, , p]) => typeof p === "string" && placeholders(p).length === 1);
  const param = placeholders(REFUSALS.ru[area][name])[0];
  const said = refusalPhrase(`${area}.${name}`, { [param]: "Тёма" }, PSEUDO);
  assert.ok(said.startsWith("[") && said.includes("Тёма"), said);
  assert.doesNotMatch(said.replace("Тёма", ""), /[А-Яа-яЁё]/);
});

test("фраза с формами числа: форма по n, а {n} — с разрядами, как пишет fmtN", () => {
  ADMIN.ru.zz = { videos: { one: "{n} ролик", few: "{n} ролика", many: "{n} роликов", other: "{n} ролика" } };
  try {
    assert.equal(t("zz.videos", { n: 1 }), "1 ролик");
    assert.equal(t("zz.videos", { n: 3 }), "3 ролика");
    assert.equal(t("zz.videos", { n: 1234 }), `${fmtN(1234)} ролика`);
    assert.equal(t("zz.videos", { n: 25 }), "25 роликов");
    assert.equal(
      inLocale(PSEUDO, () => t("zz.videos", { n: 1234 })),
      "[1,234 rólíká]",
      "на псевдоязыке форма и разряды — по-английски",
    );
  } finally {
    delete ADMIN.ru.zz;
  }
});

test("псевдоязык: числа, даты и падежи — по-английски, страница помечена en-x-qps", () => {
  inLocale(PSEUDO, () => {
    assert.equal(htmlLang(), PSEUDO_TAG);
    assert.equal(adminIntl(), "en");
    assert.equal(fmtN(1234567), "1,234,567");
    assert.doesNotMatch(when("2026-12-10T09:30:00Z", { weekday: "long" }), /[А-Яа-яЁё]/);
  });
  assert.equal(htmlLang(), "ru");
  assert.equal(fmtN(1234567), "1\u00a0234\u00a0567");
});

test("содержимое из данных помечается по словам, и проверка псевдоязыка его не считает", () => {
  const data = { title: "Скетч про Гарри", n: 5, tags: ["memo", "памятка-astro"], nested: { ok: true, by: "Тёма" } };
  const marked = markContent(data);
  assert.deepEqual(Object.keys(marked), Object.keys(data));
  assert.equal(marked.n, 5);
  assert.equal(marked.tags[0], "memo");
  assert.equal(
    marked.title,
    `${CONTENT_START}Скетч${CONTENT_END} ${CONTENT_START}про${CONTENT_END} ${CONTENT_START}Гарри${CONTENT_END}`,
  );
  assert.equal(withoutContent(`<b>${marked.title}</b> зашито`), "<b>  </b> зашито");
  // a page cut a title short: the run lost its end mark, the letters still go with it
  assert.equal(withoutContent(`${marked.title.slice(0, 12)}…`), " …");
  // a snippet of search began inside a word: the run lost its start mark, the letters before the end mark still go with it
  assert.equal(withoutContent(`…${marked.title.slice(3)} зашито`), "…   зашито");
});

// ---------- the language of a request ----------

test("язык запроса: ?lang=, cookie, браузер, русский; псевдоязык только там, где его пустили", () => {
  assert.equal(chooseLocale({}), "ru");
  assert.equal(chooseLocale({ accept: "de-AT,de;q=0.9,en;q=0.8" }), "ru", "языка без каталога нет");
  assert.equal(chooseLocale({ query: PSEUDO }), "ru", "псевдоязык без разрешения — нет");
  assert.equal(chooseLocale({ query: PSEUDO, pseudo: true }), PSEUDO);
  assert.equal(chooseLocale({ cookie: PSEUDO, pseudo: true }), PSEUDO);
  assert.equal(chooseLocale({ accept: PSEUDO, pseudo: true }), "ru", "браузер псевдоязык не выбирает");
  const req = (url, headers = {}) => new Request(url, { headers });
  assert.equal(adminLocaleOf(req("https://x/admin/?lang=qps")), "ru");
  assert.equal(adminLocaleOf(req("https://x/admin/?lang=qps"), { ADMIN_PSEUDO: "1" }), PSEUDO);
  assert.equal(
    adminLocaleOf(req("https://x/admin/", { cookie: "a=1; admin_lang=qps" }), { ADMIN_PSEUDO: "1" }),
    PSEUDO,
  );
  assert.equal(adminLocaleOf(req("https://x/admin/", { cookie: "admin_lang=qps" })), "ru");
});

test("inLocale возвращает прежний язык: после отрисовки, после ошибки, после промиса", async () => {
  assert.equal(adminLocale(), "ru");
  assert.equal(
    inLocale(PSEUDO, () => adminLocale()),
    PSEUDO,
  );
  assert.equal(adminLocale(), "ru");
  assert.throws(() =>
    inLocale(PSEUDO, () => {
      throw new Error("x");
    }),
  );
  assert.equal(adminLocale(), "ru");
  const seen = await inLocale(PSEUDO, async () => {
    await new Promise((r) => setTimeout(r, 1));
    return adminLocale();
  });
  assert.equal(seen, PSEUDO);
  assert.equal(adminLocale(), "ru");
  assert.equal(
    inLocale("xx", () => adminLocale()),
    "ru",
    "незнакомый язык — русский",
  );
  assert.ok(hasPhrase("shell.titleSuffix") && !hasPhrase("shell.nope"));
  assert.equal(t("shell.nope"), "shell.nope");
});

// ---------- what is left to move ----------

test("страницы админки из сборки: язык ставит src/lib/admin-build.ts — первым импортом, и только он", () => {
  // every page of the build, and every file of the build that writes words (data.json.ts: what the feeds held)
  const pages = walk("src/pages/admin").filter(
    (f) => f.endsWith(".astro") || (f.endsWith(".ts") && read(f).includes("shared/phrases/admin.mjs")),
  );
  assert.ok(pages.length >= 7, `страниц сборки: ${pages.length}`);
  for (const file of pages) {
    const first = read(file).match(/^(?:---\n)?\s*import\s+(?:\{[^}]*\}\s+from\s+)?(["'])([^"']+)\1/);
    assert.ok(
      first && first[2].endsWith("/lib/admin-build"),
      `${file}: первый импорт — admin-build (язык до отрисовки)`,
    );
    // a part a page loads later (part/[part].astro) is a fragment, without <html>
    if (read(file).includes("<html"))
      assert.match(read(file), /<html lang=\{htmlLang\(\)\}>/, `${file}: <html lang> — язык сборки, не "ru"`);
  }
  const setters = codeFiles().filter((f) => /\bsetBuildLocale\(/.test(read(f)));
  assert.deepEqual(setters, ["src/lib/admin-build.ts"], "язык на всю сборку ставит только admin-build.ts");
});

// Lines of the admin's code with Cyrillic letters outside comments, per file: words of pages, menus, scripts and commands
// still written into the code. Step M5 moves them to the catalogs; a number may only go down — lower it here when lines
// leave, never raise it. What stays at the end is not said to anyone (the grammar of input, values stored in data).
const ADMIN_RUSSIAN_LEFT = JSON.parse(read("tests/fixtures/admin-russian-left.json"));
test("русского текста в коде админки не прибавляется: счёт по файлам может только уменьшаться", () => {
  const now = Object.fromEntries(
    adminFiles(ROOT)
      .map((f) => [f, russianLines(read(f))])
      .filter(([, n]) => n > 0),
  );
  assert.deepEqual(
    now,
    ADMIN_RUSSIAN_LEFT,
    "стало меньше — node scripts/admin-i18n-left.mjs перепишет таблицу; стало больше — фраза должна уйти в каталог",
  );
});

// Words drawn by the styles (content of ::before and ::after) reach neither measure: the pages' HTML lacks them and the build
// moves a page's <style> into a file. They come from the catalog like any word: attr(data-…) the page fills, or a variable a
// script sets from a phrase (--wide-hint, public/admin/assets/admin.js).
test("стили админки не пишут слов: в content нет русского текста", () => {
  const styled = ["public/admin/assets/admin.css", ...adminFiles(ROOT).filter((f) => f.endsWith(".astro"))];
  const found = styled.flatMap((f) =>
    [...read(f).matchAll(/content:\s*([^;}]*)/g)]
      .filter((m) => /[А-Яа-яЁё]/.test(m[1]))
      .map((m) => `${f}: content: ${m[1].trim()}`),
  );
  assert.deepEqual(found, [], "слово — в каталог: attr(data-…) со словом из t() или переменная из phrase()");
});

// Distinct Russian words on each page of the preview (scripts/admin-preview.mjs: demo data, no build) rendered in the
// pseudo-locale, content from data aside: what is still written into the code of that page. Step M5 is done when every
// number is 0 (and the pages of the build, rendered in the pseudo-locale, show none either).
const PSEUDO_LEFT = JSON.parse(read("tests/fixtures/admin-pseudo-left.json"));
let preview = null;
before(async () => {
  freezeTime(); // the same dates and numbers on every run, so the same words
  const { startPreview } = await import("../scripts/admin-preview.mjs");
  preview = await startPreview({ port: 0, pseudo: true, build: false });
});
after(async () => {
  await preview?.close();
});

test("страницы админки на псевдоязыке: русских слов из кода не прибавляется (цель шага М5 — ноль)", async () => {
  const now = {};
  for (const p of preview.pages) {
    const url = new URL(preview.base + p.path);
    url.searchParams.set("lang", PSEUDO);
    const res = await fetch(url, { redirect: "manual", headers: { Accept: "text/html" } });
    const html = await res.text();
    assert.equal(res.status, 200, `${p.key}: ${res.status}`);
    assert.match(html, new RegExp(`<html lang="${PSEUDO_TAG}"`), `${p.key}: страница на псевдоязыке`);
    now[p.key] = codeWords(html, url.searchParams.get("q") || "").size;
  }
  assert.deepEqual(
    now,
    PSEUDO_LEFT,
    "стало меньше — node scripts/admin-i18n-left.mjs перепишет таблицу; стало больше — слово должно прийти из каталога",
  );
});
