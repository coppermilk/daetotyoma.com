// Готовый пост канала о новом ролике (задача №421, слова Тёмы #1911: «давайте мы ему просто будем давать готовый пост и он
// просто выполняет»). Пост целиком собирает сайт; юзербот minion2 публикует присланный текст как есть. Чистые функции: ими
// пользуется воркер go (workers/go/src/tgposts.mjs) и тесты. Оформление STYLE перенесено из юзербота minion2 без правок
// (aggregator_constants.json: post и emoji) — новых текстов здесь нет; меняет его только Тёма.
//
// Разметка текста — два тега, которые юзербот превращает в форматирование Telegram:
//   <tg-emoji emoji-id="…">глиф</tg-emoji> — премиум-эмодзи (глиф видят клиенты без премиума);
//   <a href="…">подпись</a> — скрытая ссылка, в канале она подчёркнута.
// Остальной текст — как есть, только & < > записаны как &amp; &lt; &gt;.

import { SITE_URL } from "./site.mjs";
import { renderAuthorLine, splitAuthorText } from "./tgtext.mjs";

// ссылка «для брендов» под каждым постом, с меткой размещения tg-post. В посте она стоит словом «сотрудничество», голого адреса на
// виду нет (слова Тёмы 08.12.2026, №524: «сотрудничество дикая тупая ссылка»); эмодзи — №7 набора Тёмы (docs://tg-emoji).
const COLLABS = `${SITE_URL}/collabs/?s=tg-post`;

/** Оформление поста: author — начало первой строки; announce — фразы от первого лица; love, lead, arrow — премиум-эмодзи строк;
 *  platform — эмодзи сети в сетке; rows — раскладка сетки; view_label и separator — подпись и разделитель ячеек; footer — строка под сеткой: премиум-эмодзи и слово-ссылка. */
export const STYLE = {
  "author": "@da_eto_tyoma",
  "announce": [
    "наконец домонтировал и выложил",
    "чуть не умер и загрузил новое видо",
    "не выдержал и залил новое видео",
    "чуть не удалил всё, но выложил",
    "доел спагетти и выложил нове видео",
    "доел мисо суп и выложил нове видео",
    "хотел лечь спать, а вместо этого домонтировал",
    "не ел, не спал, только кофе и слёзы. Зато выложил бэнгер",
    "три дня не спал, два раза чуть не удалил канал, но всё равно залил видео",
    "упал с самоката, но для вас домонтировал и выложил видео",
    "доел последние пельмени и выложил новое видео",
    "монтировал с температурой 37. если я умру - знайте, это видео было ради вас",
    "доел мясо, запил вискарём и залил новое видео. Нормально?",
    "вместо того чтобы кого-то чпокнуть, я чпокал финальный рендер",
    "три ночи без сна, один нервный срыв - и вот оно",
    "если я завтра не проснусь - знайте, это видео было последним",
    "ради этого ролика я отменил все планы (и жизнь)",
    "доел последние дошираки и выложил бэнгер",
    "запил кофе слезами и залил новое видео",
    "вместо ужина - финальный рендер. Приятного просмотра",
    "доел пельмени холодными, зато видео горячее",
    "съел всё, что было в холодильнике, и только потом выложил",
    "хотел лечь спать, а вместо этого домонтировал до 5 утра",
    "будильник звонил три раза, я его послал и доделал",
    "специально для тех, кто ждёт. Держите",
    "упал с кровати, но для вас всё равно домонтировал",
    "если это видео вам не зайдёт - я лично приду и посмотрю, как вы его не смотрите",
    "монтировал в одних трусах и с температурой. Люблю вас",
    "монтировал до трясущихся рук, но для вас выложил",
    "хотел всё сжечь, но вспомнил про вас и залил",
    "ради ваших комментариев пережил этот ад",
    "если бы не вы - давно бы удалил канал",
    "монтировал с температурой и экзистенциальным кризисом"
  ],
  "love": [
    {
      "id": "5413397065008981625",
      "fallback": "🤭"
    },
    {
      "id": "5467826000140216585",
      "fallback": "😁"
    },
    {
      "id": "5469994692336723547",
      "fallback": "☺️"
    }
  ],
  "lead": [
    {
      "id": "5411262178500059433",
      "fallback": "🤩"
    },
    {
      "id": "5413855058846591572",
      "fallback": "👁‍🗨"
    }
  ],
  "arrow": [
    {
      "id": "5411491272055627986",
      "fallback": "⬇️"
    },
    {
      "id": "5411480594766930183",
      "fallback": "⤵️"
    }
  ],
  "platform": {
    "tiktok": {
      "id": "5199675785803234283",
      "fallback": "🤩"
    },
    "youtube": {
      "id": "5262839855485825204",
      "fallback": "📕"
    },
    "instagram": {
      "id": "5265150543596107416",
      "fallback": "📓"
    },
    "pinterest": {
      "id": "5411109823125158956",
      "fallback": "🤩"
    }
  },
  "rows": [
    [
      "tiktok",
      "youtube"
    ],
    [
      "instagram",
      "pinterest"
    ]
  ],
  "view_label": "Посмотреть",
  "separator": "  |  ",
  "footer": {
    "emoji": {
      "id": "5461051092957700947",
      "fallback": "🤝"
    },
    "label": "сотрудничество",
    "url": COLLABS
  }
};

