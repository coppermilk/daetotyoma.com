// «Команда» → «Команды» (/admin/team/commands/, functions/_lib/commands-page.mjs; до шага 8 плана 08.12.2026 — «Система» → «Команды») и паритет реестра с интерфейсом:
// у каждой команды есть форма из схемы, страница админки (ui.page: пункт меню или страница внутри пункта — SUBPAGES) или пометка «зовут только агенты или машины» (ui.caller);
// необратимое (confirm) помечено ui.danger. Новая команда без интерфейса роняет этот тест — «когда дойдут руки» не бывает.
// Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { PAGES, SUBPAGES, href } from "../functions/_lib/nav.mjs";
import { fieldsOf, formable, parseInput, tableRows, formHtml } from "../functions/_lib/commands-page.mjs";
import { withAdmin } from "./setup/admin.mjs";

// ui.page — id пункта меню или страницы внутри пункта: годится всё, что знает href(id), и ничего сверх карты разделов
const ids = new Set([...PAGES.map((p) => p.id), ...Object.keys(SUBPAGES)]);
const post = (hit, path, fields, headers = {}) =>
  hit(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields),
  });

test("паритет: у каждой из команд реестра есть интерфейс — страница, форма из схемы или пометка «только агенты/машины»", () => {
  assert.ok(COMMANDS.length >= 82, "реестр не похудел");
  for (const c of COMMANDS) {
    const ui = c.ui || {};
    assert.ok(
      ui.page || ui.caller || formable(c),
      `${c.name}: нет ни ui.page, ни ui.caller, и формой из схемы её не выполнить — дайте команде интерфейс`,
    );
    if (ui.page) {
      assert.ok(ids.has(ui.page), `${c.name}: ui.page «${ui.page}» — нет такой страницы в nav.mjs`);
      assert.match(
        href(ui.page),
        /^\/admin\/[a-z-]+\/(?:[a-z-]+\/)*$/,
        `${c.name}: href(«${ui.page}») отдаёт адрес страницы`,
      );
    }
    if (ui.caller) assert.ok(["agent", "machine"].includes(ui.caller), `${c.name}: ui.caller — agent или machine`);
    assert.ok(!(ui.page && ui.caller), `${c.name}: либо своя страница, либо «только агенты/машины»`);
    if (c.confirm)
      assert.equal(ui.danger, true, `${c.name}: у команды есть confirm — ей нужен ui.danger (подтверждение и причина)`);
    if (ui.danger) assert.equal(typeof c.confirm, "function", `${c.name}: ui.danger без confirm — нечем спросить`);
  }
});

test("паритет: 10 команд без страницы выполняются формой из схемы (4 записи и 6 чтения; карточку конкурента пишет форма на «Конкурентах»), остальное — со страницы или только агенты/машины", () => {
  const bare = COMMANDS.filter((c) => !c.ui?.page && !c.ui?.caller)
    .map((c) => c.name)
    .sort();
  assert.deepEqual(bare, [
    "clicks",
    "inbox",
    "instagram_account",
    "links_backup",
    "poll",
    "post_archive",
    "post_own",
    "post_revoke",
    "post_text",
    "telegram",
    "tg_about",
    "tg_comments",
    "tg_drafts",
    "tg_pin",
    "tgedit_edit",
    "youtube_analytics",
  ]);
  assert.deepEqual(
    COMMANDS.filter((c) => c.ui?.caller)
      .map((c) => `${c.name}:${c.ui.caller}`)
      .sort(),
    [
      "ask:agent",
      "brief_propose:agent",
      "file_delete:agent",
      "file_get:agent",
      "file_list:agent",
      "file_put:agent",
      "grant_give:agent",
      "grant_revoke:agent",
      "inbox_report:machine",
      "memo:agent",
      "session_fail:machine",
      "start:agent",
      "tokens_report:machine",
      "tool_help:agent",
      "version_report:machine",
    ],
  );
  assert.deepEqual(
    COMMANDS.filter((c) => c.ui?.danger)
      .map((c) => c.name)
      .sort(),
    ["delete_link", "oauth_revoke", "team_dept", "team_state", "wake_test"],
  );
});

