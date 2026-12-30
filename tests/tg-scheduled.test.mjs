// The userbot's report of the channel's native scheduled queue: the tg-scheduled input kind (site task 784). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, INBOX_KINDS, TG_SCHEDULED_MAX } from "../workers/go/src/inbox.mjs";

const BODY = {
  v: 1,
  generated_at: "2026-12-19T17:00:00Z",
  items: [{ key: "own-9cbfca11", msg_id: 501, at: "2026-12-22T09:00:00Z", head: "a warm post about the shoot" }],
  drift: [{ key: "own-868882cf", kind: "missing", detail: "" }],
  foreign: 2,
};
const check = (body) => validateMessage({ body }, "minion2-nas", "tg-scheduled");
const at = (body) => check(body).params?.at;

test("tg-scheduled: machine key, the last five reports are kept", () => {
  assert.equal(INBOX_KINDS["tg-scheduled"].sender, undefined);
  assert.equal(INBOX_KINDS["tg-scheduled"].history, 5);
});

test("tg-scheduled: whitelisted fields go into the database, extra ones are dropped", () => {
  const r = check({ ...BODY, token: "secret", items: [{ ...BODY.items[0], chat: -100 }] });
  assert.equal(r.ok, true);
  const body = JSON.parse(r.message.body);
  assert.deepEqual(body.items, [{ ...BODY.items[0], at: "2026-12-22T09:00:00.000Z" }]);
  assert.deepEqual(body.drift, [{ key: "own-868882cf", kind: "missing", detail: null }]);
  assert.equal(body.foreign, 2);
  assert.equal("token" in body, false);
});

test("tg-scheduled: an empty queue is a report too", () => {
  assert.equal(check({ ...BODY, items: [], drift: [], foreign: 0 }).ok, true);
});

test("tg-scheduled: control characters in the head are flattened and it is cut at 60", () => {
  const r = check({ ...BODY, items: [{ ...BODY.items[0], head: `a\u0000b\n${"x".repeat(200)}` }] });
  const head = JSON.parse(r.message.body).items[0].head;
  assert.equal(head.length, 60);
  assert.match(head, /^a b x+$/);
});

test("tg-scheduled: a bad item, drift kind, date or count is refused with its place", () => {
  assert.equal(at({ ...BODY, items: [{ ...BODY.items[0], key: "../x" }] }), "body.items[0]");
  assert.equal(at({ ...BODY, items: [{ ...BODY.items[0], msg_id: 0 }] }), "body.items[0]");
  assert.equal(at({ ...BODY, items: [{ ...BODY.items[0], at: "soon" }] }), "body.items[0].at");
  assert.equal(at({ ...BODY, drift: [{ key: "own-1", kind: "moved" }] }), "body.drift[0]");
  assert.equal(at({ ...BODY, foreign: -1 }), "body.foreign");
  assert.equal(check({ ...BODY, items: undefined }).error, "inbox.scheduled_list_invalid");
});

test("tg-scheduled: more than the limit of entries is refused", () => {
  const many = Array.from({ length: TG_SCHEDULED_MAX + 1 }, (_, i) => ({ ...BODY.items[0], key: `own-${i}` }));
  assert.equal(check({ ...BODY, items: many }).error, "inbox.scheduled_list_invalid");
});

test("tg-scheduled: caption, media and album drift is accepted; only the edited_in_telegram label is kept (task 844)", () => {
  const drift = ["caption", "media", "album"].map((kind, i) => ({
    key: `own-${i}`,
    kind,
    detail: "",
    label: "edited_in_telegram",
  }));
  const r = check({ ...BODY, drift: [...drift, { key: "own-9", kind: "text", label: "<b>x</b>" }] });
  assert.equal(r.ok, true);
  const out = JSON.parse(r.message.body).drift;
  assert.deepEqual(
    out.slice(0, 3).map((d) => d.label),
    ["edited_in_telegram", "edited_in_telegram", "edited_in_telegram"],
  );
  assert.equal("label" in out[3], false);
});

test("tg-scheduled: queue_head, behind and withdrawn are kept; an older report without them stays as it was", () => {
  const item = { ...BODY.items[0], queue_head: `new text\n${"y".repeat(200)}`, behind: true };
  const r = check({
    ...BODY,
    items: [item, { ...BODY.items[0], key: "own-gone", queue_head: "" }, { ...BODY.items[0], key: "own-old" }],
    drift: [
      { key: "own-1", kind: "text", detail: "", label: "edited_in_telegram", withdrawn: true },
      { key: "own-2", kind: "text", detail: "", withdrawn: "yes" },
    ],
  });
  assert.equal(r.ok, true);
  const body = JSON.parse(r.message.body);
  assert.equal(body.items[0].queue_head.length, 60);
  assert.match(body.items[0].queue_head, /^new text y+$/);
  assert.equal(body.items[0].behind, true);
  assert.equal(body.items[1].queue_head, "", "the message is not in the queue");
  assert.equal("behind" in body.items[1], false);
  assert.equal("queue_head" in body.items[2], false, "an older userbot does not say");
  assert.deepEqual(
    body.drift.map((d) => d.withdrawn),
    [true, undefined],
  );
});

test("tg-scheduled: a behind that is not true and a queue_head that is not a string are dropped", () => {
  const r = check({ ...BODY, items: [{ ...BODY.items[0], queue_head: 7, behind: "true" }] });
  assert.deepEqual(JSON.parse(r.message.body).items, [{ ...BODY.items[0], at: "2026-12-22T09:00:00.000Z" }]);
});
