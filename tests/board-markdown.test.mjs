// Markdown на доске команды (№424, просьба Тёмы №410): текст заметок на страницах админки — отрисованной разметкой. Заметки — чужой
// текст: сначала экранирование, потом разметка; сырой HTML и ссылки не на http(s) остаются текстом. Разбор один на сервер и на окно задачи
// (public/admin/md.js); JSON, txt, md и atom доски текст не трогают.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mdHtml } from "../functions/_lib/md.mjs";
import { noteHtml, boardHtml, boardTxt, boardMd, boardAtom } from "../functions/_lib/board.mjs";

const { parse } = globalThis.tyomaMd;
const BASE = "/admin/dashboard";
const ext = ' target="_blank" rel="noopener noreferrer"';
const N = (text) => noteHtml(text, BASE);
// страница задачи — под доской (nav.mjs taskPage); «#N» — тред заметки — и записи остаются на /admin/dashboard
const TASK = "/admin/team/board/task";

test("markdown → HTML: заголовки, списки, жирный и курсив, код, цитаты, ссылки, таблицы, черта", () => {
  assert.equal(
    N("# Отчёт\n## Итог\n####### семь"),
    '<h3 class="md-h md-h1">Отчёт</h3><h4 class="md-h md-h2">Итог</h4><p class="note-text">####### семь</p>',
    "заголовки — h3 и ниже (h1 и h2 заняты страницей)",
  );
  assert.equal(
    N("- раз\n- два\n  - внутри\n- три"),
    '<ul class="md-list"><li>раз</li><li>два<ul class="md-list"><li>внутри</li></ul></li><li>три</li></ul>',
  );
  assert.equal(
    N("3) значок\n4) фильтр"),
    '<ol class="md-list" start="3"><li>значок</li><li>фильтр</li></ol>',
    "нумерованный список продолжает счёт автора",
  );
  assert.equal(
    N("**жирный**, *курсив*, __так__ и _так_, ~~мимо~~, ***оба***"),
    '<p class="note-text"><strong>жирный</strong>, <em>курсив</em>, <strong>так</strong> и <em>так</em>, <del>мимо</del>, <strong><em>оба</em></strong></p>',
  );
  assert.equal(
    N("вызови `board_post` и **`memo`**"),
    '<p class="note-text">вызови <code class="md-c">board_post</code> и <strong><code class="md-c">memo</code></strong></p>',
  );
  assert.equal(
    N('```js\nconst a = "<b>";\n**не жирный** №5\n```\nпосле'),
    '<div class="scroll md-pre" tabindex="0"><pre><code>const a = &quot;&lt;b&gt;&quot;;\n**не жирный** №5</code></pre></div><p class="note-text">после</p>',
    "блок кода — в .scroll, внутри ни разметки, ни автоссылок",
  );
  assert.equal(
    N("> цитата\n> **вторая**\n\nответ"),
    '<blockquote class="md-quote"><p class="note-text">цитата<br><strong>вторая</strong></p></blockquote><p class="note-text">ответ</p>',
  );
  assert.equal(
    N("см. [отчёт **за неделю**](https://example.com/a?b=1&c=2) и [тред](https://daetotyoma.com/admin/dashboard/5)"),
    `<p class="note-text">см. <a href="https://example.com/a?b=1&amp;c=2"${ext}>отчёт <strong>за неделю</strong></a> и <a href="https://daetotyoma.com/admin/dashboard/5">тред</a></p>`,
    "чужой сайт — в новой вкладке без opener, админка — в этой",
  );
  assert.equal(
    N("| Бренд | Контакт |\n|---|---|\n| Flo & Co | **№5** |\nконец"),
    `<div class="scroll"><table class="md"><thead><tr><th>Бренд</th><th>Контакт</th></tr></thead><tbody><tr><td>Flo &amp; Co</td><td><strong><a href="${TASK}/5">№5</a></strong></td></tr></tbody></table></div><p class="note-text">конец</p>`,
    "таблица — в .scroll",
  );
  assert.equal(N("до\n\n---\n\nпосле"), '<p class="note-text">до</p><hr class="md-hr"><p class="note-text">после</p>');
});

