// Готовый пост канала о ролике (задача №421, слова Тёмы #1911: «давайте мы ему просто будем давать готовый пост и он
// просто выполняет»). Пост собирает сайт из текста автора (с 10.12.2026 — ровно он, без добавленной строки ссылок: роль ставит свои «[подпись](адрес)»); юзербот minion2 публикует присланный текст как есть. Чистые функции: ими
// пользуется воркер go (workers/go/src/tgposts.mjs) и тесты.
//
// Вид поста — по образцу, на который равняется канал (решение Тёмы 08.12.2026: «мы все делаем в стиле алины букстар, мой
// прежний стиль канала не сохраняем»): заголовок, под ним одна строка ссылок словами, ниже тело текста автора. Прежнего
// оформления в посте больше нет: строки «@da_eto_tyoma», фраз-анонсов по кругу, эмодзи сайта вокруг заголовка и названия, строки
// с названием ролика, сетки «Посмотреть» в две колонки и строки «сотрудничество». Текст пишет роль (post_text, shared/tgtext.mjs);
// пока она его не написала, заголовком стоит название ролика.
//
// Разметка текста — два тега, которые юзербот превращает в форматирование Telegram:
//   <tg-emoji emoji-id="…">глиф</tg-emoji> — премиум-эмодзи (глиф видят клиенты без премиума);
//   <a href="…">подпись</a> — скрытая ссылка, в канале она подчёркнута.
// Остальной текст — как есть, только & < > записаны как &amp; &lt; &gt;.

import { renderAuthorLine, splitAuthorText } from "./tgtext.mjs";

/** Оформление поста: networks — сети в порядке строки ссылок; names — как сеть названа в ссылке; watch_one — подпись ссылки, когда
 *  сеть одна; watch_many и separator — начало строки и разделитель, когда сетей несколько. author — начало первой строки в постах,
 *  вышедших до 08.12.2026: по нему правка вышедшего поста (workers/go/src/tgedits.mjs) узнаёт прежний вид. */
export const STYLE = {
  networks: ["tiktok", "youtube", "instagram", "pinterest"],
  names: {
    tiktok: "TikTok",
    youtube: "YouTube",
    instagram: "Instagram",
    pinterest: "Pinterest",
  },
  watch_one: "Смотреть видео",
  watch_many: "Смотреть:",
  separator: " · ",
  author: "@da_eto_tyoma",
};

const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const link = (label, url) => `<a href="${escText(url).replace(/"/g, "&quot;")}">${escText(label)}</a>`;

/** Случайных выборов в посте больше нет (фразы-анонсы и эмодзи сайта убраны вместе с прежним оформлением): у нового поста текста
 *  автора нет, заголовком встаёт название ролика. Функция осталась, чтобы строка в базе по-прежнему хранила picks — туда
 *  ложится текст автора (announce) и основание (basis). */
export function drawPicks() {
  return { announce: "" };
}

/** Строка ссылок: одна сеть — «Смотреть видео» ссылкой; несколько — «Смотреть:» и названия сетей ссылками через разделитель. */
function watchLine(links, style) {
  const nets = style.networks.filter((net) => links?.[net]);
  if (!nets.length) return "";
  if (nets.length === 1) return link(style.watch_one, links[nets[0]]);
  return `${escText(style.watch_many)} ${nets.map((net) => link(style.names[net], links[net])).join(escText(style.separator))}`;
}

/** Текст поста с разметкой. Есть текст автора — пост ровно он (заголовок, тело, свои ссылки «[подпись](адрес)»); нет — заготовка из
 *  названия ролика и строки ссылок сайта.
 *  post — элемент фида /posts.json ({ title, links }), picks — { announce } из базы. Одни и те же данные дают один и тот же текст. */
export function composePost(post, picks, style = STYLE) {
  const { head, body } = splitAuthorText(picks?.announce);
  // текст автора есть — пост ровно он, сайт ничего не добавляет (решение Тёмы 10.12.2026): ссылки роль ставит сама, «[подпись](адрес)»
  if (head) return renderAuthorLine(String(picks.announce).trim());
  // текста ещё нет — заготовка: название ролика и строка ссылок, чтобы неписаный пост не вышел без ссылок
  return [escText(post.title), watchLine(post.links, style)].filter(Boolean).join("\n\n");
}

/** Текст без разметки — как его прочтёт человек в канале (для показа согласующему). */
export function plainOf(markup) {
  return String(markup ?? "")
    .replace(/<\/?(?:tg-emoji|a)\b[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** Короткая отметка текста (FNV-1a, 8 знаков): «да» даётся на ровно тот текст, который согласующий прочитал. */
export function revOf(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text ?? "")) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
