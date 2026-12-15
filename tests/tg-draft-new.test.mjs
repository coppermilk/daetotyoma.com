// A new draft from Tyoma in @draft_tg: the tg_draft_new event wakes audience-head, start shows "Tyoma's drafts: N, new: M".
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { newDraftEvents, handleInbox } from "../workers/go/src/inbox.mjs";
import { emit } from "../workers/go/src/events.mjs";
import { memoryStore } from "../workers/go/src/wake.mjs";
import { EVENT_RULES } from "../shared/event-rules.mjs";
import { TOKENS_VAR, wakeText } from "../shared/wake.mjs";
import { command } from "../functions/_lib/commands.mjs";
import { t } from "../shared/phrases/admin.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const MIN = 60_000;
const T0 = Date.parse("2026-12-14T12:00:00Z");
const M = (msg_id, o = {}) => ({
  msg_id,
  at: new Date(T0 - 5 * MIN).toISOString(),
  text: "кринж",
  media: false,
  grouped_id: null,
  ...o,
});
const file = (...messages) => ({ v: 1, generated_at: new Date(T0).toISOString(), messages });

test("newDraftEvents: new ones are only messages that were not in the previous file; an album is one event", () => {
  assert.deepEqual(
    newDraftEvents(file(M(1), M(2)), file(M(1), M(2), M(3), M(4)), "r").map((e) => e.msg_id),
    ["3", "4"],
  );
  assert.deepEqual(newDraftEvents(file(M(1)), file(M(1)), "r"), [], "the same file — nothing new");
  assert.deepEqual(newDraftEvents(file(M(1)), file(), "r"), [], "an empty channel — nothing new");
  // an album of three frames: one event, msg_id — of the first frame
  const album = [M(11, { grouped_id: "5" }), M(12, { grouped_id: "5" }), M(13, { grouped_id: "5" })];
  assert.deepEqual(
    newDraftEvents(file(M(1)), file(M(1), ...album), "r").map((e) => e.msg_id),
    ["11"],
  );
  // an album frame arrived later: the album was already announced — not new
  assert.deepEqual(newDraftEvents(file(M(11, { grouped_id: "5" })), file(...album), "r"), []);
  // no previous file — all count as new; no time in the message — the file's receive time
  assert.deepEqual(newDraftEvents(null, file(M(7, { at: null })), "2026-12-14T12:00:01.000Z"), [
    { msg_id: "7", at: "2026-12-14T12:00:01.000Z" },
  ]);
});

test("rule tg-draft-new: wakes audience-head, not urgent, no review", () => {
  const rule = EVENT_RULES.find((r) => r.id === "tg-draft-new");
  assert.equal(rule.event, "tg_draft_new");
  assert.deepEqual([rule.implemented, rule.wake, rule.urgent, rule.followup], [true, ["audience-head"], false, null]);
});

const role = (id, kind = "worker") => [
  id,
  { id, name: id, kind, state: "active", mode: "agent", reports_to: null, last_seen_at: null },
];
async function stack() {
  const env = {
    ...(await migratedEnv()),
    [TOKENS_VAR]: JSON.stringify({ "audience-head": "sk-ant-oat01-" + "x".repeat(24) }),
    WAKE_QUIET: "23-7",
  };
  const fires = [];
  const wake = {
    store: memoryStore(),
    fetchFn: async (url, init) => {
      fires.push(JSON.parse(init.body).text);
      return new Response("{}", { status: 200 });
    },
    byId: new Map([role("audience-head", "lead")]),
    stop: null,
  };
  return { env, fires, emit: (p, now = T0) => emit(env, "tg_draft_new", p, { now, wake }) };
}
const rows = (env) => env.DB.raw.prepare("SELECT * FROM event_log ORDER BY id").all();

test(
  "tg_draft_new → a signal to audience-head with the draft number; the same draft does not wake a second time",
  { skip },
  async () => {
    const s = await stack();
    const p = { msg_id: "41", at: new Date(T0 - 5 * MIN).toISOString() };
    const res = await s.emit(p);
    assert.equal(res.results[0].state, "woken");
    assert.equal(s.fires.length, 1);
    assert.match(s.fires[0], /новый черновик Тёмы/);
    assert.match(s.fires[0], /черновик Тёмы 41 в @draft_tg/);
    assert.equal((await s.emit(p)).results[0].state, "duplicate");
    assert.equal(s.fires.length, 1);
    assert.deepEqual(
      rows(s.env).map((r) => [r.rule, r.key, r.state]),
      [["tg-draft-new", "41", "woken"]],
    );
    assert.ok(wakeText);
  },
);