test("автоссылки №N, #N, @роль и адреса работают внутри разметки; подписи полей задачи — как раньше", () => {
  const roles = [{ id: "dev", name: "Разработчик", kind: "worker" }];
  const html = noteHtml("- см. №12 и #7\n- **@dev**, глянь https://example.com/x.", BASE, null, roles);
  assert.ok(
    html.includes(`<a href="${TASK}/12">№12</a>`) &&
      html.includes(`<a href="${BASE}/7">#7</a>`) &&
      !html.includes(`${BASE}/task/`),
    html,
  );
  assert.ok(
    /<strong><a class="tc"[^>]* href="\/admin\/team\/staff\/dev\/"/.test(html) &&
      html.includes(`<a href="https://example.com/x"${ext}>https://example.com/x</a>.`),
    html,
  );
  assert.equal(
    N("ЧТО: выложить пост\nЗАЧЕМ: охват"),
    '<p class="note-text"><b class="fld">ЧТО:</b> выложить пост<br><b class="fld">ЗАЧЕМ:</b> охват</p>',
    "строки абзаца — через <br>",
  );
  assert.equal(
    N("[№5](https://example.com/)"),
    `<p class="note-text"><a href="https://example.com/"${ext}>№5</a></p>`,
    "в подписи ссылки автоссылок нет: ссылка в ссылке не получается",
  );
});

test("обычный текст заметок разметкой не становится: snake_case, умножение, хэштеги, номера, тире, даты", () => {
  for (const text of [
    "board_post и team_roles.routine, а ещё snake_case_name и _private",
    "2*3*4 = 24 и 5 * 3 * 2",
    "#заявка #для-site-lead",
    "#1924 готово",
    "— условие первое",
    "01.12 17:07 UTC: PR #233",
    "цена 5$ * курс",
    "a_b_c *",
  ])
    assert.ok(
      !/<(strong|em|del|h\d|ul|ol|hr|blockquote|code)\b/.test(N(text)) && N(text).startsWith('<p class="note-text">'),
      `${text} → ${N(text)}`,
    );
  assert.equal(N(""), "");
});

test("экранирование: сырой HTML, <script> и javascript:-ссылка остаются текстом", () => {
  const evil = [
    "<script>alert(1)</script>",
    "[нажми](javascript:alert(1))",
    "[нажми](JaVaScRiPt:alert(1)) [x](data:text/html,<script>alert(1)</script>) [y](vbscript:x)",
    '<img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a>',
    '**<b onclick="x">жирный</b>** и `<i>код</i>`',
    '# <svg/onload=alert(1)>\n- <iframe src="//x">\n> <style>*{}</style>\n| <u>a</u> | b |\n|---|---|\n| <script>1</script> | 2 |',
    "```\n</code></pre><script>alert(1)</script>\n```",
    '[x](https://example.com/"onmouseover="alert(1))',
    "[x](https://example.com/'onmouseover='alert(1))",
    '[x" onmouseover="alert(1)](https://example.com/)',
    "[x](https://example.com/<script>)",
    "![картинка](https://example.com/a.png)",
    "0 `a` 5",
    "[a](https://)",
    "<https://example.com/> &lt;script&gt; &#60;script&#62;",
  ].join("\n\n");
  const html = noteHtml(evil, BASE);
  const tags = [...html.matchAll(/<\/?([a-z0-9]+)((?:\s[^>]*)?)>/gi)];
  const ALLOWED = new Set([
    "p",
    "br",
    "strong",
    "em",
    "del",
    "code",
    "pre",
    "a",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "blockquote",
    "div",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "hr",
    "b",
  ]);
  for (const [tag, name, attrs] of tags) {
    assert.ok(ALLOWED.has(name.toLowerCase()), `тег не из шаблона: ${tag}`);
    assert.ok(!/\son[a-z]+\s*=/i.test(attrs) && !/style\s*=/i.test(attrs), `обработчик в атрибуте: ${tag}`);
  }
  assert.ok(
    html.replace(/<\/?[a-z0-9]+(?:\s(?:class|href|target|rel|tabindex|start)="[^"<>]*")*>/gi, "").indexOf("<") < 0,
    "вне шаблонных тегов нет ни одной «<»",
  );
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(
    hrefs.length >= 3 && hrefs.every((h) => /^(https:\/\/example\.com\/|\/admin\/dashboard\/\d+$)/.test(h)),
    `ссылки только http(s): ${hrefs.join(" ")}`,
  );
  assert.ok(!/href="[^"]*(javascript|data|vbscript):/i.test(html));
  assert.ok(
    html.includes("&lt;script&gt;alert(1)&lt;/script&gt;") && html.includes("[нажми](javascript:alert(1))"),
    "скрипт и javascript:-ссылка видны текстом",
  );
  assert.ok(
    html.includes("[x&quot; onmouseover=&quot;alert(1)](https://example.com/)") ||
      html.includes(">x&quot; onmouseover=&quot;alert(1)</a>"),
    "кавычка в подписи экранирована",
  );
  assert.ok(
    !html.includes("<img") && html.includes('!<a href="https://example.com/a.png"'),
    "картинки не грузятся: остаётся ссылка",
  );
  assert.ok(html.includes("&amp;lt;script&amp;gt;"), "готовые сущности не раскрываются");
});

