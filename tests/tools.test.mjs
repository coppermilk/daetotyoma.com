// «Команда» → «Табель» → «Инструменты» (№344, раскладка №298; слова Тёмы №269 п.12): заявки ролей «нужен инструмент» — выборка доски
// по тегу, команда tool_requests реестра и страница ?view=tools — два её представления.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOL_TAG, lackOf, toolRequest, toolRequests, toolsBody } from "../functions/_lib/tools.mjs";
import { ADMIN_CSS } from "./setup/admin-css.mjs";
import { COMMANDS, context, run } from "../functions/_lib/commands.mjs";
import { headBar } from "../functions/_lib/kanban.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";

const NOTES = [
  {
    id: 10,
    kind: "question",
    role: "astro-dev",
    created_at: "2026-12-01T10:00:00Z",
    replies: 0,
    text: "Нет выхода в сеть\nНЕТ: интернет — api.deepseek.com отвечает 403 прокси\nТЁМЕ: окружение рутины → сеть → добавить api.deepseek.com",
  },
  {
    id: 11,
    kind: "question",
    role: "marketer",
    created_at: "2026-12-01T11:00:00Z",
    replies: 2,
    text: "НЕТ: скилл — как оформлять посты\nТЁМЕ: назначить скилл tg-emoji в «Штате»",
  },
  {
    id: 12,
    kind: "question",
    role: "ceo",
    created_at: "2026-11-30T09:00:00Z",
    replies: 0,
    text: "Не хватает токена YouTube Analytics для отчёта",
  },
  {
    id: 13,
    kind: "task",
    task_no: 400,
    status: "done",
    role: "site-lead",
    created_at: "2026-11-29T09:00:00Z",
    replies: 1,
    text: "НЕТ: доступ — секрет GITHUB_TOKEN\nТЁМЕ: выдать токен",
  },
  {
    id: 14,
    kind: "question",
    role: "ceo",
    created_at: "2026-11-28T09:00:00Z",
    replies: 0,
    archived: true,
    archive_note: "сделано",
    text: "НЕТ: что-то странное",
  },
];

test("заявка: вид нехватки по строке «НЕТ:», иначе по словам текста; что сделать Тёме — строка «ТЁМЕ:»", () => {
  assert.equal(lackOf("интернет — 403"), "internet");
  assert.equal(lackOf("скилл tg-emoji"), "skill");
  assert.equal(lackOf("", "Не хватает токена YouTube"), "access");
  assert.equal(lackOf("", "просто так"), "other");
  const r = toolRequest(NOTES[0]);
  assert.deepEqual([r.lack, r.lack_name, r.state, r.role], ["internet", "интернет", "waiting", "astro-dev"]);
  assert.equal(r.need, "интернет — api.deepseek.com отвечает 403 прокси");
  assert.equal(r.fix, "окружение рутины → сеть → добавить api.deepseek.com");
  const bare = toolRequest(NOTES[2]);
  assert.equal(bare.fix, null, "без строки «ТЁМЕ:» — не указано");
  assert.equal(bare.need, "Не хватает токена YouTube Analytics для отчёта", "без строки «НЕТ:» — первая строка текста");
  assert.equal(toolRequest(NOTES[3]).state, "closed", "сделанная задача — закрыта");
  assert.equal(toolRequest(NOTES[4]).state, "closed", "в архиве — закрыта");
});

test("список: ждущие ответа первыми, счётчики по состояниям и видам открытых", () => {
  const m = toolRequests(NOTES);
  assert.equal(m.tag, TOOL_TAG);
  assert.deepEqual([m.total, m.waiting, m.answered, m.closed, m.no_fix], [5, 2, 1, 2, 1]);
  assert.deepEqual(m.by_lack, { internet: 1, skill: 1, access: 1, other: 0 });
  assert.deepEqual(
    m.requests.map((r) => r.id),
    [10, 12, 11, 13, 14],
  );
  assert.deepEqual(toolRequests([]).requests, []);
});

