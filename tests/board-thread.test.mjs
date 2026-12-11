// Страница треда (просьба Тёмы 26.11.2026: «читать очень неудобно, нужно навести порядок»): аватарка автора, абзацы и подписи полей,
// правка плана под раскрывашкой, подзадача свёрнутой строкой, «Ход треда», кнопки словами. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boardHtml, linkify, mentionList } from "../functions/_lib/board.mjs";
import { boardConfig } from "../functions/_lib/kanban.mjs";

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

test("аватарка автора: цвет отдела роли и две буквы; человек без роли — чёрная плитка админа; подпись без роли — серая", () => {
  const html = page([
    reply(50, { role: "director", author: "директор" }),
    reply(51, { role: null, human: true, author: "админ" }),
    reply(52, { role: null, human: false, author: "письмо" }),
  ]);
  assert.ok(
    html.includes('<span class="av md" style="--c:#c9d1e0" aria-hidden="true">ДИ</span>'),
    "у роли — цвет её отдела (Штаб) и две буквы имени",
  );
  assert.ok(
    html.includes('<span class="av lg" style="--c:#c9d1e0" aria-hidden="true">ДИ</span>'),
    "у задачи в шапке треда — крупная аватарка",
  );
  assert.ok(
    html.includes('<span class="av md top" style="--c:#d8dde8" aria-hidden="true">ТЁ</span>'),
    "человек без роли — Тёма: чёрная плитка админа",
  );
  assert.ok(
    html.includes('<span class="av md" style="--c:#8b949e" aria-hidden="true">ПИ</span>'),
    "без роли и не человек — серая плитка с буквами подписи",
  );
  assert.ok(!html.includes("note-av"), "старых аватарок в треде нет");
});

test("текст: абзацы по пустым строкам, подписи полей («ЧТО:», «ГОТОВО, КОГДА:») выделены, чужая разметка экранирована", () => {
  const html = page();
  assert.ok(
    html.includes(
      '<p class="note-text"><b class="fld">ЧТО:</b> выложить пост<br><b class="fld">ЗАЧЕМ:</b> охват &lt;b&gt;x&lt;/b&gt;</p>',
    ),
    "первый абзац — строки через <br>, подписи полей жирным",
  );
  assert.ok(
    html.includes(
      '<p class="note-text">Второй абзац, ПРИМЕЧАНИЕ: не метка<br><b class="fld">ГОТОВО, КОГДА:</b> вышел</p>',
    ),
    "подпись — только в начале строки; второй абзац — отдельный <p>",
  );
  const table = boardHtml({
    thread: { note: { ...ROOT, text: "Итоги\n\n| а | б |\n|---|---|\n| 1 | 2 |\n\nконец" }, replies: [] },
    roles: ROLES,
  });
  assert.ok(
    table.includes('<div class="scroll"><table class="md">') && table.includes('<p class="note-text">конец</p>'),
    "таблица — блоком, абзацы вокруг — как раньше",
  );
});

test("правка плана и архива — под раскрывашкой, «вернуть из архива» — на виду, у ответов формы нет", () => {
  const html = page([reply(50)]);
  const edit = html.match(/<details class="note-edit">.*?<\/details>/s)?.[0] || "";
  assert.ok(
    edit.includes('action="/admin/dashboard/5/plan"') &&
      edit.includes('action="/admin/dashboard/5/archive"') &&
      edit.includes("<summary>Править: кому, срок, план, архив</summary>"),
    "план и архив внутри раскрывашки",
  );
  assert.equal(html.split('class="note-edit"').length - 1, 1, "раскрывашка одна — у самой задачи");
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
    "у архивной — «вернуть из архива» без раскрывашки",
  );
  assert.ok(
    !boardHtml({ thread: { note: ROOT, replies: [] }, canArchive: false, roles: ROLES }).includes('/archive"'),
    "без права архива формы нет, правка плана остаётся",
  );
});