test(
  "a draft older than a day does not wake: the first file after a break does not raise the role over old ones",
  { skip },
  async () => {
    const s = await stack();
    const old = { msg_id: "5", at: new Date(T0 - 25 * 60 * MIN).toISOString() };
    assert.equal((await s.emit(old)).results[0].state, "stale");
    assert.equal(s.fires.length, 0);
  },
);

test("rule cap: more than 4 drafts an hour — capped, the rest do not wake", { skip }, async () => {
  const s = await stack();
  const states = [];
  for (let i = 1; i <= 6; i++)
    states.push((await s.emit({ msg_id: String(i), at: new Date(T0 - MIN).toISOString() })).results[0].state);
  assert.deepEqual(states, ["woken", "woken", "woken", "woken", "capped", "capped"]);
  assert.ok(
    s.fires.length >= 1 && s.fires.length <= 4,
    "over the cap the role is not woken; a non-urgent event respects the pause between runs",
  );
});

test(
  "the PUT /api/inbox/<project>/tg-drafts entry: a new file writes a line to the event log, a repeat of the same file does not",
  { skip },
  async () => {
    const env = { ...(await migratedEnv()) };
    const put = (messages) =>
      handleInbox(
        new Request("https://go.test/api/inbox/minion2-nas/tg-drafts", {
          method: "PUT",
          body: JSON.stringify({ body: { v: 1, generated_at: new Date().toISOString(), messages } }),
        }),
        env,
        new URL("https://go.test/api/inbox/minion2-nas/tg-drafts"),
        ["api", "inbox", "minion2-nas", "tg-drafts"],
      );
    const fresh = (id) => M(id, { at: new Date().toISOString() });
    assert.equal((await put([fresh(1)])).status, 201);
    assert.deepEqual(
      rows(env).map((r) => r.key),
      ["1"],
    );
    assert.equal((await put([fresh(1)])).status, 201);
    assert.equal(rows(env).length, 1, "the same file — no new draft");
    assert.equal((await put([fresh(1), fresh(2)])).status, 201);
    assert.deepEqual(
      rows(env).map((r) => r.key),
      ["1", "2"],
    );
  },
);

const GO = (history, model) => ({
  callGo: async (path) => {
    if (path === "/api/inbox/tg-drafts?limit=1") return { ok: true, status: 200, data: { history } };
    if (path === "/api/tg-posts") return model;
    throw new Error(`extra call ${path}`);
  },
  role: { id: "audience-head", name: "a", kind: "lead" },
});
const stored = (...messages) => [{ body: file(...messages), received_at: "2026-12-14T12:01:00.000Z" }];
const OK = (data) => ({ ok: true, status: 200, data });
const { draftsDigest } = await import("../functions/_lib/commands/core.mjs");

test('start: "Tyoma\'s drafts: N, new: M" — new ones are those whose msg_id is not in posts (waiting and decided)', async () => {
  const model = OK({ drafts: [{ draft: { msg_id: 1 } }], decided: [{ draft: { msg_id: 2 } }, { draft: null }] });
  const d = await draftsDigest(GO(stored(M(1), M(2), M(3), M(4)), model));
  assert.equal(d.line, t("start.draftsLine", { total: 4, fresh: 2 }));
  assert.deepEqual([d.total, d.new], [4, 2]);
  assert.equal(
    (await draftsDigest(GO(stored(), OK({ drafts: [], decided: [] })))).line,
    t("start.draftsLine", { total: 0, fresh: 0 }),
  );
});

test('start: no file from the NAS yet — "no data: the file did not come", no numbers; the worker did not answer — no numbers either', async () => {
  const none = await draftsDigest(GO([], OK({ drafts: [], decided: [] })));
  assert.deepEqual([none.line, none.total, none.new], [t("start.draftsNoFile"), null, null]);
  const down = await draftsDigest({
    callGo: async () => ({ ok: false, status: 502, data: null }),
    role: { id: "audience-head" },
  });
  assert.match(down.line, /^нет данных: /);
  assert.equal(down.total, null);
  const noPosts = await draftsDigest(GO(stored(M(1)), { ok: false, status: 502, data: null }));
  assert.match(noPosts.line, /^нет данных: /);
});

test("start: the drafts line only for roles the event wakes; in the summary — after the threads", async () => {
  const start = command("start");
  const base = {
    since: "2026-12-14T12:00:00.000Z",
    threads: [],
    memo: "x",
    counts: {},
    drafts: { line: "черновиков Тёмы: 3, новых: 1" },
  };
  assert.match(start.summary(base), /; черновиков Тёмы: 3, новых: 1/);
  assert.doesNotMatch(start.summary({ ...base, drafts: undefined }), /черновиков/);
});
