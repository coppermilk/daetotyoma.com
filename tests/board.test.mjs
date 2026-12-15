// The team board: the go worker's rules (workers/go/src/board.mjs — pure functions without the database) and request parsing,
// renderers and the HTTP entry of Pages functions (functions/_lib/board.mjs, board-http.mjs). There is no public board. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validate,
  cleanText,
  cleanLine,
  visitorCode,
  clientOf,
  tagClause,
  listNotes,
  LIMITS,
  KINDS,
  STATUSES,
  TRANSITIONS,
  HIDE_BELOW,
  planFields,
  dueOf,
} from "../workers/go/src/board.mjs";

test("validate: чистка текста, лимиты доски команды", () => {
  const ok = validate(
    {
      text: "  Привет,\r\n\r\n\r\n\r\nдоска! \u0007",
      author: "  Маркетолог  ",
      kind: "task",
      tags: "#Рост, seo seo links,too_long_tag_name_over_24_chars x",
      assignee: "marketer",
      due: "2026-11-30T10:00:00Z",
      expect: " готово ",
      metric: "м · 1 · 2",
    },
    "admin",
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.note.text, "Привет,\n\nдоска!");
  assert.deepEqual([ok.note.kind, ok.note.status], ["task", "open"]);
  assert.deepEqual(ok.note.tags, ["рост", "seo", "links", "x"]);
  assert.deepEqual(
    [ok.note.assignee, ok.note.due, ok.note.expect, ok.note.metric, ok.note.level],
    ["marketer", "2026-11-30", "готово", "м · 1 · 2", undefined],
  );
  assert.equal(validate({ text: "ab" }).error, "board.text_too_short");
  const long = validate({ text: "я".repeat(4001) }, "admin");
  assert.deepEqual([long.error, long.params], ["board.text_too_long", { max: 4000, got: 4001 }]);
  assert.equal(validate({ text: "😀😀😀" }).ok, true, "эмодзи считаются символами, а не парами");
  const d = validate({
    text: "note",
    author: "x".repeat(100),
    kind: "strange",
    status: "done",
    parent: "12",
    source: "hook",
    ref: "abc",
    due: "2026-01-01",
  }).note;
  assert.deepEqual(
    [d.author.length, d.kind, d.status, d.parent, d.source, d.ref, d.due],
    [60, "note", null, 12, "hook", "abc", null],
    "у заметки полей плана нет",
  );
  assert.equal(validate({ text: "задача", kind: "task", due: "завтра" }).error, "board.due_invalid");
  const level = validate({ text: "задача", kind: "task", level: "now" });
  assert.deepEqual([level.error, level.params], ["board.level_invalid", { levels: "urgent, week, normal, someday" }]);
  assert.equal(validate({ text: "задача", kind: "task", assignee: "Директор" }).error, "board.assignee_invalid");
});

test("поля плана: дата, уровень, пустая строка очищает, отсутствие не трогает", () => {
  assert.deepEqual(
    [
      dueOf("2026-11-30"),
      dueOf("2026-11-30T12:00:00Z"),
      dueOf(""),
      dueOf(null),
      dueOf("30.11.2026"),
      dueOf("2026-13-45"),
    ],
    ["2026-11-30", "2026-11-30", null, null, undefined, undefined],
  );
  assert.deepEqual(planFields({ due: "", expect: "", assignee: "ADMIN" }).fields, {
    due: null,
    expect: null,
    assignee: "admin",
  });
  assert.deepEqual(planFields({}).fields, {});
  assert.deepEqual(planFields({ level: "urgent", metric: "x".repeat(200) }).fields.metric.length, 160);
  assert.equal(planFields({ level: "normal" }).fields.level, "normal", "P3 «обычная» — отдельный уровень");
  assert.equal(planFields({ level: "" }).fields.level, null, "пустой уровень очищает приоритет");
});

test("виды, статусы и переходы задач", () => {
  assert.deepEqual(KINDS, ["note", "task", "idea", "report", "question"]);
  assert.deepEqual(STATUSES, ["open", "doing", "done", "approved", "rejected"]);
  for (const s of STATUSES) assert.ok(TRANSITIONS[s], s);
  assert.ok(
    TRANSITIONS.open.includes("doing") &&
      TRANSITIONS.doing.includes("done") &&
      TRANSITIONS.done.includes("approved") &&
      TRANSITIONS.rejected.includes("open"),
  );
  assert.ok(!TRANSITIONS.open.includes("approved"), "принять можно только сделанное");
  assert.equal(HIDE_BELOW, -3);
  assert.ok(LIMITS.admin.text === 4000);
});