test("кнопки перехода — словами действия, статус — в подсказке", () => {
  const html = page();
  // один словарь (board.mjs): действие — куда задача уходит (STEP_LABELS), статус — по колонке доски (STATUS_NAMES)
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
    "стрелок с названием статуса нет",
  );
  for (const old of ["Вернуть в бэклог", "Взять в работу", "Готово — на проверку", "Отклонить"])
    assert.ok(!html.includes(`>${old}</button>`), `прежнего названия действия нет: ${old}`);
});

test("подзадача в треде — свёрнутой карточкой: заголовок и факты, текст по нажатию; ответ — обычной", () => {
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
    "заголовок виден, текст свёрнут",
  );
  assert.ok(card.includes('<b class="fld">ЗАЧЕМ:</b> письма'), "текст внутри раскрывашки на месте");
  const rep = html.match(/<article class="card note reply" id="r61" data-kind="note">.*?<\/article>/s)?.[0] || "";
  assert.ok(rep && !rep.includes("note-more") && rep.includes("ответ номер 61"), "ответ не сворачивается");
});

test("«Ход треда»: от четырёх сообщений, строка на сообщение со ссылкой; короткий тред — без него; к форме — «ответить ↓»", () => {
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
    "ссылки на ответы и на подзадачу",
  );
  assert.ok(
    outline.includes("<b>маркетолог</b> · отчёт") &&
      outline.includes("№9 задача") &&
      outline.includes("ответ номер 50"),
    "кто, вид и начало текста",
  );
  assert.ok(
    outline.includes('href="#r52">к последнему ↓</a>') && outline.includes('href="#reply">ответить ↓</a>'),
    "к последнему и к форме",
  );
  assert.ok(
    html.includes('class="card write" id="reply"') && html.includes('<a href="#reply">ответить ↓</a>'),
    "у формы якорь, под заголовком — ссылка на неё",
  );
  assert.ok(!page([reply(50), reply(51), reply(52)]).includes('class="outline"'), "у трёх сообщений оглавления нет");
  assert.ok(!page().includes('class="outline"') && !page().includes("<h2>"), "у задачи без ответов — тоже");
});

