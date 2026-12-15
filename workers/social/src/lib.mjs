// Pure logic of the social worker: caption parsing, normalization of the Instagram and Pinterest feeds.
// No dependencies and no network access, so plain node tests it.
import { refuse } from "../../../shared/refusal.mjs";
// The warning of an Instagram sync is a line of words when the errors it lists hold words of ours (insightsVerdict).
import { phraseOf as said } from "../../../shared/phrases/refusals.mjs";

const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/ё/g, "е");

/** Hashtags from the text, lowercase, ё→е, without repeats. */
const hashtags = (text) => [...new Set((String(text || "").match(TAG_RE) || []).map(norm))];

/** Short code of a reel/post from the permalink: https://www.instagram.com/reel/ABC123/ → ABC123 */
const shortcode = (permalink) =>
  (String(permalink || "").match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/) || [])[1] || null;

/**
 * Instagram feed for the site.
 * user — the /me answer, media — the /me/media items, insights — { [mediaId]: { views, likes, comments, shares, saved } }.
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

/** The largest pin image from Pinterest media.images. */
function pinImage(media) {
  const images = (media && media.images) || {};
  const pick = images.originals || images["1200x"] || images["600x"] || images["400x300"] || null;
  return pick ? { url: pick.url, width: pick.width ?? null, height: pick.height ?? null } : null;
}

/**
 * Parsing of the GET /pins/{id}/analytics answer (Pinterest API v5, PinAnalyticsResponse schema): { all: { summary_metrics:
 * { IMPRESSION, SAVE, PIN_CLICK, OUTBOUND_CLICK, VIDEO_MRC_VIEW, … } for the requested period, daily_metrics: [{ date,
 * data_status, metrics }], lifetime_metrics: { TOTAL_COMMENTS, TOTAL_REACTIONS } } } → { impressions, saves, clicks,
 * outbound_clicks, video_views }. Period numbers come from summary_metrics, without them — the sum of the daily ones;
 * lifetime_metrics in the schema is only about comments and reactions, so an empty or "foreign" object there no longer
 * hides the totals (that caused got 0 with errors []). null — not a single needed number.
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
  const s = pinPick(all.lifetime_metrics, PIN_KEYS); // in case Pinterest does put the totals here
  return hasNumber(s) ? s : null;
}

/**
 * Pin numbers from the pin_metrics field of the pin list (GET /boards/{id}/pins?pin_metrics=true): { "90d": { impression,
 * save, pin_click, clickthrough, video_mrc_view? }, lifetime_metrics: { … } } — for 90 days, without a separate request
 * per pin. A fallback source when /pins/{id}/analytics is empty or not asked (the worker's subrequest limit). null — no
 * numbers.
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
 * The /pins/{id}/analytics answer came 200 but without numbers: a short description of the shape for errors (keys and day
 * statuses, without values) — an item of feed.analytics.errors, coded words { error, params }; `times` — how many pins answered the same (×N).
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

export const PIN_STATS_DAYS = 90; // pin analytics window: Pinterest gives at most 90 days per request
export const PIN_PAGE_SIZE = 250; // the largest page_size of API v5 lists (boards, boards/{id}/pins)
export const PIN_MAX_PAGES = 20; // pages per list: 20 × 250 = 5000 pins of a board — with margin, but not endless

/**
 * All pages of an API v5 list by bookmark: get(path, params) → { items, bookmark }. The next page is the same request with
 * the bookmark from the answer, while there is one (or up to maxPages). → { items, pages, more } — more: a bookmark is
 * left (hit maxPages).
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
 * A pin's all-time numbers from the list's pin_metrics (lifetime_metrics): impressions, saves, clicks, outbound clicks,
 * reactions, comments. Pinterest gives them for pins since 20.03.2023 (before that only for video and Idea pins); the API
 * has no all-time video views. null — no numbers.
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

/** A pin analytics error after which the pass stops: the Pinterest API limit ("exceeded your rate limit", HTTP 429) or the
 *  worker's subrequest limit per invocation. The pinAnalyticsQueue gives the remaining pins next night; errors of a single
 *  pin (no access, a Pinterest failure) do not stop the pass. */
export const pinAnalyticsStop = (message) => /rate limit|\b429\b|too many subrequests/i.test(String(message ?? ""));

