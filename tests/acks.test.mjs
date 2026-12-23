// Tyoma's "acknowledged" and "closed" marks (functions/_lib/acks.mjs): one store for Today alerts and Queue errors.
// A number — acknowledged until that time (for a day); { closed, sig } — closed while the cause fingerprint stays the same
// and CLOSE_MS has not passed. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACKS_KEY, ACK_MS, CLOSE_MS, isHidden, pruneAcks, readAcks, setMark } from "../functions/_lib/acks.mjs";
import * as today from "../functions/_lib/today.mjs";
import { t } from "../shared/phrases/admin.mjs";

const NOW = Date.parse("2026-12-08T16:07:00Z");
/** Fake site storage: a Map of strings, like KV (get with type "json" parses the value). */
const fakeKv = (store = new Map()) => ({
  store,
  puts: [],
  async get(k, type) {
    return store.has(k) ? (type === "json" ? JSON.parse(store.get(k)) : store.get(k)) : null;
  },
  async put(k, v, opts) {
    this.puts.push([k, opts]);
    store.set(k, v);
  },
});
const saved = (kv) => JSON.parse(kv.store.get(ACKS_KEY));

test("terms and key: acknowledged for a day, closed for at most 90 days; today.mjs exports the same names", () => {
  assert.deepEqual([ACKS_KEY, ACK_MS, CLOSE_MS], ["today:acks", 24 * 3_600_000, 90 * 86_400_000]);
  assert.deepEqual(
    [today.ACKS_KEY, today.ACK_MS, today.pruneAcks, today.readAcks],
    [ACKS_KEY, ACK_MS, pruneAcks, readAcks],
    "Today's re-export gives the same values and functions, not copies",
  );
});

test("isHidden, a numeric mark (acknowledged): hides until its time, the reason fingerprint does not matter", () => {
  assert.equal(isHidden(NOW + 1, "", NOW), true, "the term is not over yet");
  assert.equal(isHidden(NOW + ACK_MS, "любая причина", NOW), true, "an acknowledgement holds even with a new reason");
  assert.equal(isHidden(NOW, "", NOW), false, "exactly at the term it is visible");
  assert.equal(isHidden(NOW - 1, "", NOW), false, "the term is over");
  for (const none of [undefined, null, 0, "", "да", true])
    assert.equal(isHidden(none, "", NOW), false, `no mark or not a mark: ${JSON.stringify(none)}`);
});

test("isHidden, a mark { closed, sig } (closed): hides while the reason fingerprint is the same; a new reason or an expired term shows it again", () => {
  const mark = { closed: NOW - 3_600_000, sig: "2026-12-08T10:00:00Z" };
  assert.equal(isHidden(mark, "2026-12-08T10:00:00Z", NOW), true, "same reason: hidden");
  assert.equal(isHidden(mark, "2026-12-08T15:00:00Z", NOW), false, "the reason changed: the row comes back by itself");
  assert.equal(isHidden(mark, "", NOW), false);
  assert.equal(isHidden(mark, undefined, NOW), false, "no fingerprint is not the same reason");
  assert.equal(
    isHidden({ closed: NOW, sig: "" }, undefined, NOW),
    true,
    "closed without a fingerprint hides a row without a fingerprint",
  );
  assert.equal(isHidden({ closed: NOW, sig: "" }, "x", NOW), false);
  // expiry: a forgotten mark does not hide a failure forever
  assert.equal(
    isHidden({ closed: NOW - CLOSE_MS + 1, sig: "s" }, "s", NOW),
    true,
    "a millisecond before the term: still hidden",
  );
  assert.equal(
    isHidden({ closed: NOW - CLOSE_MS, sig: "s" }, "s", NOW),
    false,
    "older than CLOSE_MS: visible though the reason is the same",
  );
  assert.equal(isHidden({ closed: NOW - CLOSE_MS - 86_400_000, sig: "s" }, "s", NOW), false);
  // the fingerprint is compared the way it is written: at most 160 characters
  const long = "я".repeat(400);
  assert.equal(isHidden({ closed: NOW, sig: long.slice(0, 160) }, long, NOW), true);
  assert.equal(isHidden({ closed: NOW, sig: 7 }, "7", NOW), true, "the fingerprint is a string");
  assert.equal(isHidden({ sig: "s" }, "s", NOW), false, "without a close time it is not a mark");
  assert.equal(isHidden({}, "", NOW), false);
});

