// Чистая логика воркера social: разбор подписей, нормализация фидов Instagram и Pinterest.
// Без зависимостей и без доступа к сети, поэтому проверяется обычным node.
import { refuse } from "../../../shared/refusal.mjs";
// The warning of an Instagram sync is a line of words when the errors it lists hold words of ours (insightsVerdict).
import { phraseOf as said } from "../../../shared/phrases/refusals.mjs";

const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/ё/g, "е");

/** Хештеги из текста, в нижнем регистре, ё→е, без повторов. */
const hashtags = (text) => [...new Set((String(text || "").match(TAG_RE) || []).map(norm))];

/** Короткий код рилса/поста из permalink: https://www.instagram.com/reel/ABC123/ → ABC123 */
const shortcode = (permalink) =>
  (String(permalink || "").match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/) || [])[1] || null;

/**
 * Фид Instagram для сайта.
 * user — ответ /me, media — элементы /me/media, insights — { [mediaId]: { views, likes, comments, shares, saved } }.
 */
export function normalizeInstagram(user, media, insights = {}) {
  const items = (media || [])
    .map((m) => {
      const ins = insights[m.id] || {};
      const caption = m.caption || "";
      return {
        id: String(m.id),
        type: m.media_product_type === "REELS" ? "REELS" : m.media_type || "IMAGE",
        shortcode: shortcode(m.permalink),
        caption,
        title:
          caption
            .replace(TAG_RE, "")
            .replace(/[ \t]{2,}/g, " ")
            .split("\n")
            .map((l) => l.trim())
            .find(Boolean) || "",
        hashtags: hashtags(caption),
        permalink: m.permalink || null,
        thumbnail: m.thumbnail_url || m.media_url || null,
        timestamp: m.timestamp || null,
        likes: m.like_count ?? null,
        comments: m.comments_count ?? null,
        views: ins.views ?? null,
        shares: ins.shares ?? null,
        saved: ins.saved ?? null,
      };
    })
    .sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
  return {
    fetched_at: new Date().toISOString(),
    user: user
      ? {
          id: String(user.id || ""),
          username: user.username || null,
          name: user.name || null,
          followers: user.followers_count ?? null,
          media_count: user.media_count ?? null,
        }
      : null,
    items,
  };
}

/** Самая крупная картинка пина из media.images Pinterest. */
function pinImage(media) {
  const images = (media && media.images) || {};
  const pick = images.originals || images["1200x"] || images["600x"] || images["400x300"] || null;
  return pick ? { url: pick.url, width: pick.width ?? null, height: pick.height ?? null } : null;
}

/**
 * Разбор ответа GET /pins/{id}/analytics (Pinterest API v5, схема PinAnalyticsResponse): { all: { summary_metrics: { IMPRESSION,
 * SAVE, PIN_CLICK, OUTBOUND_CLICK, VIDEO_MRC_VIEW, … } за запрошенный период, daily_metrics: [{ date, data_status, metrics }],
 * lifetime_metrics: { TOTAL_COMMENTS, TOTAL_REACTIONS } } } → { impressions, saves, clicks, outbound_clicks, video_views }.
 * Цифры периода — summary_metrics, без них — сумма дневных; lifetime_metrics в схеме только про комментарии и реакции, поэтому
 * его пустой или «чужой» объект больше не заслоняет итоги (из-за этого было got 0 при errors []). null — ни одной нужной цифры.
 */
const PIN_KEYS = {
  impressions: "IMPRESSION",
  saves: "SAVE",
  clicks: "PIN_CLICK",
  outbound_clicks: "OUTBOUND_CLICK",
  video_views: "VIDEO_MRC_VIEW",
};
const pinNum = (v) => (v == null || v === "" || Number.isNaN(+v) ? null : Math.round(+v));
const pinPick = (m, keys) =>
  Object.fromEntries(
    Object.entries(keys).map(([k, ks]) => [
      k,
      [ks]
        .flat()
        .map((x) => pinNum(m?.[x]))
        .find((v) => v != null) ?? null,
    ]),
  );
const hasNumber = (o) => Object.values(o).some((v) => v != null);

export function pinStats(resp) {
  const all = resp?.all || resp?.ALL || resp || {};
  if (all.summary_metrics && typeof all.summary_metrics === "object") {
    const s = pinPick(all.summary_metrics, PIN_KEYS);
    if (hasNumber(s)) return s;
  }
  if (Array.isArray(all.daily_metrics)) {
    const m = {};
    for (const d of all.daily_metrics)
      for (const [k, v] of Object.entries(d?.metrics || {})) if (pinNum(v) != null) m[k] = (m[k] || 0) + +v;
    const s = pinPick(m, PIN_KEYS);
    if (hasNumber(s)) return s;
  }
  const s = pinPick(all.lifetime_metrics, PIN_KEYS); // на случай, если Pinterest всё же положит итоги сюда
  return hasNumber(s) ? s : null;
}

