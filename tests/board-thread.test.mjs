// The thread page: the author's avatar, paragraphs and field labels, the plan edit under a disclosure, a subtask
// as a collapsed row, "Thread outline", buttons in words. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boardHtml, linkify, mentionList } from "../functions/_lib/board.mjs";
import { boardConfig } from "../functions/_lib/kanban.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

const ROLES = [
  { id: "admin", name: "Тёма", kind: "owner", state: "active" },
  { id: "director", name: "директор", kind: "lead", state: "active", dept: "hq" },
  { id: "marketer", name: "маркетолог", kind: "worker", state: "active", dept: "audience" },
];
const ROOT = {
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
  metric: null,
  estimate: null,
  returns: 0,
  score: 0,
  created_at: "2026-11-23T10:00:00Z",
  text: "ЧТО: выложить пост\nЗАЧЕМ: охват <b>x</b>\n\nВторой абзац, ПРИМЕЧАНИЕ: не метка\nГОТОВО, КОГДА: вышел",
  tags: [],
};
const reply = (id, o = {}) => ({
  ...ROOT,
  id,
  kind: "note",
  status: null,
  parent_id: 5,
  assignee: null,
  expect: null,
  due: null,
  author: "маркетолог",
  role: "marketer",
  created_at: `2026-11-23T1${id % 10}:00:00Z`,
  text: `ответ номер ${id}\nвторая строка`,
  ...o,
});
const page = (replies = [], extra = {}) =>
  boardHtml({
    thread: { note: ROOT, replies, refs: {} },
    roles: ROLES,
    canArchive: true,
    today: "2026-11-23",
    ...extra,
  });

test("author avatar: the role's department color and two letters; a human without a role is the admin's black tile; a signature without a role is grey", () => {
  const html = page([
    reply(50, { role: "director", author: "директор" }),
    reply(51, { role: null, human: true, author: "админ" }),
    reply(52, { role: null, human: false, author: "письмо" }),
  ]);
  assert.ok(
    html.includes('<span class="av md" style="--c:#c9d1e0" aria-hidden="true">ДИ</span>'),
    "a role gets its department color (HQ) and two letters of its name",
  );
  assert.ok(
    html.includes('<span class="av lg" style="--c:#c9d1e0" aria-hidden="true">ДИ</span>'),
    "a task in the thread header gets a large avatar",
  );
  assert.ok(
    html.includes('<span class="av md top" style="--c:#d8dde8" aria-hidden="true">ТЁ</span>'),
    "a human without a role is Tyoma: the admin's black tile",
  );
  assert.ok(
    html.includes('<span class="av md" style="--c:#8b949e" aria-hidden="true">ПИ</span>'),
    "no role and not a human — a grey tile with the signature's letters",
  );
  assert.ok(!html.includes("note-av"), "no old avatars in the thread");
});

test("text: paragraphs by blank lines, field labels (WHAT:, DONE WHEN:) highlighted, foreign markup escaped", () => {
  const html = page();
  assert.ok(
    html.includes(
      '<p class="note-text"><b class="fld">ЧТО:</b> выложить пост<br><b class="fld">ЗАЧЕМ:</b> охват &lt;b&gt;x&lt;/b&gt;</p>',
    ),
    "the first paragraph has lines joined by <br>, field labels in bold",
  );
  assert.ok(
    html.includes(
      '<p class="note-text">Второй абзац, ПРИМЕЧАНИЕ: не метка<br><b class="fld">ГОТОВО, КОГДА:</b> вышел</p>',
    ),
    "a label only at the start of a line; the second paragraph is its own <p>",
  );
  const table = boardHtml({
    thread: { note: { ...ROOT, text: "Итоги\n\n| а | б |\n|---|---|\n| 1 | 2 |\n\nконец" }, replies: [] },
    roles: ROLES,
  });
  assert.ok(
    table.includes('<div class="scroll"><table class="md">') && table.includes('<p class="note-text">конец</p>'),
    "a table as a block, paragraphs around it as before",
  );
});

