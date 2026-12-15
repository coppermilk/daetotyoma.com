// The autocomment registry command: read only, calls the social worker's /autocomment.json without log=1, the answer as is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { command } from "../functions/_lib/commands.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const SAMPLE = {
  generated_at: "2026-11-25T13:00:00.000Z",
  frame: "а вы как думаете: {q}",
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