/**
 * Цифры пина из поля pin_metrics списка пинов (GET /boards/{id}/pins?pin_metrics=true): { "90d": { impression, save, pin_click,
 * clickthrough, video_mrc_view? }, lifetime_metrics: { … } } — за 90 дней, без отдельного запроса на пин. Запасной источник,
 * когда /pins/{id}/analytics пуст или не спрошен (лимит подзапросов воркера). null — цифр нет.
 */
export function pinMetrics90d(pinMetrics) {
  const m = pinMetrics?.["90d"];
  if (!m || typeof m !== "object") return null;
  const s = pinPick(m, {
    impressions: ["impression", "IMPRESSION"],
    saves: ["save", "SAVE"],
    clicks: ["pin_click", "PIN_CLICK"],
    outbound_clicks: ["clickthrough", "outbound_click", "OUTBOUND_CLICK"],
    video_views: ["video_mrc_view", "video_view", "VIDEO_MRC_VIEW"],
  });
  return hasNumber(s) ? s : null;
}

/** The address of a pin's analytics as the errors of the feed name it. */
export const PIN_ANALYTICS_PATH = "/v5/pins/…/analytics";
/**
 * Ответ /pins/{id}/analytics пришёл 200, но без цифр: короткое описание формы для errors (ключи и статусы дней, без значений) —
 * an item of feed.analytics.errors, coded words { error, params }; `times` — how many pins answered the same (×N).
 */
export function pinEmptyReason(resp, times = 1) {
  const path = PIN_ANALYTICS_PATH,
    many = times > 1;
  const all = resp?.all || resp?.ALL || null;
  if (!resp || typeof resp !== "object" || !Object.keys(resp).length)
    return many
      ? refuse("social.pin_analytics_empty_times", { path, times })
      : refuse("social.pin_analytics_empty", { path });
  if (!all) {
    const keys = Object.keys(resp).slice(0, 6).join(",");
    return many
      ? refuse("social.pin_analytics_keys_times", { path, keys, times })
      : refuse("social.pin_analytics_keys", { path, keys });
  }
  const keys = (o) => (o && typeof o === "object" ? `{${Object.keys(o).slice(0, 6).join(",")}}` : String(o));
  const statuses = [...new Set((all.daily_metrics || []).map((d) => d?.data_status).filter(Boolean))].join(",");
  const summary = keys(all.summary_metrics),
    lifetime = keys(all.lifetime_metrics),
    days = (all.daily_metrics || []).length;
  if (statuses)
    return many
      ? refuse("social.pin_analytics_shape_statuses_times", { path, summary, lifetime, days, statuses, times })
      : refuse("social.pin_analytics_shape_statuses", { path, summary, lifetime, days, statuses });
  return many
    ? refuse("social.pin_analytics_shape_times", { path, summary, lifetime, days, times })
    : refuse("social.pin_analytics_shape", { path, summary, lifetime, days });
}

export const PIN_STATS_DAYS = 90; // окно аналитики пинов: Pinterest отдаёт не больше 90 дней за запрос
export const PIN_PAGE_SIZE = 250; // наибольший page_size списков API v5 (boards, boards/{id}/pins)
export const PIN_MAX_PAGES = 20; // страниц на один список: 20 × 250 = 5000 пинов доски — с запасом, но не бесконечно

/**
 * Все страницы списка API v5 по bookmark: get(path, params) → { items, bookmark }. Следующая страница — тот же запрос с bookmark
 * из ответа, пока он есть (или до maxPages). → { items, pages, more } — more: bookmark остался (упёрлись в maxPages).
 */
export async function pinPages(get, path, params = {}, maxPages = PIN_MAX_PAGES) {
  const items = [];
  let bookmark = null,
    pages = 0;
  do {
    const r = await get(path, bookmark ? { ...params, bookmark } : params);
    items.push(...(r?.items || []));
    pages++;
    bookmark = r?.bookmark || null;
  } while (bookmark && pages < maxPages);
  return { items, pages, more: !!bookmark };
}

/**
 * Цифры пина за всё время из pin_metrics списка (lifetime_metrics): показы, сохранения, клики, переходы, реакции, комментарии.
 * Pinterest отдаёт их у пинов с 20.03.2023 (раньше — только у видео и Idea-пинов); видео-просмотров за всё время в API нет.
 * null — цифр нет.
 */