test('plan and archive edits are under a disclosure, "restore from archive" is in view, replies have no form', () => {
  const html = page([reply(50)]);
  const edit = html.match(/<details class="note-edit">.*?<\/details>/s)?.[0] || "";
  assert.ok(
    edit.includes('action="/admin/dashboard/5/plan"') &&
      edit.includes('action="/admin/dashboard/5/archive"') &&
      edit.includes("<summary>Править: кому, срок, план, архив</summary>"),
    "plan and archive inside the disclosure",
  );
  assert.equal(html.split('class="note-edit"').length - 1, 1, "one disclosure — on the task itself");
  const arch = boardHtml({
    thread: {
      note: { ...ROOT, status: "open", archived: true, archive_note: "не нужна", archived_by: "админ" },
      replies: [],
    },
    canArchive: true,
    roles: ROLES,
  });
  assert.ok(
    arch.includes('action="/admin/dashboard/5/unarchive"') && !arch.includes('class="note-edit"'),
    'an archived one has "restore from archive" without a disclosure',
  );
  assert.ok(
    !boardHtml({ thread: { note: ROOT, replies: [] }, canArchive: false, roles: ROLES }).includes('/archive"'),
    "without the archive right there is no form, plan editing stays",
  );
});

test("transition buttons are action words, the status is in the hint", () => {
  const html = page();
  // one dictionary (board.mjs): an action — where the task goes (STEP_LABELS), a status — by the board column (STATUS_NAMES)
  for (const [to, label, status] of [
    ["open", "В бэклог", "в бэклоге"],
    ["done", "На ревью", "на ревью"],
    ["rejected", "Вернуть", "возврат"],
  ])
    assert.ok(
      html.includes(
        `action="/admin/dashboard/5/status/${to}"><button type="submit" class="light" title="Статус станет «${status}»">${label}</button>`,
      ),
      label,
    );
  assert.ok(
    !html.includes("→ открыта") &&
      !html.includes("→ в работе") &&
      !html.includes("→ в бэклоге") &&
      !html.includes("→ в процессе"),
    "no arrows with the status name",
  );
  for (const old of ["Вернуть в бэклог", "Взять в работу", "Готово — на проверку", "Отклонить"])
    assert.ok(!html.includes(`>${old}</button>`), `the old action name is gone: ${old}`);
});

test("a subtask in the thread is a collapsed card: title and facts, text on click; a reply is a plain one", () => {
  const sub = {
    ...ROOT,
    id: 60,
    task_no: 9,
    parent_id: 5,
    status: "approved",
    author: "директор",
    text: "ЧТО: сделать блок на /collabs/\nЗАЧЕМ: письма",
  };
  const html = page([sub, reply(61)]);
  const card =
    html.match(/<article class="card note st-approved" id="n60" data-kind="task">.*?<\/article>/s)?.[0] || "";
  assert.ok(
    card.includes('<div class="note-title">сделать блок на /collabs/</div>') &&
      card.includes('<details class="note-more"><summary>текст и план задачи</summary>'),
    "the title is visible, the text collapsed",
  );
  assert.ok(card.includes('<b class="fld">ЗАЧЕМ:</b> письма'), "the text inside the disclosure is in place");
  const rep = html.match(/<article class="card note reply" id="r61" data-kind="note">.*?<\/article>/s)?.[0] || "";
  assert.ok(rep && !rep.includes("note-more") && rep.includes("ответ номер 61"), "a reply does not collapse");
});

test('"Thread outline": from four messages, a line per message with a link; a short thread has none; to the form — "reply ↓"', () => {
  const four = [
    reply(50),
    reply(51, { kind: "report" }),
    { ...ROOT, id: 60, task_no: 9, parent_id: 5, text: "ЧТО: подзадача" },
    reply(52),
  ];
  const html = page(four);
  const outline = html.match(/<details class="outline" open>.*?<\/details>/s)?.[0] || "";
  assert.ok(
    outline.includes("<summary>Ход треда: 4 сообщения</summary>") &&
      outline.includes('href="#r50"') &&
      outline.includes('href="#r51"') &&
      outline.includes('href="#n60"') &&
      outline.includes('href="#r52"'),
    "links to the replies and to the subtask",
  );
  assert.ok(
    outline.includes("<b>маркетолог</b> · отчёт") &&
      outline.includes("№9 задача") &&
      outline.includes("ответ номер 50"),
    "who, kind and the start of the text",
  );
  assert.ok(
    outline.includes('href="#r52">к последнему ↓</a>') && outline.includes('href="#reply">ответить ↓</a>'),
    "to the last one and to the form",
  );
  assert.ok(
    html.includes('class="card write" id="reply"') && html.includes('<a href="#reply">ответить ↓</a>'),
    "the form has an anchor, a link to it under the title",
  );
  assert.ok(!page([reply(50), reply(51), reply(52)]).includes('class="outline"'), "three messages have no outline");
  assert.ok(!page().includes('class="outline"') && !page().includes("<h2>"), "neither does a task without replies");
});