test("шапка: первая строка — кто и когда, вторая — факты (кому, срок, возвраты, теги, сделал, решил); счёт без значения — 0", () => {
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
    "факты — отдельной строкой",
  );
  assert.ok(
    html.includes('<b class="score">0</b>') && !html.includes("undefined"),
    "нет счёта — нуль, а не «undefined»",
  );
  assert.ok(
    html.includes(" · 23.11.2026, 11:00</span>"),
    "когда — в одном формате админки «ДД.ММ.ГГГГ, ЧЧ:ММ», по Вене",
  );
  assert.ok(
    !html.includes("готово, когда: пост вышел") && !html.includes('class="muted plan"'),
    "«готово, когда» уже есть в тексте задачи (раздел «ГОТОВО, КОГДА») — строка плана его не повторяет",
  );
  const plain = boardHtml({
    thread: { note: { ...ROOT, text: "ЧТО: выложить пост", metric: "охват · 1 · 2" }, replies: [] },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(
    plain.includes('<div class="muted plan">готово, когда: пост вышел · метрика: охват · 1 · 2</div>'),
    "в тексте его нет — строка плана показывает",
  );
  const both = boardHtml({
    thread: { note: { ...ROOT, metric: "охват · 1 · 2" }, replies: [] },
    roles: ROLES,
    today: "2026-11-23",
  });
  assert.ok(
    both.includes('<div class="muted plan">метрика: охват · 1 · 2</div>'),
    "метрика и оценка остаются, даже когда «готово, когда» скрыто",
  );
  assert.ok(
    html.includes('<div class="thread">') && html.includes('<div class="note-foot">'),
    "колонка треда и подвал карточки с голосами",
  );
});

// ---- объём треда и упоминания (просьба Тёмы 26.11.2026): «@id» — чип с аватаркой, подсказка по «@», рельса и дни ----
const MN = "/admin/dashboard";
const chip = (id, name, letter, color) =>
  `<a class="tc" data-role="${id}" href="/admin/team/staff/${id}/" title="@${id} · карточка роли в «Штате»" style="--dc:${color}"><span class="av xs" style="--c:${color}" aria-hidden="true">${letter}</span><span class="tc-n">${name}</span></a>`;

test("«@id» известной роли — чип «аватарка + имя»; неизвестный id, адрес почты и текст без справочника — как раньше", () => {
  const out = linkify("позови @marketer, @Director и @ghost; пиши a@marketer.com", MN, null, ROLES);
  assert.ok(
    out.includes(chip("marketer", "маркетолог", "М", "#e66bff")),
    "роль из справочника — чип: квадрат цвета отдела, рамка нейтральная",
  );
  assert.ok(
    out.includes(chip("director", "директор", "Д", "#c9d1e0")),
    "регистр в тексте не мешает: @Director → роль director",
  );
  assert.ok(
    out.includes(
      '<a class="mention" href="/admin/team/staff/ghost/" title="роль ghost: карточка в «Штате»">@ghost</a>',
    ),
    "неизвестный id — ссылка «@id», как раньше",
  );
  assert.ok(
    out.includes("a@marketer.com") && !out.includes('role=marketer#og-panel">a@'),
    "адрес почты упоминанием не считается",
  );
  assert.ok(
    linkify("@marketer", MN).includes(">@marketer</a>") && !linkify("@marketer", MN).includes('class="tc"'),
    "без справочника ролей — ссылка «@id»",
  );
  const evil = linkify("@x1", MN, null, [{ id: "x1", name: "<img src=x onerror=1>", kind: "worker" }]);
  assert.ok(!evil.includes("<img") && evil.includes("&lt;img src=x onerror=1&gt;"), "имя роли экранируется");
});

test("тред: ответы на «рельсе» по дням, вид ответа — в data-kind, «@id» в тексте — чипом; в тексте заметки остаётся «@id»", () => {
  const html = page([
    reply(50),
    reply(51, { kind: "report", created_at: "2026-11-23T18:00:00Z" }),
    reply(52, { text: "ответ @director: готово", created_at: "2026-11-24T09:00:00Z" }),
  ]);
  assert.ok(
    html.includes('<div class="replies">') && html.includes('data-kind="report"'),
    "ответы в одном блоке-рельсе, вид — атрибутом",
  );
  assert.deepEqual(
    [...html.matchAll(/<div class="day-sep" role="separator"><span>([^<]+)<\/span><\/div>/g)].map((m) => m[1]),
    ["23.11.2026", "24.11.2026"],
    "разделитель — при смене дня, не перед каждым ответом; дата — в одном формате админки ДД.ММ.ГГГГ",
  );
  assert.ok(
    html.includes(`ответ ${chip("director", "директор", "Д", "#c9d1e0")}: готово`),
    "упоминание в ответе — чипом с аватаркой",
  );
  assert.equal(page([]).includes('class="replies"'), false, "без ответов блока нет");
});

test("форма ответа: у поля список ролей для «@» (без уволенных), скрипт один и внешний", () => {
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
    "уволенных нет, запланированная есть (в подсказке её скрывает скрипт)",
  );
  assert.equal(list[0].human, true, "Тёма — человек");
  assert.deepEqual(
    [list[1].color, list[1].glyph, list[1].top],
    ["#c9d1e0", "ДИ", false],
    "цвет и буквы — те же, что у автора в треде",
  );
  assert.deepEqual([list[0].glyph, list[0].top], ["ТЁ", true], "Тёма — чёрная плитка");
  assert.equal(list.find((r) => r.id === "soon").state, "planned");
  assert.ok(html.includes('<script src="/admin/mention.js" defer></script>'));
  assert.deepEqual(
    mentionList(ROLES).map((r) => r.name),
    ["Тёма", "директор", "маркетолог"],
  );
  assert.deepEqual(
    boardConfig({ roles }).mentions.map((r) => r.id),
    ["admin", "director", "marketer", "soon"],
    "окну задачи на доске — тот же список в настройках",
  );
});