export function pinLifetime(pinMetrics) {
  const m = pinMetrics?.lifetime_metrics;
  if (!m || typeof m !== "object") return null;
  const s = pinPick(m, {
    impressions: ["impression", "IMPRESSION"],
    saves: ["save", "SAVE"],
    clicks: ["pin_click", "PIN_CLICK"],
    outbound_clicks: ["clickthrough", "outbound_click", "OUTBOUND_CLICK"],
    reactions: ["reaction", "TOTAL_REACTIONS"],
    comments: ["comment", "TOTAL_COMMENTS"],
  });
  return hasNumber(s) ? { ...s, period: "lifetime" } : null;
}

/** Ошибка аналитики пина, после которой прогон останавливается: лимит API Pinterest («exceeded your rate limit», HTTP 429) или
 *  лимит подзапросов воркера на вызов. Остальные пины очередь pinAnalyticsQueue отдаст следующей ночью; ошибки по отдельному пину
 *  (нет доступа, сбой у Pinterest) прогон не останавливают. */
export const pinAnalyticsStop = (message) => /rate limit|\b429\b|too many subrequests/i.test(String(message ?? ""));

/**
 * Очередь аналитики пинов (GET /pins/{id}/analytics, по запросу на пин) на один прогон: сначала пины без цифр в кэше (свежие
 * первыми), потом свежие пины (моложе recentDays) с цифрами старше суток, потом остальные — у кого цифры самые старые. limit —
 * сколько пинов за прогон (PIN_ANALYTICS_PINS в index.mjs: на платном плане Workers — все пины за ночь).
 * pins — [{ id, created_at }], cache — { [id]: { as_of } }.
 */
export function pinAnalyticsQueue(pins, cache = {}, limit = 25, now = Date.now(), recentDays = 14) {
  const DAY = 86_400_000;
  const byNew = (a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""));
  const asOf = (p) => Date.parse(cache[String(p.id)]?.as_of || 0) || 0;
  const never = pins.filter((p) => !cache[String(p.id)]).sort(byNew);
  const recent = pins
    .filter(
      (p) =>
        cache[String(p.id)] && now - (Date.parse(p.created_at || 0) || 0) < recentDays * DAY && now - asOf(p) >= DAY,
    )
    .sort(byNew);
  const rest = pins
    .filter((p) => cache[String(p.id)] && !recent.includes(p))
    .sort((a, b) => asOf(a) - asOf(b) || byNew(a, b));
  return [...never, ...recent, ...rest].slice(0, Math.max(0, limit));
}

/**
 * Фид Pinterest для сайта.
 * user — ответ /user_account, boards — элементы /boards, pinsByBoard — { [boardId]: элементы /boards/{id}/pins } (все страницы).
 * statsById — { [pinId]: результат pinStats + as_of } — аналитика за PIN_STATS_DAYS дней до as_of (кэш воркера: за ночь
 * спрашивается часть пинов, pinAnalyticsQueue); у остальных — pin_metrics["90d"] списка. stats.period — "90d" (окно), lifetime —
 * цифры за всё время из pin_metrics списка (period "lifetime"), если Pinterest их отдал; иначе null.
 */
const pinStatsOf = (p, statsById, today) => {
  const cached = statsById[String(p.id)];
  if (cached) {
    const { as_of, ...s } = cached;
    return { ...s, days: PIN_STATS_DAYS, period: "90d", as_of: as_of || today };
  }
  const s = pinMetrics90d(p.pin_metrics);
  return s ? { ...s, days: PIN_STATS_DAYS, period: "90d", as_of: today } : null;
};

export function normalizePinterest(user, boards, pinsByBoard = {}, statsById = {}, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10);
  return {
    fetched_at: new Date(now).toISOString(),
    user: user
      ? {
          username: user.username || null,
          followers: user.follower_count ?? null,
          monthly_views: user.monthly_views ?? null,
          pins: user.pin_count ?? null,
          boards: user.board_count ?? null,
        }
      : null,
    boards: (boards || []).map((b) => ({
      id: String(b.id),
      name: b.name || "",
      description: b.description || "",
      pin_count: b.pin_count ?? null,
      url: b.name ? `https://www.pinterest.com/${user?.username || ""}/` : null,
      pins: (pinsByBoard[b.id] || [])
        .map((p) => ({
          id: String(p.id),
          title: p.title || "",
          description: p.description || "",
          link: p.link || null,
          url: `https://www.pinterest.com/pin/${p.id}/`,
          created_at: p.created_at || null,
          image: pinImage(p.media),
          is_video: String(p.media?.media_type || "")
            .toLowerCase()
            .includes("video"),
          stats: pinStatsOf(p, statsById, today),
          lifetime: pinLifetime(p.pin_metrics),
        }))
        .filter((p) => p.image),
    })),
  };
}

