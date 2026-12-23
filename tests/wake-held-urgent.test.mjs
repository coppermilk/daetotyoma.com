// A deferred urgent signal: a video came out at 17:00 UTC, the run stop held the role until 22:30, and then the backlog lost
// the urgency and ran into quiet hours — the run went at 06:00 UTC. Urgent stays urgent in the backlog until a day passes. No network or database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatch, sweep, memoryStore } from "../workers/go/src/wake.mjs";
import { ROUTINES, TOKENS_VAR } from "../shared/wake.mjs";
import { urgentWindowMin, URGENT_HELD_MIN } from "../shared/event-rules.mjs";

const TOK = "sk-ant-oat01-" + "h".repeat(24);
Object.assign(ROUTINES, { "audience-head": "trig_hhhhh1" });
const env = { [TOKENS_VAR]: JSON.stringify({ "audience-head": TOK }), WAKE_QUIET: "23-7" };
const ROLE = {
  id: "audience-head",
  name: "a",
  kind: "lead",
  state: "active",
  mode: "agent",
  reports_to: "strateg",
  last_seen_at: null,
};
const MIN = 60_000;
const T0 = Date.parse("2026-12-14T17:00:48Z");
const video = (o = {}) => ({
  role: "audience-head",
  event: "fresh_video",
  note: null,
  key: "video-fresh:instagram:1",
  info: "ролик",
  at: T0,
  from: null,
  urgent: true,
  fresh: true,
  ...o,
});

async function day({ stopUntilMin, order = 0 }) {
  const store = memoryStore(),
    fires = [];
  const fetchFn = async () => (fires.push(1), { ok: true, status: 200 });
  const base = { store, fetchFn, roles: [ROLE], byId: new Map([[ROLE.id, ROLE]]) };
  const first = await dispatch(env, [video()], { ...base, now: T0, stop: { reason: "limit" } });
  const sentAt = [];
  for (let m = 15; m <= 780 && !fires.length; m += 15) {
    const stop = m < stopUntilMin ? { reason: "limit" } : null;
    await sweep(env, { ...base, now: T0 + m * MIN, tasks: [], force: true, stop });
    if (fires.length) sentAt.push(m);
  }
  return { first: first[0].state, sentAt: sentAt[0] ?? null };
}

test("14.12: a stop until 22:30 UTC — the role is woken on the first sweep after the reset, not in the morning at 06:00", async () => {
  const r = await day({ stopUntilMin: 330 });
  assert.equal(r.first, "deferred");
  assert.equal(r.sentAt, 330, "22:30 UTC = T0 + 330 min");
});

test("a stop shorter than quiet hours: the role is woken on the first sweep after the reset", async () => {
  assert.equal((await day({ stopUntilMin: 30 })).sentAt, 30);
});

test("a non-urgent signal in the backlog still waits for the morning: quiet hours are not cancelled", async () => {
  const store = memoryStore(),
    fires = [];
  const fetchFn = async () => (fires.push(1), { ok: true, status: 200 });
  const base = { store, fetchFn, roles: [ROLE], byId: new Map([[ROLE.id, ROLE]]) };
  const night = Date.parse("2026-12-14T22:30:00Z");
  await dispatch(env, [{ ...video({ event: "reply", note: 7, at: night }), urgent: false, fresh: false }], {
    ...base,
    now: night,
    stop: { reason: "limit" },
  });
  await sweep(env, { ...base, now: night + 15 * MIN, tasks: [], force: true, stop: null });
  assert.equal(fires.length, 0);
});

test("only a signal of an urgent rule stays urgent, and only for a day", () => {
  assert.equal(urgentWindowMin("fresh_video"), URGENT_HELD_MIN);
  assert.equal(urgentWindowMin("fresh_video_late"), URGENT_HELD_MIN);
  assert.equal(urgentWindowMin("new_tg_draft"), 0);
  assert.equal(urgentWindowMin("reply"), 0);
});