test("public/admin/mention.js: «@» в начале слова, не в адресе почты; поиск по id и имени; без разметки из чужого текста", () => {
  const js = readFileSync(new URL("../public/admin/mention.js", import.meta.url), "utf8");
  const TOKEN = new Function(`return ${js.match(/const TOKEN = (\/.*\/u);/)[1]}`)();
  const q = (text) => TOKEN.exec(text)?.[2];
  assert.equal(q("Привет, @"), "", "просто «@» — весь список");
  assert.equal(q("Привет, @раз"), "раз", "часть имени кириллицей");
  assert.equal(q("(@ana"), "ana", "после скобки");
  assert.equal(q("@dev"), "dev", "в начале поля");
  assert.equal(q("строка\n@aud"), "aud", "в начале строки");
  assert.equal(q("test@dev"), undefined, "адрес почты — не упоминание");
  assert.equal(q("@dev готово"), undefined, "после пробела курсор уже не в упоминании");
  assert.ok(
    !/innerHTML|insertAdjacentHTML|outerHTML|eval\(|new Function|document\.write/.test(js),
    "чужое имя не становится разметкой",
  );
  assert.ok(
    /aria-activedescendant/.test(js) && /"listbox"/.test(js) && /"Escape"/.test(js) && /setRangeText/.test(js),
    "список доступен с клавиатуры и читалкам, вставка — «@id »",
  );
  const board = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    board.includes("function inline(") &&
      board.includes("tyomaMention?.attach(text,") &&
      board.includes("tyomaMention?.attach(fDetails,"),
    "в окне задачи: чипы в ответах и подсказка в двух полях",
  );
});

// ---- ссылки в окне задачи (просьба Тёмы 26.11.2026: «ссылки в тредах должны быть тапабельны») ----
// Разбор текста в public/admin/board.js — чистая функция между маркерами; правила те же, что у linkify на странице треда.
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

test("окно задачи: адреса, «№N», «#id» — ссылки; хвостовая пунктуация, «PR #7», адрес почты и чужие схемы — нет", () => {
  assert.deepEqual(
    kinds("смотри https://a.b/c?d=1, и (https://x.y/z). ок"),
    ["url:https://a.b/c?d=1", "url:https://x.y/z"],
    "запятая, скобка и точка в адрес не входят",
  );
  assert.deepEqual(
    kinds("https://en.wikipedia.org/wiki/Foo_(bar)"),
    ["url:https://en.wikipedia.org/wiki/Foo_(bar)"],
    "парная скобка — часть адреса",
  );
  assert.deepEqual(
    kinds("javascript:alert(1) data:text/html,x ftp://x.y/z https:// https:///a"),
    [],
    "только http(s) с хостом; прочие схемы — текст",
  );
  assert.deepEqual(
    kinds("см. №121 и № 5, задача #475."),
    ["no:121", "no:5", "id:475"],
    "«№ N» с пробелом тоже, «#475.» — без точки",
  );
  assert.deepEqual(kinds("PR #7, #8 и #9 но #10"), ["id:10"], "номера pull request ссылками не становятся");
  assert.deepEqual(kinds("a#12 &#39; x№5 #"), [], "решётка внутри слова, сущность и «№» внутри слова — не ссылки");
  assert.deepEqual(
    kinds("@dev, пиши a@dev.com и @Site-Lead!"),
    ["mention:dev", "mention:site-lead"],
    "упоминание — без адреса почты, регистр приводится",
  );
  for (const text of [
    "смотри https://a.b/c?d=1, и (https://x.y/z). ок",
    "PR #7, №121, @dev.\nстрока https://at.pinterest.com/pin/1/ — конец",
    "",
  ])
    assert.equal(rebuilt(text), text, "текст ни теряется, ни меняется");
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  assert.ok(
    js.includes('target: "_blank", rel: "noopener noreferrer"') &&
      js.includes("richText(d.details)") &&
      js.includes("inline(d.expect)"),
    "чужие адреса — в новой вкладке без opener; подробности и «готово, когда» разбираются тем же",
  );
  const text = js.slice(js.indexOf("// <tokens>"), js.indexOf("// ---------- тред задачи в окне"));
  assert.ok(
    text.includes("function richText(") && !/innerHTML|insertAdjacentHTML|outerHTML/.test(text),
    "разбор текста: чужой текст не становится разметкой (innerHTML остаётся только в обновлении доски с сервера)",
  );
});

