// Текст автора поста канала (post_text, задача №498): правила кодом, а не памяткой. Чистые функции без сети — их используют
// воркер go (эмодзи, стрелка, основание), Pages Functions и тесты.
// Текст — блоками, а не одной строкой (слова Тёмы 08.12.2026: «роль пишет одну строку, остальное зашито в коде… это в корне
// неправильно»): первая строка — заголовок поста, остальные — тело, оно встаёт под строкой ссылок (shared/tgpost.mjs, composePost).
// Правило Тёмы (07.12.2026): эмодзи вне набора docs://tg-emoji в канале не используем вообще — только <tg-emoji> с id из набора;
// стрелку «вниз» под названием ставит сайт; длину ролика («60 секунд») в тексте не пишем, слова названия ролика писать можно.
import { TG_EMOJI_IDS, TG_EMOJI_POINTING_DOWN, TG_EMOJI_BY_N } from "./tg-emoji.gen.mjs";

/** Сколько эмодзи набора можно поставить в тексте автора: длинный пост по скиллу personal-channel-style — до 10–12. */
export const AUTHOR_EMOJI_MAX = 12;
/** Текст автора: сколько знаков и строк (пустые считаются). */
export const AUTHOR_TEXT_LIMIT = 800,
  AUTHOR_LINES_MAX = 16;
/** Весь пост глазами читателя: пост уходит подписью к обложке, длиннее Telegram подпись не примет (1024 знака). */
export const POST_PLAIN_LIMIT = 1000;
/** Основание: от скольки знаков (не «по правилам канала») и до скольки. */
export const BASIS_MIN = 20,
  BASIS_LIMIT = 1000;

const TAG = /<tg-emoji emoji-id="(\d{1,20})">([^<>]{1,16})<\/tg-emoji>/g;
const ARROW_DOWN = /[⬇↓]/u;
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣️]/gu;
const IDS = new Set(TG_EMOJI_IDS),
  DOWN = new Set(TG_EMOJI_POINTING_DOWN);
const HINT = "используй {eN} — номер карточки из docs://tg-emoji, например {e3}";
const TOKEN = /\{e(\d{1,3})\}/g;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Текст автора как его набрали → чистый текст блоками: переводы строк сохраняются, управляющие знаки и хвостовые пробелы
 *  убираются, пробелы внутри строки схлопываются, пустых строк подряд — не больше одной. */
export function normalizeAuthorText(raw) {
  return String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, " ")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Текст автора → заголовок (первая строка) и тело (всё остальное, без пустых строк по краям). */
export function splitAuthorText(text) {
  const [head = "", ...rest] = String(text ?? "").split("\n");
  return { head: head.trim(), body: rest.join("\n").replace(/^\n+|\n+$/g, "") };
}

/** Токены {eN} (N — номер карточки docs://tg-emoji) → теги <tg-emoji>; остальной текст как есть. Неизвестный номер — ошибка.
 *  Прежний вид тега остаётся рабочим: его проверяет checkAuthorLine. */
export function expandTokens(line) {
  const errors = [];
  const text = String(line ?? "").replace(TOKEN, (whole, n) => {
    const card = TG_EMOJI_BY_N[Number(n)];
    if (!card) {
      errors.push(`{e${n}}: в наборе нет карточки ${n}, номера — в docs://tg-emoji`);
      return whole;
    }
    return `<tg-emoji emoji-id="${card[0]}">${card[1]}</tg-emoji>`;
  });
  return { text, errors };
}

// Адреса в тексте автора (правило Тёмы 08.12.2026, №516/№539): служебный хост go. людям не показываем, а адрес ролика с кодом
// (tiktok.daetotyoma.com/jb4nw3g) — тоже: ссылки сетей ставит сайт под названием с читаемым именем (tiktok.daetotyoma.com/odna-krasavitsa).
// Код узнаётся по цифре в имени из 7–12 знаков: читаемое имя (shared/linknames.mjs, NAME_RE) цифр не содержит.
const SHORT_ADDRESS = /\b(go|tiktok|youtube|instagram|pinterest)\.daetotyoma\.com\/([a-z0-9-]+)/gi;
const CODE_NAME = /^(?=[a-z0-9]*\d)[a-z0-9]{7,12}$/i;

