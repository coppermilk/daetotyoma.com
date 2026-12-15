// Task number №N: tasks have their own running series, separate from id (id is shared with replies and notes).
// Worker: a new task — MAX+1 over the board, backfill of old tasks by created_at, ids without gaps, task by number /api/board/task/<№>.
// Admin: a task's "#<id>" in old text — a «№N» link, a reply's — «ответ»; the old task address /<id> — 302 to /task/<№>. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createNote,
  thread,
  listNotes,
  backfillTaskNo,
  idOfTaskNo,
  handleBoard,
  refIds,
  matchesSearch,
  searchTerms,
} from "../workers/go/src/board.mjs";
import { migrate } from "../workers/go/src/schema.mjs";
import {
  linkify,
  noteHref,
  noteLabel,
  taskHref,
  boardHtml,
  boardTxt,
  boardMd,
  boardAtom,
} from "../functions/_lib/board.mjs";
import { moved, taskPage } from "../functions/_lib/nav.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { noteRef } from "../functions/_lib/commands.mjs";
import { wakeText } from "../shared/wake.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};
const CLIENT = { ip: "", ua: "", country: null, voter: "agent:тест" };
// Tyoma (admin) sets tasks for himself — so no staff is needed: a task for Tyoma from the plan needs only expect
const task = (env, extra = {}) =>
  createNote(
    env,
    {
      board: "admin",
      actor_id: "admin",
      kind: "task",
      assignee: "admin",
      expect: "готово",
      text: `задача ${Math.random()}`,
      ...extra,
    },
    CLIENT,
  );
const note = (env, extra = {}) =>
  createNote(env, { board: "admin", actor_id: "admin", text: `заметка ${Math.random()}`, ...extra }, CLIENT);

test("новая задача — MAX+1 по доске; заметки и ответы номера не получают и ряд не рвут", { skip }, async () => {
  const env = await migratedEnv();
  const a = (await task(env)).body.note;
  const n1 = (await note(env)).body.note;
  const r1 = (await note(env, { parent: a.id })).body.note;
  const r2 = (await note(env, { parent: a.id, kind: "report" })).body.note;
  const b = (await task(env, { parent: a.id })).body.note; // a task as a thread reply — in the series too
  const c = (await task(env)).body.note;
  assert.deepEqual([a.task_no, b.task_no, c.task_no], [1, 2, 3], "соседние задачи отличаются ровно на 1");
  assert.deepEqual([n1.task_no, r1.task_no, r2.task_no], [null, null, null], "у заметок и ответов номера нет");
  assert.ok(c.id - a.id > 2, "а id между задачами — с дырами: ряд номеров от них не зависит");
  assert.equal(await idOfTaskNo(env, 2), b.id);
  assert.equal(await idOfTaskNo(env, 99), null);
  const t = await thread(env, a.id, new URLSearchParams());
  assert.deepEqual(
    t.replies.map((x) => x.task_no),
    [null, null, 2],
    "в треде у задачи-ответа свой №",
  );
});