// ---------- окна публикаций (опрос «свежих» роликов по расписанию, см. freshCheck в index.mjs) ----------

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** "mon,thu 17:00-18:00; sat 12:00-13:00" → [{ days: [1, 4], from: 1020, to: 1080 }] (минуты от полуночи, дни 0 = вс). */
export function parseSlots(text) {
  const slots = [];
  for (const part of String(text || "").split(";")) {
    const m = part.trim().match(/^([a-z,]+)\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/i);
    if (!m) continue;
    const days = m[1]
      .toLowerCase()
      .split(",")
      .map((d) => DAY_NAMES.indexOf(d.trim().slice(0, 3)))
      .filter((d) => d >= 0);
    if (days.length) slots.push({ days, from: minutesOf(m[2]), to: minutesOf(m[3]) });
  }
  return slots;
}

/** День недели (0 = вс) и минуты от полуночи в зоне tz. */
function localClock(now, tz) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type) => parts.find((x) => x.type === type)?.value || "";
  return {
    day: DAY_NAMES.indexOf(get("weekday").toLowerCase().slice(0, 3)),
    minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
  };
}

/** Сейчас окно публикаций или его хвост (watchHours после конца окна), с переходом через полночь. */
export function inSlot(slots, now, tz, watchHours = 0) {
  const { day, minutes } = localClock(now, tz);
  for (const s of slots) {
    const end = s.to + watchHours * 60;
    for (const d of s.days) {
      if (d === day && minutes >= s.from && minutes < end) return true;
      if (end > 1440 && (d + 1) % 7 === day && minutes < end - 1440) return true;
    }
  }
  return false;
}

// ---------- Telegram: публичная веб-версия канала t.me/s/<канал> (без ключей и входа) ----------

const ENTITIES = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", amp: "&" };
/** Сущности HTML → символы, ровно один раз: именованные из разметки t.me и числовые (&#33;, &#x1F600;). */
export const decodeEntities = (s) =>
  String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const attr = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const stripTags = (s) => String(s).replace(/<[^>]+>/g, "");
const label = (s) => decodeEntities(stripTags(s)).replace(/\s+/g, " ").trim();
// Белый список тегов в html поста: остальные убираются, их текст остаётся
const KEEP = {
  b: "b",
  strong: "b",
  i: "i",
  em: "i",
  u: "u",
  s: "s",
  del: "s",
  strike: "s",
  code: "code",
  pre: "pre",
  blockquote: "blockquote",
  br: "br",
};
const NOISE =
  /Please open Telegram to view this post|VIEW IN TELEGRAM|This media is not supported in your browser|Media is too big/g;
/** Трекабельная ли ссылка: хост — домен коротких ссылок или его поддомен. */
export const isShortLink = (href, domain = "daetotyoma.com") => {
  try {
    const h = new URL(href).hostname.toLowerCase();
    return h === domain || h.endsWith(`.${domain}`);
  } catch {
    return false;
  }
};
/** Счётчик Telegram «1.2K», «3 129», «12.5M» → число; пусто или не число → null. */
export const tgNumber = (s) => {
  const t = String(s || "")
    .replace(/[\s ]/g, "")
    .toUpperCase();
  const m = t.match(/^([\d.]+)([KM])?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) ? Math.round(m[2] === "K" ? n * 1000 : m[2] === "M" ? n * 1_000_000 : n) : null;
};

/**
 * HTML текста поста t.me → { text, html, links }. text — без тегов, с переносами строк; html — только белый список тегов
 * (a b i u s code pre blockquote br) и у ссылок только href: никаких onclick, style и class (админка всё равно вставляет лишь
 * экранированный текст); links — абсолютные http(s)-ссылки текста с подписью и флагом short (ведёт на домен коротких ссылок).
 * Упоминания @имя на t.me и хештеги (?q=…) — просто текст. Порядок проходов важен: эмодзи раньше белого списка, иначе их
 * обёртки <i><b> остались бы форматированием.
 */
