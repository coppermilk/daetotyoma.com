// Team → Timesheet → Tools: role requests "a tool is needed" — a board selection by tag,
// the registry command tool_requests and the page ?view=tools are its two views.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOL_TAG, lackOf, toolRequest, toolRequests, toolsBody } from "../functions/_lib/tools.mjs";
import { ADMIN_CSS } from "./setup/admin-css.mjs";
import { COMMANDS, context, run } from "../functions/_lib/commands.mjs";
import { headBar } from "../functions/_lib/kanban.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { t } from "../shared/phrases/admin.mjs";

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

test("request: the kind of gap by the «НЕТ:» line, otherwise by the text's words; what Tyoma should do is the «ТЁМЕ:» line", () => {
  assert.equal(lackOf("интернет — 403"), "internet");
  assert.equal(lackOf("скилл tg-emoji"), "skill");
  assert.equal(lackOf("", "Не хватает токена YouTube"), "access");
  assert.equal(lackOf("", "просто так"), "other");
  const r = toolRequest(NOTES[0]);
  assert.deepEqual([r.lack, r.lack_name, r.state, r.role], ["internet", "интернет", "waiting", "astro-dev"]);
  assert.equal(r.need, "интернет — api.deepseek.com отвечает 403 прокси");
  assert.equal(r.fix, "окружение рутины → сеть → добавить api.deepseek.com");
  const bare = toolRequest(NOTES[2]);
  assert.equal(bare.fix, null, "without a «ТЁМЕ:» line: not stated");
  assert.equal(
    bare.need,
    "Не хватает токена YouTube Analytics для отчёта",
    "without a «НЕТ:» line: the first line of text",
  );
  assert.equal(toolRequest(NOTES[3]).state, "closed", "a done task is closed");
  assert.equal(toolRequest(NOTES[4]).state, "closed", "archived is closed");
});

test("list: those awaiting an answer first, counters by state and by kind of open ones", () => {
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

test("page: role, what is missing, what Tyoma should do, state; text escaped; no scripts; cards on the phone", () => {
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
  assert.ok(
    html.includes('<a href="/admin/dashboard/400">') === false && html.includes("№400"),
    "the task by its number",
  );
  assert.ok(html.includes(t("tools.stateWaiting")) && html.includes(t("tools.notGiven")));
  assert.ok(!html.includes("<img") && html.includes("&lt;img"), "the request text only escaped");
  assert.ok(!/<script|\son[a-z]+=/i.test(html.replace(/&lt;img[^]*?&gt;/g, "")), "no scripts and no handlers");
  assert.ok(
    html.includes('class="tl-wrap"'),
    "a table on the computer, cards on the phone without the scroll-sideways hint",
  );
  assert.ok(toolsBody({ m: toolRequests([]) }).includes("Заявок пока нет"));
  assert.ok(toolsBody({ m: null, error: "Заявки не получены: нет" }).includes("Заявки не получены"));
  assert.ok(
    /@media\(max-width:600px\)\{[^@]*\.tl-table thead\{display:none\}/.test(ADMIN_CSS),
    "on the phone the table becomes cards, no sideways scroll",
  );
});

test("tool_requests command: in the registry (read), asks the board by tag including the archive", async () => {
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

test("Timesheet → Tools: the tab and the ?view=tools page from the tool_requests command", async () => {
  const h = headBar("/admin/dashboard", "tools");
  assert.ok(
    h.includes(`<h1>${t("kanban.viewTools")}</h1>`) && !h.includes('class="views'),
    "requests are a board view, not a Timesheet tab",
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
    assert.ok(html.includes("Разработчик Astro") && html.includes(t("tools.kpiWaiting")));
    globalThis.fetch = async () => new Response("x", { status: 503 });
    const down = await (await boardAdmin(new Request(url, { headers: { accept: "text/html" } }), env, url, "")).text();
    assert.ok(down.includes("Заявки не получены"), "the worker did not answer: the page itself says so");
  } finally {
    globalThis.fetch = real;
  }
});