test("pruneAcks: expired acknowledged and closed marks, foreign keys and garbage are not kept", () => {
  const acks = {
    "feed:fresh": NOW + 1,
    "feed:old": NOW - 1,
    "feed:now": NOW,
    "queue:video:a1": { closed: NOW - 1000, sig: "2026-12-03T16:00:00Z" },
    "queue:video:a2": { closed: NOW - CLOSE_MS, sig: "s" },
    "queue:video:a3": { closed: NOW - CLOSE_MS + 1, sig: "" },
    "version:site:failed": { sig: "abc1234" },
    "conn:tiktok:expired": "да",
    "conn:x:off": null,
    "<x>": NOW + 1,
    "без-двоеточия": NOW + 1,
    [`feed:${"a".repeat(121)}`]: NOW + 1,
  };
  assert.deepEqual(pruneAcks(acks, NOW), {
    "feed:fresh": NOW + 1,
    "queue:video:a1": { closed: NOW - 1000, sig: "2026-12-03T16:00:00Z" },
    "queue:video:a3": { closed: NOW - CLOSE_MS + 1, sig: "" },
  });
  assert.deepEqual([pruneAcks(undefined, NOW), pruneAcks(null, NOW), pruneAcks({}, NOW)], [{}, {}, {}]);
  assert.deepEqual(
    pruneAcks({ [`feed:${"a".repeat(120)}`]: NOW + 1 }, NOW),
    { [`feed:${"a".repeat(120)}`]: NOW + 1 },
    "a key of up to 120 characters after the colon is fine",
  );
  const kept = pruneAcks(acks, NOW);
  for (const [k, m] of Object.entries(acks))
    assert.equal(
      k in kept,
      isHidden(m, m?.sig, NOW) && /^[a-z]+:[\w.:-]{1,120}$/i.test(k),
      `exactly what still hides a row stays: ${k}`,
    );
});