export function tgRich(fragment, { linkDomain = "daetotyoma.com" } = {}) {
  const links = [];
  const h = String(fragment ?? "")
    .replace(/<tg-emoji\b[^>]*>([\s\S]*?)<\/tg-emoji>/gi, (m, inner) => stripTags(inner)) // кастомные эмодзи → символ-заменитель
    .replace(/<i class="emoji"[^>]*>([\s\S]*?)<\/i>/gi, (m, inner) => stripTags(inner)) // обычные эмодзи: <i class="emoji"><b>😀</b></i>
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
      const href = decodeEntities(attrs.match(/\bhref="([^"]*)"/i)?.[1] ?? "");
      if (!/^https?:\/\//i.test(href)) return inner; // хештеги (?q=…) и относительные адреса — текстом
      const text = label(inner);
      const mention = text.startsWith("@") && /^https?:\/\/t\.me\/\w+\/?$/i.test(href);
      if (!mention) links.push({ href, text, kind: "text", short: isShortLink(href, linkDomain) });
      return `<a href="${attr(href)}">${inner}</a>`;
    })
    .replace(/<\/?([a-z][\w-]*)\b[^>]*>/gi, (m, name) => {
      const n = name.toLowerCase();
      if (n === "a") {
        // Парные <a>…</a> уже пересобраны выше и несут только href. Сюда доходят незакрытые и вложенные <a> из ломаной разметки:
        // пересобираем их так же, а не пропускаем как есть — иначе уцелели бы onclick и javascript:
        if (m[1] === "/") return "</a>";
        const href = decodeEntities(m.match(/\bhref="([^"]*)"/i)?.[1] ?? "");
        return /^https?:\/\//i.test(href) ? `<a href="${attr(href)}">` : "";
      }
      const keep = KEEP[n];
      if (!keep) return "";
      return keep === "br" ? "<br>" : m[1] === "/" ? `</${keep}>` : `<${keep}>`;
    })
    .replace(NOISE, "");
  const html = h.replace(/^(?:\s|<br>)+|(?:\s|<br>)+$/g, "");
  const text = decodeEntities(
    h
      .replace(/<br>/g, "\n")
      .replace(/<\/(?:blockquote|pre)>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, html, links };
}

/** Реакции поста из блока tgme_widget_message_reactions: { total, paid, by: [{ emoji, count, custom_emoji_id? }] }. Платные
 *  (tgme_reaction_paid, звёзды) — в paid и в total, в by не идут; кастомная реакция — с custom_emoji_id (символ-заменитель в emoji).
 *  Нет блока — нули, а не null: «реакций нет» тоже ответ. Счётчики «1.2K» — через tgNumber. */
export function parseTgReactions(block) {
  const out = { total: 0, paid: 0, by: [] };
  const box = String(block ?? "").match(/<div class="tgme_widget_message_reactions[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  if (!box) return out;
  for (const m of box.matchAll(
    /<span class="(tgme_reaction\b[^"]*)"[^>]*>([\s\S]*?)<\/span>(?=\s*(?:<span class="tgme_reaction|$))/g,
  )) {
    const inner = m[2];
    const count = tgNumber(stripTags(inner.replace(/<b>[\s\S]*?<\/b>/g, "")));
    if (count == null) continue;
    out.total += count;
    if (/\btgme_reaction_paid\b/.test(m[1])) {
      out.paid += count;
      continue;
    }
    const id = inner.match(/\b(?:data-custom-emoji-id|emoji-id)="(\d+)"/)?.[1];
    const emoji = decodeEntities(stripTags(inner.match(/<b>([\s\S]*?)<\/b>/)?.[1] ?? "")).trim();
    out.by.push(id ? { emoji, count, custom_emoji_id: id } : { emoji, count });
  }
  return out;
}

/** Опрос поста из блока tgme_widget_message_poll: { question, options: [{ text, percent? }], total_votes }. percent — доля варианта, как её рисует
 *  страница (число 0–100; «<1%» и нечитаемое — без поля); total_votes — число проголосовавших из tgme_widget_message_voters или null, если страница его
 *  не показала. Голосов по вариантам страница не отдаёт, из долей их не выводим. Нет блока (или в нём нет вопроса и вариантов) — null. */