test(
  "бэкфилл: все старые задачи (архив, скрытые, задачи-ответы) — по created_at, id, без дыр; повтор ничего не меняет",
  { skip },
  async () => {
    const env = await migratedEnv();
    const db = env.DB;
    // an old database before task numbers: tasks without a number, mixed with notes, created_at not in id order, two tasks in one millisecond
    const ins = (kind, created, extra = "") =>
      db
        .prepare(
          `INSERT INTO board_notes (board, kind, status, author, text, voter, created_at, updated_at${extra ? ", " + extra.split("=")[0] : ""}) VALUES ('admin', ?, ?, 'x', 'старое', 'v', ?, ?${extra ? ", " + extra.split("=")[1] : ""})`,
        )
        .bind(kind, kind === "task" ? "open" : null, created, created)
        .run()
        .then((r) => r.meta.last_row_id);
    const t1 = await ins("task", "2026-11-20T10:00:00.000Z");
    await ins("note", "2026-11-20T11:00:00.000Z");
    const t3 = await ins("task", "2026-11-20T09:00:00.000Z"); // created before t1, larger id
    const t4 = await ins("task", "2026-11-21T10:00:00.000Z", "archived_at='2026-11-22T00:00:00Z'");
    const t5 = await ins("task", "2026-11-21T10:00:00.000Z", "parent_id=1"); // the same millisecond — order by id
    await ins("report", "2026-11-21T12:00:00.000Z", "parent_id=1");
    const t7 = await ins("task", "2026-11-22T10:00:00.000Z", "hidden=1");
    await db.prepare("UPDATE board_notes SET task_no = NULL").run(); // migrate already ran on the empty database: put it back to "before task numbers"
    assert.equal(await backfillTaskNo(db), 5);
    const nos = (await db.prepare("SELECT id, task_no FROM board_notes WHERE kind = 'task' ORDER BY task_no").all())
      .results;
    assert.deepEqual(
      nos.map((r) => r.id),
      [t3, t1, t4, t5, t7],
      "порядок — по времени создания, при равенстве — по id",
    );
    assert.deepEqual(
      nos.map((r) => r.task_no),
      [1, 2, 3, 4, 5],
      "без дыр, с единицы",
    );
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS n FROM board_notes WHERE kind != 'task' AND task_no IS NOT NULL").first())
        .n,
      0,
      "ответам и заметкам номер не выдан",
    );
    assert.equal(await backfillTaskNo(db), 0, "второй проход ничего не находит");
    await migrate(env);
    assert.deepEqual(
      (await db.prepare("SELECT task_no FROM board_notes WHERE kind = 'task' ORDER BY task_no").all()).results.map(
        (r) => r.task_no,
      ),
      [1, 2, 3, 4, 5],
      "миграция повторяема, номера не меняются",
    );
    assert.equal((await task(env)).body.note.task_no, 6, "после бэкфилла новая задача — MAX+1");
    await assert.rejects(
      db.prepare("UPDATE board_notes SET task_no = 1 WHERE id = ?").bind(t1).run(),
      /UNIQUE/,
      "номер уникален на доске",
    );
  },
);

test(
  "воркер: /api/board/task/<№> — тред и действия задачи по номеру; refs — номера для «#<id>» в текстах",
  { skip },
  async () => {
    const env = await migratedEnv();
    const a = (await task(env)).body.note;
    const r = (await note(env, { parent: a.id, kind: "report" })).body.note;
    const b = (await task(env, { text: `по задаче #${a.id}, см. ответ #${r.id} и #999` })).body.note;
    const get = (path) =>
      handleBoard(
        new Request(`https://go.test${path}`),
        env,
        new URL(`https://go.test${path}`),
        new URL(`https://go.test${path}`).pathname.split("/").filter(Boolean),
      );
    const res = await get(`/api/board/task/${b.task_no}?board=admin`);
    const data = await res.json();
    assert.equal(data.note.id, b.id);
    assert.deepEqual(
      data.refs[a.id],
      { id: a.id, kind: "task", parent_id: null, task_no: 1 },
      "«#<id>» задачи — её номер",
    );
    assert.deepEqual(
      data.refs[r.id],
      { id: r.id, kind: "report", parent_id: a.id, task_no: null },
      "«#<id>» ответа — его тред",
    );
    assert.equal(data.refs[999], undefined, "нет такой — нет и ссылки");
    assert.equal((await get("/api/board/task/77")).status, 404);
    const st = await handleBoard(
      new Request(`https://go.test/api/board/task/${a.task_no}/status`, {
        method: "POST",
        body: JSON.stringify({ status: "doing", actor_id: "admin", board: "admin" }),
      }),
      env,
      new URL(`https://go.test/api/board/task/${a.task_no}/status`),
      ["api", "board", "task", String(a.task_no), "status"],
    );
    assert.equal((await st.json()).note.status, "doing", "статус по номеру");
    const list = await listNotes(env, new URLSearchParams({ kind: "task" }));
    assert.equal(list.refs[r.id].parent_id, a.id, "у списка тоже есть refs");
    assert.deepEqual(
      refIds([{ id: 1, text: "PR #7 и #8, &#9 нет", archive_note: "дубль #1" }]),
      [7, 8],
      "свой номер не нужен, #N после & — не номер",
    );
    assert.ok(
      matchesSearch({ ...b, tags: [] }, searchTerms(`№${b.task_no}`)) &&
        !matchesSearch({ ...a, tags: [] }, searchTerms(`№${b.task_no}`)),
      "поиск «№N» — задача по номеру",
    );
  },
);

