// Rights in the role card (one tab ?tab=org): rendering, writes only from the page behind the password, the page sets the «admin» label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { roleBody } from "../functions/_lib/role.mjs";
import { rightsTab, writeGrant } from "../functions/_lib/grants-page.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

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

test("Rights tab: what is granted, the grant form, revoke with a reason, the log; foreign text is escaped", () => {
  const html = rightsTab({ r: R, base: "/admin/dashboard", data: { grants: [G], log: LOG }, now: NOW });
  assert.match(html, /post_text/);
  assert.match(html, /action="\/admin\/dashboard\/team\/audience-head\/grants\/revoke"/);
  assert.match(html, /action="\/admin\/dashboard\/team\/audience-head\/grants\/grant"/);
  assert.match(html, /name="reason"[^>]*required/);
  assert.ok(!html.includes("<b>для</b>"), "a reason from the log only escaped");
  for (const id of ["tgedit.edit", "post_text", "post_own", "post_approve"])
    assert.ok(html.includes(`value="${id}"`), `${id} is in the form`);
  assert.ok(!html.includes("team_hire") && !html.includes('value="grants"'), "nothing forbidden in the form");
});

test("Rights tab: empty, expired with a mark, a worker error, a paused role", () => {
  assert.match(
    rightsTab({ r: R, base: "/b", data: { grants: [], log: [] }, now: NOW }),
    new RegExp(phrase("grants.nothing")),
  );
  assert.match(
    rightsTab({
      r: R,
      base: "/b",
      data: { grants: [{ ...G, expires_at: "2026-12-01T00:00:00Z" }], log: [] },
      now: NOW,
    }),
    /истёк/,
  );
  assert.match(
    rightsTab({ r: R, base: "/b", data: { error: "воркер молчит" } }),
    new RegExp(phrase("grants.notLoaded")),
  );
  assert.match(
    rightsTab({ r: { ...R, state: "paused" }, base: "/b", data: { grants: [], log: [] }, now: NOW }),
    new RegExp(phrase("grants.paused")),
  );
  assert.equal(rightsTab({ r: R, base: "/b", data: null }), "");
});

test("Rights tab, top-down: a row the boss blocks is marked and can be revoked; ceo holds by rule — no revoke, no form", () => {
  const blocked = rightsTab({
    r: R,
    base: "/b",
    data: { grants: [{ ...G, blocked: "boss" }], log: [] },
    now: NOW,
  });
  assert.ok(blocked.includes(phrase("grants.blocked")), "the row says it does not work");
  assert.match(blocked, /grants\/revoke/, "and can still be revoked");
  assert.ok(blocked.includes(phrase("grants.grantText")));
  const ceo = rightsTab({
    r: { ...R, id: "strateg", kind: "ceo" },
    base: "/b",
    data: { grants: [{ ...G, id: null, granted_by: null, granted_at: null, expires_at: null, rule: true }], log: [] },
    now: NOW,
  });
  assert.ok(ceo.includes(phrase("grants.byRule")) && ceo.includes(phrase("grants.holdsAllText")));
  assert.ok(!ceo.includes("grants/revoke") && !ceo.includes("grants/grant"), "nothing to revoke or grant");
});

test("role card: an agent's rights are on the department-and-rights tab (the old ?tab=rights opens it too); no horizontal scroll at 390px, tables in .scroll", () => {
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
    "the old ?tab=rights address opens the department-and-rights tab",
  );
  assert.doesNotMatch(html, /tab=rights|>Права<\/a>/, "no separate Rights tab");
  assert.ok(
    html.includes('По командам — <a href="/admin/team/commands/access/">матрица прав</a>.') &&
      !/Доступ(ы|ах)/.test(html),
    "rights by command are a link to the rights matrix, not the old name",
  );
  assert.match(
    html,
    /<h2>Выдано сейчас<\/h2>[^]*action="\/admin\/dashboard\/team\/audience-head\/grants\/revoke"[^]*<h2>Выдать<\/h2>[^]*action="\/admin\/dashboard\/team\/audience-head\/grants\/grant"/,
    "granted rights and the grant form are on this tab",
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
    "the new address gives the same tab",
  );
  assert.match(html, /class="scroll"/);
});

test("write: the page sets the admin signature, not the form; an empty scope goes empty; a date without time means end of day", async () => {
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
    assert.equal(sent[0].body.actor_id, "admin", "actor_id from the form is ignored");
    assert.equal(sent[0].body.scope, "");
    assert.match(sent[0].body.expires_at, /^2026-12-20T23:59:59/);
  } finally {
    globalThis.fetch = real;
  }
});

test("write: a worker error as text, a form from another site is 403; the ladder commands bypass the page and grant only downward", async () => {
  assert.deepEqual(
    COMMANDS.filter((c) => /grant/i.test(c.name) && c.name !== "oauth_grants")
      .map((c) => c.name)
      .sort(),
    ["grant_give", "grant_list", "grant_revoke"],
    "no grant commands besides the ladder (shared/grants.mjs, ladderCheck) and the read of who holds what",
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
    assert.equal(calls, before, "the request did not reach the worker");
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