/** Ошибки адресов в тексте автора: хост go. и адрес ролика с кодом. Пустой список — адресов нет или они читаемые. */
export function checkAddresses(text) {
  const errors = [];
  for (const [whole, host, name] of String(text ?? "").matchAll(SHORT_ADDRESS)) {
    if (host.toLowerCase() === "go")
      errors.push(
        `адрес ${whole}: хост go. людям не показываем — ссылки сетей под названием ставит сайт, а для остального нужен прямой адрес страницы`,
      );
    else if (CODE_NAME.test(name))
      errors.push(
        `адрес ${whole}: это код ролика, а не имя — ссылки сетей под названием ставит сайт с читаемым именем, свой адрес в текст не вставляй`,
      );
  }
  return errors;
}

/** Текст автора → { errors, markup }: markup — тот же текст, если ошибок нет. Теги <tg-emoji> узнаются только точной формы
 *  и только с id набора; любой другой эмодзи и ⬇ — отказ с причиной. max — сколько эмодзи можно (правка одной строки — меньше). */
export function checkAuthorLine(line, max = AUTHOR_EMOJI_MAX) {
  const text = String(line ?? "");
  const errors = [];
  const tags = [...text.matchAll(TAG)];
  for (const [, id, glyph] of tags) {
    if (!IDS.has(id)) errors.push(`эмодзи ${id} нет в наборе Тёмы: ${HINT}`);
    else if (DOWN.has(id) || ARROW_DOWN.test(glyph))
      errors.push(`эмодзи ${id} — стрелка вниз: её под названием ставит сайт, в строке автора не нужна`);
  }
  if (tags.length > max) errors.push(`эмодзи в тексте автора не больше ${max}, сейчас ${tags.length}`);
  const rest = text.replace(TAG, "");
  if (/<\/?tg-emoji/i.test(rest))
    errors.push('тег <tg-emoji> написан не по форме: <tg-emoji emoji-id="id">глиф</tg-emoji>');
  errors.push(...checkAddresses(rest));
  if (ARROW_DOWN.test(rest)) errors.push("стрелки вниз (⬇️) в строке автора нет: её под названием ставит сайт");
  const plain = [...new Set(rest.match(EMOJI) ?? [])].filter((c) => c !== "️" || !ARROW_DOWN.test(rest));
  const shown = plain.filter((c) => c !== "️" && c !== "⬇");
  if (shown.length) errors.push(`обычный эмодзи ${shown.join(" ")} вне набора запрещён: ${HINT}`);
  return { errors, markup: errors.length ? null : text };
}

// Ссылки в тексте автора (решение Тёмы 10.12.2026: «даже добавление от сайта убрал, пускай всё делает он»): сайт строку ссылок
// больше не ставит, роль пишет её сама — «[подпись](адрес)». Адреса — только короткие ссылки этого ролика из post_drafts → links
// (клики считаются), любой другой адрес в тексте о ролике — отказ (checkLinks).
const LINK_MD = /\[([^\]\n]{1,80})\]\((https?:\/\/[^\s()<>]+)\)/g;
const ANY_URL = /https?:\/\/[^\s()<>\[\]]+/g;

/** Текст автора без разметки ссылок «[подпись](адрес)» → «подпись»: так его видит читатель (для лимита знаков). */
export const visibleAuthorText = (text) => String(text ?? "").replace(LINK_MD, "$1");

/** Строка автора для текста поста: текст экранирован, проверенные теги <tg-emoji> остаются тегами, «[подпись](адрес)» — скрытой
 *  ссылкой <a href>. Адрес без подписи остаётся обычным текстом (Telegram сам делает его ссылкой). */
