// Чистая логика воркера social: разбор подписей, нормализация лент Instagram и Pinterest.
// Без зависимостей и без доступа к сети, поэтому проверяется обычным node.

const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const norm = (s) => String(s || "").toLowerCase().replace(/ё/g, "е");

/** Хештеги из текста, в нижнем регистре, ё→е, без повторов. */
export const hashtags = (text) => [...new Set((String(text || "").match(TAG_RE) || []).map(norm))];

/** Короткий код рилса/поста из permalink: https://www.instagram.com/reel/ABC123/ → ABC123 */
export const shortcode = (permalink) => (String(permalink || "").match(/instagram\.com\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/) || [])[1] || null;

/**
 * Лента Instagram для сайта.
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
        title: caption.replace(TAG_RE, "").replace(/[ \t]{2,}/g, " ").split("\n").map((l) => l.trim()).find(Boolean) || "",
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
      ? { id: String(user.id || ""), username: user.username || null, name: user.name || null, followers: user.followers_count ?? null, media_count: user.media_count ?? null }
      : null,
    items,
  };
}

/** Самая крупная картинка пина из media.images Pinterest. */
export function pinImage(media) {
  const images = (media && media.images) || {};
  const pick = images.originals || images["1200x"] || images["600x"] || images["400x300"] || null;
  return pick ? { url: pick.url, width: pick.width ?? null, height: pick.height ?? null } : null;
}

/**
 * Лента Pinterest для сайта.
 * user — ответ /user_account, boards — элементы /boards, pinsByBoard — { [boardId]: элементы /boards/{id}/pins }.
 */
export function normalizePinterest(user, boards, pinsByBoard = {}) {
  return {
    fetched_at: new Date().toISOString(),
    user: user
      ? { username: user.username || null, followers: user.follower_count ?? null, monthly_views: user.monthly_views ?? null, pins: user.pin_count ?? null, boards: user.board_count ?? null }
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
        }))
        .filter((p) => p.image),
    })),
  };
}

// ---------- окна публикаций (опрос «свежих» роликов по расписанию, см. freshCheck в index.mjs) ----------

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const minutesOf = (hhmm) => { const [h, m] = String(hhmm).split(":").map(Number); return (h || 0) * 60 + (m || 0); };

/** "mon,thu 17:00-18:00; sat 12:00-13:00" → [{ days: [1, 4], from: 1020, to: 1080 }] (минуты от полуночи, дни 0 = вс). */
export function parseSlots(text) {
  const slots = [];
  for (const part of String(text || "").split(";")) {
    const m = part.trim().match(/^([a-z,]+)\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/i);
    if (!m) continue;
    const days = m[1].toLowerCase().split(",").map((d) => DAY_NAMES.indexOf(d.trim().slice(0, 3))).filter((d) => d >= 0);
    if (days.length) slots.push({ days, from: minutesOf(m[2]), to: minutesOf(m[3]) });
  }
  return slots;
}

/** День недели (0 = вс) и минуты от полуночи в зоне tz. */
export function localClock(now, tz) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const get = (type) => parts.find((x) => x.type === type)?.value || "";
  return { day: DAY_NAMES.indexOf(get("weekday").toLowerCase().slice(0, 3)), minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")) };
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
