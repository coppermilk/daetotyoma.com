// Опрос в Telegram-канале (эпик №501, дизайн №504 · #2384, п.2): правила кодом, а не памяткой. Чистые функции без сети — их
// используют воркер go (workers/go/src/tgposts.mjs), команда poll и тесты. По образцу shared/tgtext.mjs (строка автора поста).
// Вопрос и варианты идут в канал простым текстом (юзербот собирает InputMediaPoll без разметки), поэтому тегов <tg-emoji> и токенов
// {eN} здесь нет, а любой эмодзи — отказ (правило Тёмы 07.12.2026: эмодзи вне набора в канале не используем вообще).
import { BASIS_LIMIT, BASIS_MIN, checkBasis } from "./tgtext.mjs";

/** Вопрос: до скольки знаков (лимит Telegram — 300, у нас строже по решению дизайна). */
export const QUESTION_LIMIT = 255;
/** Варианты: сколько и какой длины (лимиты Telegram — 2–10 по 100 знаков). */
export const OPTIONS_MIN = 2,
  OPTIONS_MAX = 10,
  OPTION_LIMIT = 100;
/** Сколько опросов можно завести: за последние сутки и за последние семь дней (отклонённые не считаются). */
export const POLLS_PER_DAY = 1,
  POLLS_PER_WEEK = 3;
/** Тот же вопрос не повторяем столько дней. */
export const DUPLICATE_DAYS = 30;
export { BASIS_LIMIT, BASIS_MIN, checkBasis };

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣️]/u;
const MARKUP = /\{e\d{1,3}\}|<\/?tg-emoji/i;
const clean = (s) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** Вопрос без различий в регистре, ё/е и пробелах: так ищем повтор и повтор вариантов. */
export const foldPoll = (s) => clean(s).toLowerCase().replace(/ё/g, "е");

const emojiError = (what) =>
  `${what}: эмодзи в опросе нельзя — вопрос и варианты идут простым текстом, премиум-эмодзи в нём не рисуются, а обычные вне набора в канале запрещены`;

/**
 * Проверка входа команды poll → { errors, poll: { question, options } | null, basis }.
 * Отказы по порядку: викторина и множественный выбор, вопрос (1–255 знаков, одна строка, без эмодзи), варианты (2–10, каждый 1–100,
 * без повторов без учёта регистра, без эмодзи), основание (от 20 знаков, как у post_text).
 */
export function checkPoll(input = {}) {
  const errors = [];
  if (input.quiz === true || input.quiz === "true")
    errors.push("quiz: викторины в канале не ставим — только обычный опрос без правильного ответа");
  if (input.multiple_choice === true || input.multiple_choice === "true")
    errors.push("multiple_choice: множественного выбора нет — один ответ на человека");
  const raw = String(input.question ?? "");
  if (/[\r\n]/.test(raw.trim())) errors.push("question: одна строка, без переносов");
  const question = clean(raw);
  if (!question) errors.push("question: вопрос опроса, не пустой");
  else if (question.length > QUESTION_LIMIT)
    errors.push(`question: не длиннее ${QUESTION_LIMIT} знаков (сейчас ${question.length})`);
  else if (EMOJI.test(question) || MARKUP.test(question)) errors.push(emojiError("question"));
  const list = Array.isArray(input.options) ? input.options : null;
  const options = [];
  if (!list) errors.push(`options: список из ${OPTIONS_MIN}–${OPTIONS_MAX} вариантов ответа`);
  else {
    if (list.length < OPTIONS_MIN || list.length > OPTIONS_MAX)
      errors.push(`options: от ${OPTIONS_MIN} до ${OPTIONS_MAX} вариантов, сейчас ${list.length}`);
    const seen = new Map();
    list.forEach((o, i) => {
      const text = clean(o),
        n = i + 1;
      if (typeof o !== "string" || !text) return errors.push(`options[${n}]: вариант — непустая строка`);
      if (/[\r\n]/.test(o.trim())) return errors.push(`options[${n}]: одна строка, без переносов`);
      if (text.length > OPTION_LIMIT)
        return errors.push(`options[${n}]: не длиннее ${OPTION_LIMIT} знаков (сейчас ${text.length})`);
      if (EMOJI.test(text) || MARKUP.test(text)) return errors.push(emojiError(`options[${n}]`));
      const key = foldPoll(text);
      if (seen.has(key))
        return errors.push(
          `options[${n}]: повторяет вариант ${seen.get(key)} («${text}») — варианты без повторов, регистр не различаем`,
        );
      seen.set(key, n);
      options.push(text);
    });
  }
  const why = checkBasis(input.basis);
  if (why.error) errors.push(why.error);
  return { errors, poll: errors.length ? null : { question, options }, basis: why.basis ?? null };
}

/** Канонический вид опроса: из него считается rev («да» даётся на ровно этот вопрос и эти варианты) и его же отдаёт фид. */
export const canonicalPoll = (poll) => JSON.stringify({ question: poll.question, options: poll.options });

/** Опрос из канонического текста (колонка text) — null, если строка не опрос. */
export function parsePoll(text) {
  try {
    const p = JSON.parse(text);
    return typeof p?.question === "string" && Array.isArray(p.options)
      ? { question: p.question, options: p.options.map(String) }
      : null;
  } catch {
    return null;
  }
}

/** Опрос глазами согласующего: вопрос и пронумерованные варианты. */
export const plainPoll = (poll) => `${poll.question}\n${poll.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}`;

/** id опроса: poll-<8 знаков>; rand — 8 шестнадцатеричных знаков (в тестах подменяется). */
export const pollId = (rand = () => crypto.randomUUID().replace(/-/g, "").slice(0, 8)) => `poll-${rand()}`;
