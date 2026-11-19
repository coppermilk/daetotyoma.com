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
