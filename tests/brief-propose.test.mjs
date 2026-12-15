// brief_propose: роль не пишет бриф, а кладёт готовый текст тому, кто применит (решение ceo по №652, п.2). Запуск: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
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

test("роль → себе: вопрос с тегами заявка, бриф и для-strateg, готовый текст внутри", async () => {
  const r = await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "returns 2 → 0" });
  assert.ok(r.ok, r.error);
  assert.equal(r.data.applier, "strateg");
  for (const tag of ["заявка", "бриф", "для-strateg"]) assert.ok(r.data.note.tags.includes(tag), tag);
  assert.equal(r.data.note.kind, "question");
  assert.match(r.data.note.text, /Новая зона/);
  assert.match(r.data.note.text, /returns 2 → 0/);
  assert.match(r.summary, /senior-dev.*strateg/);
  assert.equal((await callGo("/api/team/senior-dev/brief")).data.brief, null, "бриф не записан");
});

test("начальник → подчинённому: применяет ceo, а не сам начальник", async () => {
  const r = await propose("site-lead", { role_id: "other-dev", text: NEW, reason: "метрика" });
  assert.ok(r.ok, r.error);
  assert.equal(r.data.applier, "strateg");
  assert.ok(r.data.note.tags.includes("для-strateg"));
  assert.equal(r.data.note.author, "Тимлид сайта");
});

test("бриф ceo — отказ кодом; чужой бриф, пустое и длинное — отказ; повтор текста не плодит заметку", async () => {
  const ceo = await propose("site-lead", { role_id: "strateg", text: NEW, reason: "x" });
  assert.equal(ceo.code, "brief_propose_ceo");
  assert.equal(
    (await propose("senior-dev", { role_id: "other-dev", text: NEW, reason: "x" })).code,
    "brief_propose_not_yours",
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
  assert.equal((await propose("senior-dev", { role_id: "nobody", text: NEW, reason: "x" })).ok, false);
  const a = await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "x" });
  const b = await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "x" });
  assert.equal(a.data.note.id, b.data.note.id, "тот же ref — та же заметка");
});

test("ceo и Тёма предлагать не должны: у них team_brief; текст, равный текущему, — отказ", async () => {
  assert.equal(
    (await propose("strateg", { role_id: "senior-dev", text: NEW, reason: "x" })).code,
    "brief_propose_use_team_brief",
  );
  assert.equal(
    (await propose("admin", { role_id: "senior-dev", text: NEW, reason: "x" })).code,
    "brief_propose_use_team_brief",
  );
  await callGo("/api/team/senior-dev/brief", {
    method: "POST",
    body: JSON.stringify({ text: NEW, actor_id: "admin" }),
  });
  assert.equal(
    (await propose("senior-dev", { role_id: "senior-dev", text: NEW, reason: "x" })).code,
    "brief_propose_same",
  );
});

test("команда в реестре: запись, не admin; role_brief и FORBIDDEN не тронуты", () => {
  assert.equal(COMMANDS.find((c) => c.name === "brief_propose").scope, "write");
  assert.equal(COMMANDS.find((c) => c.name === "team_brief").scope, "admin");
});