test("setMark and readAcks: acknowledge for a day, close with a reason fingerprint, restore — in one storage key", async () => {
  // setMark reads storage through readAcks, which drops expired marks by the real clock: mark times are relative to now, not fixed
  const kv = fakeKv(),
    env = { ADMIN_KV: kv },
    t1 = Date.now();
  assert.deepEqual(await readAcks(env), {}, "empty storage: no marks");
  // ack: a number, "acknowledged until"
  assert.equal(await setMark(env, "feed:fresh", "ack", { now: t1 }), t("today.ackDay"));
  assert.deepEqual(saved(kv), { "feed:fresh": t1 + ACK_MS });
  // close: { closed, sig }; the previous mark stays
  assert.equal(
    await setMark(env, "queue:video:a1", "close", { sig: "2026-12-03T16:00:00Z", now: t1 }),
    t("today.ackClosed"),
  );
  assert.deepEqual(saved(kv), {
    "feed:fresh": t1 + ACK_MS,
    "queue:video:a1": { closed: t1, sig: "2026-12-03T16:00:00Z" },
  });
  assert.deepEqual([...kv.store.keys()], [ACKS_KEY], "everything in one key");
  assert.deepEqual(
    kv.puts.at(-1),
    [ACKS_KEY, { expirationTtl: CLOSE_MS / 1000 }],
    "the key lives no longer than the close term",
  );
  // reading: readAcks drops expired marks by the real clock, so marks for reading are set relative to now
  const live = fakeKv(),
    liveEnv = { ADMIN_KV: live },
    t0 = Date.now();
  await setMark(liveEnv, "feed:fresh", "ack", { now: t0 });
  await setMark(liveEnv, "queue:video:a1", "close", { sig: "причина", now: t0 });
  const read = await readAcks(liveEnv);
  assert.deepEqual(
    read,
    { "feed:fresh": t0 + ACK_MS, "queue:video:a1": { closed: t0, sig: "причина" } },
    "readAcks returns both marks as written",
  );
  assert.ok(
    isHidden(read["feed:fresh"], "", t0) &&
      isHidden(read["queue:video:a1"], "причина", t0) &&
      !isHidden(read["queue:video:a1"], "другая причина", t0),
  );
  // closing over "acknowledged" and back — the mark is replaced, not accumulated
  await setMark(liveEnv, "feed:fresh", "close", { sig: "x", now: t0 });
  assert.deepEqual((await readAcks(liveEnv))["feed:fresh"], { closed: t0, sig: "x" });
  await setMark(liveEnv, "feed:fresh", "ack", { now: t0 });
  assert.equal((await readAcks(liveEnv))["feed:fresh"], t0 + ACK_MS);
  // open: undo — the mark is removed, the neighbouring one is intact
  assert.equal(await setMark(liveEnv, "queue:video:a1", "open"), t("today.ackReopened"));
  assert.deepEqual(await readAcks(liveEnv), { "feed:fresh": t0 + ACK_MS });
  assert.equal(await setMark(liveEnv, "feed:fresh", "open"), t("today.ackReopened"));
  assert.deepEqual([await readAcks(liveEnv), JSON.parse(live.store.get(ACKS_KEY))], [{}, {}]);
  assert.equal(
    await setMark(liveEnv, "feed:none", "open"),
    t("today.ackReopened"),
    "restoring what is not there is not an error",
  );
  // the fingerprint is cut to 160 characters; no fingerprint — an empty string
  await setMark(liveEnv, "publish:a1", "close", { sig: "я".repeat(400), now: t0 });
  await setMark(liveEnv, "publish:a2", "close", { now: t0 });
  assert.deepEqual(await readAcks(liveEnv), {
    "publish:a1": { closed: t0, sig: "я".repeat(160) },
    "publish:a2": { closed: t0, sig: "" },
  });
});

test("setMark and readAcks: expired marks are not read and are pruned on write; a foreign key and missing storage answer in words, without writing", async () => {
  const t0 = Date.now();
  const kv = fakeKv(
      new Map([
        [
          ACKS_KEY,
          JSON.stringify({
            "feed:old": t0 - 1,
            "queue:video:old": { closed: t0 - CLOSE_MS - 1, sig: "s" },
            "feed:fresh": t0 + 60_000,
            "<x>": t0 + 60_000,
          }),
        ],
      ]),
    ),
    env = { ADMIN_KV: kv };
  assert.deepEqual(await readAcks(env), { "feed:fresh": t0 + 60_000 }, "only valid marks are read");
  await setMark(env, "publish:a1", "close", { sig: "s", now: t0 });
  assert.deepEqual(
    saved(kv),
    { "feed:fresh": t0 + 60_000, "publish:a1": { closed: t0, sig: "s" } },
    "the expired tail is not kept on write",
  );
  const before = kv.store.get(ACKS_KEY),
    puts = kv.puts.length;
  for (const bad of ["", "<script>", "без-двоеточия", "feed:", ":x", "feed:a b", undefined, null]) {
    for (const mode of ["ack", "close", "open"])
      assert.equal(await setMark(env, bad, mode, { sig: "s" }), t("today.ackNoRow"), `${mode}: ${JSON.stringify(bad)}`);
  }
  assert.deepEqual([kv.store.get(ACKS_KEY), kv.puts.length], [before, puts], "a foreign key writes nothing");
  for (const none of [{}, undefined, null])
    assert.equal(await setMark(none, "feed:fresh", "ack"), t("today.ackNoStorage"));
  assert.deepEqual([await readAcks({}), await readAcks(undefined)], [{}, {}], "without storage: no marks, not a crash");
  assert.deepEqual(
    await readAcks({
      ADMIN_KV: {
        get: async () => {
          throw new Error("KV unavailable");
        },
      },
    }),
    {},
    "storage did not answer: no marks",
  );
  assert.deepEqual(await readAcks({ ADMIN_KV: fakeKv(new Map([[ACKS_KEY, "null"]])) }), {});
});
