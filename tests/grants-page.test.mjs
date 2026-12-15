// Права в карточке роли (эпик №496, часть 3; с шага 8 плана 08.12.2026 «Права» и «Отдел и права» — одна вкладка ?tab=org): рендер, запись только со страницы под паролем, подпись «admin» ставит страница.
import { test } from "node:test";
import assert from "node:assert/strict";
import { roleBody } from "../functions/_lib/role.mjs";
import { rightsTab, writeGrant } from "../functions/_lib/grants-page.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const R = {
  id: "audience-head",
  name: "Аудитория",
  kind: "worker",
  mode: "agent",
  state: "active",
  has_token: true,
  reports_to: "admin",
};
const NOW = Date.parse("2026-12-08T10:00:00Z");
const G = {
  action: "post_text",
  scope: "all",
  granted_at: "2026-12-08T09:00:00Z",
  granted_by: "admin",
  expires_at: "2026-12-20T00:00:00Z",
  note: "",
  revoked_at: null,
};
const LOG = [
  {
    ts: "2026-12-08T09:00:00Z",
    by: "admin",
    role_id: "audience-head",
    action: "post_text",
    scope: "all",
    op: "grant",
    reason: "нужен <b>для</b> канала",
  },
];

test("вкладка «Права»: выданное, форма выдать, снять с причиной, журнал; чужой текст экранирован", () => {
  const html = rightsTab({ r: R, base: "/admin/dashboard", data: { grants: [G], log: LOG }, now: NOW });
  assert.match(html, /post_text/);
  assert.match(html, /action="\/admin\/dashboard\/team\/audience-head\/grants\/revoke"/);
  assert.match(html, /action="\/admin\/dashboard\/team\/audience-head\/grants\/grant"/);
  assert.match(html, /name="reason"[^>]*required/);
  assert.ok(!html.includes("<b>для</b>"), "причина из журнала — только экранированной");
  for (const id of ["tgedit.edit", "post_text", "post_own", "post_approve"])
    assert.ok(html.includes(`value="${id}"`), `${id} есть в форме`);
  assert.ok(!html.includes("team_hire") && !html.includes('value="grants"'), "запретного в форме нет");
});

test("вкладка «Права»: пусто, истёкший с пометкой, ошибка воркера, роль на паузе", () => {
  assert.match(rightsTab({ r: R, base: "/b", data: { grants: [], log: [] }, now: NOW }), /Ничего не выдано/);
  assert.match(
    rightsTab({
      r: R,
      base: "/b",
      data: { grants: [{ ...G, expires_at: "2026-12-01T00:00:00Z" }], log: [] },
      now: NOW,
    }),
    /истёк/,
  );
  assert.match(rightsTab({ r: R, base: "/b", data: { error: "воркер молчит" } }), /Права не получены/);
  assert.match(
    rightsTab({ r: { ...R, state: "paused" }, base: "/b", data: { grants: [], log: [] }, now: NOW }),
    /Роль на паузе/,
  );
  assert.equal(rightsTab({ r: R, base: "/b", data: null }), "");
});

test("карточка роли: права у агента — на вкладке «Отдел и права» (прежний ?tab=rights открывает её же), на 390px без горизонтальной прокрутки — таблицы в .scroll", () => {
  const roles = [{ id: "admin", name: "админ", kind: "owner", state: "active" }, R];
  const html = roleBody({
    t: { roles, departments: [], days: 30 },
    roles,
    id: R.id,
    tab: "rights",
    tasks: [],
    rights: { grants: [G], log: LOG },
    now: NOW,
  });
  assert.match(
    html,
    /<a href="\/admin\/team\/staff\/audience-head\/\?tab=org" class="cur" aria-current="page">Отдел и права<\/a>/,
    "прежний адрес ?tab=rights открывает вкладку «Отдел и права»",
  );
  assert.doesNotMatch(html, /tab=rights|>Права<\/a>/, "отдельной вкладки «Права» нет");
  assert.ok(
    html.includes('По командам — <a href="/admin/team/commands/access/">матрица прав</a>.') &&
      !/Доступ(ы|ах)/.test(html),
    "права по командам — ссылкой «матрица прав», а не «Доступы»",
  );
  assert.match(
    html,
    /<h2>Выдано сейчас<\/h2>[^]*action="\/admin\/dashboard\/team\/audience-head\/grants\/revoke"[^]*<h2>Выдать<\/h2>[^]*action="\/admin\/dashboard\/team\/audience-head\/grants\/grant"/,
    "выданное и форма выдачи — на этой вкладке",
  );
  assert.equal(
    roleBody({
      t: { roles, departments: [], days: 30 },
      roles,
      id: R.id,
      tab: "org",
      tasks: [],
      rights: { grants: [G], log: LOG },
      now: NOW,
    }),
    html,
    "по новому адресу — та же вкладка",
  );
  assert.match(html, /class="scroll"/);
});

