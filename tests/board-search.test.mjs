// Board search and "@id" in text: parsing mentions (shared/wake.mjs), the wake on a mention
// (workers/go/src/wake.mjs), the worker's search on real SQLite (workers/go/src/board.mjs), the search line and "more found" on
// the kanban, a mention as a link to the role card. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionsOf, MENTION_MAX, EVENT_NAMES, RANK } from "../shared/wake.mjs";
import { eventsFor } from "../workers/go/src/wake.mjs";
import {
  BOARD_SCHEMA,
  BOARD_EXTRA,
  createNote,
  listNotes,
  archive,
  searchTerms,
  matchesSearch,
} from "../workers/go/src/board.mjs";
import { TEAM_SCHEMA, TEAM_EXTRA, seedTeam, hire } from "../workers/go/src/team.mjs";
import { linkify } from "../functions/_lib/board.mjs";
import { kanban, kanbanInner } from "../functions/_lib/kanban.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

test("@id in text: roles in order, no repeats, at most five; email, addresses and @@ are not mentions", () => {
  assert.deepEqual(mentionsOf("@astro-dev посмотри, и @Site-Lead тоже. @astro-dev"), ["astro-dev", "site-lead"]);
  assert.deepEqual(mentionsOf("пиши на board@daetotyoma.com, профиль https://x.com/@user, @@x, @a, @ab-"), []);
  assert.deepEqual(mentionsOf("(@strateg) «@analyst»"), ["strateg", "analyst"]);
  assert.equal(mentionsOf("@a1 @a2 @a3 @a4 @a5 @a6 @a7").length, MENTION_MAX);
  assert.ok(
    EVENT_NAMES.mention && RANK.indexOf("mention") === RANK.indexOf("request") + 1,
    "in the signal a mention ranks right after a tag request",
  );
});

const R = (id, kind = "worker", extra = {}) => [
  id,
  {
    id,
    name: id,
    kind,
    state: "active",
    mode: kind === "owner" ? "human" : "agent",
    reports_to: null,
    last_seen_at: null,
    ...extra,
  },
];
const roles = new Map([
  R("admin", "owner"),
  R("ceo", "ceo"),
  R("site-lead", "lead"),
  R("astro-dev"),
  R("analyst"),
  R("sleeper", "worker", { state: "paused" }),
]);
const evs = (ev) =>
  eventsFor(ev, roles)
    .map((e) => `${e.role}:${e.event}:${e.note}`)
    .sort();

test("wake: a mentioned role is woken; in a reply the signal points to the thread; the author, Tyoma and a paused role are not", () => {
  const note = {
    id: 50,
    kind: "note",
    parent_id: null,
    role: "admin",
    tags: [],
    level: null,
    text: "@astro-dev и @analyst, гляньте; @admin @sleeper @nobody",
  };
  assert.deepEqual(evs({ action: "create", note, actor: "admin" }), ["analyst:mention:50", "astro-dev:mention:50"]);
  const root = { id: 110, kind: "task", role: "ceo", assignee: "site-lead", level: null };
  const reply = {
    id: 120,
    kind: "report",
    parent_id: 110,
    role: "site-lead",
    tags: [],
    level: null,
    text: "сделал, @astro-dev проверь; @site-lead — это я",
  };
  assert.deepEqual(
    evs({ action: "create", note: reply, root, actor: "site-lead" }),
    ["astro-dev:mention:110", "ceo:reply:110"],
    "the signal leads to the thread; no self-wake",
  );
  assert.deepEqual(
    evs({
      action: "status",
      note: { ...reply, kind: "task", status: "done", assignee: "analyst" },
      actor: "analyst",
      prev: "doing",
    }).filter((e) => e.includes("mention")),
    [],
    "a status change sends no mentions",
  );
});

