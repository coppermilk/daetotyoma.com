// The start command: the same catchup, but compact — the queue as a line, threads of wake events (task, parent, last replies)
// without service fields, the brief and skills only when the hash changes. catchup does not change. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS, START_LIMITS, queueLine, briefHash } from "../functions/_lib/commands.mjs";

const start = COMMANDS.find((c) => c.name === "start");
const catchup = COMMANDS.find((c) => c.name === "catchup");
const long = (n) => "а".repeat(n);
const GO = {
  role: "astro-dev",
  since: "2026-12-01T11:00:00.000Z",
  read_until: "2026-12-01T11:00:00.000Z",
  generated_at: "2026-12-01T11:04:00.000Z",
  marked: true,
  note: "служебное",
  memo: { id: 1, text: "в работе №376", updated_at: "2026-12-01T10:00:00Z" },
  counts: { queue: 2, overdue: 1, review: 0, handed: 1, replies: 1, events: 2 },
  queue: {
    items: [
      {
        no: 376,
        id: 1585,
        status: "doing",
        title: "Разработчику Astro · команда start",
        due: "2026-12-03",
        from: "site-lead",
      },
      {
        no: 343,
        id: 1362,
        status: "open",
        title: "x",
        due: "2026-11-30",
        start: "2026-11-29",
        overdue: true,
        returns: 1,
        from: "site-lead",
      },
    ],
    more: 0,
  },
  review: { items: [], more: 0 },
  handed: {
    items: [{ no: 377, id: 1586, title: "Разработчику Astro · SEO /media-kit/", since: "2026-12-01T11:03:46.814Z" }],
    more: 0,
  },
  replies: {
    items: [
      {
        id: 9,
        thread: 1585,
        no: 376,
        from: "site-lead",
        kind: "note",
        at: "2026-12-01T11:01:00.000Z",
        text: "уточнение",
      },
    ],
    more: 0,
  },
  events: {
    items: [
      { event: "queue", id: 1585, at: "2026-12-01T11:04:00.188Z", no: 376 },
      { event: "reply", id: 1585, at: "2026-12-01T11:04:01.000Z", no: 376 },
    ],
    more: 0,
  },
  brief: { text: "Ты — Разработчик Astro", by: "admin", at: "2026-11-28T20:00:00.000Z" },
};
const note = (o) => ({
  board: "admin",
  tags: [],
  source: "post",
  ups: 0,
  downs: 0,
  score: 0,
  hidden: false,
  country: "US",
  updated_at: "x",
  archived: false,
  returns: 0,
  ...o,
});
const THREADS = {
  1585: {
    note: note({
      id: 1585,
      task_no: 376,
      kind: "task",
      status: "doing",
      parent_id: 1310,
      role: "site-lead",
      assignee: "astro-dev",
      due: "2026-12-03",
      level: "week",
      expect: "PR Ready",
      metric: "знаков · 9921 · ≤3000",
      estimate: "2 прогона",
      created_at: "2026-12-01T10:49:21.721Z",
      text: long(2000),
    }),
    replies: [1, 2, 3, 4, 5].map((i) =>
      note({
        id: 1600 + i,
        kind: "note",
        role: "site-lead",
        parent_id: 1585,
        created_at: `2026-12-01T11:0${i}:00.000Z`,
        text: `ответ ${i} ${long(600)}`,
      }),
    ),
    refs: {},
  },
  1310: {
    note: note({
      id: 1310,
      task_no: 315,
      kind: "task",
      status: "approved",
      role: "strateg",
      assignee: "site-lead",
      level: "normal",
      created_at: "2026-12-01T06:07:02.307Z",
      text: long(900),
    }),
    replies: Array.from({ length: 30 }, (_, i) => note({ id: 2000 + i, kind: "report", text: long(1000) })),
    refs: {},
  },
};
const calls = [];
const ctx = (extra = {}) => ({
  role: { id: "astro-dev", kind: "worker", skills: ["weekly-report"] },
  client: { ua: "claude-code/2.1" },
  callGo: async (p) => {
    calls.push(p);
    if (p.startsWith("/api/board/catchup")) return { ok: true, status: 200, data: structuredClone(GO) };
    const id = p.match(/^\/api\/board\/(\d+)/)?.[1];
    return THREADS[id]
      ? { ok: true, status: 200, data: structuredClone(THREADS[id]) }
      : { ok: false, status: 404, data: { error: "not found" } };
  },
  assets: async () => ({ docs: { team: { text: "# Регламент" } } }),
  ...extra,
});

