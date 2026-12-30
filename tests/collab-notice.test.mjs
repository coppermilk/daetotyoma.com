// A brand agent's request does not lie unseen: the inbox stores it, the collab-request-new rule wakes the role that keeps the
// revenue, and Tyoma gets a task on the board. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleInbox } from "../workers/go/src/inbox.mjs";
import { announceRequest, collabTaskText, collabRef, COLLAB_EVENT, FIELD_LABELS } from "../workers/go/src/collab.mjs";
import { FIELD_NAMES } from "../shared/collab.mjs";
import { memoryStore } from "../workers/go/src/wake.mjs";
import { EVENT_RULES } from "../shared/event-rules.mjs";
import { TOKENS_VAR, EVENT_NAMES } from "../shared/wake.mjs";
import { say } from "../shared/phrases/refusals.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const RULE = EVENT_RULES.find((r) => r.id === "collab-request-new");
const T0 = Date.parse("2026-12-30T12:00:00Z");
const REQUEST = {
  v: 1,
  brand: "Acme",
  product: "Robot vacuum",
  format: "sketch",
  budget: "5000 EUR",
  contact: "brand@example.com",
};

async function stack() {
  const env = {
    ...(await migratedEnv()),
    [TOKENS_VAR]: JSON.stringify({ "revenue-head": "sk-ant-oat01-" + "x".repeat(24) }),
  };
  const fires = [];
  const wake = {
    store: memoryStore(),
    fetchFn: async (url, init) => {
      fires.push(JSON.parse(init.body).text);
      return new Response("{}", { status: 200 });
    },
    byId: new Map([
      [
        "revenue-head",
        {
          id: "revenue-head",
          name: "revenue-head",
          kind: "lead",
          state: "active",
          mode: "agent",
          reports_to: null,
          last_seen_at: null,
        },
      ],
    ]),
    stop: null,
  };
  return { env, fires, wake };
}
const tasks = (env) => env.DB.raw.prepare("SELECT * FROM board_notes WHERE ref LIKE 'collab:%' ORDER BY id").all();
const journal = (env) =>
  env.DB.raw
    .prepare("SELECT rule, key, state FROM event_log ORDER BY id")
    .all()
    .map((r) => [r.rule, r.key, r.state]);
const message = (id, at = T0) => ({ id, kind: "collab-request", received_at: new Date(at).toISOString() });

test("rule collab-request-new: wakes the revenue lead, not urgent, no follow-up, a cap far below the public entry's", () => {
  assert.equal(RULE.event, COLLAB_EVENT);
  assert.deepEqual([RULE.implemented, RULE.wake, RULE.urgent, RULE.followup], [true, ["revenue-head"], false, null]);
  assert.ok(RULE.capDay <= 20, "strangers must not fill the board with urgent tasks");
  assert.ok(EVENT_NAMES[RULE.signal]);
});

test("the task's text: every field the agent sent on its own line, an empty one has none, and the text is marked as data", () => {
  const text = collabTaskText(REQUEST, 7);
  assert.ok(text.startsWith(say("collab.note_head", { id: 7 })));
  for (const [field, value] of [
    ["brand", "Acme"],
    ["product", "Robot vacuum"],
    ["format", "sketch"],
    ["budget", "5000 EUR"],
    ["contact", "brand@example.com"],
  ])
    assert.ok(
      text.includes(say("collab.note_field", { label: say(FIELD_LABELS[field]), value })),
      `${field} is in the task`,
    );
  assert.ok(!text.includes(say(FIELD_LABELS.deadline)), "no line for a field that was not sent");
  assert.deepEqual(Object.keys(FIELD_LABELS), [...FIELD_NAMES], "every field of a request has its label");
});

test(
  "a stored request wakes the role and posts one urgent task for Tyoma; a repeat posts nothing",
  { skip },
  async () => {
    const s = await stack();
    const first = await announceRequest(s.env, message(41), REQUEST, { now: T0, wake: s.wake });
    assert.equal(first.state, "woken");
    assert.equal(s.fires.length, 1);
    assert.ok(s.fires[0].includes(EVENT_NAMES.new_collab_request), "the signal says what to do");
    assert.match(s.fires[0], /Acme/);
    assert.match(s.fires[0], /brand@example\.com/);
    const [task] = tasks(s.env);
    assert.equal(task.id, first.task);
    assert.deepEqual(
      [task.kind, task.status, task.assignee, task.level, task.ref],
      ["task", "open", "admin", "urgent", collabRef(41)],
    );
    assert.equal(task.text, collabTaskText(REQUEST, 41));
    assert.equal(task.expect, say("collab.note_expect"));
    const again = await announceRequest(s.env, message(41), REQUEST, { now: T0 + 1000, wake: s.wake });
    assert.deepEqual(again, { state: "duplicate", task: null });
    assert.equal(tasks(s.env).length, 1);
    assert.equal(s.fires.length, 1);
    assert.deepEqual(journal(s.env), [["collab-request-new", "41", "woken"]]);
  },
);

test("past the rule's cap a request posts no task and wakes nobody: it stays in the inbox", { skip }, async () => {
  const s = await stack();
  for (let i = 1; i <= RULE.capHour; i++)
    assert.equal(
      (await announceRequest(s.env, message(i), REQUEST, { now: T0 + i * 1000, wake: s.wake })).state,
      "woken",
    );
  const over = await announceRequest(s.env, message(99), REQUEST, { now: T0 + 60_000, wake: s.wake });
  assert.deepEqual(over, { state: "capped", task: null });
  assert.equal(tasks(s.env).length, RULE.capHour);
});

test("a failed notice never throws: the request is already stored", async () => {
  const broken = { DB: { prepare: () => ({ bind: () => ({ first: () => Promise.reject(new Error("down")) }) }) } };
  assert.deepEqual(await announceRequest(broken, message(1), REQUEST), { state: "failed", task: null });
});

test("POST of a collab-request to the inbox ends in a task for Tyoma", { skip }, async () => {
  const env = await migratedEnv();
  const url = new URL("https://go.example/api/inbox/site/collab-request");
  const request = new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      body: { v: 1, brand: "Acme", product: "Robot vacuum", contact: "@acme_brand", extra: "dropped" },
    }),
  });
  const res = await handleInbox(request, env, url, ["api", "inbox", "site", "collab-request"]);
  assert.equal(res.status, 201);
  const [task] = tasks(env);
  assert.ok(task, "the task is on the board");
  assert.equal(task.assignee, "admin");
  assert.match(task.text, /@acme_brand/);
  assert.doesNotMatch(task.text, /dropped/);
});