test("header: the first line is who and when, the second is facts (to whom, due, returns, tags, done by, decided); a count without a value is 0", () => {
  const html = boardHtml({
    thread: {
      note: { ...ROOT, score: undefined, returns: 2, tags: ["seo"], done_by: "маркетолог", approved_by: "директор" },
      replies: [],
    },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(
    /<span class="muted note-facts">кому → <a class="tc" data-role="marketer" href="\/admin\/team\/staff\/marketer\/"[^>]*>.*?<span class="tc-n">маркетолог<\/span><\/a> · срок 30.11.2026 · <span class="down">возвратов 2<\/span> · <span class="chip">#seo<\/span> · сделал маркетолог · решил директор<\/span>/.test(
      html,
    ),
    "facts on a separate line",
  );
  assert.ok(html.includes('<b class="score">0</b>') && !html.includes("undefined"), 'no count — zero, not "undefined"');
  assert.ok(
    html.includes(" · 23.11.2026, 11:00</span>"),
    'when — in the one admin format "DD.MM.YYYY, HH:MM", Vienna time',
  );
  assert.ok(
    !html.includes("готово, когда: пост вышел") && !html.includes('class="muted plan"'),
    '"done when" is already in the task text (the DONE WHEN section) — the plan line does not repeat it',
  );
  const plain = boardHtml({
    thread: { note: { ...ROOT, text: "ЧТО: выложить пост", metric: "охват · 1 · 2" }, replies: [] },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(
    plain.includes('<div class="muted plan">готово, когда: пост вышел · метрика: охват · 1 · 2</div>'),
    "not in the text — the plan line shows it",
  );
  const both = boardHtml({
    thread: { note: { ...ROOT, metric: "охват · 1 · 2" }, replies: [] },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(
    both.includes('<div class="muted plan">метрика: охват · 1 · 2</div>'),
    'metric and estimate stay even when "done when" is hidden',
  );
  assert.ok(
    html.includes('<div class="thread">') && html.includes('<div class="note-foot">'),
    "thread column and card footer with votes",
  );
});

// ---- thread size and mentions: "@id" — a chip with an avatar, the "@" hint, the rail and days ----
const MN = "/admin/dashboard";
const chip = (id, name, letter, color) =>
  `<a class="tc" data-role="${id}" href="/admin/team/staff/${id}/" title="@${id} · карточка роли в «Штате»" style="--dc:${color}"><span class="av xs" style="--c:${color}" aria-hidden="true">${letter}</span><span class="tc-n">${name}</span></a>`;

test('"@id" of a known role is an "avatar + name" chip; an unknown id, an email address and text without a directory stay as before', () => {
  const out = linkify("позови @marketer, @Director и @ghost; пиши a@marketer.com", MN, null, ROLES);
  assert.ok(
    out.includes(chip("marketer", "маркетолог", "М", "#e66bff")),
    "a role from the directory is a chip: a square in the department color, a neutral border",
  );
  assert.ok(
    out.includes(chip("director", "директор", "Д", "#c9d1e0")),
    "case in the text does not matter: @Director → role director",
  );
  assert.ok(
    out.includes(
      '<a class="mention" href="/admin/team/staff/ghost/" title="роль ghost: карточка в «Штате»">@ghost</a>',
    ),
    'an unknown id is an "@id" link, as before',
  );
  assert.ok(
    out.includes("a@marketer.com") && !out.includes('role=marketer#og-panel">a@'),
    "an email address is not a mention",
  );
  assert.ok(
    linkify("@marketer", MN).includes(">@marketer</a>") && !linkify("@marketer", MN).includes('class="tc"'),
    'without a role directory — an "@id" link',
  );
  const evil = linkify("@x1", MN, null, [{ id: "x1", name: "<img src=x onerror=1>", kind: "worker" }]);
  assert.ok(!evil.includes("<img") && evil.includes("&lt;img src=x onerror=1&gt;"), "the role name is escaped");
});

test('thread: replies on a "rail" by day, the reply kind in data-kind, "@id" in text as a chip; the note text keeps "@id"', () => {
  const html = page([
    reply(50),
    reply(51, { kind: "report", created_at: "2026-11-23T18:00:00Z" }),
    reply(52, { text: "ответ @director: готово", created_at: "2026-11-24T09:00:00Z" }),
  ]);
  assert.ok(
    html.includes('<div class="replies">') && html.includes('data-kind="report"'),
    "replies in one rail block, the kind as an attribute",
  );
  assert.deepEqual(
    [...html.matchAll(/<div class="day-sep" role="separator"><span>([^<]+)<\/span><\/div>/g)].map((m) => m[1]),
    ["23.11.2026", "24.11.2026"],
    "a divider when the day changes, not before every reply; the date in the one admin format DD.MM.YYYY",
  );
  assert.ok(
    html.includes(`ответ ${chip("director", "директор", "Д", "#c9d1e0")}: готово`),
    "a mention in a reply is a chip with an avatar",
  );
  assert.equal(page([]).includes('class="replies"'), false, "no replies — no block");
});

test('reply form: the field has a role list for "@" (no fired roles), one external script', () => {
  const roles = [
    ...ROLES,
    { id: "gone", name: "бывший", kind: "worker", state: "fired" },
    { id: "soon", name: "будущий", kind: "worker", state: "planned" },
  ];
  const html = page([], { roles });
  const attr = html.match(/<textarea name="text"[^>]*data-mentions="([^"]*)"/)?.[1] || "";
  const list = JSON.parse(attr.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  assert.deepEqual(
    list.map((r) => r.id),
    ["admin", "director", "marketer", "soon"],
    "no fired roles, a planned one is there (the script hides it in the hint)",
  );
  assert.equal(list[0].human, true, "Tyoma is a human");
  assert.deepEqual(
    [list[1].color, list[1].glyph, list[1].top],
    ["#c9d1e0", "ДИ", false],
    "color and letters are the same as the author's in the thread",
  );
  assert.deepEqual([list[0].glyph, list[0].top], ["ТЁ", true], "Tyoma is the black tile");
  assert.equal(list.find((r) => r.id === "soon").state, "planned");
  assert.ok(html.includes('<script src="/admin/mention.js" defer></script>'));
  assert.deepEqual(
    mentionList(ROLES).map((r) => r.name),
    ["Тёма", "директор", "маркетолог"],
  );
  assert.deepEqual(
    boardConfig({ roles }).mentions.map((r) => r.id),
    ["admin", "director", "marketer", "soon"],
    "the task window on the board has the same list in its settings",
  );
});

test('public/admin/mention.js: "@" at the start of a word, not in an email address; search by id and name; no markup from foreign text', () => {
  const js = readFileSync(new URL("../public/admin/mention.js", import.meta.url), "utf8");
  const TOKEN = new Function(`return ${js.match(/const TOKEN = (\/.*\/u);/)[1]}`)();
  const q = (text) => TOKEN.exec(text)?.[2];
  assert.equal(q("Привет, @"), "", 'just "@" — the whole list');
  assert.equal(q("Привет, @раз"), "раз", "part of a name in Cyrillic");
  assert.equal(q("(@ana"), "ana", "after a parenthesis");
  assert.equal(q("@dev"), "dev", "at the start of the field");
  assert.equal(q("строка\n@aud"), "aud", "at the start of a line");
  assert.equal(q("test@dev"), undefined, "an email address is not a mention");
  assert.equal(q("@dev готово"), undefined, "after a space the cursor is no longer in the mention");
  assert.ok(
    !/innerHTML|insertAdjacentHTML|outerHTML|eval\(|new Function|document\.write/.test(js),
    "a foreign name does not become markup",
  );
  assert.ok(
    /aria-activedescendant/.test(js) && /"listbox"/.test(js) && /"Escape"/.test(js) && /setRangeText/.test(js),
    'the list works from the keyboard and for screen readers, the insertion is "@id "',
  );
  const board = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    board.includes("function inline(") &&
      board.includes("tyomaMention?.attach(text,") &&
      board.includes("tyomaMention?.attach(fDetails,"),
    "in the task window: chips in replies and the hint in two fields",
  );
});

// ---- links in the task window: links in threads must be tappable ----
// The text parser in public/admin/board.js is a pure function between markers; the rules match linkify on the thread page.
const tokens = (() => {
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  const src = js.slice(js.indexOf("// <tokens>"), js.indexOf("// </tokens>"));
  return new Function(`${src}; return tokens;`)();
})();
const kinds = (text) =>
  tokens(text)
    .filter((k) => k.t !== "text")
    .map((k) => `${k.t}:${k.v}`);
const rebuilt = (text) =>
  tokens(text)
    .map((k) => (k.t === "text" ? k.v : k.raw))
    .join("");

test('task window: URLs, "No.N", "#id" are links; trailing punctuation, "PR #7", an email address and foreign schemes are not', () => {
  assert.deepEqual(
    kinds("смотри https://a.b/c?d=1, и (https://x.y/z). ок"),
    ["url:https://a.b/c?d=1", "url:https://x.y/z"],
    "a comma, a parenthesis and a period are not part of the URL",
  );
  assert.deepEqual(
    kinds("https://en.wikipedia.org/wiki/Foo_(bar)"),
    ["url:https://en.wikipedia.org/wiki/Foo_(bar)"],
    "a paired parenthesis is part of the URL",
  );
  assert.deepEqual(
    kinds("javascript:alert(1) data:text/html,x ftp://x.y/z https:// https:///a"),
    [],
    "only http(s) with a host; other schemes are text",
  );
  assert.deepEqual(
    kinds("см. №121 и № 5, задача #475."),
    ["no:121", "no:5", "id:475"],
    '"No. N" with a space too, "#475." without the period',
  );
  assert.deepEqual(kinds("PR #7, #8 и #9 но #10"), ["id:10"], "pull request numbers do not become links");
  assert.deepEqual(
    kinds("a#12 &#39; x№5 #"),
    [],
    'a hash inside a word, an entity and "No." inside a word are not links',
  );
  assert.deepEqual(
    kinds("@dev, пиши a@dev.com и @Site-Lead!"),
    ["mention:dev", "mention:site-lead"],
    "a mention without an email address, case is normalized",
  );
  for (const text of [
    "смотри https://a.b/c?d=1, и (https://x.y/z). ок",
    "PR #7, №121, @dev.\nстрока https://at.pinterest.com/pin/1/ — конец",
    "",
  ])
    assert.equal(rebuilt(text), text, "the text is neither lost nor changed");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('target: "_blank", rel: "noopener noreferrer"') &&
      js.includes("richText(d.details)") &&
      js.includes("inline(d.expect)"),
    'foreign URLs open in a new tab without opener; details and "done when" are parsed the same way',
  );
  const text = js.slice(js.indexOf("// <tokens>"), js.indexOf("// ---------- тред задачи в окне"));
  assert.ok(
    text.includes("function richText(") && !/innerHTML|insertAdjacentHTML|outerHTML/.test(text),
    "text parsing: foreign text does not become markup (innerHTML stays only in the board refresh from the server)",
  );
});

test('type and links (No.338, No.425): a type chip in the first line, a "Links" block — parent, subtasks and related ones with statuses and assignees; titles escaped', () => {
  const tree = {
    parent: {
      id: 5,
      task_no: 12,
      type: "epic",
      status: "doing",
      assignee: "director",
      archived: false,
      title: "ЧТО: большой <эпик>",
    },
    related: [
      { id: 6, task_no: 30, type: "defect", status: "done", assignee: "marketer", archived: false, title: "соседняя" },
      { id: 7, task_no: 31, type: null, status: "open", assignee: null, archived: false, title: "ещё одна" },
    ],
    children: [
      {
        id: 8,
        task_no: 41,
        type: "defect",
        status: "approved",
        assignee: "marketer",
        archived: false,
        title: "сломалась <ссылка>",
      },
      { id: 9, task_no: 42, type: null, status: "open", assignee: null, archived: true, title: "вторая" },
    ],
  };
  const html = boardHtml({
    thread: {
      note: { ...ROOT, task_no: 40, type: "epic", parent_no: 12, related: [30, 31] },
      replies: [],
      refs: {},
      tree,
    },
    roles: ROLES,
    canArchive: true,
    today: "2026-11-23",
  });
  assert.ok(
    html.includes('</a> · <span class="chip type-epic">эпик</span> · <b class="stt'),
    'the type chip is in the first header line, instead of the word "task"',
  );
  const links = html.slice(
    html.indexOf('<section class="card tree"'),
    html.indexOf("</section>", html.indexOf('<section class="card tree"')),
  );
  assert.ok(
    links.includes('<h2 class="first">Связи</h2>') &&
      links.includes('<h3 class="tree-h">Часть задачи</h3>') &&
      links.includes('<h3 class="tree-h">Связана с</h3>'),
    '"Links" block: three groups',
  );
  assert.ok(
    links.includes(
      '<a class="tree-no" href="/admin/team/board/task/12">№12</a> <span class="chip type-epic">эпик</span> <b class="stt stt-doing">в процессе</b> <span class="tree-title">большой &lt;эпик&gt;</span>',
    ),
    'parent: link, type, status, title without "WHAT:", escaped',
  );
  assert.ok(
    links.includes(
      '<a class="tree-no" href="/admin/team/board/task/30">№30</a> <span class="chip type-defect">дефект</span> <b class="stt stt-done">на ревью</b> <span class="tree-title">соседняя</span>',
    ) && links.includes('href="/admin/team/board/task/31">№31</a> <span class="chip type-task">задача</span>'),
    'related ones as lines with a status; without a type — "task"',
  );
  assert.ok(links.includes(phrase("board.treeKids", { total: 2, done: 1 })), "subtask count");
  assert.ok(
    links.includes(
      '<span class="chip type-defect">дефект</span> <b class="stt stt-approved">сделано</b> <span class="tree-title">сломалась &lt;ссылка&gt;</span>',
    ),
    "subtask: type, status, escaped title",
  );
  const who = ROLES.find((r) => r.id === "marketer");
  if (who) assert.ok(links.includes(`→ ${who.name}</span>`), "the subtask assignee by role name, not id");
  assert.ok(
    links.includes('<li class="archived"><a class="tree-no" href="/admin/team/board/task/42">№42</a>') &&
      links.includes("· в архиве"),
    "an archived one is dimmed and labeled",
  );
  assert.ok(
    !html.includes('note-facts">часть') && !html.includes("связана: <a"),
    "the page's main task has parent and links only in the block, not as a line in the facts",
  );
  // a tree from an old worker without parent and related — the numbers come from the task's own fields
  const bare = boardHtml({
    thread: {
      note: { ...ROOT, task_no: 40, parent_no: 12, related: [30] },
      replies: [],
      refs: {},
      tree: { children: [] },
    },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(
    bare.includes('href="/admin/team/board/task/12">№12</a>') &&
      bare.includes('href="/admin/team/board/task/30">№30</a>') &&
      bare.includes('<span class="chip type-task">задача</span>'),
    'without tree — links by number; a task without a type has the "task" chip',
  );
  assert.ok(
    html.includes('name="parent_no" inputmode="numeric" maxlength="9" value="12"') &&
      html.includes('name="related" maxlength="200" value="30, 31"') &&
      html.includes('<option value="epic" selected>эпик</option>'),
    "plan form: type and links",
  );
  assert.ok(
    !html.includes('href="/admin/dashboard/task/') && !bare.includes('href="/admin/dashboard/task/'),
    "links to tasks go only to the page under the board; /admin/dashboard keeps the form posts",
  );
  assert.ok(!page().includes('class="card tree"'), 'a task without links has no "Links" block');
});
