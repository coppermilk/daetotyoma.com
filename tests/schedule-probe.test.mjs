// Scheduled-message probe from the userbot: the schedule-probe input kind (site task 738). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, INBOX_KINDS, SCHEDULE_PROBE_CONFIG_MAX } from "../workers/go/src/inbox.mjs";

const BODY = {
  v: 1,
  horizon_days: 399,
  queue_len: 1,
  limit_config: { scheduled_limit: 100 },
  removed: 7,
  queue_after: 1,
  queue_limit: 100,
  queue_limit_exact: true,
  at: "2026-12-18T12:00:00Z",
};
const check = (body) => validateMessage({ body }, "minion2-nas", "schedule-probe");
const field = (patch) => check({ ...BODY, ...patch }).params?.field;

test("schedule-probe: machine key, the last five measurements are kept", () => {
  assert.equal(INBOX_KINDS["schedule-probe"].sender, undefined);
  assert.equal(INBOX_KINDS["schedule-probe"].history, 5);
});

test("schedule-probe: whitelisted fields go into the database, extra ones are dropped", () => {
  const r = check({ ...BODY, token: "secret", chat: "me" });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(r.message.body), { ...BODY, at: "2026-12-18T12:00:00.000Z" });
});

test("schedule-probe: null means not measured and is kept as null, not turned into 0", () => {
  const r = check({ ...BODY, horizon_days: null, queue_after: null, limit_config: null });
  assert.equal(r.ok, true);
  const body = JSON.parse(r.message.body);
  assert.deepEqual([body.horizon_days, body.queue_after, body.limit_config], [null, null, null]);
});

test("schedule-probe: a number out of range or of the wrong type is refused with the field name", () => {
  assert.equal(check({ ...BODY, horizon_days: -1 }).error, "inbox.probe_field_invalid");
  assert.equal(field({ horizon_days: -1 }), "horizon_days");
  assert.equal(field({ horizon_days: 36_501 }), "horizon_days");
  assert.equal(field({ horizon_days: undefined }), "horizon_days", "a missing field is not null");
  assert.equal(field({ queue_len: "1" }), "queue_len");
  assert.equal(field({ queue_len: null }), "queue_len", "the queue length before the probe is always known");
  assert.equal(field({ removed: 1.5 }), "removed");
  assert.equal(field({ queue_after: -3 }), "queue_after");
});

test("schedule-probe: limit_config accepts only short scalar values under plain keys", () => {
  assert.equal(field({ limit_config: [1] }), "limit_config");
  assert.equal(field({ limit_config: { a: { b: 1 } } }), "limit_config");
  assert.equal(field({ limit_config: { a: "x".repeat(81) } }), "limit_config");
  assert.equal(field({ limit_config: { "bad key": 1 } }), "limit_config");
  const many = Object.fromEntries(Array.from({ length: SCHEDULE_PROBE_CONFIG_MAX + 1 }, (_, i) => [`k${i}`, i]));
  assert.equal(field({ limit_config: many }), "limit_config");
  assert.equal(check({ ...BODY, limit_config: { on: true, n: 1.5, s: "x" } }).ok, true);
});

test("schedule-probe: the body version is required", () => {
  assert.equal(check({ ...BODY, v: 2 }).ok, false);
});

test("schedule-probe: queue_limit is kept, null and a record of an older userbot are not-measured, junk is refused", () => {
  const body = (r) => JSON.parse(r.message.body);
  const { queue_limit, queue_limit_exact, ...older } = BODY;
  const old = check(older);
  assert.equal(old.ok, true);
  assert.deepEqual([body(old).queue_limit, body(old).queue_limit_exact], [null, null]);
  assert.equal(body(check({ ...BODY, queue_limit: null, queue_limit_exact: null })).queue_limit, null);
  assert.equal(field({ queue_limit: -1 }), "queue_limit");
  assert.equal(field({ queue_limit: "100" }), "queue_limit");
  assert.equal(field({ queue_limit_exact: "yes" }), "queue_limit_exact");
});
