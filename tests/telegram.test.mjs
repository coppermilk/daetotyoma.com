// Разбор публичной страницы канала Telegram (workers/social/src/lib.mjs) на снимке t.me/s/da_eto_tyoma от 20.11.2026:
// пять постов — без текста, с превью, с цитатой-ответом, с инлайн-кнопкой, со ссылками и кастомными эмодзи. Проверяет, что в фиде
// остаются ссылки (href, подпись, откуда, трекабельная ли), текст без тегов и html только из белого списка. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseTelegramPage, tgRich, decodeEntities, isShortLink, tgNumber } from "../workers/social/src/lib.mjs";

const html = fs.readFileSync(new URL("./fixtures/telegram.html", import.meta.url), "utf8");
const page = parseTelegramPage(html, "da_eto_tyoma");
const post = (id) => page.posts.find((p) => p.id === id);
const ALLOWED = ["a", "b", "i", "u", "s", "code", "pre", "blockquote", "br"];

test("подписчики, посты и ссылка «ещё» из data-before", () => {
  assert.equal(page.subscribers, 287);
  assert.deepEqual(
    page.posts.map((p) => p.id),
    [1147, 1153, 1156, 1160, 1169],
  );
  assert.equal(page.more, "/s/da_eto_tyoma?before=1145");
  assert.equal(post(1169).url, "https://t.me/da_eto_tyoma/1169");
  assert.equal(post(1169).date, "2026-11-19T16:30:44+00:00");
  assert.equal(tgNumber(post(1147).views), 144);
});

test("ссылки из текста: адрес, подпись, трекабельность; упоминание канала — не ссылка", () => {
  const p = post(1169);
  assert.deepEqual(
    p.links.map((l) => [l.kind, l.text, l.short]),
    [
      ["text", "Посмотреть", false],
      ["text", "Посмотреть", false],
      ["text", "Посмотреть", false],
      ["text", "Посмотреть", false],
    ],
  );
  assert.deepEqual(
    p.links.map((l) => new URL(l.href).hostname),
    ["www.tiktok.com", "www.youtube.com", "www.instagram.com", "www.pinterest.com"],
  );
  assert.ok(
    p.links[0].href.includes("?utm_campaign=tt4d_open_api&amp;utm_source="),
    "сущности декодируются ровно один раз",
  );
  assert.ok(
    !p.links.some((l) => l.href === "https://t.me/da_eto_tyoma"),
    "упоминание @da_eto_tyoma — текст, не ссылка",
  );
  assert.ok(p.text.startsWith("@da_eto_tyoma 🤭\n\n👁‍🗨 Драко всё ещё ходит на кружок ⬇️\n\n🤩 Посмотреть"), p.text);
  assert.ok(p.html.includes('<a href="https://www.youtube.com/watch?v=9eZ2CS-4Q84"><u>Посмотреть</u></a>'), p.html);
});

test("превью под постом и инлайн-кнопка попадают в links, дубли по адресу не плодятся", () => {
  const preview = post(1153);
  assert.equal(preview.links.length, 1);
  assert.equal(preview.links[0].href, "https://t.me/questianonbot?start=2016417411");
  assert.equal(preview.links[0].kind, "text", "тот же адрес уже есть в тексте — превью не дублирует его");
  const button = post(1160);
  assert.deepEqual(button.links, [
    {
      href: "https://t.me/bestrandom?start=lot_join_nc9977952pe74cf07b14460186b0e010547bd610d1_csd9hjra",
      text: "Участвую! (17)",
      kind: "button",
      short: false,
    },
  ]);
  assert.equal(button.text, "Конкурс🤩\nСтикербук от Тёмы 💗");
});

