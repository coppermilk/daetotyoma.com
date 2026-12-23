// brief_propose: a role edits its own brief and the brief of a direct subordinate at once, management gets a notice note. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash, BRIEF_MAX } from "../workers/go/src/team.mjs";
import { handleBoard } from "../workers/go/src/board.mjs";
import { run, COMMANDS } from "../functions/_lib/commands.mjs";
import { BRIEF_PROPOSE } from "../functions/_lib/commands/staff.mjs";

const GO = "https://go.test";
let env;
const ROLES = [
  ["strateg", "Стратег-CEO", "ceo", "admin"],
  ["site-lead", "Тимлид сайта", "lead", "strateg"],
  ["senior-dev", "Старший разработчик", "worker", "site-lead"],
  ["other-dev", "Другой разработчик", "worker", "site-lead"],
];
beforeEach(async () => {
  env = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, name, kind, boss] of ROLES)
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, reports_to, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, boss, await tokenHash(`dt_${id}`), at)
      .run();
});
const callGo = async (path, init = {}) => {
  const url = new URL(`${GO}${path}`);
  const request = new Request(url, {
    method: init.method || "GET",
    ...(init.body ? { body: init.body, headers: init.headers } : {}),
  });
  const res = path.startsWith("/api/board")
    ? await handleBoard(request, env, url, url.pathname.split("/").filter(Boolean))
    : await handleTeam(request, env, url, url.pathname.split("/").filter(Boolean));
  return { ok: res.status < 400, status: res.status, data: await res.json() };
};
const as = (id) => {
  const [, name, kind] = ROLES.find((r) => r[0] === id) || [id, id, "owner"];
  return { role: { id, name, kind, state: "active" }, callGo };
};
const propose = (id, input) => run("brief_propose", as(id), input);
const NEW = "Ты — Старший разработчик. Новая зона.";

const brief = async (id) => (await callGo(`/api/team/${id}/brief`)).data;
const notes = async () => (await callGo("/api/board?board=admin&limit=50")).data.notes ?? [];

test("role → itself: the brief applies at once, the previous one goes to history, the boss and ceo get a note without the request tag", async () => {
  await callGo("/api/team/senior-dev/brief", {
    method: "POST",
    body: JSON.stringify({ text: "Старый бриф.", actor_id: "admin" }),
  });
  const r = await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "returns 2 → 0" });
  assert.ok(r.ok, r.error);
  assert.equal(r.data.brief.text, NEW);
  assert.deepEqual(r.data.notified.sort(), ["site-lead", "strateg"]);
  const b = await brief("senior-dev");
  assert.equal(b.brief.text, NEW);
  assert.equal(b.history[0].text, "Старый бриф.");
  const got = (await notes()).filter((n) => n.tags?.includes("бриф"));
  assert.equal(got.length, 2);
  for (const n of got) {
    assert.equal(n.kind, "note");
    assert.ok(!n.tags.includes("заявка"));
    assert.match(n.text, /returns 2 → 0/);
    assert.match(n.text, /\+ Ты — Старший разработчик\. Новая зона\./);
    assert.match(n.text, /− Старый бриф\./);
  }
});

test("boss → report: applied at once, only ceo is notified (no self-notice)", async () => {
  const r = await propose("site-lead", { role_id: "other-dev", text: NEW, reason: "метрика" });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.data.notified, ["strateg"]);
  assert.equal((await brief("other-dev")).brief.text, NEW);
});

test("refusals by code: the ceo brief, another role's brief, not a report, empty and too long; the brief is not written", async () => {
  assert.equal((await propose("site-lead", { role_id: "strateg", text: NEW, reason: "x" })).code, "brief_propose_ceo");
  for (const [from, to] of [
    ["senior-dev", "other-dev"],
    ["senior-dev", "site-lead"],
    ["other-dev", "senior-dev"],
  ])
    assert.equal(
      (await propose(from, { role_id: to, text: NEW, reason: "x" })).code,
      "brief_propose_not_yours",
      `${from}→${to}`,
    );
  assert.equal(
    (await propose("senior-dev", { role_id: "senior-dev", text: " ", reason: "x" })).code,
    "brief_propose_text_required",
  );
  assert.equal(
    (await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "" })).code,
    "brief_propose_reason_required",
  );
  const long = await propose("senior-dev", {
    role_id: "senior-dev",
    text: "я".repeat(BRIEF_PROPOSE.textMax + 1),
    reason: "x",
  });
  assert.equal(long.code, "brief_propose_text_long");
  assert.equal(BRIEF_PROPOSE.textMax, BRIEF_MAX, "a brief the worker stores can also be proposed");
  assert.equal((await propose("senior-dev", { role_id: "nobody", text: NEW, reason: "x" })).ok, false);
  for (const id of ["senior-dev", "other-dev", "site-lead", "strateg"]) assert.equal((await brief(id)).brief, null, id);
});

test("the go worker itself keeps others out: a role does not write the brief of a non-report or its boss", async () => {
  const post = (id, actor) =>
    callGo(`/api/team/${id}/brief`, { method: "POST", body: JSON.stringify({ text: NEW, actor_id: actor }) });
  assert.equal((await post("other-dev", "senior-dev")).status, 403);
  assert.equal((await post("site-lead", "senior-dev")).status, 403);
  assert.equal((await post("senior-dev", "senior-dev")).status, 200);
});

test("ceo and Tyoma use team_brief; ceo edits its own brief; a text equal to the current one is refused", async () => {
  assert.equal(
    (await propose("strateg", { role_id: "senior-dev", text: NEW, reason: "x" })).code,
    "brief_propose_use_team_brief",
  );
  assert.equal(
    (await propose("admin", { role_id: "senior-dev", text: NEW, reason: "x" })).code,
    "brief_propose_use_team_brief",
  );
  const own = await run("team_brief", as("strateg"), { id: "strateg", text: "Бриф ceo." });
  assert.ok(own.ok, own.error);
  assert.equal((await brief("strateg")).brief.text, "Бриф ceo.");
  assert.ok((await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "x" })).ok);
  assert.equal(
    (await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "x" })).code,
    "brief_propose_same",
  );
});

test("the registry command is write, not admin; team_brief is admin", () => {
  assert.equal(COMMANDS.find((c) => c.name === "brief_propose").scope, "write");
  assert.equal(COMMANDS.find((c) => c.name === "team_brief").scope, "admin");
});