test("код голосующего: тот же день, IP и UA — тот же код; IP и UA не видны", async () => {
  const env = { VISITOR_SALT: "salt" };
  const a = await visitorCode(env, "1.2.3.4", "UA"),
    b = await visitorCode(env, "1.2.3.4", "UA"),
    c = await visitorCode(env, "1.2.3.5", "UA");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(await visitorCode({}, "1.2.3.4", "UA"), null, "без соли кода нет");
});

test("clientOf: IP и UA клиента из заголовков Pages, agent:<имя> только явным полем", () => {
  const req = new Request("https://go.test/api/board", {
    headers: {
      "x-client-ip": "9.9.9.9",
      "x-client-ua": "Browser",
      "cf-connecting-ip": "1.1.1.1",
      "user-agent": "pages",
    },
  });
  assert.deepEqual(clientOf(req, {}), { ip: "9.9.9.9", ua: "Browser", voter: null, country: null });
  assert.equal(clientOf(req, { voter: "agent:маркетолог" }).voter, "agent:маркетолог");
  assert.equal(clientOf(req, { voter: "v:abc" }).voter, null, "чужой код не подставить");
});

test("cleanLine и cleanText", () => {
  assert.equal(cleanLine("  a   b\tc  ", 3), "a b");
  assert.equal(cleanText("x\r\ny\n\n\n\nz"), "x\ny\n\nz");
});

// ---------- Pages: parsing, checks, renderers, HTTP entry ----------
import {
  noteFromRequest,
  validate as validatePages,
  prefers,
  boardHtml,
  boardTxt,
  boardMd,
  boardAtom,
  helpText,
  ARCHIVE_REASONS,
  BOARDS,
  linkify,
  noteHref,
} from "../functions/_lib/board.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { esc } from "../functions/_lib/html.mjs";

const A = "https://daetotyoma.com/admin/dashboard";
const parse = (path, init = {}) => noteFromRequest(new Request(`${A}${path}`, init), new URL(`${A}${path}`));

test("заметка из тела: форма, JSON, PUT текстом; поля плана; без текста — чтение; GET не пишет", async () => {
  const form = await parse("", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      text: "ЧТО: задача",
      kind: "task",
      assignee: "marketer",
      due: "2026-11-30",
      expect: "готово",
      metric: "м",
      estimate: "2 прогона",
      level: "",
    }).toString(),
  });
  assert.deepEqual(
    [
      form.note.text,
      form.note.kind,
      form.note.assignee,
      form.note.due,
      form.note.expect,
      form.note.metric,
      form.note.estimate,
      form.note.level,
      form.note.source,
    ],
    ["ЧТО: задача", "task", "marketer", "2026-11-30", "готово", "м", "2 прогона", undefined, "form"],
    "пустое поле формы не передаётся",
  );
  const j = await parse("", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "json", tags: ["a", "b"], parent: 5 }),
  });
  assert.deepEqual([j.note.text, j.note.tags, j.note.parent, j.note.source], ["json", "a,b", "5", "post"]);
  const put = await parse("", { method: "PUT", body: "просто текст" });
  assert.deepEqual([put.note.text, put.note.source], ["просто текст", "put"]);
  assert.equal((await parse("?note=через%20адрес")).note, null, "GET-параметры заметку не пишут");
  assert.equal((await parse("/72?msg=Записано")).note, null, "возврат после записи — чтение");
  assert.equal(
    (await parse("", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" })).status,
    400,
  );
});

test("ранняя проверка Pages повторяет правила воркера", () => {
  assert.equal(validatePages({ text: "ab" }).error, "Текст заметки — от 3 символов");
  assert.match(validatePages({ text: "задача", kind: "task", due: "завтра" }).error, /ГГГГ-ММ-ДД/);
  assert.match(validatePages({ text: "задача", kind: "task", level: "x" }).error, /urgent/);
  const v = validatePages({
    text: "ЧТО: пост",
    kind: "task",
    assignee: "marketer",
    due: "2026-11-30",
    expect: "вышел",
    metric: "м",
    tags: "a",
  }).note;
  assert.deepEqual([v.assignee, v.due, v.expect, v.metric, v.tags], ["marketer", "2026-11-30", "вышел", "м", ["a"]]);
  assert.equal(
    validatePages({ text: "заметка", assignee: "marketer" }).note.assignee,
    undefined,
    "у заметки исполнителя нет",
  );
});

test("формат ответа: ?format=, расширение, Accept, по умолчанию JSON", () => {
  const p = (path, accept) =>
    prefers(new Request(`${A}${path}`, { headers: accept ? { accept } : {} }), new URL(`${A}${path}`));
  assert.equal(p("?format=md"), "md");
  assert.equal(p(".txt", "text/html"), "txt");
  assert.equal(p("/feed.xml"), "atom");
  assert.equal(p("", "text/html,application/xhtml+xml"), "html");
  assert.equal(p(""), "json");
  assert.equal(p("", "text/plain"), "txt");
});