test("текст без тегов, с переносами и без цитаты-ответа; пост без текста — пустой", () => {
  const p = post(1156);
  assert.ok(p.text.startsWith("кароче. я случайно удалил бота"), p.text);
  assert.ok(!p.text.includes("Как твои дела"), "цитируемый пост (reply) не попадает в текст");
  assert.ok(!/<|&[a-z#]+;/.test(p.text), "в тексте нет тегов и сущностей");
  assert.ok(p.text.includes("\n\n"), "переносы строк сохраняются");
  assert.deepEqual([post(1147).text, post(1147).html, post(1147).links], ["", "", []]);
});

test("html — только белый список тегов и href без onclick/style/class", () => {
  for (const p of page.posts) {
    for (const [, tag] of p.html.matchAll(/<\/?([a-z][\w-]*)/g))
      assert.ok(ALLOWED.includes(tag), `${p.id}: тег <${tag}>`);
    assert.doesNotMatch(p.html, /onclick|style=|class=|target=|tg-emoji|<span|<div/, String(p.id));
    for (const [, attrs] of p.html.matchAll(/<a\b([^>]*)>/g))
      assert.match(attrs, /^ href="https?:[^"]*"$/, `${p.id}: у ссылки только href`);
  }
});

test("tgRich: эмодзи, хештеги, спойлер, цитата, числовые сущности, короткая ссылка", () => {
  const r = tgRich(
    '<b>Жирный</b> <i class="emoji"><b>😀</b></i> <a href="?q=%23tag">#tag</a> <a href="https://tiktok.daetotyoma.com/n23x885" onclick="x()"><u>Смотреть</u></a> &#33;<br/><span class="tg-spoiler">секрет</span><blockquote>цитата</blockquote>после',
  );
  assert.equal(r.text, "Жирный 😀 #tag Смотреть !\nсекретцитата\nпосле");
  assert.equal(
    r.html,
    '<b>Жирный</b> 😀 #tag <a href="https://tiktok.daetotyoma.com/n23x885"><u>Смотреть</u></a> &#33;<br>секрет<blockquote>цитата</blockquote>после',
  );
  assert.deepEqual(r.links, [
    { href: "https://tiktok.daetotyoma.com/n23x885", text: "Смотреть", kind: "text", short: true },
  ]);
  assert.equal(decodeEntities("a &amp;amp; b &#33; &#x1F600; &quot;x&quot; &unknown;"), 'a &amp; b ! 😀 "x" &unknown;');
  assert.deepEqual(
    [
      isShortLink("https://go.daetotyoma.com/x"),
      isShortLink("https://daetotyoma.com/"),
      isShortLink("https://www.tiktok.com/@x"),
      isShortLink("not a url"),
    ],
    [true, true, false, false],
  );
});

test("tgRich: ломаная разметка — незакрытый и вложенный <a> не проносят onclick и javascript:", () => {
  // незакрытый <a> с javascript: и onclick — тег исчезает, текст остаётся
  assert.equal(tgRich('<a href="javascript:alert(1)" onclick="alert(2)">click').html, "click");
  // вложенный <a> с onmouseover — пересобирается только с href, закрывающие теги становятся голыми </a>
  const nested = tgRich('<a href="https://z.com"><a href="https://y.com" onmouseover="alert(1)">z</a>');
  assert.doesNotMatch(nested.html, /onmouseover|javascript:/);
  for (const [, attrs] of nested.html.matchAll(/<a\b([^>]*)>/g)) assert.match(attrs, /^ href="https?:[^"]*"$/);
  // одинокий закрывающий тег с атрибутами — просто </a>
  assert.equal(tgRich('x</a onclick="1">').html, "x</a>");
  // незакрытый <a> с нормальным адресом остаётся ссылкой, но только с href
  assert.equal(tgRich('<a href="https://ok.example/p" class="x">text').html, '<a href="https://ok.example/p">text');
});

test("ссылки превью и кнопок — только http(s): javascript: и tg:// в links не попадают", () => {
  const block = (
    href,
  ) => `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="c/5"><div class="tgme_widget_message_text js-message_text">текст</div>
<a class="tgme_widget_message_link_preview" href="${href}"><div class="link_preview_title">Заголовок</div></a>
<div class="tgme_widget_message_inline_keyboard"><a class="tgme_widget_message_inline_button url_button" href="tg://resolve?domain=x"><span class="tgme_widget_message_inline_button_text">Кнопка</span></a></div>
<time datetime="2026-11-20T00:00:00+00:00"></time></div></div>`;
  assert.deepEqual(parseTelegramPage(block("javascript:alert(1)"), "c").posts[0].links, []);
  assert.deepEqual(
    parseTelegramPage(block("https://example.com/p"), "c").posts[0].links.map((l) => [l.href, l.kind]),
    [["https://example.com/p", "preview"]],
  );
});

test("название канала на сайте — как в Telegram («подвал Тёмы»), без латинских букв внутри русских слов", () => {
  const title = html.match(/tgme_widget_message_author_name" dir="auto">([^<]+)</)?.[1];
  const links = JSON.parse(fs.readFileSync(new URL("../data/links.json", import.meta.url), "utf8"));
  assert.equal(title, "подвал Тёмы", "снимок канала: название");
  assert.equal(
    links.telegram_name,
    title,
    "подвал сайта, «Ссылки» и выгрузка канала берут data/links.json — там то же название",
  );
  for (const w of links.telegram_name.match(/\p{L}+/gu))
    assert.ok(
      !(/\p{Script=Cyrillic}/u.test(w) && /\p{Script=Latin}/u.test(w)),
      `«${w}»: латинская буква в русском слове`,
    );
});
