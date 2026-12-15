// Admin entry and menu: the sections, the logo and /admin/ lead to the first screen of the section map
// (functions/_lib/nav.mjs), each page belongs to one section. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SECTIONS, header, bottomNav, sectionOf, HOME } from "../functions/_lib/html.mjs";
import { PAGES, BAR } from "../functions/_lib/nav.mjs";

const PASSWORD = "p".repeat(24);
const auth = { authorization: `Basic ${Buffer.from(`tema:${PASSWORD}`).toString("base64")}` };

async function withRouter(fn) {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 503 }); // workers unreachable: pages are drawn anyway
  try {
    const env = { DASHBOARD_PASSWORD: PASSWORD, ADMIN_KV: { get: async () => null, put: async () => {} } }; // the wrong-password counter — in memory
    return await fn((path, headers = auth) =>
      onRequest({
        request: new Request(`https://daetotyoma.com${path}`, { headers: { accept: "text/html", ...headers } }),
        env,
      }),
    );
  } finally {
    globalThis.fetch = real;
  }
}

test("меню: пять разделов и 15 страниц, у страницы один раздел и один адрес; логотип — на первый экран; текущие раздел и страница отмечены", () => {
  assert.deepEqual(
    SECTIONS.map((s) => s.name),
    ["Контент", "Сегодня", "Команда", "Аналитика", "Настройки"],
    "разделы — в порядке Тёмы: «Контент» первым, до «Сегодня» (11.12.2026)",
  );
  assert.equal(PAGES.length, 15);
  assert.equal(new Set(PAGES.map((p) => p.id)).size, PAGES.length, "id страниц не повторяются");
  assert.equal(new Set(PAGES.map((p) => p.href)).size, PAGES.length, "адреса страниц не повторяются");
  assert.equal(HOME, SECTIONS[0].pages[0].href);
  assert.equal(HOME, "/admin/content/plan/", "админка открывается на «Контент-плане»: первая страница первого раздела");
  assert.equal(sectionOf("/admin/analytics/site/").section.name, "Аналитика");
  assert.equal(
    sectionOf("/admin/analytics/site/people/abcdef12").page.id,
    "analytics.site",
    "детальная страница принадлежит своему списку",
  );
  assert.equal(sectionOf("team.staff").section.name, "Команда");
  assert.equal(sectionOf("/admin/nope/").page.id, PAGES[0].id, "незнакомый адрес — первый экран");
  const h = header("team.staff");
  assert.ok(h.includes(`<a class="brand" href="${HOME}">`), "логотип ведёт на первый экран");
  assert.ok(
    /class="cur" aria-current="page">Команда<\/a>/.test(h) && /class="cur" aria-current="page">Штат<\/a>/.test(h),
    "раздел и страница отмечены",
  );
  assert.equal(h.match(/aria-current="page"/g).length, 2, "ровно один раздел и одна страница");
  assert.ok(
    h.includes('<a class="skip" href="#main">') && h.includes('action="/admin/search/"') && h.includes("+ Создать"),
    "ссылка «к содержимому», поиск и «+ Создать» — в шапке каждой страницы",
  );
  assert.ok(!header("search").includes("aria-current"), "поиск — вне разделов");
  const bar = bottomNav("analytics.links");
  assert.deepEqual(
    BAR,
    ["content", "today", "team"],
    "нижняя панель телефона — в порядке верхнего меню: «Контент», «Сегодня», «Команда»",
  );
  assert.ok(
    /data-i="content"[^>]*>Контент<\/a><a [^>]*data-i="today"[^>]*>Сегодня<\/a><a [^>]*data-i="team"[^>]*>Команда<\/a>/.test(
      bottomNav("today"),
    ),
    "порядок панели: Контент, Сегодня, Команда",
  );
  assert.ok(
    bottomNav("today").includes("Настройки") &&
      bottomNav("today").includes("Аналитика") &&
      /<details>/.test(bottomNav("today")),
    "«Аналитика» и «Настройки» — в «Ещё»",
  );
  assert.ok(
    /<details class="cur"><summary data-i="more">Ещё<\/summary>/.test(bar) &&
      /class="cur" aria-current="page">Ссылки<\/a>/.test(bar),
    "телефон: остальные разделы — в «Ещё»",
  );
  assert.equal((bottomNav("today").match(/<a [^>]*class="cur"/g) || []).length, 1);
});

