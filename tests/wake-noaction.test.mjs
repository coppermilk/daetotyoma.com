// The «no action needed» tag (task 779): a reply carrying it is held without a signal; a queue signal never points at a task
// whose start is in the future. No network or database. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { eventsFor, queueEvent, dispatch, memoryStore, NO_ACTION_TAG } from "../workers/go/src/wake.mjs";
import { ROUTINES, TOKENS_VAR } from "../shared/wake.mjs";

Object.assign(ROUTINES, { dev: "trig_nnnnn1" });
const R = (id, kind, extra = {}) => [
  id,
  { id, name: id, kind, state: "active", mode: "agent", reports_to: null, last_seen_at: null, ...extra },
];
const roles = new Map([
  R("ceo", "ceo"),
  R("lead", "lead", { reports_to: "ceo" }),
  R("dev", "worker", { reports_to: "lead" }),
]);
const root = {
  id: 5,
  kind: "task",
  status: "doing",
  parent_id: null,
  role: "lead",
  assignee: "dev",
  tags: [],
  level: null,
};
const reply = (tags, role = "lead") => ({ id: 9, kind: "note", parent_id: 5, role, tags, text: "ok", level: null });
const TODAY = "2026-12-19";
const run = (note, actor = note.role) =>
  eventsFor({ action: "create", note, root, actor, today: TODAY }, roles).map(
    (e) => `${e.role}:${e.event}:${!!e.hold}`,
  );
const ADDR = "\u0434\u043b\u044f-dev";

test("tag is defined in one place and is a valid board tag", () => {
  assert.match(NO_ACTION_TAG, /^[\p{L}\p{N}_-]{1,24}$/u);
});

test("a reply to the assignee of a task in work: without the tag wakes at once, with the tag is held", () => {
  assert.deepEqual(run(reply([])), ["dev:reply:false"]);
  assert.deepEqual(run(reply([NO_ACTION_TAG])), ["dev:reply:true"]);
});

test("the tag does not silence an address tag or a mention", () => {
  assert.ok(run(reply([NO_ACTION_TAG, ADDR])).includes("dev:request:false"));
  const mention = { ...reply([NO_ACTION_TAG]), text: "@dev see this" };
  assert.ok(run(mention).includes("dev:mention:false"));
});

test("task_assigned after a tagged reply still wakes; a task is never silenced by the tag", () => {
  const t = {
    id: 10,
    kind: "task",
    status: "open",
    parent_id: 5,
    role: "lead",
    assignee: "dev",
    tags: [NO_ACTION_TAG],
    level: null,
  };
  assert.ok(run(t).includes("dev:task_assigned:false"));
});

test("dispatch: a held tagged reply sends nothing and leaves a held row; the next real signal goes", async () => {
  const store = memoryStore();
  const calls = [];
  const fetchFn = async (url) => (calls.push(url), { ok: true, status: 200 });
  const env = { [TOKENS_VAR]: JSON.stringify({ dev: "sk-ant-oat01-" + "n".repeat(24) }), WAKE_QUIET: "off" };
  const now = Date.parse("2026-12-19T10:00:00Z");
  const held = eventsFor({ action: "create", note: reply([NO_ACTION_TAG]), root, actor: "lead", today: TODAY }, roles);
  const [r1] = await dispatch(env, held, { store, fetchFn, byId: roles, now });
  assert.equal(r1.state, "held");
  assert.equal(calls.length, 0);
  assert.equal(store.rows.filter((x) => x.state === "held").length, 1);
  const task2 = {
    id: 11,
    kind: "task",
    status: "open",
    parent_id: null,
    role: "lead",
    assignee: "dev",
    tags: [],
    level: null,
  };
  const assigned = eventsFor({ action: "create", note: task2, actor: "lead", today: TODAY }, roles);
  await dispatch(env, assigned, { store, fetchFn, byId: roles, now: now + 1000 });
  assert.equal(calls.length, 1);
});

test("queueEvent: a task with a future start is not in the queue; on its start day it is", () => {
  const t = {
    id: 1,
    kind: "task",
    status: "doing",
    assignee: "dev",
    role: "lead",
    start: "2026-12-22",
    due: "2026-12-30",
  };
  assert.equal(queueEvent("dev", [t], TODAY), null);
  assert.equal(queueEvent("dev", [t], "2026-12-22")?.note, 1);
});