test("форма из схемы: enum — список, boolean — флажок, число — поле с пределами, массив — по строке, обязательные помечены", () => {
  const poll = COMMANDS.find((c) => c.name === "poll");
  const f = Object.fromEntries(fieldsOf(poll).map((x) => [x.name, x]));
  assert.equal(f.question.kind, "area");
  assert.equal(f.options.kind, "list");
  assert.equal(f.quiz.kind, "bool");
  const html = formHtml(poll);
  assert.match(html, /<textarea[^>]*name="options"/);
  assert.match(html, /type="checkbox"[^>]*name="quiz"/);
  assert.match(html, /name="_form"/);
  const feeds = COMMANDS.find((c) => c.name === "feeds_log");
  assert.match(formHtml(feeds), /<select[^>]*name="platform"/);
  assert.match(formHtml(feeds), /type="number"[^>]*name="days"/);
  assert.match(formHtml(feeds), /method="get"/, "чтение — GET: ответ открывается по адресу");
  assert.match(formHtml(poll), /method="post"/);
});

test("разбор формы: пустое не попадает во вход, числа и списки приводятся, ошибки — по полям", () => {
  const links = COMMANDS.find((c) => c.name === "links");
  assert.deepEqual(parseInput(links, new URLSearchParams("q=снейп&limit=5")).input, { q: "снейп", limit: 5 });
  assert.deepEqual(parseInput(links, new URLSearchParams("q=&limit=")).input, {});
  assert.match(parseInput(links, new URLSearchParams("limit=abc")).errors.limit, /число/);
  const poll = COMMANDS.find((c) => c.name === "poll");
  const ok = parseInput(poll, new URLSearchParams("question=Что лучше?&options=раз%0Aдва%0A%0Aтри&quiz=1&_form=1"));
  assert.equal(ok.input.question, "Что лучше?");
  assert.deepEqual(ok.input.options, ["раз", "два", "три"]);
  assert.equal(ok.input.quiz, true);
  assert.equal(ok.input.multiple_choice, false, "форма отправлена, флажок не отмечен — false");
  assert.equal(
    parseInput(poll, new URLSearchParams("question=x")).input.quiz,
    undefined,
    "адрес без формы флажки не трогает",
  );
  const visitor = COMMANDS.find((c) => c.name === "visitor");
  assert.equal(typeof parseInput(visitor, new URLSearchParams("_form=1&code=")).errors, "object");
  const rows = tableRows({
    total: 2,
    links: [
      { slug: "a", n: 1 },
      { slug: "b", n: 2 },
    ],
  });
  assert.equal(rows.key, "links");
  assert.equal(rows.rows.length, 2);
  assert.equal(tableRows({ a: 1 }), null);
});

test("маршруты: список со всеми командами и поиском, страница команды, чтение выполняется сразу, меню знает адрес", async () => {
  await withAdmin(async ({ hit }) => {
    const list = await hit("/admin/team/commands/");
    assert.equal(list.status, 200);
    const html = await list.text();
    for (const c of COMMANDS) assert.ok(html.includes(`/admin/team/commands/${c.name}/`), `в списке есть ${c.name}`);
    assert.match(html, /<title>Команды — админка daetotyoma\.com<\/title>/);
    assert.match(
      html,
      /<a href="\/admin\/team\/commands\/"[^>]*aria-current="page">Команды<\/a>/,
      "пункт меню подсвечен",
    );
    assert.ok(
      html.includes(
        '<label>Фильтр: имя, название или описание команды<input name="q" value="" placeholder="telegram" type="search"></label><button type="submit">Применить</button>',
      ) && !/<button[^>]*>Найти<\/button>/.test(html),
      "местный поиск — «Фильтр» с кнопкой «Применить»",
    );
    assert.ok(
      html.includes('<a class="btn ghost" href="/admin/team/commands/access/">Матрица прав</a>') &&
        !/>Доступы<\/a>/.test(html),
      "права — по кнопке «Матрица прав», а не пунктом «Доступы»",
    );
    const found = await (await hit("/admin/team/commands/?q=poll")).text();
    assert.ok(found.includes("/admin/team/commands/poll/") && !found.includes("/admin/team/commands/feeds/"));
    assert.equal((await hit("/admin/team/commands")).status, 200, "и без завершающего «/»");
    for (const [was, now] of [
      ["/admin/system/commands/", "/admin/team/commands/"],
      ["/admin/system/commands/poll/", "/admin/team/commands/poll/"],
      ["/admin/system/commands/?q=poll", "/admin/team/commands/?q=poll"],
    ]) {
      const r = await hit(was);
      assert.deepEqual([r.status, r.headers.get("location")], [302, now], `прежний адрес ${was} переехал`);
    }
    const one = await hit("/admin/team/commands/poll/");
    assert.equal(one.status, 200);
    assert.match(await one.text(), /name="options"/);
    assert.equal((await hit("/admin/team/commands/nope/")).status, 404);
    const read = await hit("/admin/team/commands/links/?limit=3&_form=1");
    assert.equal(read.status, 200);
    assert.match(
      await read.text(),
      /Готово|не получилось/,
      "чтение выполнено сразу, результат или причина на странице",
    );
    const agent = await (await hit("/admin/team/commands/memo/")).text();
    assert.match(agent, /только агенты/);
    assert.doesNotMatch(agent, /<form method="post" action="\/admin\/team\/commands\/memo\/"/);
  });
});