test("/admin/ после пароля перенаправляет на первый экран (с запросом), без пароля — 401; страницы открываются с новым меню", async () => {
  await withRouter(async (hit) => {
    assert.equal((await hit("/admin/", {})).status, 401, "сначала пароль");
    const root = await hit("/admin/");
    assert.equal(root.status, 302);
    assert.equal(root.headers.get("location"), HOME);
    assert.equal(root.headers.get("cache-control"), "no-store");
    assert.equal(
      (await hit("/admin/?msg=ok")).headers.get("location"),
      `${HOME}?msg=ok`,
      "сообщение доходит до страницы",
    );
    const first = await hit("/admin/today/");
    assert.equal(first.status, 503, "ни один блок не получен — страница с причинами, но код ответа — ошибка, а не 200");
    assert.match(
      first.headers.get("server-timing") || "",
      /board;dur=\d+;desc="fail".*total;dur=\d+/,
      "замер блоков — в Server-Timing",
    );
    const html = await first.text();
    assert.ok(/class="cur" aria-current="page">Сегодня<\/a>/.test(html), "на «Сегодня» в меню отмечен свой раздел");
    assert.ok(
      html.indexOf(">Контент</a>") < html.indexOf(">Сегодня</a>") &&
        html.indexOf(">Сегодня</a>") < html.indexOf(">Команда</a>") &&
        html.indexOf(">Команда</a>") < html.indexOf(">Настройки</a>"),
      "в шапке «Контент» стоит перед «Сегодня»",
    );
    assert.ok(
      html.includes('<main id="main"') && html.includes('<nav class="bar"'),
      "цель ссылки «к содержимому» и нижняя панель телефона",
    );
    assert.ok(!/<style[\s>]/.test(html), "встроенного CSS нет: стили — общим файлом");
    const csp = first.headers.get("content-security-policy");
    assert.ok(
      /script-src 'self';/.test(csp) &&
        /style-src 'self' 'unsafe-inline';/.test(csp) &&
        !/script-src[^;]*unsafe/.test(csp),
      "скрипты и стили — только файлами с этого адреса",
    );
    const search = await hit("/admin/search/?q=табель");
    assert.equal(search.status, 200);
    assert.ok((await search.text()).includes("раньше: Табель"), "поиск находит страницу по прежнему названию");
  });
});

// Shared shell files (/admin/assets/*) are open without a password: the sign-in screen and the public /developers/ load them.
test("общий файл стилей отдаётся без пароля, с версией в адресе — с долгим кэшем; чужие файлы — 404", async () => {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const asked = [];
  const env = {
    DASHBOARD_PASSWORD: PASSWORD,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: {
      fetch: async (req) => {
        asked.push(new URL(req.url).pathname);
        return new Response("body{}", { status: 200 });
      },
    },
  };
  const get = (path) => onRequest({ request: new Request(`https://daetotyoma.com${path}`), env });
  const css = await get("/admin/assets/admin.css?v=abc");
  assert.equal(css.status, 200);
  assert.equal(css.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
  assert.equal(
    (await get("/admin/assets/admin.js")).headers.get("cache-control"),
    "public, max-age=300",
    "без версии — короткий кэш",
  );
  assert.deepEqual(asked, ["/admin/assets/admin.css", "/admin/assets/admin.js"]);
  assert.equal((await get("/admin/assets/../data.json")).status, 401, "выйти из папки нельзя: остальное — под паролем");
  assert.equal((await get("/admin/assets/secret.json")).status, 404);
});

// Admin scripts (public/admin/*.js) are served by the router after the password from the STATIC list: a new file without a line
// in the list answers 404 on the live site (the "@" hint, mention.js, broke that way). Here — every file of the folder: password
// required, then served from ASSETS.
test("каждый скрипт в public/admin/ отдаётся роутером после пароля, а без пароля — 401", async () => {
  const { readdirSync } = await import("node:fs");
  const files = readdirSync(new URL("../public/admin/", import.meta.url)).filter((f) => f.endsWith(".js"));
  assert.ok(
    files.includes("board.js") && files.includes("mention.js") && files.includes("staff.js"),
    "в папке ожидаемые скрипты",
  );
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const asked = [];
  const env = {
    DASHBOARD_PASSWORD: PASSWORD,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: {
      fetch: async (req) => {
        asked.push(new URL(req.url).pathname);
        return new Response("// скрипт", { status: 200, headers: { "content-type": "text/javascript" } });
      },
    },
  };
  for (const f of files) {
    const path = `/admin/${f}`;
    const anon = await onRequest({ request: new Request(`https://daetotyoma.com${path}`), env });
    assert.equal(anon.status, 401, `${f}: без пароля — 401`);
    const res = await onRequest({ request: new Request(`https://daetotyoma.com${path}`, { headers: auth }), env });
    assert.equal(res.status, 200, `${f}: после пароля отдаётся (в списке STATIC роутера есть строка для файла)`);
    assert.equal(res.headers.get("content-type"), "text/javascript");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.ok(asked.includes(path), `${f}: взят из ASSETS`);
  }
});
