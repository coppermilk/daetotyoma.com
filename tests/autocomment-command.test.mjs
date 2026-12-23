// The autocomment registry command: read only, calls the social worker's /autocomment.json without log=1, the answer as is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { command } from "../functions/_lib/commands.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const SAMPLE = {
  generated_at: "2026-11-25T13:00:00.000Z",
  frames: ["{q}?"],
  questions: 12,
  repeat_days: 30,
  networks: {
    youtube: {
      connected: true,
      enabled: false,
      can_comment: false,
      commented: 0,
      used: {},
      preview: {
        video: { id: "abc" },
        action: "dry-run",
        reason: refuse("socialcomment.disabled", { network: "youtube" }),
        question: 1,
        text: "а вы как думаете: …",
      },
    },
    instagram: { connected: false },
  },
};

test("autocomment: in the registry, read permission, calls /autocomment.json and returns the answer as is", async () => {
  const c = command("autocomment");
  assert.ok(c, "the autocomment command is in COMMANDS");
  assert.equal(c.scope, "read");
  const calls = [];
  const ctx = {
    // as call() gives it: the reason of the worker comes as a code, the edge puts the phrase in
    callSocial: async (path, init) => {
      calls.push({ path, init });
      return { ok: true, status: 200, data: spoken(SAMPLE) };
    },
  };
  const r = await c.run(ctx, {});
  assert.deepEqual(
    calls.map((x) => x.path),
    ["/autocomment.json"],
    "without log=1: no log written",
  );
  assert.equal(calls[0].init, undefined, "GET only");
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, spoken(SAMPLE));
  assert.equal(
    c.summary(r.data),
    "YouTube: dry-run — выключено: enabled.youtube = false в data/comment-bank.json; Instagram: не подключена",
  );
});

test("autocomment: a worker error goes through fromSocial (ok: false with text)", async () => {
  const r = await command("autocomment").run({ callSocial: async () => ({ ok: false, status: 401, data: null }) }, {});
  assert.equal(r.ok, false);
  assert.ok(typeof r.error === "string" && r.error.length > 0);
});

// ---------- autocomment_text (task 746): an own text for a video or for the next video ----------

const ANSWER = { ok: true, network: "youtube", where: "queue", video_id: null, queued: 2, max: 5, text: "own" };
const social = (calls, answer = { ok: true, status: 200, data: ANSWER }) => ({
  callSocial: async (path, init) => {
    calls.push({ path, init });
    return answer;
  },
});

test("autocomment_text: write right, POSTs the text to the worker, no video_id key when none is given", async () => {
  const c = command("autocomment_text");
  assert.equal(c.scope, "write");
  for (const role of [
    { id: "audience-head", kind: "worker" },
    { id: "smm", kind: "worker" },
    { id: "admin", kind: "owner" },
  ]) {
    const calls = [];
    const r = await c.run({ ...social(calls), role }, { network: "youtube", text: "own" });
    assert.equal(r.ok, true, role.id);
    assert.equal(calls[0].path, "/autocomment/text");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), { network: "youtube", text: "own" });
  }
  const calls = [];
  await c.run(
    { ...social(calls), role: { id: "smm", kind: "worker" } },
    { network: "instagram", text: "t", video_id: "v1" },
  );
  assert.deepEqual(JSON.parse(calls[0].init.body), { network: "instagram", text: "t", video_id: "v1" });
});

test("autocomment_text: other roles and no role are refused before the worker is called", async () => {
  const c = command("autocomment_text");
  for (const role of [{ id: "marketer", kind: "worker" }, { id: "site-lead", kind: "lead" }, null]) {
    const calls = [];
    const r = await c.run({ ...social(calls), role }, { network: "youtube", text: "x" });
    assert.equal(r.ok, false);
    assert.equal(calls.length, 0);
  }
});

test("autocomment_text: the worker's refusal comes back as a refusal, the summary says where the text went", async () => {
  const c = command("autocomment_text");
  const refused = {
    ok: false,
    status: 400,
    data: spoken(refuse("socialcomment.text_too_long", { max: 500 })),
  };
  const r = await c.run(
    { ...social([], refused), role: { id: "smm", kind: "worker" } },
    { network: "youtube", text: "x" },
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /500/);
  assert.match(c.summary(ANSWER), /YouTube/);
  assert.match(c.summary(ANSWER), /2.*5/);
  assert.match(c.summary({ ...ANSWER, where: "video", video_id: "v1" }), /v1/);
});