const ROLES = [
  { id: "admin", name: "админ", kind: "owner", state: "active" },
  { id: "ceo", name: "ceo", kind: "ceo", state: "active" },
  { id: "director", name: "директор", kind: "lead", state: "active" },
  { id: "marketer", name: "маркетолог", kind: "worker", state: "active" },
  { id: "mail", name: "почта", kind: "human", state: "active" },
];
const TASK = {
  id: 5,
  board: "admin",
  kind: "task",
  status: "doing",
  parent_id: null,
  author: "директор",
  role: "director",
  human: false,
  assignee: "marketer",
  due: "2026-11-30",
  level: null,
  expect: "пост вышел",
  metric: "переходы 19 → 40",
  estimate: "2 прогона",
  returns: 1,
  text: "ЧТО: пост в канал",
  tags: [],
  source: "post",
  created_at: "2026-11-23T10:00:00Z",
  updated_at: "2026-11-23T10:00:00Z",
  ups: 0,
  downs: 0,
  score: 0,
  hidden: false,
  replies: 0,
  archived: false,
  archive_note: null,
};

test("рендеры: чужой текст экранирован, роль и человек помечены, план виден, форматы валидны", () => {
  const data = {
    board: "admin",
    notes: [
      {
        ...TASK,
        id: 1,
        status: "open",
        author: "<img src=x onerror=alert(1)>",
        text: "привет <script>alert(1)</script>",
      },
      {
        ...TASK,
        id: 2,
        kind: "note",
        status: null,
        author: "админ",
        role: "admin",
        human: true,
        assignee: null,
        expect: null,
        metric: null,
        returns: 0,
      },
    ],
  };
  const html = boardHtml({
    thread: { note: data.notes[0], replies: [data.notes[1]] },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(!html.includes("<script>alert"), "скрипт экранирован");
  assert.ok(html.includes("&lt;script&gt;") && html.includes("&lt;img"), "как текст");
  assert.ok(html.includes('rel="alternate" type="application/atom+xml"') && html.includes("<h1>Команда · #1</h1>"));
  assert.deepEqual(
    html.match(/<script\b[^>]*>/gi).map((t) => t.replace(/\?v=[0-9a-f]+/, "")),
    [
      '<script src="/admin/phrases.ru.js" defer>',
      '<script src="/admin/assets/admin.js" defer>',
      '<script src="/admin/mention.js" defer>',
    ],
    "скрипты только внешние: фразы, оболочка и подсказка «@», встроенных нет (CSP)",
  );
  assert.ok(!/<script\b[^>]*>\s*[^<\s]/i.test(html), "внутри тега script ничего нет");
  assert.ok(
    html.includes('<span class="chip agent">агент</span>') && html.includes('<span class="chip human">человек</span>'),
    "люди и агенты различимы",
  );
  assert.ok(
    /кому → (<a class="tc"[^>]*>.*?<span class="tc-n">)?маркетолог/.test(html) &&
      html.includes("срок 30.11.2026") &&
      html.includes("готово, когда: пост вышел") &&
      html.includes("оценка: 2 прогона") &&
      html.includes("возвратов 1"),
    "план задачи виден",
  );
  assert.ok(!html.includes("/dashboard/public") && !html.includes("X-Board-Key"), "публичной доски и ключа нет");
  const txt = boardTxt({ data });
  assert.ok(
    txt.startsWith("Доска команды «Да это Тёма» · https://daetotyoma.com/admin/dashboard") &&
      txt.includes("#1 · задача · в бэклоге · от @") &&
      txt.includes("→ marketer") &&
      txt.includes("(человек)"),
  );
  assert.ok(boardMd({ data }).includes("**[#1](https://daetotyoma.com/admin/dashboard/1)**"));
  // a task says everywhere who it is for and from whom (the server's label by role): in the thread, in text and in Markdown for agents
  const sub = { ...TASK, id: 111, parent_id: 110, author: "директор", assignee: "marketer", status: "open" };
  const page = boardHtml({ thread: { note: sub, replies: [] }, roles: ROLES });
  assert.ok(
    /от (<a class="mention"[^>]*>)?@директор/.test(page) &&
      /кому → (<a class="tc"[^>]*>.*?<span class="tc-n">)?маркетолог/.test(page) &&
      page.includes('поставлена в треде <a href="/admin/dashboard/110">#110</a>'),
    "кому, от кого и откуда",
  );
  assert.ok(boardTxt({ data: { notes: [sub] } }).includes("от @директор · 2026-11-23 10:00 UTC · кому → marketer"));
  assert.ok(
    page.includes('<select name="kind"><option value="note">') &&
      !page.includes('<option value="task">задача</option>'),
    "в форме ответа нет вида «задача»: без исполнителя ответ не записался бы",
  );
  assert.ok(boardMd({ data: { notes: [sub] } }).includes("от @директор · кому → marketer"));
  assert.ok(!html.includes("от @админ"), "у заметки, которая не задача, «от» не пишется");
  const atom = boardAtom({ data });
  assert.ok(
    atom.startsWith("<?xml") &&
      atom.includes("<entry><id>tag:daetotyoma.com,2026:board:1</id>") &&
      atom.includes("&lt;script&gt;"),
  );
  assert.ok(helpText().includes("team://rules") && !helpText().includes("hook"));
  assert.deepEqual(Object.keys(BOARDS), ["admin"]);
});

test("адреса в заметках — ссылки за один проход с #id: только http(s), без хвостовой пунктуации, свои — без новой вкладки", () => {
  const L = (t) => linkify(esc(t), "/admin/dashboard");
  const ext = 'target="_blank" rel="noopener noreferrer"';
  assert.equal(
    L("см. https://example.com/a?b=1&c=2 тут"),
    `см. <a href="https://example.com/a?b=1&amp;c=2" ${ext}>https://example.com/a?b=1&amp;c=2</a> тут`,
    "https — ссылка, &amp; в href остаётся корректным",
  );
  assert.equal(
    L("памятка (https://www.wko.at/x.pdf)."),
    `памятка (<a href="https://www.wko.at/x.pdf" ${ext}>https://www.wko.at/x.pdf</a>).`,
    "«).» на конце в адрес не входит",
  );
  assert.equal(
    L("адреса: http://a.example/x, https://b.example/y; «https://c.example/z»: и https://d.example/w!"),
    `адреса: <a href="http://a.example/x" ${ext}>http://a.example/x</a>, <a href="https://b.example/y" ${ext}>https://b.example/y</a>; «<a href="https://c.example/z" ${ext}>https://c.example/z</a>»: и <a href="https://d.example/w" ${ext}>https://d.example/w</a>!`,
    "запятая, точка с запятой, кавычка, двоеточие, «!» — не часть адреса",
  );
  assert.equal(
    L("wiki https://en.wikipedia.org/wiki/Foo_(bar)."),
    `wiki <a href="https://en.wikipedia.org/wiki/Foo_(bar)" ${ext}>https://en.wikipedia.org/wiki/Foo_(bar)</a>.`,
    "парная скобка внутри адреса остаётся",
  );
  assert.equal(
    L("#153 и https://daetotyoma.com/admin/dashboard/#153"),
    '<a href="/admin/dashboard/153">#153</a> и <a href="https://daetotyoma.com/admin/dashboard/#153">https://daetotyoma.com/admin/dashboard/#153</a>',
    "#id — тред; #153 в адресе — не вторая ссылка; своя админка — без target",
  );
  assert.ok(
    L("https://daetotyoma.com/collabs/").includes(ext),
    "публичная страница сайта — в новой вкладке, на месте только /admin/",
  );
  assert.equal(
    L("javascript:alert(1) data:text/html,x ftp://a.example"),
    "javascript:alert(1) data:text/html,x ftp://a.example",
    "прочие схемы — текстом",
  );
  assert.equal(
    L('<script>alert(1)</script> https://x.example/"onmouseover="a'),
    `&lt;script&gt;alert(1)&lt;/script&gt; <a href="https://x.example/" ${ext}>https://x.example/</a>&quot;onmouseover=&quot;a`,
    "<script> экранирован, кавычка обрывает адрес",
  );
  assert.equal(L("https://x.example/<img>"), `<a href="https://x.example/" ${ext}>https://x.example/</a>&lt;img&gt;`);
  assert.equal(
    L("https:// пусто и xhttps://a.example"),
    "https:// пусто и xhttps://a.example",
    "без хоста и внутри слова — текст",
  );
  assert.equal(L("слит PR #7, #8 и #9"), "слит PR #7, #8 и #9", "номера pull request по-прежнему не ссылки");
  const html = boardHtml({
    thread: {
      note: {
        ...TASK,
        text: "памятка (https://wko.at/a).",
        archived: true,
        archive_note: "заменена → https://x.example/1",
      },
      replies: [],
    },
    roles: ROLES,
  });
  assert.ok(
    html.includes(`(<a href="https://wko.at/a" ${ext}>https://wko.at/a</a>).`) &&
      html.includes(`<a href="https://x.example/1" ${ext}>`),
    "текст заметки и причина архива размечены",
  );
});

test("тред: номера в тексте — ссылки, теги — просто метки (ленты с фильтрами нет), цвет по статусу, пометка архива, формы плана и архива только у самой заметки", () => {
  const note = {
    ...TASK,
    status: "open",
    text: "см. #66 и (#68), слит PR #7; цитата <b>#12</b> #для_тёмы",
    tags: ["seo", "для_тёмы"],
  };
  const html = boardHtml({ thread: { note, replies: [] }, roles: ROLES });
  assert.ok(
    html.includes('<span class="chip">#seo</span>') && html.includes('<span class="chip">#для_тёмы</span>'),
    "тег — метка без ссылки",
  );
  assert.ok(
    !html.includes("?tag=") &&
      !html.includes('class="filters"') &&
      !html.includes('id="feed"') &&
      !html.includes("Лента"),
    "ленты и фильтров на странице нет",
  );
  assert.ok(html.includes('<a href="/admin/dashboard/5">#5</a>'), "номер заметки ведёт на её тред");
  assert.ok(
    html.includes('см. <a href="/admin/dashboard/66">#66</a> и (<a href="/admin/dashboard/68">#68</a>)'),
    "номера в тексте — ссылки",
  );
  assert.ok(
    html.includes("PR #7;") && !html.includes('/admin/dashboard/7"'),
    "номер pull request ссылкой не становится",
  );
  assert.ok(html.includes('&lt;b&gt;<a href="/admin/dashboard/12">#12</a>&lt;/b&gt;'), "текст по-прежнему экранирован");
  assert.ok(html.includes('<a href="/admin/team/board/">← к доске</a>'), "назад — на доску");
  assert.ok(
    boardHtml({ thread: { note, replies: [] }, roles: ROLES }).includes('action="/admin/dashboard/5/reply"') &&
      !html.includes('name="assignee"><option value="">—</option>'),
    "форма ответа, а не новой задачи",
  );

  const card = (n) => boardHtml({ thread: { note: n, replies: [] }, canArchive: true, roles: ROLES });
  assert.ok(
    card(TASK).includes('class="card note st-doing" id="n5"') &&
      card(TASK).includes('<b class="stt stt-doing">в процессе</b>'),
  );
  assert.ok(card({ ...TASK, status: "approved" }).includes('class="card note st-approved" id="n5"'));
  assert.ok(
    card({ ...TASK, kind: "idea", status: null }).includes('class="card note" id="n5"'),
    "у идеи статуса и цвета нет",
  );
  const arch = card({
    ...TASK,
    status: "open",
    archived: true,
    archive_note: "заменена → #9",
    archived_by: "директор",
  });
  assert.ok(
    arch.includes('class="card note st-open archived" id="n5"') &&
      arch.includes('в архиве: заменена → <a href="/admin/dashboard/9">#9</a> — директор'),
    "архивная карточка приглушена",
  );
  const thread = boardHtml({
    thread: { note: TASK, replies: [{ ...TASK, id: 50, kind: "report", status: null, parent_id: 5 }] },
    canArchive: true,
    roles: ROLES,
  });
  assert.ok(thread.includes('<form method="post" action="/admin/dashboard/5/archive" class="act arch-form">'));
  for (const r of ARCHIVE_REASONS) assert.ok(thread.includes(`<option>${r}</option>`), r);
  assert.equal(thread.split('/archive"').length - 1, 1, "форма одна — у самой заметки, не у ответов");
  assert.ok(
    thread.includes('action="/admin/dashboard/5/plan"') &&
      thread.includes('<option value="marketer" selected>маркетолог</option>'),
    "форма плана с текущим исполнителем",
  );
  assert.ok(!boardHtml({ thread: { note: TASK, replies: [] }, canArchive: false, roles: ROLES }).includes('/archive"'));
  const archived = boardHtml({
    thread: { note: { ...TASK, archived: true, archive_note: "не нужна", archived_by: "админ" }, replies: [] },
    canArchive: true,
    roles: ROLES,
  });
  assert.ok(
    archived.includes('action="/admin/dashboard/5/unarchive"') &&
      !archived.includes('/5/archive"') &&
      !archived.includes('/5/plan"'),
  );
});

test("воркер: фильтр списка по тегу, исполнителю и роли — целые значения, мусор не фильтрует", async () => {
  assert.deepEqual(tagClause("#SEO"), { tag: "seo", sql: "(',' || n.tags || ',') LIKE ? ESCAPE '\\'", arg: "%,seo,%" });
  assert.equal(tagClause("для_тёмы").arg, "%,для\\_тёмы,%", "подчёркивание экранировано");
  for (const bad of ["", null, "два слова", "a,b", "%", "x".repeat(25)])
    assert.equal(tagClause(bad), null, String(bad));
  const seen = [];
  const env = {
    DB: {
      prepare: (sql) => ({
        bind: (...args) => ({
          all: async () => {
            seen.push({ sql, args });
            return { results: [] };
          },
        }),
      }),
    },
  };
  await listNotes(
    env,
    new URLSearchParams({ board: "admin", kind: "task", tag: "SEO", assignee: "marketer", role: "Директор" }),
  );
  assert.ok(
    seen[0].sql.includes("(',' || n.tags || ',') LIKE ? ESCAPE") &&
      seen[0].sql.includes("n.assignee = ?") &&
      !seen[0].sql.includes("n.role = ?"),
    "тег и исполнитель в запросе, негодная роль — нет",
  );
  assert.deepEqual(seen[0].args.slice(0, 4), ["admin", "task", "%,seo,%", "marketer"]);
  await listNotes(env, new URLSearchParams({ tag: "не тег" }));
  assert.ok(
    !seen[1].sql.includes("LIKE") && seen[1].args[0] === "admin",
    "негодный тег список не сужает; без board — доска команды",
  );
});

// ---------- HTTP entry behind the password: write, status, plan, archive, command ----------

test("доска команды в браузере: запись от админа, статус, план, архив; чужая форма отклонена; данные доходят до воркера", async (t) => {
  const NOTE = { ...TASK, id: 72 };
  const calls = [],
    realFetch = globalThis.fetch;
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String(input)),
      method = (init.method || "GET").toUpperCase();
    calls.push({ method, path: u.pathname, query: u.searchParams, body: init.body ? JSON.parse(init.body) : null });
    if (method === "POST" && u.pathname === "/api/board") return json({ note: NOTE }, 201);
    if (u.pathname === "/api/board/72") return json({ note: NOTE, replies: [] });
    if (u.pathname.startsWith("/api/board/72/"))
      return json({
        note: {
          ...NOTE,
          archived: u.pathname.endsWith("archive") && calls.at(-1).body.archived !== false,
          archive_note: calls.at(-1).body.reason || null,
          status: calls.at(-1).body.status || NOTE.status,
        },
        from: "doing",
      });
    if (u.pathname === "/api/team") return json({ days: 30, roles: ROLES.map((r) => ({ ...r, stats: {} })) });
    return json({ board: "admin", notes: [NOTE], next: null });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
  const browser = {
    accept: "text/html,application/xhtml+xml",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "document",
  };
  const hit = (path, init = {}) => {
    const url = new URL(`${A}${path}`);
    return boardAdmin(
      new Request(url, { ...init, headers: { ...browser, ...(init.headers || {}) } }),
      env,
      url,
      url.pathname.slice("/admin/dashboard".length),
    );
  };
  const form = (fields) => ({
    method: "POST",
    body: new URLSearchParams(fields).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });

  const page = await hit("", { method: "GET" });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(
    html.includes('id="kb"') &&
      html.includes('class="kb-col"') &&
      html.includes('<script src="/admin/board.js" defer></script>'),
    "по умолчанию — доска-канбан с внешним скриптом",
  );
  const staff = await (await hit("?view=staff", { method: "GET" })).text();
  assert.ok(
    !staff.includes("Для Тёмы") &&
      !staff.includes("Таймлайн") &&
      staff.includes('id="og"') &&
      staff.includes('class="og-node') &&
      staff.includes('<script src="/admin/staff.js" defer></script>') &&
      !staff.includes("/admin/board.js") &&
      !staff.includes('id="kb"'),
    "штат — только граф со своим скриптом: ленты задач под ним нет, доски нет",
  );
  const hireOpen = await (await hit("?view=staff&add=director", { method: "GET" })).text();
  assert.ok(
    hireOpen.includes('id="og-panel"') &&
      hireOpen.includes('action="/admin/dashboard/hire"') &&
      hireOpen.includes("под «директор»"),
    "ссылка «+» без скрипта открывает форму найма под графом",
  );
  const roleUrl = new URL(`${A.replace("/admin/dashboard", "")}/admin/team/staff/marketer/?tab=all`);
  const roleOpen = await (
    await boardAdmin(new Request(roleUrl, { headers: browser }), env, roleUrl, "", { view: "role", role: "marketer" })
  ).text();
  assert.ok(
    roleOpen.includes('action="/admin/dashboard/team/marketer/update"') &&
      roleOpen.includes('action="/admin/dashboard/team/marketer/rotate"') &&
      roleOpen.includes('action="/admin/dashboard/team/marketer/fire"'),
    "страница роли: правка, токен, увольнение — формами на прежние адреса записи",
  );
  const oldRole = new URL(`${A.replace("/admin/dashboard", "")}/admin/team/staff/?role=marketer`);
  const moved = await boardAdmin(new Request(oldRole, { headers: browser }), env, oldRole, "", { view: "staff" });
  assert.deepEqual(
    [moved.status, moved.headers.get("location")],
    [303, "/admin/team/staff/marketer/"],
    "старый адрес карточки (?role=) ведёт на её страницу",
  );
  const old = await (await hit("?view=feed", { method: "GET" })).text();
  assert.ok(
    old.includes('id="kb"') && !old.includes('id="feed"') && !old.includes(">Лента<"),
    "ленты нет: старый адрес открывает доску",
  );
  assert.ok(!html.includes("view=feed") && !html.includes(">Лента<"), "во вкладках ленты нет");

  const posted = await hit(
    "",
    form({
      text: "ЧТО: проверка",
      kind: "task",
      assignee: "marketer",
      due: "2026-11-30",
      expect: "видно",
      metric: "м",
      level: "",
    }),
  );
  assert.equal(posted.status, 303);
  assert.ok(decodeURIComponent(posted.headers.get("location")).startsWith("/admin/dashboard/72?msg=Записано: #72"));
  const sent = calls.find((c) => c.method === "POST" && c.path === "/api/board").body;
  assert.deepEqual(
    [sent.actor_id, sent.assignee, sent.due, sent.expect, sent.metric, sent.level, sent.board, sent.voter],
    ["admin", "marketer", "2026-11-30", "видно", "м", undefined, "admin", "agent:admin"],
    "роль владельца и план уходят воркеру",
  );

  assert.equal((await hit("/72/status/done", form({}))).status, 303);
  assert.deepEqual(
    [calls.at(-1).path, calls.at(-1).body.status, calls.at(-1).body.actor_id],
    ["/api/board/72/status", "done", "admin"],
  );
  assert.equal(
    (await hit("/72/plan", form({ due: "2026-12-01", expect: "готово", assignee: "director", level: "", metric: "" })))
      .status,
    303,
  );
  assert.deepEqual(
    [calls.at(-1).path, calls.at(-1).body.due, calls.at(-1).body.assignee, calls.at(-1).body.level],
    ["/api/board/72/plan", "2026-12-01", "director", ""],
  );
  const done = await hit("/72/archive", form({ reason: "заменена", detail: "→ #73" }));
  assert.ok(
    decodeURIComponent(done.headers.get("location")).startsWith(
      "/admin/dashboard/72?msg=#72: в архиве — заменена → #73",
    ),
  );
  assert.deepEqual(
    [calls.at(-1).body.archived, calls.at(-1).body.reason, calls.at(-1).body.actor_id],
    [true, "заменена → #73", "admin"],
  );

  const before = calls.length;
  const foreign = await hit("/72/archive", {
    ...form({ reason: "сделано" }),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" },
  });
  assert.equal(foreign.status, 403, "чужая форма отклонена");
  assert.equal(calls.length, before, "и до воркера не доходит");
  assert.equal((await hit("/72/archive", { method: "GET" })).status, 303, "GET в архив не убирает");
  assert.equal(calls.length, before);

  // a rule error from the worker — 400 with text, not 502 (Cloudflare replaces a 502 body with its own)
  globalThis.fetch = (
    (realGo) =>
    async (input, init = {}) => {
      const u = new URL(String(input));
      if (
        (init.method || "GET") === "POST" &&
        u.pathname === "/api/board" &&
        JSON.parse(init.body).text === "без плана"
      )
        return json({ error: "У задачи нужно «ГОТОВО, КОГДА» (expect)" }, 400);
      return realGo(input, init);
    }
  )(globalThis.fetch);
  const noPlan = await hit("", {
    method: "POST",
    body: JSON.stringify({ text: "без плана", kind: "task", assignee: "marketer" }),
    headers: { "content-type": "application/json", accept: "application/json" },
  });
  assert.equal(noPlan.status, 400);
  assert.match((await noPlan.json()).error, /ГОТОВО, КОГДА/);
  const bad = await hit("", form({ text: "задача", kind: "task", due: "завтра" }));
  assert.ok(
    decodeURIComponent(bad.headers.get("location")).includes("ГГГГ-ММ-ДД"),
    "ошибка проверки — сообщением на странице",
  );
  assert.equal(calls.length, before, "до воркера не дошло");

  await hit(".json?archived=1&kind=task&assignee=marketer", { method: "GET", headers: { accept: "*/*" } });
  const list = calls.filter((c) => c.method === "GET" && c.path === "/api/board" && c.query.get("archived")).at(-1); // a list for machines, not team command requests
  assert.deepEqual(
    [list.query.get("archived"), list.query.get("kind"), list.query.get("assignee")],
    ["1", "task", "marketer"],
  );
  const txt = await (await hit(".txt", { method: "GET", headers: { accept: "*/*" } })).text();
  assert.ok(txt.startsWith("Доска команды «Да это Тёма»"), "текст для LLM отдаётся по .txt");
});

// a thread and a task have a number and their own page; a reply that is not a task — an anchor in the thread; the old reply address — 302
test("адреса заметок: задача-ответ — свой адрес, ответ-заметка — якорь в треде", () => {
  const ROOT = { ...TASK, id: 331, kind: "note", status: null, assignee: null };
  const subTask = { ...TASK, id: 341, parent_id: 331, status: "open" };
  const reply = {
    ...TASK,
    id: 339,
    kind: "report",
    status: null,
    parent_id: 331,
    assignee: null,
    text: "отчёт, см. #341 и #339",
  };
  assert.equal(noteHref("/admin/dashboard", ROOT), "/admin/dashboard/331");
  assert.equal(
    noteHref("/admin/dashboard", subTask),
    "/admin/dashboard/341",
    "задача, поставленная в треде, — свой адрес",
  );
  assert.equal(noteHref("/admin/dashboard", reply), "/admin/dashboard/331#r339", "ответ — якорь в треде");
  const html = boardHtml({ thread: { note: ROOT, replies: [subTask, reply] }, roles: ROLES });
  assert.ok(
    html.includes('id="r339"') &&
      html.includes('<a href="/admin/dashboard/331#r339">ответ</a>') &&
      !html.includes(">#339</a> ·"),
    "у ответа якорь и ссылка «ответ» вместо номера",
  );
  assert.ok(
    html.includes('id="n341"') && html.includes('<a href="/admin/dashboard/341">#341</a> ·'),
    "у задачи-ответа номер и свой адрес",
  );
  assert.ok(
    html.includes(
      'см. <a href="/admin/dashboard/341" title="#341">#341</a> и <a href="/admin/dashboard/331#r339" title="#339">ответ</a>',
    ),
    "#NNN в тексте — по тому же правилу: ответ — ссылкой «ответ»",
  );
  assert.equal(
    linkify("#339", "/admin/dashboard"),
    '<a href="/admin/dashboard/339">#339</a>',
    "чужой номер — на /<id>, там 302",
  );
  assert.ok(
    boardAtom({ data: { notes: [ROOT, subTask, reply] } }).includes(
      '<link href="https://daetotyoma.com/admin/dashboard/331#r339"/>',
    ) &&
      boardAtom({ data: { notes: [subTask] } }).includes('<link href="https://daetotyoma.com/admin/dashboard/341"/>'),
    "Atom — те же адреса",
  );
  assert.ok(
    boardMd({
      data: {
        notes: [
          { ...reply, replies: 0 },
          { ...ROOT, replies: 2 },
        ],
      },
    }).includes("**[#331](https://daetotyoma.com/admin/dashboard/331)** заметка · @директор") &&
      boardMd({ data: { notes: [reply] } }).includes("**[ответ](https://daetotyoma.com/admin/dashboard/331#r339)**"),
  );
});

test("старый адрес ответа в браузере — 302 к якорю в треде; задача и машины — как раньше", async (t) => {
  const realFetch = globalThis.fetch;
  const json = (data) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  const notes = {
    339: { ...TASK, id: 339, kind: "report", status: null, parent_id: 331, assignee: null },
    341: { ...TASK, id: 341, parent_id: 331 },
  };
  globalThis.fetch = async (input) => {
    const u = new URL(String(input)),
      m = u.pathname.match(/^\/api\/board\/(\d+)$/);
    if (m) return json({ note: notes[m[1]], replies: [] });
    if (u.pathname === "/api/team") return json({ days: 30, roles: ROLES.map((r) => ({ ...r, stats: {} })) });
    return json({ board: "admin", notes: [], next: null });
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
  const hit = (path, accept = "text/html") => {
    const url = new URL(`${A}${path}`);
    return boardAdmin(
      new Request(url, { headers: { accept, "sec-fetch-site": "same-origin" } }),
      env,
      url,
      url.pathname.slice("/admin/dashboard".length),
    );
  };
  const old = await hit("/339");
  assert.deepEqual(
    [old.status, old.headers.get("location")],
    [302, "/admin/dashboard/331#r339"],
    "старый адрес ответа ведёт в тред",
  );
  const task = await hit("/341");
  assert.equal(task.status, 200, "задача-ответ открывается по своему адресу");
  assert.ok((await task.text()).includes("<h1>Команда · #341</h1>"));
  assert.equal((await hit("/339", "application/json")).status, 200, "машинам — данные заметки, без переадресации");
});