test("start: in the registry, read-only, input is prompt_version, rules_hash, brief_hash, map_hash", () => {
  assert.ok(start && start.scope === "read");
  assert.deepEqual(Object.keys(start.input.properties).sort(), [
    "brief_hash",
    "map_hash",
    "prompt_version",
    "rules_hash",
  ]);
  assert.ok(catchup, "catchup stays");
});

test("start: the queue as a line, event threads without service fields, the mark as in catchup", async () => {
  calls.length = 0;
  const r = await start.run(ctx(), { prompt_version: "3" });
  assert.ok(r.ok, r.error);
  const d = r.data;
  assert.ok(calls[0].includes("/api/board/catchup?role=astro-dev&mark=1"), "the same read_until mark");
  assert.equal(d.queue, "№376 doing до 12-03; №343 open до 11-30 с 11-29 просрочена возвратов 1");
  assert.equal(queueLine(GO.queue.items[0]), "№376 doing до 12-03");
  assert.deepEqual(d.handed, ["№377 «SEO /media-kit/»"]);
  assert.equal(d.events, "queue №376 2026-12-01T11:04; reply №376 2026-12-01T11:04");
  assert.equal(d.memo, "в работе №376");
  assert.equal(d.threads.length, 1, "one note in two events is one thread");
  const t = d.threads[0];
  assert.equal(t.no, 376);
  assert.equal(t.expect, "PR Ready");
  assert.equal(t.metric, "знаков · 9921 · ≤3000");
  assert.equal(t.estimate, "2 прогона");
  assert.ok(!("assignee" in t), "the assignee is me: not repeated");
  assert.equal([...t.text].length, START_LIMITS.text);
  assert.equal(t.parent.no, 315);
  assert.equal(t.parent.assignee, "site-lead");
  assert.ok(!("level" in t.parent), "normal is omitted");
  assert.equal([...t.parent.text].length, START_LIMITS.parent);
  assert.deepEqual(
    t.replies.map((x) => x.id),
    [1603, 1604, 1605],
    "the last replies",
  );
  assert.equal(t.replies_more, 2);
  for (const k of [
    "board",
    "tags",
    "source",
    "ups",
    "downs",
    "score",
    "hidden",
    "country",
    "updated_at",
    "archived",
    "returns",
    "refs",
  ]) {
    assert.ok(!(k in t) && !(k in t.parent) && !(k in t.replies[0]), `service field ${k}`);
  }
  for (const k of ["read_until", "generated_at", "marked"]) assert.ok(!(k in d), `service field ${k}`);
  assert.ok(!("transport" in d), "native client: omitted");
  assert.ok(JSON.stringify(d).length < 6000, "compact even with a long parent");
});

test("start: brief and skills only when the hash changes", async () => {
  const first = await start.run(ctx(), {});
  assert.equal(first.data.brief, "Ты — Разработчик Astro");
  assert.deepEqual(first.data.skills, ["weekly-report"]);
  assert.equal(first.data.brief_hash, await briefHash(GO.brief, ["weekly-report"]));
  const again = await start.run(ctx(), { brief_hash: first.data.brief_hash });
  assert.equal(again.data.brief_changed, false);
  assert.ok(!("brief" in again.data) && !("skills" in again.data));
  const changed = await start.run(ctx({ role: { id: "astro-dev", kind: "worker", skills: [] } }), {
    brief_hash: first.data.brief_hash,
  });
  assert.ok("brief" in changed.data, "a skill removed: another hash, the brief comes");
  assert.match(start.summary(changed.data), /бриф и скиллы — новые/);
  assert.match(start.summary(again.data), /^старт: тредов 1/);
});

test("start: team rules and template version as in catchup; Tyoma and no role are refused", async () => {
  const r = await start.run(ctx(), { prompt_version: "v1", rules_hash: "deadbeef" });
  assert.equal(r.data.rules_changed, true);
  assert.match(r.data.prompt_outdated, /^шаблон устарел: v1/);
  assert.equal((await start.run({ ...ctx(), role: { id: "admin", kind: "owner" } }, {})).ok, false);
  assert.equal((await start.run({ ...ctx(), role: null }, {})).ok, false);
});

test("start: an event thread not found gives an error in the thread, start does not crash", async () => {
  const c = ctx();
  const base = c.callGo;
  c.callGo = async (p) =>
    p.startsWith("/api/board/catchup")
      ? {
          ok: true,
          status: 200,
          data: {
            ...structuredClone(GO),
            events: { items: [{ event: "queue", id: 77, at: "2026-12-01T11:04:00Z" }], more: 0 },
          },
        }
      : base(p);
  const r = await start.run(c, {});
  assert.ok(r.ok);
  assert.deepEqual(r.data.threads, [{ id: 77, error: "нет заметки" }]);
});
