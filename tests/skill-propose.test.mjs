// skill_propose: a role hands ceo a draft SKILL.md — a request note with the draft, plus the draft in KV; nothing is assigned or written: ceo puts the skill on Drive (skill_add).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { handleBoard } from "../workers/go/src/board.mjs";
import { run } from "../functions/_lib/commands.mjs";
import { SKILL_PROPOSE } from "../functions/_lib/commands/staff.mjs";
import fx from "./fixtures/skill-propose.json" with { type: "json" };

const GO = "https://go.test";
let env, kv;
const ROLES = [
  ["strateg", "Strateg", "ceo", "admin"],
  ["site-lead", "Site lead", "lead", "strateg"],
  ["senior-dev", "Senior dev", "worker", "site-lead"],
];
beforeEach(async () => {
  env = await migratedEnv();
  const store = new Map();
  kv = {
    store,
    put: async (k, v, o) => void store.set(k, { v, o }),
    delete: async (k) => void store.delete(k),
  };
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
const as = (id, withKv = true) => {
  const [, name, kind] = ROLES.find((r) => r[0] === id);
  return { role: { id, name, kind, state: "active" }, callGo, env: withKv ? { ADMIN_KV: kv } : {} };
};
const propose = (id, input, withKv) => run("skill_propose", as(id, withKv), input);

test("proposal: the draft goes to KV, ceo gets a request note with the draft and the command that puts it on Drive", async () => {
  const r = await propose("senior-dev", fx.good);
  assert.ok(r.ok, r.error);
  assert.ok(!("path" in r.data), "no path in the repository: skills/ is a snapshot of Drive");
  assert.equal(r.data.ceo, "strateg");
  const saved = kv.store.get("skill:draft:senior-dev:pr-review-checklist");
  assert.equal(JSON.parse(saved.v).text, fx.good.text);
  assert.equal(saved.o.expirationTtl, SKILL_PROPOSE.ttl);
  const { notes } = (await callGo("/api/board?board=admin&limit=20")).data;
  const note = notes.find((n) => n.id === r.data.note_id);
  assert.equal(note.kind, "question");
  assert.ok(
    note.tags.includes("\u0437\u0430\u044f\u0432\u043a\u0430") && note.tags.includes("\u0434\u043b\u044f-strateg"),
  );
  assert.ok(note.text.includes("skill_add") && note.text.includes("pr-review-checklist"));
  assert.ok(note.text.includes(fx.good.reason) && note.text.includes(fx.good.text));
  assert.ok(r.summary.includes(String(r.data.note_id)));
});

test("refusal: a bad name and a name that is already a skill", async () => {
  const bad = await propose("senior-dev", { ...fx.good, name: "Bad Name" });
  assert.equal(bad.code, "skill_propose_name_invalid");
  const taken = await propose("senior-dev", { ...fx.good, name: "video-fresh-routine" });
  assert.equal(taken.code, "skill_propose_exists");
  assert.equal(kv.store.size, 0);
});

test("refusal: empty text, text over the limit, missing or long reason", async () => {
  assert.equal((await propose("senior-dev", { ...fx.good, text: "  " })).code, "skill_propose_text_required");
  const long = await propose("senior-dev", { ...fx.good, text: "x".repeat(SKILL_PROPOSE.textMax + 1) });
  assert.equal(long.code, "skill_propose_text_long");
  assert.equal((await propose("senior-dev", { ...fx.good, reason: "" })).code, "skill_propose_reason_required");
  const reason = await propose("senior-dev", { ...fx.good, reason: "x".repeat(SKILL_PROPOSE.reasonMax + 1) });
  assert.equal(reason.code, "skill_propose_reason_long");
  assert.equal(kv.store.size, 0);
});

test("refusal: no KV binding leaves nothing behind and no note", async () => {
  const r = await propose("senior-dev", fx.good, false);
  assert.equal(r.code, "skill_propose_no_storage");
  assert.equal(((await callGo("/api/board?board=admin&limit=20")).data.notes ?? []).length, 0);
});
