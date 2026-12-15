// Markdown on the team board: note text on admin pages is rendered markup. Notes are someone else's text: escape
// first, then markup; raw HTML and links not to http(s) stay text. One parser for the server and the task window
// (public/admin/md.js); the board's JSON, txt, md and atom leave the text alone.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mdHtml } from "../functions/_lib/md.mjs";
import { noteHtml, boardHtml, boardTxt, boardMd, boardAtom } from "../functions/_lib/board.mjs";

const { parse } = globalThis.tyomaMd;
const BASE = "/admin/dashboard";
const ext = ' target="_blank" rel="noopener noreferrer"';
const N = (text) => noteHtml(text, BASE);
// the task page is under the board (nav.mjs taskPage); "#N" — a note's thread — and writes stay at /admin/dashboard
const TASK = "/admin/team/board/task";

test("markdown → HTML: headings, lists, bold and italic, code, quotes, links, tables, rule", () => {
  assert.equal(
    N("# Отчёт\n## Итог\n####### семь"),
    '<h3 class="md-h md-h1">Отчёт</h3><h4 class="md-h md-h2">Итог</h4><p class="note-text">####### семь</p>',
    "headings are h3 and below (h1 and h2 belong to the page)",
  );
  assert.equal(
    N("- раз\n- два\n  - внутри\n- три"),
    '<ul class="md-list"><li>раз</li><li>два<ul class="md-list"><li>внутри</li></ul></li><li>три</li></ul>',
  );
  assert.equal(
    N("3) значок\n4) фильтр"),
    '<ol class="md-list" start="3"><li>значок</li><li>фильтр</li></ol>',
    "a numbered list continues the author's count",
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
    "a code block is in .scroll, with neither markup nor autolinks inside",
  );
  assert.equal(
    N("> цитата\n> **вторая**\n\nответ"),
    '<blockquote class="md-quote"><p class="note-text">цитата<br><strong>вторая</strong></p></blockquote><p class="note-text">ответ</p>',
  );
  assert.equal(
    N("см. [отчёт **за неделю**](https://example.com/a?b=1&c=2) и [тред](https://daetotyoma.com/admin/dashboard/5)"),
    `<p class="note-text">см. <a href="https://example.com/a?b=1&amp;c=2"${ext}>отчёт <strong>за неделю</strong></a> и <a href="https://daetotyoma.com/admin/dashboard/5">тред</a></p>`,
    "a foreign site opens in a new tab without opener, the admin in this one",
  );
  assert.equal(
    N("| Бренд | Контакт |\n|---|---|\n| Flo & Co | **№5** |\nконец"),
    `<div class="scroll"><table class="md"><thead><tr><th>Бренд</th><th>Контакт</th></tr></thead><tbody><tr><td>Flo &amp; Co</td><td><strong><a href="${TASK}/5">№5</a></strong></td></tr></tbody></table></div><p class="note-text">конец</p>`,
    "a table is in .scroll",
  );
  assert.equal(N("до\n\n---\n\nпосле"), '<p class="note-text">до</p><hr class="md-hr"><p class="note-text">после</p>');
});

test("autolinks №N, #N, @role and addresses work inside markup; task field labels as before", () => {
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
    "paragraph lines are joined with <br>",
  );
  assert.equal(
    N("[№5](https://example.com/)"),
    `<p class="note-text"><a href="https://example.com/"${ext}>№5</a></p>`,
    "no autolinks in a link label: no link inside a link",
  );
});