test("a mention on the page links to the role card; addresses, numbers and email as before", () => {
  const html = linkify("@astro-dev глянь #111 и https://x.com/@user; почта board@daetotyoma.com", "/admin/dashboard");
  assert.ok(
    html.startsWith(
      '<a class="mention" href="/admin/team/staff/astro-dev/" title="роль astro-dev: карточка в «Штате»">@astro-dev</a>',
    ),
  );
  assert.ok(
    html.includes('<a href="/admin/dashboard/111">#111</a>') &&
      html.includes(
        '<a href="https://x.com/@user" target="_blank" rel="noopener noreferrer">https://x.com/@user</a>',
      ) &&
      html.includes("board@daetotyoma.com") &&
      !html.includes("role=daetotyoma"),
  );
});

test("search: all words, case-insensitive, yo equals ye, #number whole, @role is the author, assignee or mentioned", () => {
  const n = {
    id: 111,
    text: "Разработчику сайта · раскладка #110\nЧТО: автокомментарий, ещё @site-lead",
    expect: "PR зелёный",
    metric: "",
    tags: ["seo"],
    author: "Тимлид сайта",
    assignee: "astro-dev",
    role: "site-lead",
  };
  const hit = (q) => matchesSearch(n, searchTerms(q));
  assert.deepEqual(
    ["раскладка", "ЕЩЕ Автокомментарий", "зеленый pr", "#110", "#111", "@astro-dev", "@site-lead", "seo тимлид"].map(
      hit,
    ),
    Array(8).fill(true),
  );
  assert.deepEqual(["#11", "@strateg", "раскладка нет-такого"].map(hit), [false, false, false]);
  assert.deepEqual(
    ["автокомментариям", "раскладки", "разработчик"].map(hit),
    [true, true, true],
    "endings of long words do not get in the way",
  );
  assert.equal(
    matchesSearch({ id: 1, text: "роли штата" }, searchTerms("ролик")),
    false,
    "a short word is taken as is",
  );
  assert.deepEqual(searchTerms("  а  б а "), ["а", "б"]);
});

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
function d1() {
  const db = new sqlite.DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      for (const s of list) await s.run();
    },
  };
}

test(
  "worker: search covers replies too, with filters, found is the total; without q the list is as before",
  { skip },
  async () => {
    const env = { DB: d1() };
    await env.DB.batch([...BOARD_SCHEMA, ...TEAM_SCHEMA].map((s) => env.DB.prepare(s)));
    for (const col of BOARD_EXTRA)
      await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
        .run()
        .catch(() => {});
    for (const col of TEAM_EXTRA)
      await env.DB.prepare(`ALTER TABLE team_roles ADD COLUMN ${col}`)
        .run()
        .catch(() => {});
    await seedTeam(env);
    await hire(env, { id: "ceo", name: "ceo", kind: "ceo", reports_to: "admin", mode: "agent" }, "тест");
    await hire(env, { id: "lead", name: "руководитель", kind: "lead", reports_to: "ceo", mode: "agent" }, "тест");
    const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const post = async (actor, body) => {
      const r = await createNote(
        env,
        { board: "admin", actor_id: actor, ...body },
        { ip: "", ua: "", country: null, voter: `agent:${actor}` },
      );
      if (!r.body.note) throw new Error(r.body.error);
      return r.body.note;
    };
    const task = await post("ceo", {
      text: "Автокомментарий под роликом",
      kind: "task",
      assignee: "lead",
      due: day,
      expect: "готово",
      metric: "м · 1 · 2",
      estimate: "2 прогона",
    });
    const reply = await post("lead", {
      text: "Ёлки, банк ещё не утверждён — жду @ceo",
      kind: "report",
      parent: task.id,
    });
    await post("lead", { text: "Отчёт недели без поиска", kind: "report" });
    const ids = async (p) =>
      (await listNotes(env, new URLSearchParams({ board: "admin", ...p }))).notes.map((n) => n.id);
    assert.deepEqual(await ids({ q: "ЕЛКИ банк" }), [reply.id], "a reply is found although the list has no replies");
    assert.deepEqual(
      await ids({ q: "@ceo" }),
      [reply.id, task.id],
      "role: mentioned in a reply and author of the task",
    );
    assert.deepEqual(await ids({ q: "@ceo", kind: "task" }), [task.id], "filters work with search too");
    assert.deepEqual(await ids({ q: `#${task.id}` }), [task.id]);
    const r = await listNotes(env, new URLSearchParams({ board: "admin", q: "отчёт", limit: "1" }));
    assert.deepEqual([r.q, r.found, r.notes.length], ["отчет", 1, 1]);
    assert.ok(!(await ids({})).includes(reply.id), "without search replies are still only in the thread");
    // archive: search without archived also searches the archive and marks the hit; without search the archive is not listed;
    // archived=0 — search without the archive
    const old = await post("ceo", { text: "Старая заметка про кассу", kind: "note" });
    const a = await archive(env, old.id, { board: "admin", actor_id: "ceo", reason: "дубль #1" }, null);
    assert.equal(a.status, 200, a.body.error);
    const hit = (await listNotes(env, new URLSearchParams({ board: "admin", q: "кассу" }))).notes;
    assert.deepEqual(
      hit.map((n) => [n.id, n.archived, n.archive_note]),
      [[old.id, true, "дубль #1"]],
      "a hit from the archive carries the mark and the reason",
    );
    assert.ok(!(await ids({})).includes(old.id), "without search an archived note is not listed");
    assert.deepEqual(await ids({ q: "кассу", archived: "0" }), [], "archived=0 searches without the archive");
    assert.deepEqual(await ids({ q: "кассу", archived: "1" }), [old.id], "archived=1 searches only the archive");
  },
);