test("тип и связи (№338, №425): чип типа в первой строке, блок «Связи» — родитель, подзадачи и связанные со статусами и исполнителями; заголовки экранированы", () => {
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
    "чип типа — в первой строке шапки, вместо слова «задача»",
  );
  const links = html.slice(
    html.indexOf('<section class="card tree"'),
    html.indexOf("</section>", html.indexOf('<section class="card tree"')),
  );
  assert.ok(
    links.includes('<h2 class="first">Связи</h2>') &&
      links.includes('<h3 class="tree-h">Часть задачи</h3>') &&
      links.includes('<h3 class="tree-h">Связана с</h3>'),
    "блок «Связи»: три группы",
  );
  assert.ok(
    links.includes(
      '<a class="tree-no" href="/admin/team/board/task/12">№12</a> <span class="chip type-epic">эпик</span> <b class="stt stt-doing">в процессе</b> <span class="tree-title">большой &lt;эпик&gt;</span>',
    ),
    "родитель: ссылка, тип, статус, заголовок без «ЧТО:», экранирован",
  );
  assert.ok(
    links.includes(
      '<a class="tree-no" href="/admin/team/board/task/30">№30</a> <span class="chip type-defect">дефект</span> <b class="stt stt-done">на ревью</b> <span class="tree-title">соседняя</span>',
    ) && links.includes('href="/admin/team/board/task/31">№31</a> <span class="chip type-task">задача</span>'),
    "связанные — строками со статусом; без типа — «задача»",
  );
  assert.ok(links.includes("Подзадачи: 2 · готово 1"), "счёт подзадач");
  assert.ok(
    links.includes(
      '<span class="chip type-defect">дефект</span> <b class="stt stt-approved">сделано</b> <span class="tree-title">сломалась &lt;ссылка&gt;</span>',
    ),
    "подзадача: тип, статус, экранированный заголовок",
  );
  const who = ROLES.find((r) => r.id === "marketer");
  if (who) assert.ok(links.includes(`→ ${who.name}</span>`), "исполнитель подзадачи — именем роли, а не id");
  assert.ok(
    links.includes('<li class="archived"><a class="tree-no" href="/admin/team/board/task/42">№42</a>') &&
      links.includes("· в архиве"),
    "архивная — приглушена и подписана",
  );
  assert.ok(
    !html.includes('note-facts">часть') && !html.includes("связана: <a"),
    "у главной задачи страницы родитель и связи — только в блоке, не строкой в фактах",
  );
  // tree от старого воркера без parent и related — номера берутся из полей самой задачи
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
    "без tree — ссылки по номерам; у задачи без типа чип «задача»",
  );
  assert.ok(
    html.includes('name="parent_no" inputmode="numeric" maxlength="9" value="12"') &&
      html.includes('name="related" maxlength="200" value="30, 31"') &&
      html.includes('<option value="epic" selected>эпик</option>'),
    "форма плана: тип и связи",
  );
  assert.ok(
    !html.includes('href="/admin/dashboard/task/') && !bare.includes('href="/admin/dashboard/task/'),
    "ссылки на задачи — только на страницу под доской; на /admin/dashboard остаются записи форм",
  );
  assert.ok(!page().includes('class="card tree"'), "у задачи без связей блока «Связи» нет");
});