export function renderAuthorLine(markup) {
  const src = String(markup ?? "");
  const found = [
    ...[...src.matchAll(TAG)].map((m) => ({
      i: m.index,
      len: m[0].length,
      html: `<tg-emoji emoji-id="${m[1]}">${esc(m[2])}</tg-emoji>`,
    })),
    ...[...src.matchAll(LINK_MD)].map((m) => ({
      i: m.index,
      len: m[0].length,
      html: `<a href="${esc(m[2]).replace(/"/g, "&quot;")}">${esc(m[1])}</a>`,
    })),
  ].sort((x, y) => x.i - y.i);
  let out = "",
    at = 0;
  for (const f of found) {
    if (f.i < at) continue;
    out += esc(src.slice(at, f.i)) + f.html;
    at = f.i + f.len;
  }
  return out + esc(src.slice(at));
}

/** Адреса в тексте автора о ролике, которых нет среди разрешённых (короткие ссылки этого ролика): отказ с причиной. allowed — адреса
 *  из post_drafts → links. Возвращает { errors, text } — text без разрешённых адресов (дальше его проверяют checkAddresses и эмодзи:
 *  разрешённый адрес с кодом в имени не ошибка). */
export function checkLinks(line, allowed) {
  const ok = new Set([...allowed].map((u) => String(u)));
  const errors = [];
  for (const [url] of String(line ?? "").matchAll(ANY_URL))
    if (!ok.has(url))
      errors.push(
        `ссылка ${url} — не из ссылок этого ролика: в текст идут только адреса из post_drafts → links (${ok.size ? [...ok].join(", ") : "у ролика пока нет ссылок"})`,
      );
  let rest = String(line ?? "");
  for (const u of ok) rest = rest.split(u).join("");
  return { errors: [...new Set(errors)], text: rest };
}

/** Основание текста: какая живая деталь в нём и откуда она, какой пост Тёмы взят за образец. Одной строкой. */
export function checkBasis(raw) {
  const basis = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!basis)
    return {
      error:
        "basis: основание обязательно — какая живая деталь стоит в тексте и откуда она (транскрипт, video, номер поста Тёмы), какой пост Тёмы взят за образец",
    };
  if (basis.length < BASIS_MIN)
    return {
      error: `basis: слишком коротко (${basis.length} знаков, нужно от ${BASIS_MIN}): назови живую деталь, её источник и пост-образец`,
    };
  if (basis.length > BASIS_LIMIT) return { error: `basis: не длиннее ${BASIS_LIMIT} знаков` };
  return { basis };
}

/** Хронометраж в тексте о ролике («60 секунд», «минутный», «за 2 минуты»): пост не привязывается к длине ролика — это не живая деталь
 *  и не стиль канала (решение Тёмы 10.12.2026, №599: «почему есть привязка к времени 60 секунд, вместо того чтобы написать что-то в
 *  стиле Алины Букстар»). Отказ в post_text и tgedit_edit кодом, а не памяткой роли. Возвращает найденные куски. */
const L = "[а-яё]";
const NUM = `\\d+|${L}*(?:дцать|надцать|десят|сорок|сто)|одну|одна|две|два|три|четыре|пять|шесть|семь|восемь|девять|десять|полторы|пару|несколько`;
const UNIT = `(?:секунд${L}*|сек|минут${L}*|мин)`;
// \b и \w в JS не знают кириллицы: границы слова — явные lookaround
const DURATION = new RegExp(
  `(?<!${L})(?:${NUM})\\s*${UNIT}(?!${L})|(?<!${L})(?:минутк${L}*|минутн${L}*|получас${L}*|полминуты)(?!${L})`,
  "giu",
);
export function durationIn(line) {
  return [...new Set((String(line ?? "").match(DURATION) ?? []).map((m) => m.trim().toLowerCase()))];
}
/** Ошибки строки автора о ролике: хронометраж запрещён. */
export function checkDuration(line) {
  const hits = durationIn(line);
  return hits.length
    ? [
        `длину ролика в тексте не пишем (${hits.join(", ")}): вместо хронометража — живая строка о самом ролике, можно словами его названия`,
      ]
    : [];
}