test(
  "worker: notes of the same millisecond come in a stable order, id as the second key (#252)",
  { skip },
  async () => {
    const env = { DB: d1() };
    await env.DB.batch(BOARD_SCHEMA.map((s) => env.DB.prepare(s)));
    for (const col of BOARD_EXTRA)
      await env.DB.prepare(`ALTER TABLE board_notes ADD COLUMN ${col}`)
        .run()
        .catch(() => {});
    const at = "2026-11-25T10:00:00.000Z";
    for (const id of [3, 1, 4, 2])
      await env.DB.prepare(
        "INSERT INTO board_notes (id, board, kind, text, created_at, updated_at, voter, parent_id) VALUES (?, 'admin', 'note', ?, ?, ?, 'agent:t', ?)",
      )
        .bind(id, `одна миллисекунда ${id}`, at, at, id === 1 ? null : 1)
        .run();
    const list = async (p) =>
      (await listNotes(env, new URLSearchParams({ board: "admin", ...p }))).notes.map((n) => n.id);
    assert.deepEqual(
      await list({ q: "миллисекунда" }),
      [4, 3, 2, 1],
      "newest first: at equal time the larger id is higher",
    );
    assert.deepEqual(await list({ q: "миллисекунда", sort: "active" }), [4, 3, 2, 1]);
    assert.deepEqual(await list({ q: "миллисекунда", sort: "top" }), [4, 3, 2, 1]);
    assert.deepEqual(await list({ parent: "1" }), [2, 3, 4], "replies in a thread go in write order");
  },
);

const ROLES = [
  { id: "admin", name: "Тёма", kind: "owner", state: "active" },
  { id: "lead", name: "руководитель", kind: "lead", state: "active" },
];
const card = (o) => ({
  board: "admin",
  kind: "task",
  status: "open",
  parent_id: null,
  author: "ceo",
  role: "ceo",
  human: false,
  assignee: "lead",
  due: null,
  level: null,
  expect: null,
  metric: null,
  estimate: null,
  returns: 0,
  tags: [],
  created_at: "2026-11-24T10:00:00Z",
  updated_at: "2026-11-24T10:00:00Z",
  replies: 0,
  archived: false,
  ...o,
});