const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const emoji = (e) => (e?.id ? `<tg-emoji emoji-id="${e.id}">${escText(e.fallback)}</tg-emoji>` : escText(e?.fallback ?? ""));
const link = (label, url) => `<a href="${escText(url).replace(/"/g, "&quot;")}">${escText(label)}</a>`;

/**
 * Что в посте выбирается случайно: фраза-анонс и три эмодзи. history — выборы прошлых постов, новые первыми.
 * Фраза не повторяется, пока не вышли все остальные (последние «набор − 1» фраз заняты); эмодзи не повторяет предыдущий пост.
 */
export function drawPicks(history = [], rng = Math.random, style = STYLE) {
  const one = (pool, taken) => {
    const free = pool.filter((x) => !taken.has(x.id ?? x));
    const from = free.length ? free : pool;
    return from[Math.floor(rng() * from.length)];
  };
  const recent = new Set(history.slice(0, style.announce.length - 1).map((p) => p?.announce));
  const last = history[0] || {};
  return {
    announce: one(style.announce, recent),
    love: one(style.love, new Set([last.love?.id])),
    lead: one(style.lead, new Set([last.lead?.id])),
    arrow: one(style.arrow, new Set([last.arrow?.id])),
  };
}

/** Текст поста с разметкой: строка автора с заголовком, строка названия, сетка «Посмотреть» из сетей, где ролик вышел, тело
 *  текста автора (если он написал больше одной строки) и строка под ним. Порядок — как в анонсе, который взят за образец: заголовок,
 *  ссылки сразу под ним, потом «что внутри» и вопрос. Текст из одной строки даёт прежний пост без тела.
 *  post — элемент фида /posts.json ({ title, links }), picks — из drawPicks. Одни и те же данные дают один и тот же текст. */
export function composePost(post, picks, style = STYLE) {
  const rows = style.rows.map((row) => row.filter((net) => post.links?.[net]));
  const grid = rows.filter((row) => row.length)
    .map((row) => `${row.map((net) => `${emoji(style.platform[net])} ${link(style.view_label, post.links[net])}`).join(escText(style.separator))}\n`).join("");
  const footer = grid && style.footer.label ? `\n${emoji(style.footer.emoji)} ${link(style.footer.label, style.footer.url)}` : "";
  const { head, body } = splitAuthorText(picks.announce);
  const bodyBlock = body ? `\n${renderAuthorLine(body)}\n` : "";
  return `${escText(style.author)} ${head ? `${renderAuthorLine(head)} ` : ""}${emoji(picks.love)}\n\n`
    + `${emoji(picks.lead)} ${escText(post.title)} ${emoji(picks.arrow)}\n\n${grid}${bodyBlock}${footer}`;
}

/** Текст без разметки — как его прочтёт человек в канале (для показа согласующему). */
export function plainOf(markup) {
  return String(markup ?? "").replace(/<\/?(?:tg-emoji|a)\b[^>]*>/g, "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** Короткая отметка текста (FNV-1a, 8 знаков): «да» даётся на ровно тот текст, который согласующий прочитал. */
export function revOf(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text ?? "")) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