const base = "/admin/dashboard";
const T = {
  id: 341,
  kind: "task",
  status: "open",
  parent_id: 331,
  task_no: 52,
  author: "директор",
  role: "director",
  assignee: "marketer",
  text: "ЧТО: задача",
  tags: [],
  created_at: "2026-11-25T10:00:00Z",
  updated_at: "2026-11-25T10:00:00Z",
  score: 0,
  replies: 0,
};
const ROOT = { ...T, id: 331, parent_id: null, task_no: 51, text: "корень" };
const REPLY = {
  ...T,
  id: 339,
  kind: "report",
  status: null,
  task_no: null,
  assignee: null,
  text: "отчёт: см. #341, #339, №51 и #5",
};
const ROLES = [
  { id: "admin", name: "админ", kind: "owner", state: "active" },
  { id: "director", name: "директор", kind: "lead", state: "active" },
  { id: "marketer", name: "маркетолог", kind: "worker", state: "active" },
];

test("админка: задача — «№N» и /task/N, ответ — «ответ» с якорем, старый «#<id>» в тексте рендерится по номеру", () => {
  const known = new Map([ROOT, T, REPLY].map((n) => [n.id, n]));
  assert.deepEqual([noteLabel(T), noteLabel(REPLY), noteLabel({ id: 7, kind: "note" })], ["№52", "ответ", "#7"]);
  // the task page in the admin is under the board (nav.mjs taskPage); form writes and machine formats stay at /admin/dashboard…
  assert.equal(noteHref(base, T), "/admin/team/board/task/52");
  assert.deepEqual(
    [taskPage(52), taskHref(base, 52), taskHref("/x", "52")],
    ["/admin/team/board/task/52", "/admin/team/board/task/52", "/x/task/52"],
    "адрес страницы задачи — один, из карты админки; чужая база — как есть",
  );
  assert.equal(
    moved("/dashboard/task/52", new URLSearchParams("msg=ok")),
    "/admin/team/board/task/52?msg=ok",
    "прежний адрес страницы задачи в браузере — редирект под доску, запрос сохраняется",
  );
  assert.equal(moved("/dashboard/341", new URLSearchParams()), null, "тред по id (ссылка будильника) не переезжал");
  assert.equal(
    noteHref(base, REPLY, known),
    "/admin/team/board/task/51#r339",
    "ответ — якорь в треде задачи-корня по её номеру",
  );
  assert.equal(noteHref(base, REPLY), "/admin/dashboard/331#r339", "корень неизвестен — /<id>, там 302");
  const html = linkify("см. #341, #339, №51 и #5", base, known);
  assert.equal(
    html,
    'см. <a href="/admin/team/board/task/52" title="#341">№52</a>, <a href="/admin/team/board/task/51#r339" title="#339">ответ</a>, <a href="/admin/team/board/task/51">№51</a> и <a href="/admin/dashboard/5">#5</a>',
  );
  const page = boardHtml({ thread: { note: ROOT, replies: [REPLY, T], refs: {} }, roles: ROLES });
  assert.ok(page.includes("<h1>Команда · №51</h1>"), "тред задачи — её номер");
  assert.ok(
    /<a href="\/admin\/team\/board\/task\/51#r339">ответ<\/a> · отчёт · (<a class="mention" href="\/admin\/team\/staff\/[a-z-]+\/"[^>]*>)?@директор/.test(
      page,
    ),
    "ответ списком: «ответ · вид · роль · время»",
  );
  assert.ok(
    page.includes("<h2>1 ответ · 1 задача</h2>") &&
      page.includes('<article class="card note st-open" id="n341" data-kind="task">') &&
      page.includes('<a href="/admin/team/board/task/52">№52</a> · <span class="chip type-task">задача</span>'),
    "ответ-задача — отдельная карточка со своим №",
  );
  assert.ok(!page.includes(">#341<") && !page.includes(">#339<"), "id задачи и ответа на странице не видно");
  const sub = boardHtml({
    thread: { note: T, replies: [], refs: { 331: { id: 331, kind: "task", parent_id: null, task_no: 51 } } },
    roles: ROLES,
  });
  assert.ok(sub.includes('поставлена в треде <a href="/admin/team/board/task/51">№51</a>'));
  assert.ok(boardTxt({ data: { notes: [T] } }).includes("№52 (#341) · задача"), "в тексте для агентов — №N и id");
  assert.ok(
    boardMd({ data: { notes: [T] } }).includes("**[№52](https://daetotyoma.com/admin/team/board/task/52)**"),
    "Markdown — №N, ссылка — на страницу задачи под доской",
  );
  assert.ok(
    boardAtom({ data: { notes: [T] } }).includes(
      '<title>№52 · ЧТО: задача</title><link href="https://daetotyoma.com/admin/team/board/task/52"/>',
    ),
    "Atom — №N, ссылка — на страницу задачи под доской",
  );
  assert.match(
    wakeText([{ role: "dev", event: "task_assigned", note: 341, no: 52, from: "site-lead" }]),
    /№52 \(#341\) · https:\/\/daetotyoma\.com\/admin\/dashboard\/task\/52 · от роли site-lead/,
    "будильник — ссылка на /task/N",
  );
  assert.deepEqual(
    [noteRef({ no: 5, id: 9 }), noteRef({ id: 9 }), noteRef({})],
    [{ path: "task/5", label: "№5" }, { path: "9", label: "#9" }, null],
    "MCP: no главнее id, id тоже работает",
  );
});

test("адреса: старый /<id> задачи — 302 на /task/<№>, /task/<№> открывает тред, ответ — как в #341", async (t) => {
  const realFetch = globalThis.fetch;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const byId = { 331: ROOT, 341: T, 339: REPLY };
  globalThis.fetch = async (input) => {
    const u = new URL(String(input));
    const m = u.pathname.match(/^\/api\/board\/(\d+)$/),
      n = u.pathname.match(/^\/api\/board\/task\/(\d+)$/);
    if (m) return json({ note: byId[m[1]], replies: [], refs: {} });
    if (n) {
      const hit = Object.values(byId).find((x) => x.task_no === Number(n[1]));
      return hit
        ? json({ note: hit, replies: Number(n[1]) === 51 ? [REPLY] : [], refs: {} })
        : json({ error: "Нет задачи с таким номером" }, 404);
    }
    if (u.pathname === "/api/team") return json({ days: 30, roles: ROLES.map((r) => ({ ...r, stats: {} })) });
    return json({ board: "admin", notes: [], next: null });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
  const hit = (path, accept = "text/html") => {
    const url = new URL(`https://daetotyoma.com${base}${path}`);
    return boardAdmin(
      new Request(url, { headers: { accept, "sec-fetch-site": "same-origin" } }),
      env,
      url,
      url.pathname.slice(base.length),
    );
  };
  const old = await hit("/341?msg=ok");
  assert.deepEqual(
    [old.status, old.headers.get("location")],
    [302, "/admin/team/board/task/52?msg=ok"],
    "старый адрес задачи — на её номер, сразу на страницу под доской",
  );
  assert.deepEqual(
    [(await hit("/339")).status, (await hit("/339")).headers.get("location")],
    [302, "/admin/dashboard/331#r339"],
    "ответ — к якорю, как раньше",
  );
  const page = await hit("/task/51");
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("<h1>Команда · №51</h1>"));
  assert.equal((await hit("/task/51", "application/json")).status, 200, "машинам — тот же тред по номеру");
  const none = await hit("/task/999");
  assert.equal(none.status, 303, "нет такого номера — на доску с сообщением");
  assert.match(decodeURIComponent(none.headers.get("location")), /Нет задачи с таким номером/);
});