test("kanban: the search line keeps filters, reset, nothing found, more found with a link straight to the reply", () => {
  const also = [
    {
      id: 120,
      kind: "report",
      parent_id: 110,
      author: "руководитель",
      created_at: "2026-11-25T07:00:00Z",
      text: "Ёлки, банк <b>ещё</b> не утверждён",
    },
    {
      id: 90,
      kind: "task",
      parent_id: null,
      archived: true,
      author: "ceo",
      created_at: "2026-11-20T07:00:00Z",
      text: "старая",
    },
    {
      id: 91,
      kind: "note",
      parent_id: null,
      archived: true,
      archive_note: "дубль <#90>",
      author: "ceo",
      created_at: "2026-11-20T07:00:00Z",
      text: "банк",
    },
  ];
  const k = kanban([card({ id: 110, text: "Автокомментарий" })], { roles: ROLES, who: "lead", q: "банк", also });
  const html = kanbanInner({ k, roles: ROLES });
  assert.ok(
    html.includes(
      '<form class="kb-search" method="get" action="/admin/team/board/" role="search"><input type="search" name="q" value="банк"',
    ) && html.includes('<input type="hidden" name="who" value="lead">'),
  );
  assert.ok(
    html.includes('<a class="kb-f" href="/admin/team/board/?who=lead">✕ сбросить</a>'),
    "reset clears only the search, the assignee stays",
  );
  assert.ok(
    html.includes('href="/admin/team/board/?scope=all&amp;q=%D0%B1%D0%B0%D0%BD%D0%BA"'),
    "assignee chips keep the search (clearing the role is All with the same search)",
  );
  assert.ok(html.includes('по «банк»: на доске 1 задача, ещё 3 — <a href="#kb-also">'));
  assert.ok(
    html.includes('<span class="arch">в архиве: дубль &lt;#90&gt;</span>'),
    "the archive reason is shown and escaped",
  );
  assert.ok(
    html.includes('<a class="kb-num" href="/admin/dashboard/110#r120">ответ</a>') &&
      html.includes("в треде #110") &&
      html.includes("&lt;b&gt;ещё&lt;/b&gt;") &&
      html.includes('· <span class="arch">в архиве: без причины</span>'),
  );
  assert.ok(!/<script/i.test(html) && !/\son[a-z]+=/i.test(html));
  const none = kanbanInner({ k: kanban([], { roles: ROLES, q: "нет такого" }), roles: ROLES });
  assert.ok(none.includes(phrase("kanban.nothingFound")) && !none.includes("kb-also"));
  assert.ok(
    !kanbanInner({ k: kanban([], { roles: ROLES }), roles: ROLES }).includes("kb-found"),
    "without search there is no found line",
  );
});

test("the board page with ?q= asks the worker for found tasks and everything else found", async () => {
  const asked = [],
    real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    asked.push(url.pathname + url.search);
    if (url.pathname === "/api/team")
      return new Response(
        JSON.stringify({
          days: 30,
          roles: ROLES.map((r) => ({ ...r, stats: {} })),
          timeline: { today: "2026-11-25", buckets: {}, counts: {} },
          owner: { groups: {}, counts: {} },
        }),
        { headers: { "content-type": "application/json" } },
      );
    if (url.pathname === "/api/board") {
      const q = url.searchParams.get("q"),
        kind = url.searchParams.get("kind"),
        arch = url.searchParams.get("archived");
      const notes = !q
        ? []
        : kind === "task"
          ? [card({ id: 110, text: "Автокомментарий: банк" })]
          : [
              card({ id: 110, text: "Автокомментарий: банк" }),
              { ...card({ id: 120, kind: "report", status: null, parent_id: 110, text: "банк не утверждён" }) },
            ];
      return new Response(
        JSON.stringify({ board: "admin", notes: arch === "1" ? [] : notes, q, found: notes.length }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  };
  try {
    const url = new URL("https://daetotyoma.com/admin/dashboard?q=%D0%B1%D0%B0%D0%BD%D0%BA");
    const html = await (
      await boardAdmin(
        new Request(url, { headers: { accept: "text/html", "sec-fetch-site": "same-origin" } }),
        { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" },
        url,
        "",
      )
    ).text();
    assert.ok(
      asked.some((a) => a.includes("kind=task") && a.includes("q=%D0%B1%D0%B0%D0%BD%D0%BA")),
      "board tasks with the search",
    );
    assert.ok(
      asked.some((a) => !a.includes("kind=") && a.includes("archived=all") && a.includes("q=")),
      "and everything else found, with the archive",
    );
    assert.ok(
      html.includes("по «банк»: на доске 1 задача, ещё 1") &&
        html.includes('href="/admin/dashboard/110#r120">ответ</a>'),
      "a task on the board is not repeated below",
    );
  } finally {
    globalThis.fetch = real;
  }
});