test("запись: подпись admin ставит страница, а не форма; пустая область уходит пустой; дата без времени — до конца дня", async () => {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    sent.push({ path: new URL(String(u)).pathname, body: JSON.parse(init.body) });
    return Response.json({ ok: true, grants: [] }, { status: 201 });
  };
  try {
    const r = await writeGrant({ DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" }, "audience-head", "grant", {
      action: "tgedit.edit",
      scope: "",
      reason: "нужно",
      expires_at: "2026-12-20",
      actor_id: "audience-head",
    });
    assert.equal(r.ok, true);
    assert.equal(sent[0].path, "/api/grants");
    assert.equal(sent[0].body.actor_id, "admin", "actor_id из формы игнорируется");
    assert.equal(sent[0].body.scope, "");
    assert.match(sent[0].body.expires_at, /^2026-12-20T23:59:59/);
  } finally {
    globalThis.fetch = real;
  }
});

test("запись: ошибка воркера — текстом, форма с чужого сайта — 403; команды лесенки идут мимо страницы и выдают только вниз", async () => {
  assert.deepEqual(
    COMMANDS.filter((c) => /grant/i.test(c.name) && c.name !== "oauth_grants")
      .map((c) => c.name)
      .sort(),
    ["grant_give", "grant_revoke"],
    "кроме лесенки (shared/grants.mjs, ladderCheck) команд выдачи нет",
  );
  const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (u) => {
    calls++;
    return new URL(String(u)).pathname === "/api/grants"
      ? Response.json({ error: "запретный список" }, { status: 400 })
      : Response.json({ roles: [], departments: [] });
  };
  try {
    assert.deepEqual(await writeGrant(env, "audience-head", "revoke", { action: "team_hire", reason: "x" }), {
      ok: false,
      text: "запретный список",
    });
    const url = new URL("https://daetotyoma.com/admin/dashboard/team/audience-head/grants/grant");
    const before = calls;
    const res = await boardAdmin(
      new Request(url, {
        method: "POST",
        headers: {
          accept: "text/html",
          "content-type": "application/x-www-form-urlencoded",
          "sec-fetch-site": "cross-site",
          origin: "https://evil.example",
        },
        body: "action=post_text&reason=x",
      }),
      env,
      url,
      "/team/audience-head/grants/grant",
    );
    assert.equal(res.status, 403);
    assert.equal(calls, before, "до воркера запрос не дошёл");
    const ok = await boardAdmin(
      new Request(url, {
        method: "POST",
        headers: {
          accept: "text/html",
          "content-type": "application/x-www-form-urlencoded",
          "sec-fetch-site": "same-origin",
          origin: "https://daetotyoma.com",
        },
        body: "action=team_hire&reason=xxx",
      }),
      env,
      url,
      "/team/audience-head/grants/grant",
    );
    assert.equal(ok.status, 303);
    assert.match(
      decodeURIComponent(ok.headers.get("location")),
      /^\/admin\/team\/staff\/audience-head\/\?tab=org&msg=запретный.список$/,
    );
  } finally {
    globalThis.fetch = real;
  }
});