test("разбор не раскрывает и не экранирует сам: в листах то же, что на входе (окно задачи собирает их через textContent)", () => {
  const flat = (nodes) => nodes.map((n) => (n.v ?? "") + (n.c ? flat(n.c) : "")).join("");
  const blocks = parse("**<b>x</b>** `<i>` [<u>](https://example.com/)\n> <script>");
  assert.equal(blocks[0].t, "p");
  assert.equal(flat(blocks[0].c), "<b>x</b> <i> <u>");
  assert.equal(blocks[1].t, "quote");
  assert.equal(flat(blocks[1].blocks[0].c), "<script>");
  assert.deepEqual(
    parse("[x](javascript:alert(1))")[0].c.map((n) => n.t),
    ["text"],
    "javascript: — не ссылка и в окне задачи",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  const rich = js.slice(js.indexOf("function richText("), js.indexOf("// ---------- тред задачи в окне"));
  assert.ok(
    rich.includes("window.tyomaMd") && !/innerHTML|insertAdjacentHTML|outerHTML|DOMParser/.test(rich),
    "окно задачи: только DOM-узлы",
  );
  const md = readFileSync(new URL("../public/admin/md.js", import.meta.url), "utf8");
  assert.ok(!/innerHTML|document\.|eval\(|new Function/.test(md), "разбор — чистая функция без DOM");
});

test("страницы: тред и доска отдают разметку, md.js подключён внешним файлом; txt, md и atom — текст как есть", () => {
  const text = "## Итог\n- **готово**\n- `npm test`\n<script>alert(1)</script>";
  const note = {
    id: 5,
    board: "admin",
    kind: "note",
    status: null,
    parent_id: null,
    author: "dev",
    role: "dev",
    text,
    tags: [],
    created_at: "2026-12-02T06:00:00Z",
    updated_at: "2026-12-02T06:00:00Z",
    score: 0,
    replies: 0,
  };
  const html = boardHtml({
    thread: { note, replies: [{ ...note, id: 6, parent_id: 5, text: "> цитата\n\n1. раз" }], refs: {} },
    roles: [],
    today: "2026-12-02",
  });
  assert.ok(
    html.includes(
      '<h4 class="md-h md-h2">Итог</h4><ul class="md-list"><li><strong>готово</strong></li><li><code class="md-c">npm test</code></li></ul><p class="note-text">&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    ),
    "тред: заметка отрисована",
  );
  assert.ok(
    html.includes(
      '<blockquote class="md-quote"><p class="note-text">цитата</p></blockquote><ol class="md-list"><li>раз</li></ol>',
    ),
    "тред: ответ отрисован",
  );
  assert.ok(!html.includes("<script>alert"));
  const data = { board: "admin", notes: [note] };
  for (const out of [boardTxt({ data }), boardMd({ data }), boardAtom({ data })])
    assert.ok(!/<strong>|md-list|md-h/.test(out), "выдачи для агентов разметку не получают");
  assert.ok(boardTxt({ data }).includes("- **готово**") && boardMd({ data }).includes("- **готово**"));
});

test("заголовок разбирается за линейное время: строка на лимит заметки (4000 знаков) из пробелов — быстрее 200 мс", () => {
  // Находка site-security (#1958): ленивая группа и два «[ \t]*» вокруг «#*» перебирали пробелы кубически — 10 с на одну заметку.
  for (const line of [
    "# a" + " ".repeat(3996) + "x",
    "# a" + " ".repeat(3997),
    "# a" + " #".repeat(1998),
    "#" + " ".repeat(3998) + "#",
  ]) {
    assert.equal(line.length <= 4000, true);
    const t = performance.now();
    N(line);
    parse(line);
    const ms = performance.now() - t;
    assert.equal(ms < 200, true, `заголовок на ${line.length} знаков разобран за ${Math.round(ms)} мс`);
  }
  assert.equal(N("## Итог ##"), '<h4 class="md-h md-h2">Итог</h4>', "закрывающие решётки снимаются");
  assert.equal(N("### a#b"), '<h5 class="md-h md-h3">a#b</h5>', "решётка внутри слова — текст");
  assert.equal(N("# C#"), '<h3 class="md-h md-h1">C#</h3>', "решётка вплотную к слову — текст");
  assert.equal(N("# Отчёт   "), '<h3 class="md-h md-h1">Отчёт</h3>', "хвостовые пробелы не в заголовке");
  assert.equal(N("# ##"), '<p class="note-text"># ##</p>', "одни решётки — не заголовок");
});