/**
 * Pin analytics queue (GET /pins/{id}/analytics, one request per pin) for one pass: first pins without numbers in the
 * cache (fresh first), then fresh pins (younger than recentDays) with numbers older than a day, then the rest — those
 * with the oldest numbers. limit — how many pins per pass (PIN_ANALYTICS_PINS in index.mjs: on the paid Workers plan —
 * all pins per night). pins — [{ id, created_at }], cache — { [id]: { as_of } }.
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
 * Pinterest feed for the site.
 * user — the /user_account answer, boards — the /boards items, pinsByBoard — { [boardId]: /boards/{id}/pins items } (all
 * pages). statsById — { [pinId]: pinStats result + as_of } — analytics for PIN_STATS_DAYS days before as_of (the worker's
 * cache: part of the pins is asked per night, pinAnalyticsQueue); the others get the list's pin_metrics["90d"].
 * stats.period — "90d" (the window), lifetime — all-time numbers from the list's pin_metrics (period "lifetime") if
 * Pinterest gave them; otherwise null.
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

// ---------- publishing windows (scheduled polling for "fresh" videos, see freshCheck in index.mjs) ----------

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** "mon,thu 17:00-18:00; sat 12:00-13:00" → [{ days: [1, 4], from: 1020, to: 1080 }] (minutes from midnight, day 0 = Sun). */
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

/** Weekday (0 = Sun) and minutes from midnight in zone tz. */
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

/** Whether it is now a publishing window or its tail (watchHours after the window ends), crossing midnight. */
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

// ---------- Telegram: the channel's public web version t.me/s/<channel> (no keys or sign-in) ----------