test("ordinary note text does not become markup: snake_case, multiplication, hashtags, numbers, dashes, dates", () => {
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

test("escaping: raw HTML, <script> and a javascript: link stay text", () => {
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
    assert.ok(ALLOWED.has(name.toLowerCase()), `a tag not from the template: ${tag}`);
    assert.ok(!/\son[a-z]+\s*=/i.test(attrs) && !/style\s*=/i.test(attrs), `a handler in an attribute: ${tag}`);
  }
  assert.ok(
    html.replace(/<\/?[a-z0-9]+(?:\s(?:class|href|target|rel|tabindex|start)="[^"<>]*")*>/gi, "").indexOf("<") < 0,
    "outside template tags there is not a single «<»",
  );
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(
    hrefs.length >= 3 && hrefs.every((h) => /^(https:\/\/example\.com\/|\/admin\/dashboard\/\d+$)/.test(h)),
    `links are http(s) only: ${hrefs.join(" ")}`,
  );
  assert.ok(!/href="[^"]*(javascript|data|vbscript):/i.test(html));
  assert.ok(
    html.includes("&lt;script&gt;alert(1)&lt;/script&gt;") && html.includes("[нажми](javascript:alert(1))"),
    "the script and the javascript: link are visible as text",
  );
  assert.ok(
    html.includes("[x&quot; onmouseover=&quot;alert(1)](https://example.com/)") ||
      html.includes(">x&quot; onmouseover=&quot;alert(1)</a>"),
    "a quote in a label is escaped",
  );
  assert.ok(
    !html.includes("<img") && html.includes('!<a href="https://example.com/a.png"'),
    "images do not load: a link remains",
  );
  assert.ok(html.includes("&amp;lt;script&amp;gt;"), "existing entities are not expanded");
});

test("the parser neither unescapes nor escapes itself: the leaves hold what came in (the task window assembles them via textContent)", () => {
  const flat = (nodes) => nodes.map((n) => (n.v ?? "") + (n.c ? flat(n.c) : "")).join("");
  const blocks = parse("**<b>x</b>** `<i>` [<u>](https://example.com/)\n> <script>");
  assert.equal(blocks[0].t, "p");
  assert.equal(flat(blocks[0].c), "<b>x</b> <i> <u>");
  assert.equal(blocks[1].t, "quote");
  assert.equal(flat(blocks[1].blocks[0].c), "<script>");
  assert.deepEqual(
    parse("[x](javascript:alert(1))")[0].c.map((n) => n.t),
    ["text"],
    "javascript: is not a link in the task window either",
  );
  const js = readFileSync(new URL("../public/admin/board.js", import.meta.url), "utf8");
  const rich = js.slice(js.indexOf("function richText("), js.indexOf("// ---------- тред задачи в окне"));
  assert.ok(
    rich.includes("window.tyomaMd") && !/innerHTML|insertAdjacentHTML|outerHTML|DOMParser/.test(rich),
    "task window: DOM nodes only",
  );
  const md = readFileSync(new URL("../public/admin/md.js", import.meta.url), "utf8");
  assert.ok(!/innerHTML|document\.|eval\(|new Function/.test(md), "the parser is a pure function without DOM");
});

test("pages: the thread and the board give markup, md.js is an external file; txt, md and atom give the text as is", () => {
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
    "thread: the note is rendered",
  );
  assert.ok(
    html.includes(
      '<blockquote class="md-quote"><p class="note-text">цитата</p></blockquote><ol class="md-list"><li>раз</li></ol>',
    ),
    "thread: the reply is rendered",
  );
  assert.ok(!html.includes("<script>alert"));
  const data = { board: "admin", notes: [note] };
  for (const out of [boardTxt({ data }), boardMd({ data }), boardAtom({ data })])
    assert.ok(!/<strong>|md-list|md-h/.test(out), "outputs for agents get no markup");
  assert.ok(boardTxt({ data }).includes("- **готово**") && boardMd({ data }).includes("- **готово**"));
});

test("a heading parses in linear time: a line of spaces as long as the note limit (4000 characters) takes under 200 ms", () => {
  // A lazy group and two "[ \t]*" around "#*" backtracked over spaces cubically — 10 s for one note.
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
    assert.equal(ms < 200, true, `a heading of ${line.length} characters parsed in ${Math.round(ms)} ms`);
  }
  assert.equal(N("## Итог ##"), '<h4 class="md-h md-h2">Итог</h4>', "closing hashes are removed");
  assert.equal(N("### a#b"), '<h5 class="md-h md-h3">a#b</h5>', "a hash inside a word is text");
  assert.equal(N("# C#"), '<h3 class="md-h md-h1">C#</h3>', "a hash right next to a word is text");
  assert.equal(N("# Отчёт   "), '<h3 class="md-h md-h1">Отчёт</h3>', "trailing spaces are not in the heading");
  assert.equal(N("# ##"), '<p class="note-text"># ##</p>', "hashes alone are not a heading");
});