export function parseTgPoll(block) {
  const b = String(block ?? "");
  if (!/class="tgme_widget_message_poll\b/.test(b)) return null;
  const clean = (s) =>
    decodeEntities(stripTags(String(s ?? "").replace(/<br\s*\/?>/gi, " ")))
      .replace(/\s+/g, " ")
      .trim();
  const question = clean(b.match(/class="tgme_widget_message_poll_question"[^>]*>([\s\S]*?)<\/div>/)?.[1]);
  const options = [];
  for (const part of b.split(/<div class="tgme_widget_message_poll_option"[^>]*>/).slice(1)) {
    const text = clean(part.match(/class="tgme_widget_message_poll_option_text"[^>]*>([\s\S]*?)<\/div>/)?.[1]);
    if (!text) continue;
    const pct = clean(part.match(/class="tgme_widget_message_poll_option_percent"[^>]*>([\s\S]*?)<\/div>/)?.[1]);
    const n = /^\d+(?:[.,]\d+)?\s*%$/.test(pct) ? Number(pct.replace(",", ".").replace(/\s*%$/, "")) : null;
    options.push(n != null && n >= 0 && n <= 100 ? { text, percent: n } : { text });
  }
  if (!question && !options.length) return null;
  const total = tgNumber(
    clean(b.match(/class="tgme_widget_message_voters"[^>]*>([\s\S]*?)<\/span>/)?.[1]).replace(
      /\s*(?:voters?|votes?|голос\S*)\s*$/i,
      "",
    ),
  );
  return { question, options, total_votes: total };
}

/** Разбор страницы t.me/s/<канал>: подписчики, посты (id, дата, text/html/links, фото, видео, просмотры как на странице, реакции — parseTgReactions, опрос — parseTgPoll, только у постов с опросом) и адрес
 *  страницы «ещё» (постарее). Та же логика у scripts/telegram.mjs сайта (он импортирует эту функцию). opts.linkDomain — домен
 *  коротких ссылок для флага short. */
export function parseTelegramPage(html, channel, opts = {}) {
  const subscribers = tgNumber(
    html.match(/<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">subscribers?/i)?.[1] ??
      html.match(/tgme_page_extra">([^<]*?)\s*(?:subscribers?|подписчик)/i)?.[1],
  );
  const posts = [];
  for (const m of html.matchAll(
    /<div class="tgme_widget_message_wrap[\s\S]*?(?=<div class="tgme_widget_message_wrap|<\/section>|$)/g,
  )) {
    const block = m[0];
    const id = Number(block.match(/data-post="[^"/]+\/(\d+)"/)?.[1]);
    if (!id) continue;
    // Только основной текст (js-message_text): у цитируемого поста класс js-message_reply_text, его пропускаем
    const main = block.replace(/<a class="tgme_widget_message_reply[\s\S]*?<\/a>/g, "");
    const raw =
      main.match(
        /<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>\s*(?=<div class="tgme_widget_message_|<a class="tgme_widget_message_|<\/div>)/,
      )?.[1] ?? "";
    const { text, html: rich, links } = tgRich(raw, opts);
    // Ссылки вне текста: превью (карточка под постом) и инлайн-кнопки; дубли по адресу не плодим
    const seen = new Set(links.map((l) => l.href));
    const add = (rawHref, rawLabel, kind) => {
      const href = decodeEntities(rawHref);
      if (!/^https?:\/\//i.test(href) || seen.has(href)) return; // в links только http(s): никаких javascript:, tg:// и относительных адресов
      seen.add(href);
      links.push({ href, text: label(rawLabel), kind, short: isShortLink(href, opts.linkDomain) });
    };
    const preview = block.match(/<a class="tgme_widget_message_link_preview"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (preview)
      add(
        preview[1],
        preview[2].match(/link_preview_title"[^>]*>([\s\S]*?)<\/div>/)?.[1] ??
          preview[2].match(/link_preview_site_name[^>]*>([\s\S]*?)<\/div>/)?.[1] ??
          "",
        "preview",
      );
    for (const b of block.matchAll(
      /<a class="tgme_widget_message_inline_button[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
    ))
      add(b[1], b[2].match(/inline_button_text"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? b[2], "button");
    const date = block.match(/<time[^>]*datetime="([^"]+)"/)?.[1] ?? "";
    const photos = [
      ...block.matchAll(/tgme_widget_message_photo_wrap[^>]*style="[^"]*background-image:url\('([^']+)'\)/g),
    ].map((p) => p[1]);
    const video = /tgme_widget_message_video/.test(block);
    const views = block.match(/<span class="tgme_widget_message_views">([^<]+)<\/span>/)?.[1] ?? "";
    const reactions = parseTgReactions(block);
    const poll = parseTgPoll(block);
    posts.push({
      id,
      date,
      text,
      html: rich,
      links,
      photos,
      video,
      views,
      reactions,
      ...(poll ? { poll } : {}),
      url: `https://t.me/${channel}/${id}`,
    });
  }
  // «Ещё» (постарее): на странице t.me надёжен только data-before — href у этой ссылки бывает и до class, и после, и без него
  const before =
    html.match(/tme_messages_more[^>]*data-before="(\d+)"/)?.[1] ??
    html.match(/data-before="(\d+)"[^>]*tme_messages_more/)?.[1];
  return { subscribers, posts, more: before ? `/s/${channel}?before=${before}` : null };
}

// ---------- журнал синхронизаций и честность insights (просьба Тёмы 23.11.2026: ошибки не глотать, а показывать) ----------

/** Кольцо журнала: последние LOG_MAX событий { at, platform, source, ok, items, ms, error, warning, note }. */
export const LOG_MAX = 300;
export const appendLog = (log, entry) => [...(Array.isArray(log) ? log : []), entry].slice(-LOG_MAX);

/** Выборка из журнала: за days последних дней, по сети или виду события (platform), не больше limit; новые сверху. */
export function filterLog(log, { days = 7, platform = null, limit = 100, now = Date.now() } = {}) {
  const since = now - Math.min(Math.max(Number(days) || 7, 1), 90) * 86_400_000;
  return (Array.isArray(log) ? log : [])
    .filter((e) => e && Date.parse(e.at) >= since && (!platform || e.platform === platform))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, Math.min(Math.max(Number(limit) || 100, 1), LOG_MAX));
}

/**
 * Разбор пакетного ответа Graph API на insights: chunk — ролики пакета, res — массив ответов ({ code, body }) в том же порядке.
 * Возвращает { out: { [mediaId]: { views, likes, … } }, errors: ["сообщение ×N"] } — одинаковые ошибки схлопываются со счётчиком.
 * Пустой res (пакет вовсе не ответил) ошибок по роликам не плодит: об этом уже сказал сам запрос.
 * An error the network did not name is coded words of ours ({ error, params }: social.insights_unnamed…), the network's words
 * stay a string.
 */
export function parseInsightsBatch(chunk, res) {
  const out = {},
    counts = new Map();
  (chunk || []).forEach((m, k) => {
    const r = Array.isArray(res) ? res[k] : null;
    if (!r) return;
    let body = {};
    try {
      body = JSON.parse(r.body || "{}");
    } catch {
      body = {};
    }
    if (r.code === 200) {
      out[m.id] = Object.fromEntries(
        (body.data || []).map((d) => [d.name, d.values?.[0]?.value ?? d.total_value?.value ?? null]),
      );
      return;
    }
    const named = body.error?.message || body.error?.type;
    const msg = named ? `${r.code} ${named}`.trim() : null;
    const key = msg ?? `\u0000${r.code}`; // unnamed errors are counted by their status
    const seen = counts.get(key);
    counts.set(key, { msg, status: String(r.code), n: (seen?.n || 0) + 1 });
  });
  const errors = [...counts.values()].map(({ msg, status, n }) =>
    msg != null
      ? n > 1
        ? `${msg} ×${n}`
        : msg
      : n > 1
        ? refuse("social.insights_unnamed_times", { status, times: n })
        : refuse("social.insights_unnamed", { status }),
  );
  return { out, errors };
}

/**
 * Приговор фиду Instagram по insights (feed.insights = { asked, got, errors }): просмотров нет ни у одного из спрошенных роликов,
 * а в прошлом фиде (prev) просмотры были — это сбой запроса, а не жизнь: fatal, прошлый фид и история остаются. Нет прошлых
 * просмотров (первая синхронизация) — фид сохраняется с предупреждением. Часть без просмотров или ошибки — warning.
 * The error and the warning are coded words: { error: code, params } (shared/refusal.mjs), the errors of the feed joined into
 * `errors`. When that list holds words of ours (a failed batch, an unnamed error), the line holds two phrases: it is put
 * together here, and the error or the warning is that line.
 */
export function insightsVerdict(feed, prev) {
  const ins = feed?.insights || { asked: 0, got: 0, errors: [] };
  const list = Array.isArray(ins.errors) ? ins.errors : [];
  const errText = list.map((e) => said(e)).join("; ");
  const own = list.some((e) => e && typeof e === "object");
  const words = (coded) => (own ? said(coded) : coded);
  const prevHad = (prev?.items || []).some((i) => i.views != null);
  const { asked, got } = ins;
  if (asked > 0 && got === 0) {
    const none = errText
      ? words(refuse("social.insights_none_errors", { asked, errors: errText }))
      : refuse("social.insights_none", { asked });
    return prevHad ? { fatal: true, error: none, warning: null } : { fatal: false, error: null, warning: none };
  }
  if (asked > 0 && got < asked)
    return {
      fatal: false,
      error: null,
      warning: errText
        ? words(refuse("social.insights_some_errors", { got, asked, errors: errText }))
        : refuse("social.insights_some", { got, asked }),
    };
  return {
    fatal: false,
    error: null,
    warning: errText ? words(refuse("social.insights_errors", { errors: errText })) : null,
  };
}

// ---------- субтитры YouTube (воркер: ytCaptionsSync; сайт: scripts/fetch-feeds.mjs → docs/SUBTITLES.md) ----------
const CAPTION_KIND_RANK = { standard: 0, forced: 1, asr: 2 };
/**
 * Лучшая дорожка субтитров ролика из ответа captions.list: свои субтитры (standard) главнее автоматических (asr), русские главнее
 * прочих, черновики и неготовые (status ≠ serving) не берём. null — брать нечего.
 */
export function pickCaptionTrack(items, lang = "ru") {
  const ok = (items || []).filter(
    (t) => t?.id && t.snippet && !t.snippet.isDraft && (t.snippet.status || "serving") === "serving",
  );
  const score = (t) =>
    (String(t.snippet.language || "")
      .toLowerCase()
      .startsWith(lang)
      ? 0
      : 10) + (CAPTION_KIND_RANK[String(t.snippet.trackKind || "").toLowerCase()] ?? 5);
  return ok.sort((a, b) => score(a) - score(b))[0] || null;
}

/**
 * Какие ролики проверить в этот запуск (по limit): сначала ни разу не проверенные (новые первыми), затем свежие (до recentDays)
 * без субтитров — автоматические появляются через часы после публикации — и свежие с автоматическими, проверенные давно (Тёма
 * может загрузить свои). Остальные уже готовые не трогаем: каждая проверка стоит 50 единиц квоты, скачивание — 200.
 */
export function captionQueue(videos, state, now = Date.now(), { limit = 15, recentDays = 21, recheckHours = 24 } = {}) {
  const DAY = 86_400_000;
  const items = state?.items || {};
  const fresh = (v) => now - Date.parse(v.published_at || 0) < recentDays * DAY;
  const stale = (s) => now - Date.parse(s?.checked_at || 0) > recheckHours * 3_600_000;
  const byNew = (a, b) => String(b.published_at || "").localeCompare(String(a.published_at || ""));
  const never = videos.filter((v) => !items[v.id]).sort(byNew);
  const retry = videos
    .filter((v) => {
      const s = items[v.id];
      if (!s || !fresh(v) || !stale(s)) return false;
      return s.status !== "ok" || s.kind === "asr";
    })
    .sort(byNew);
  const failed = videos.filter((v) => items[v.id]?.status === "error" && !fresh(v) && stale(items[v.id])).sort(byNew);
  return [...never, ...retry, ...failed].slice(0, limit);
}

/** Замок кнопки «Обновить»: те же сети уже синхронизировали меньше минуты назад. Другую сеть замок не держит — новые ролики
 *  YouTube и Instagram приходят от IFTTT с разницей в секунды (№184), и второй не должен ждать ежечасной проверки. */
export function refreshBusy(last, targets, now = Date.now()) {
  if (!last || !(now - Date.parse(last.at) < 60_000)) return false;
  return targets.every((p) => (last.targets || []).includes(p));
}

/** Даты токена сети для /status (страница «Подключения», shared/connections.mjs) — только даты, сам токен наружу не идёт.
 *  relogin_by — когда Тёме войти заново: у TikTok и Pinterest доступ продлевается refresh-токеном до его срока; Instagram продлевает
 *  сам долгий токен (expires_at null — системный токен, не истекает: never); у YouTube срок refresh-токена Google не отдаёт — null. */
export function tokenDates(platform, tokens) {
  if (!tokens) return null;
  const iso = (t) => (Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null);
  const expires_at = iso(tokens.expires_at),
    refresh_expires_at = iso(tokens.refresh_expires_at);
  const relogin_by =
    platform === "tiktok" || platform === "pinterest"
      ? refresh_expires_at
      : platform === "instagram"
        ? expires_at
        : null;
  return {
    expires_at,
    refresh_expires_at,
    relogin_by,
    never: platform === "instagram" && !tokens.expires_at,
    updated_at: tokens.updated_at ?? null,
  };
}

// Shorts — ролик до 3 минут. Плейлист UULF сюда не входит: он держит и короткие ролики (45 с, 07.12.2026).
export const ytIsShort = (seconds) => seconds != null && seconds > 0 && seconds <= 180;