test("запись: форма со своей страницы выполняет команду, с чужого сайта — отказ; ошибки полей не вызывают команду", async () => {
  await withAdmin(async ({ hit, calls }) => {
    const foreign = await post(
      hit,
      "/admin/team/commands/poll",
      { question: "a", options: "x\ny" },
      { "sec-fetch-site": "cross-site" },
    );
    assert.equal(foreign.status, 403);
    const bad = await post(hit, "/admin/team/commands/poll", { question: "", options: "x" });
    assert.match(await bad.text(), /обязательное поле/);
    assert.equal(calls.filter((c) => c.method === "POST").length, 0, "с ошибкой в поле команда не вызвана");
    const ok = await post(hit, "/admin/team/commands/create_link", {
      url: "https://example.com/a",
      slug: "proba",
      note: "проба",
      _form: "1",
    });
    assert.equal(ok.status, 200);
    assert.ok(
      calls.some((c) => c.method === "POST" && /links/.test(c.path)),
      "команда дошла до воркера",
    );
    assert.match(await ok.text(), /Готово|не получилось/);
  });
});

test("необратимое: сначала вопрос словами команды, без причины не выполняется, с причиной — выполняется и пишется в журнал", async () => {
  await withAdmin(async ({ hit, calls, kv }) => {
    const first = await post(hit, "/admin/team/commands/delete_link", { name: "snape", _form: "1" });
    const t = await first.text();
    assert.match(t, /Удалить короткую ссылку snape\?/);
    assert.match(t, /name="reason"/);
    assert.ok(!calls.some((c) => c.method === "DELETE" || /delete/i.test(c.path)), "на первом шаге ничего не удалено");
    const noReason = await post(hit, "/admin/team/commands/delete_link", {
      name: "snape",
      _form: "1",
      confirmed: "1",
      reason: "  ",
    });
    assert.match(await noReason.text(), /Причина обязательна/);
    const done = await post(hit, "/admin/team/commands/delete_link", {
      name: "snape",
      _form: "1",
      confirmed: "1",
      reason: "дубль ссылки",
    });
    assert.equal(done.status, 200);
    const log = JSON.parse(kv.get("commands:danger"));
    assert.equal(log[0].name, "delete_link");
    assert.equal(log[0].reason, "дубль ссылки");
    assert.match(await (await hit("/admin/team/commands/")).text(), /дубль ссылки/, "журнал виден на списке");
  });
});

test("«Конкуренты»: под карточками форма из схемы competitor_set, отправка — на страницу команд", async () => {
  await withAdmin(async ({ hit }) => {
    const was = await hit("/admin/analytics/competitors/");
    assert.deepEqual(
      [was.status, was.headers.get("location")],
      [302, "/admin/team/docs/competitors/"],
      "прежний адрес «Конкурентов» переехал в «Документы»",
    );
    const html = await (await hit("/admin/team/docs/competitors/")).text();
    assert.match(html, /<form method="post" action="\/admin\/team\/commands\/competitor_set\/"/);
    assert.match(html, /name="strengths"/);
    assert.match(html, /Сохранить карточку/);
  });
});
