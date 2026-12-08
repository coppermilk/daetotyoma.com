// Строка автора поста канала (post_text, задача №498): правила кодом, а не памяткой. Чистые функции без сети — их используют
// воркер go (эмодзи, стрелка, основание), Pages Functions (транскрипт) и тесты.
// Правило Тёмы (07.12.2026): эмодзи вне набора docs://tg-emoji в канале не используем вообще — только <tg-emoji> с id из набора;
// стрелку «вниз» под названием ставит сайт; текст о ролике без транскрипта содержание не описывает.
import { TG_EMOJI_IDS, TG_EMOJI_POINTING_DOWN, TG_EMOJI_BY_N } from "./tg-emoji.gen.mjs";

/** Сколько эмодзи набора можно поставить в строке автора. */
export const AUTHOR_EMOJI_MAX = 3;
/** Основание: от скольки знаков (не «по правилам канала») и до скольки. */
export const BASIS_MIN = 20, BASIS_LIMIT = 1000;

const TAG = /<tg-emoji emoji-id="(\d{1,20})">([^<>]{1,16})<\/tg-emoji>/g;
const ARROW_DOWN = /[⬇↓]/u;
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣️]/gu;
const IDS = new Set(TG_EMOJI_IDS), DOWN = new Set(TG_EMOJI_POINTING_DOWN);
const HINT = "используй {eN} — номер карточки из docs://tg-emoji, например {e3}";
const TOKEN = /\{e(\d{1,3})\}/g;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Токены {eN} (N — номер карточки docs://tg-emoji) → теги <tg-emoji>; остальной текст как есть. Неизвестный номер — ошибка.
 *  Прежний вид тега остаётся рабочим: его проверяет checkAuthorLine. */
export function expandTokens(line) {
  const errors = [];
  const text = String(line ?? "").replace(TOKEN, (whole, n) => {
    const card = TG_EMOJI_BY_N[Number(n)];
    if (!card) { errors.push(`{e${n}}: в наборе нет карточки ${n}, номера — в docs://tg-emoji`); return whole; }
    return `<tg-emoji emoji-id="${card[0]}">${card[1]}</tg-emoji>`;
  });
  return { text, errors };
}

/** Строка автора → { errors, markup }: markup — та же строка, если ошибок нет. Теги <tg-emoji> узнаются только точной формы
 *  и только с id набора; любой другой эмодзи и ⬇ — отказ с причиной. */
export function checkAuthorLine(line) {
  const text = String(line ?? "");
  const errors = [];
  const tags = [...text.matchAll(TAG)];
  for (const [, id, glyph] of tags) {
    if (!IDS.has(id)) errors.push(`эмодзи ${id} нет в наборе Тёмы: ${HINT}`);
    else if (DOWN.has(id) || ARROW_DOWN.test(glyph)) errors.push(`эмодзи ${id} — стрелка вниз: её под названием ставит сайт, в строке автора не нужна`);
  }
  if (tags.length > AUTHOR_EMOJI_MAX) errors.push(`эмодзи в строке автора не больше ${AUTHOR_EMOJI_MAX}, сейчас ${tags.length}`);
  const rest = text.replace(TAG, "");
  if (/<\/?tg-emoji/i.test(rest)) errors.push("тег <tg-emoji> написан не по форме: <tg-emoji emoji-id=\"id\">глиф</tg-emoji>");
  if (ARROW_DOWN.test(rest)) errors.push("стрелки вниз (⬇️) в строке автора нет: её под названием ставит сайт");
  const plain = [...new Set(rest.match(EMOJI) ?? [])].filter((c) => c !== "️" || !ARROW_DOWN.test(rest));
  const shown = plain.filter((c) => c !== "️" && c !== "⬇");
  if (shown.length) errors.push(`обычный эмодзи ${shown.join(" ")} вне набора запрещён: ${HINT}`);
  return { errors, markup: errors.length ? null : text };
}

/** Строка автора для текста поста: текст экранирован, проверенные теги <tg-emoji> остаются тегами. */
export function renderAuthorLine(markup) {
  let out = "", at = 0;
  for (const m of String(markup ?? "").matchAll(TAG)) {
    out += esc(markup.slice(at, m.index)) + `<tg-emoji emoji-id="${m[1]}">${esc(m[2])}</tg-emoji>`;
    at = m.index + m[0].length;
  }
  return out + esc(String(markup ?? "").slice(at));
}

/** Основание текста: что взято за образец, чем отличается от худших постов, есть ли транскрипт. Одной строкой. */
export function checkBasis(raw) {
  const basis = String(raw ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim();
  if (!basis) return { error: "basis: основание обязательно — какой пост канала или карточка конкурента взяты за образец, чем текст отличается от худших по просмотрам, есть ли транскрипт" };
  if (basis.length < BASIS_MIN) return { error: `basis: слишком коротко (${basis.length} знаков, нужно от ${BASIS_MIN}): назови образец, отличие от худших постов и есть ли транскрипт` };
  if (basis.length > BASIS_LIMIT) return { error: `basis: не длиннее ${BASIS_LIMIT} знаков` };
  return { basis };
}

const STOP = new Set(["теперь", "снова", "новый", "новая", "новое", "опять", "почему", "когда", "только", "будет", "после", "перед", "самый", "очень"]);
/** Слова названия ролика (от 5 букв, по первым пяти — падежи не мешают), которые встретились в строке: так выглядит пересказ
 *  содержания. Нужны только когда у ролика нет транскрипта — тогда содержание неизвестно, и описывать его нельзя. */
export function titleWordsIn(line, title) {
  const stem = (w) => w.slice(0, 5);
  const words = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").match(/[a-zа-я]{5,}/g) ?? [];
  const mine = new Set(words(line).map(stem));
  return [...new Set(words(title).filter((w) => !STOP.has(w) && mine.has(stem(w))))];
}