const ENTITIES = { quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", amp: "&" };
/** HTML entities → characters, exactly once: named ones from the t.me markup and numeric ones (&#33;, &#x1F600;). */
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
// Allowlist of tags in a post's html: the rest are removed, their text stays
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
/** Whether a link is trackable: the host is the short link domain or its subdomain. */
export const isShortLink = (href, domain = "daetotyoma.com") => {
  try {
    const h = new URL(href).hostname.toLowerCase();
    return h === domain || h.endsWith(`.${domain}`);
  } catch {
    return false;
  }
};
/** Telegram counter "1.2K", "3 129", "12.5M" → number; empty or not a number → null. */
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
 * HTML of a t.me post text → { text, html, links }. text — without tags, with line breaks; html — only the tag allowlist
 * (a b i u s code pre blockquote br) and only href on links: no onclick, style or class (the admin inserts only escaped
 * text anyway); links — absolute http(s) links of the text with a label and a short flag (leads to the short link
 * domain). @name mentions on t.me and hashtags (?q=…) are plain text. The order of passes matters: emoji before the
 * allowlist, otherwise their <i><b> wrappers would remain as formatting.
 */
export function tgRich(fragment, { linkDomain = "daetotyoma.com" } = {}) {
  const links = [];
  const h = String(fragment ?? "")
    .replace(/<tg-emoji\b[^>]*>([\s\S]*?)<\/tg-emoji>/gi, (m, inner) => stripTags(inner)) // custom emoji → a substitute character
    .replace(/<i class="emoji"[^>]*>([\s\S]*?)<\/i>/gi, (m, inner) => stripTags(inner)) // regular emoji: <i class="emoji"><b>😀</b></i>
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
      const href = decodeEntities(attrs.match(/\bhref="([^"]*)"/i)?.[1] ?? "");
      if (!/^https?:\/\//i.test(href)) return inner; // hashtags (?q=…) and relative addresses — as text
      const text = label(inner);
      const mention = text.startsWith("@") && /^https?:\/\/t\.me\/\w+\/?$/i.test(href);
      if (!mention) links.push({ href, text, kind: "text", short: isShortLink(href, linkDomain) });
      return `<a href="${attr(href)}">${inner}</a>`;
    })
    .replace(/<\/?([a-z][\w-]*)\b[^>]*>/gi, (m, name) => {
      const n = name.toLowerCase();
      if (n === "a") {
        // Paired <a>…</a> are already rebuilt above and carry only href. What gets here are unclosed and nested <a> from broken
        // markup: rebuild them the same way instead of passing them as is — otherwise onclick and javascript: would survive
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

/** A post's reactions from the tgme_widget_message_reactions block: { total, paid, by: [{ emoji, count, custom_emoji_id? }] }.
 *  Paid ones (tgme_reaction_paid, stars) go into paid and total, not into by; a custom reaction has custom_emoji_id (a
 *  substitute character in emoji). No block — zeros, not null: "no reactions" is an answer too. "1.2K" counters go
 *  through tgNumber. */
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

/** A post's poll from the tgme_widget_message_poll block: { question, options: [{ text, percent? }], total_votes }. percent —
 *  the option's share as the page draws it (a number 0–100; "<1%" and unreadable ones — without the field); total_votes —
 *  the number of voters from tgme_widget_message_voters, or null if the page did not show it. The page does not give
 *  votes per option, and we do not derive them from the shares. No block (or no question and options in it) — null. */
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

/** Parsing of the t.me/s/<channel> page: followers, posts (id, date, text/html/links, photo, video, views as on the page,
 *  reactions — parseTgReactions, poll — parseTgPoll, only for posts with a poll) and the address of the "more" page
 *  (older). The site's scripts/telegram.mjs uses the same logic (it imports this function). opts.linkDomain — the short
 *  link domain for the short flag. */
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
    // Only the main text (js-message_text): a quoted post has the js-message_reply_text class, it is skipped
    const main = block.replace(/<a class="tgme_widget_message_reply[\s\S]*?<\/a>/g, "");
    const raw =
      main.match(
        /<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>\s*(?=<div class="tgme_widget_message_|<a class="tgme_widget_message_|<\/div>)/,
      )?.[1] ?? "";
    const { text, html: rich, links } = tgRich(raw, opts);
    // Links outside the text: the preview (card under the post) and inline buttons; no duplicates by address
    const seen = new Set(links.map((l) => l.href));
    const add = (rawHref, rawLabel, kind) => {
      const href = decodeEntities(rawHref);
      if (!/^https?:\/\//i.test(href) || seen.has(href)) return; // only http(s) in links: no javascript:, tg:// or relative addresses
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
  // "More" (older): on a t.me page only data-before is reliable — the href of this link may come before class, after it, or
  // be missing
  const before =
    html.match(/tme_messages_more[^>]*data-before="(\d+)"/)?.[1] ??
    html.match(/data-before="(\d+)"[^>]*tme_messages_more/)?.[1];
  return { subscribers, posts, more: before ? `/s/${channel}?before=${before}` : null };
}

// ---------- sync journal and honest insights (errors are shown, not swallowed) ----------

/** Journal ring: the last LOG_MAX events { at, platform, source, ok, items, ms, error, warning, note }. */
export const LOG_MAX = 300;
export const appendLog = (log, entry) => [...(Array.isArray(log) ? log : []), entry].slice(-LOG_MAX);

/** A selection from the journal: for the last days days, by network or event kind (platform), at most limit; newest on top. */
export function filterLog(log, { days = 7, platform = null, limit = 100, now = Date.now() } = {}) {
  const since = now - Math.min(Math.max(Number(days) || 7, 1), 90) * 86_400_000;
  return (Array.isArray(log) ? log : [])
    .filter((e) => e && Date.parse(e.at) >= since && (!platform || e.platform === platform))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, Math.min(Math.max(Number(limit) || 100, 1), LOG_MAX));
}

/**
 * Parsing of the Graph API batch answer on insights: chunk — the batch's videos, res — an array of answers ({ code, body })
 * in the same order. Returns { out: { [mediaId]: { views, likes, … } }, errors: ["message ×N"] } — identical errors
 * collapse with a counter. An empty res (the batch did not answer at all) produces no per-video errors: the request
 * itself already said so.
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
 * Verdict on the Instagram feed by insights (feed.insights = { asked, got, errors }): none of the asked videos has views,
 * while the previous feed (prev) had views — that is a request failure, not life: fatal, the previous feed and history
 * stay. No previous views (first sync) — the feed is saved with a warning. Some without views, or errors — warning.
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

// ---------- YouTube subtitles (worker: ytCaptionsSync; site: scripts/fetch-feeds.mjs → docs/SUBTITLES.md) ----------
const CAPTION_KIND_RANK = { standard: 0, forced: 1, asr: 2 };
/**
 * The video's best subtitle track from the captions.list answer: own subtitles (standard) beat automatic ones (asr),
 * Russian beats others, drafts and unready ones (status ≠ serving) are not taken. null — nothing to take.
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
 * Which videos to check in this run (up to limit): first never checked (newest first), then fresh ones (up to recentDays)
 * without subtitles — automatic ones appear hours after publishing — and fresh ones with automatic subtitles checked long
 * ago (Tyoma may upload his own). Other ready ones are not touched: each check costs 50 quota units, a download 200.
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

/** Lock of the «Обновить» button: the same networks were already synced less than a minute ago. The lock does not hold
 *  another network — new YouTube and Instagram videos come from IFTTT seconds apart, and the second must not wait for the
 *  hourly check. */
export function refreshBusy(last, targets, now = Date.now()) {
  if (!last || !(now - Date.parse(last.at) < 60_000)) return false;
  return targets.every((p) => (last.targets || []).includes(p));
}

/** A network's token dates for /status (the «Подключения» page, shared/connections.mjs) — only dates, the token itself does
 *  not go out. relogin_by — when Tyoma has to sign in again: TikTok and Pinterest access is extended by the refresh token
 *  until its expiry; Instagram extends the long token itself (expires_at null — a system token that does not expire:
 *  never); for YouTube Google does not give the refresh token's expiry — null. */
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

// Shorts are videos up to 3 minutes. The UULF playlist is not included here: it holds short videos too (45 s).
export const ytIsShort = (seconds) => seconds != null && seconds > 0 && seconds <= 180;