test("страница: роль, чего нет, что сделать Тёме, состояние; текст экранирован; без скриптов; на телефоне — карточки", () => {
  const roles = [{ id: "astro-dev", name: "Разработчик Astro" }];
  const evil = {
    id: 20,
    kind: "question",
    role: "x",
    created_at: "2026-12-01T12:00:00Z",
    replies: 0,
    text: "НЕТ: доступ <img src=x onerror=alert(1)>",
  };
  const html = toolsBody({ m: toolRequests([...NOTES, evil]), roles });
  assert.ok(html.includes("Разработчик Astro") && html.includes("добавить api.deepseek.com"));
  assert.ok(html.includes('<a href="/admin/dashboard/400">') === false && html.includes("№400"), "задача — по номеру");
  assert.ok(html.includes("ждёт ответа") && html.includes("не указано"));
  assert.ok(!html.includes("<img") && html.includes("&lt;img"), "текст заявки — только экранированным");
  assert.ok(!/<script|\son[a-z]+=/i.test(html.replace(/&lt;img[^]*?&gt;/g, "")), "без скриптов и обработчиков");
  assert.ok(
    html.includes('class="tl-wrap"'),
    "на компьютере — таблица, на телефоне — карточки без подсказки «листается вбок»",
  );
  assert.ok(toolsBody({ m: toolRequests([]) }).includes("Заявок пока нет"));
  assert.ok(toolsBody({ m: null, error: "Заявки не получены: нет" }).includes("Заявки не получены"));
  assert.ok(
    /@media\(max-width:600px\)\{[^@]*\.tl-table thead\{display:none\}/.test(ADMIN_CSS),
    "на телефоне таблица — карточками, без прокрутки вбок",
  );
});

test("команда tool_requests: в реестре (чтение), спрашивает доску по тегу вместе с архивом", async () => {
  const c = COMMANDS.find((x) => x.name === "tool_requests");
  assert.ok(c && c.scope === "read" && c.description.includes(TOOL_TAG));
  const real = globalThis.fetch;
  let asked = null;
  globalThis.fetch = async (u) => {
    asked = new URL(String(u));
    return new Response(JSON.stringify({ notes: NOTES }), { headers: { "content-type": "application/json" } });
  };
  try {
    const ctx = context(
      { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" },
      new Request("https://daetotyoma.com/admin/api/tool_requests"),
    );
    const r = await run("tool_requests", ctx, {});
    assert.ok(r.ok, r.error);
    assert.equal(asked.pathname, "/api/board");
    assert.deepEqual(
      [asked.searchParams.get("tag"), asked.searchParams.get("archived"), asked.searchParams.get("all")],
      [TOOL_TAG, "all", "1"],
    );
    assert.equal(r.data.waiting, 2);
    assert.match(r.summary, /ждут ответа 2/);
    await run("tool_requests", ctx, { archived: "none" });
    assert.equal(asked.searchParams.get("archived"), "0");
    globalThis.fetch = async () => new Response("x", { status: 503 });
    assert.equal((await run("tool_requests", ctx, {})).ok, false);
  } finally {
    globalThis.fetch = real;
  }
});

test("«Табель» → «Инструменты»: вкладка и страница ?view=tools из команды tool_requests", async () => {
  const h = headBar("/admin/dashboard", "tools");
  assert.ok(
    h.includes("<h1>Заявки на инструменты</h1>") && !h.includes('class="views'),
    "заявки — вид доски, не вкладка «Табеля»",
  );
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const p = new URL(String(u)).pathname;
    if (p === "/api/team")
      return new Response(JSON.stringify({ roles: [{ id: "astro-dev", name: "Разработчик Astro", kind: "worker" }] }), {
        headers: { "content-type": "application/json" },
      });
    if (p === "/api/board")
      return new Response(JSON.stringify({ notes: NOTES }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ error: "нет" }), { status: 404 });
  };
  try {
    const url = new URL("https://daetotyoma.com/admin/team/board/?view=tools");
    const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
    const res = await boardAdmin(new Request(url, { headers: { accept: "text/html" } }), env, url, "");
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(html.includes("<title>Инструменты — админка daetotyoma.com</title>"));
    assert.ok(html.includes("Разработчик Astro") && html.includes("ждут ответа"));
    globalThis.fetch = async () => new Response("x", { status: 503 });
    const down = await (await boardAdmin(new Request(url, { headers: { accept: "text/html" } }), env, url, "")).text();
    assert.ok(down.includes("Заявки не получены"), "воркер не ответил — сказано на самой странице");
  } finally {
    globalThis.fetch = real;
  }
});
