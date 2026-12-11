// Единый источник истины для цифр (решение Тёмы 20.11.2026): ОДНА формула каждой метрики — здесь, и только здесь. Этот модуль без
// зависимостей импортируют воркер фидов (точки истории и /status), сборка сайта (src/lib/truth.ts → страницы, llms.txt, медиакит,
// JSON-LD, /truth.json, /admin/data.json), функции админки и тесты. Формулы работают и над сырым фидом воркера (TikTok Display API:
// follower_count, view_count, create_time), и над нормализованным src/data/<сеть>.json (followers, views, created_at).
//
// Определения:
//  - подписчики сети — поле подписчиков её фида; «всего» — сумма по всем сетям, где они есть (TikTok, YouTube, Instagram,
//    Telegram, Pinterest — решение Тёмы «телеграм учитывай»);
//  - просмотры «за всё время» — сумма просмотров всех роликов фида (channel.views YouTube не используется: это другая величина);
//    у Telegram просмотры постов в сумму не идут (это не ролики);
//  - «за 365 дней» — ролики, вышедшие за последние 365 дней от момента расчёта: их просмотры, лайки, репосты, комментарии и число;
//  - форматирование для людей — fmtStat: 6 580 465 → «6,6 млн», 30 750 → «31 тыс.» (округление, а не отбрасывание дроби).
import { FEED_NETWORKS } from "./networks.mjs";

/** Сети с лентой — из справочника сетей (shared/networks.mjs): по ним считаются подписчики и просмотры. */
export const NETWORKS = Object.fromEntries(FEED_NETWORKS.map((n) => [n.id, { name: n.name, kind: n.kind }]));
export const NETWORK_IDS = Object.keys(NETWORKS);

/**
 * Флаг (одно место): входят ли видео-просмотры пинов Pinterest (stats.video_views, окно 90 дней до stats.as_of) в просмотры —
 * скетча (/admin/videos.json → by.pinterest.views), сети и всей истины. Включён: решение Тёмы 26.11.2026 (docs/DECISIONS.md) —
 * аналитика Pinterest входит в общую аналитику сайта. Показы (impressions), сохранения и клики в просмотры не идут никогда —
 * они отдельным полем истины (pinterestStats → truth.pinterest).
 */
export const PINTEREST_VIEWS = true;

/** Видео-просмотры пина для сумм просмотров: при выключенном флаге — null (в суммы не идут). */
export const pinViews = (pin, on = PINTEREST_VIEWS) => (on ? num(pin?.stats?.video_views) : null);

const PIN_D90 = ["impressions", "saves", "clicks", "outbound_clicks", "video_views"];
const PIN_LIFE = ["impressions", "saves", "clicks", "outbound_clicks", "reactions", "comments"];
/**
 * Охват Pinterest отдельно от просмотров: суммы по всем пинам всех досок — d90 (stats: окно 90 дней до as_of, у каждого пина своя
 * дата замера; from/to — самая ранняя и поздняя) и lifetime (за всё время, без видео-просмотров). pins — у скольких пинов цифры
 * есть; null — фида нет или ни у одного пина цифр нет.
 */
export function pinterestStats(feed) {
  const pins = (feed?.boards || []).flatMap((b) => b.pins || []);
  const block = (src, keys) => {
    const have = pins.filter((p) => p?.[src]);
    if (!have.length) return null;
    const out = { pins: have.length };
    for (const k of keys) out[k] = have.some((p) => num(p[src][k]) != null) ? sum(have, (p) => p[src][k]) : null;
    return out;
  };
  const d90 = block("stats", PIN_D90),
    lifetime = block("lifetime", PIN_LIFE);
  if (!d90 && !lifetime) return null;
  const dates = pins
    .map((p) => p?.stats?.as_of)
    .filter(Boolean)
    .sort();
  const to = dates[dates.length - 1] ?? null;
  return {
    total_pins: pins.length,
    // окно — 90 дней до самого свежего замера: from = to − 90 дней (раньше from был самым ранним замером пина, и окно выглядело как «день—день»)
    d90: d90 ? { period: "90d", days: 90, from: to ? shiftDay(to, -90) : null, to, ...d90 } : null,
    lifetime: lifetime ? { period: "lifetime", ...lifetime } : null,
  };
}
export const YEAR_MS = 365 * 86_400_000;
/**
 * Медиана просмотров скетча за год — одно определение для «Сегодня» и «Видео» админки (план упрощения 08.12.2026, шаг 5: было
 * 24,3 тыс. у 82 скетчей на одной странице и 24,8 тыс. у 80 на другой). Считаются короткие ролики (kind "short") с датой выхода за
 * 365 дней до asOf; asOf — момент сборки данных (generated_at выгрузки), а не «сейчас»: иначе число зависит от часа открытия.
 * rows — строки скетчей { kind, published, views }. Возвращает { median, count }; скетчей нет — median null.
 */
export function yearMedian(rows, asOf = Date.now()) {
  const since = asOf - YEAR_MS;
  const list = (rows || [])
    .filter((r) => r.kind === "short" && r.published && Date.parse(r.published) >= since)
    .map((r) => Number(r.views))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = list.length
    ? list.length % 2
      ? list[(list.length - 1) / 2]
      : Math.round((list[list.length / 2 - 1] + list[list.length / 2]) / 2)
    : null;
  return { median, count: list.length };
}

/** Дата «ГГГГ-ММ-ДД» (или ISO-время) со сдвигом на days дней — «ГГГГ-ММ-ДД». */
function shiftDay(iso, days) {
  const t = Date.parse(String(iso).slice(0, 10));
  return Number.isNaN(t) ? null : new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

const num = (v) => (v == null || v === "" || Number.isNaN(+v) ? null : +v);
const sum = (list, f) => list.reduce((s, x) => s + (num(f(x)) ?? 0), 0);
const isoOf = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString(); // TikTok create_time — секунды
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** Ролики (у Telegram — посты) фида в единой форме: { id, views, likes, comments, shares, at }. */
export function itemsOf(net, feed) {
  if (!feed) return [];
  if (net === "tiktok")
    return (feed.videos || []).map((v) => ({
      id: String(v.id),
      views: num(v.views ?? v.view_count),
      likes: num(v.likes ?? v.like_count),
      comments: num(v.comments ?? v.comment_count),
      shares: num(v.shares ?? v.share_count),
      at: isoOf(v.created_at ?? v.create_time),
      title: v.title ?? "",
      url: v.url ?? v.share_url ?? null,
    }));
  if (net === "youtube")
    return (feed.items || []).map((i) => ({
      id: String(i.id),
      views: num(i.views),
      likes: num(i.likes),
      comments: num(i.comments),
      shares: null,
      at: isoOf(i.published_at ?? i.published),
      title: i.title ?? "",
      url: i.url ?? null,
    }));
  if (net === "instagram")
    return (feed.items || []).map((i) => ({
      id: String(i.id),
      views: num(i.views),
      likes: num(i.likes),
      comments: num(i.comments),
      shares: num(i.shares),
      at: isoOf(i.timestamp),
      title: i.title ?? "",
      url: i.permalink ?? null,
    }));
  if (net === "pinterest")
    return (feed.boards || [])
      .flatMap((b) => b.pins || [])
      .map((p) => ({
        id: String(p.id),
        views: pinViews(p),
        likes: null,
        comments: null,
        shares: null,
        at: isoOf(p.created_at),
        title: p.title ?? "",
        url: p.url ?? null,
      }));
  if (net === "telegram")
    return (feed.posts || []).map((p) => ({
      id: String(p.id),
      views: num(p.views),
      likes: null,
      comments: null,
      shares: null,
      at: isoOf(p.date),
      title: "",
      url: p.url ?? null,
    }));
  return [];
}

/**
 * Просмотры одного скетча суммарно по сетям (ролики-примеры «Коллабораций», data/videos.json → collabs): ids — { tiktok, youtube,
 * instagram }, у Instagram — шорткод из адреса рилса или id. by — только сети, где ролик нашёлся с просмотрами; total — их сумма,
 * null — ни в одной сети не нашёлся.
 */
export function sketchViews(ids, feeds) {
  const by = {};
  for (const [net, id] of Object.entries(ids || {})) {
    if (!id) continue;
    const item = itemsOf(net, feeds?.[net]).find(
      (i) => i.id === String(id) || (net === "instagram" && i.url?.includes(`/${id}/`)),
    );
    if (item?.views != null) by[net] = item.views;
  }
  const nets = Object.keys(by);
  return { total: nets.length ? nets.reduce((s, n) => s + by[n], 0) : null, by };
}

/** Подписчики сети из её фида (null — в фиде нет). */
export function followersOf(net, feed) {
  if (!feed) return null;
  if (net === "youtube") return num(feed.channel?.subscribers);
  if (net === "telegram") return num(feed.subscribers);
  return num(feed.user?.followers ?? feed.user?.follower_count);
}

/** Просмотры за всё время — сумма просмотров роликов фида; у сети без роликов или без просмотров — null. */
export function viewsAllTime(net, feed) {
  if (!feed || NETWORKS[net]?.kind !== "video") return null;
  const items = itemsOf(net, feed);
  return items.some((i) => i.views != null) ? sum(items, (i) => i.views) : null;
}

/** За 365 дней: ролики, вышедшие не раньше now − 365 дней — число, просмотры, лайки, репосты, комментарии. */
export function yearOf(net, feed, now = Date.now()) {
  if (!feed || NETWORKS[net]?.kind !== "video") return null;
  const since = now - YEAR_MS;
  const items = itemsOf(net, feed).filter((i) => i.at && Date.parse(i.at) >= since);
  return {
    videos: items.length,
    views: sum(items, (i) => i.views),
    likes: sum(items, (i) => i.likes),
    shares: sum(items, (i) => i.shares),
    comments: sum(items, (i) => i.comments),
  };
}

/** Точка истории воркера на день: n — подписчики, v — просмотры за всё время (те же формулы, что на сайте). */
export const historyPoint = (net, feed) => ({ n: followersOf(net, feed), v: viewsAllTime(net, feed) });

/**
 * Сильные цифры, спрятанные в суммах (план «как ИИ найдёт Тёму», п. 4): просмотры на один ролик и вовлечённость за 365 дней.
 * views_per_video — просмотры роликов, вышедших за 365 дней, на число этих роликов (целое); engagement_rate — (лайки + репосты +
 * комментарии) этих же роликов к их просмотрам, в процентах с одним знаком; сеть, не отдающая метрику, даёт ноль, так что число
 * не завышено. Нет роликов или просмотров — null.
 */
export function deriveOf(views, engagement) {
  const videos = num(engagement?.videos),
    year = num(views?.year);
  const interactions =
    (num(engagement?.likes) ?? 0) + (num(engagement?.shares) ?? 0) + (num(engagement?.comments) ?? 0);
  return {
    views_per_video: videos && year != null ? Math.round(year / videos) : null,
    engagement_rate: year ? Math.round((interactions / year) * 1000) / 10 : null,
  };
}

/**
 * Сводка по всем фидам: feeds — { tiktok, youtube, instagram, pinterest, telegram } (null, если фида нет).
 * followers.by и views.by — только сети с данными; as_of — самый старый fetched_at среди учтённых фидов.
 */
export function summarize(feeds, now = Date.now()) {
  const followersBy = {},
    viewsBy = {},
    yearBy = {},
    videosBy = {},
    sources = [];
  const year = { videos: 0, views: 0, likes: 0, shares: 0, comments: 0 };
  for (const net of NETWORK_IDS) {
    const feed = feeds?.[net];
    if (!feed) continue;
    const f = followersOf(net, feed),
      v = viewsAllTime(net, feed),
      y = yearOf(net, feed, now);
    const items = itemsOf(net, feed);
    if (f == null && v == null && !items.length) continue; // пустой фид (сеть не подключена)
    sources.push({
      net,
      name: NETWORKS[net].name,
      kind: NETWORKS[net].kind,
      fetched_at: feed.fetched_at ?? null,
      items: items.length,
    });
    if (f != null) followersBy[net] = f;
    if (v != null) viewsBy[net] = v;
    if (NETWORKS[net].kind === "video") videosBy[net] = items.length;
    if (y) {
      yearBy[net] = y;
      for (const k of Object.keys(year)) year[k] += y[k];
    }
  }
  const dates = sources
    .map((s) => s.fetched_at)
    .filter(Boolean)
    .sort();
  return {
    as_of: dates[0] ?? null,
    sources,
    followers: { total: Object.values(followersBy).reduce((s, n) => s + n, 0), by: followersBy },
    views: {
      all_time: Object.values(viewsBy).reduce((s, n) => s + n, 0),
      by: viewsBy,
      year: year.views,
      year_by: Object.fromEntries(Object.entries(yearBy).map(([k, y]) => [k, y.views])),
    },
    engagement_year: { likes: year.likes, shares: year.shares, comments: year.comments, videos: year.videos },
    derived: deriveOf({ year: year.views }, year),
    videos: { total: Object.values(videosBy).reduce((s, n) => s + n, 0), by: videosBy },
    pinterest: pinterestStats(feeds?.pinterest),
  };
}

/**
 * Чего не хватает сборке против снимка прошлой истины (решение «истина либо полная, либо прошлая»): missing — сети снимка, которых
 * в фидах нет; degraded — сети есть, но без просмотров, хотя в снимке просмотры были (Instagram без insights). В обоих случаях
 * истина берётся из снимка целиком с пометкой stale, а не проседает до оставшихся сетей.
 */
export function incomplete(summary, snapshot) {
  if (!snapshot) return { missing: [], degraded: [] };
  const have = new Set((summary?.sources || []).map((s) => s.net));
  const missing = (snapshot.sources || []).map((s) => s.net).filter((net) => !have.has(net));
  const degraded = Object.keys(snapshot.views?.by || {}).filter(
    (net) => have.has(net) && summary?.views?.by?.[net] == null,
  );
  return { missing, degraded };
}

/** Словами — как считается каждая цифра (для truth.json, llms.txt и медиакита). */
export const DEFINITIONS = {
  followers:
    "сумма подписчиков по сетям из их фидов: TikTok, YouTube, Instagram, Telegram (и Pinterest, когда подключён)",
  views_all_time:
    "сумма просмотров всех роликов в фидах TikTok, YouTube и Instagram на дату фида плюс видео-просмотры пинов Pinterest за 90 дней до замера",
  pinterest:
    "показы, сохранения, клики и переходы по ссылке пинов Pinterest — за 90 дней (d90: окно from–to, to — самый свежий замер, from — 90 дней до него) и за всё время (lifetime); в просмотры не входят",
  views_year: "просмотры роликов, вышедших за последние 365 дней до сборки (не «просмотры, полученные за год»)",
  views_per_video: "просмотры роликов за 365 дней, делённые на их число (среднее на ролик, целое)",
  engagement_rate:
    "лайки, репосты и комментарии роликов за 365 дней к их просмотрам, в процентах; сеть, не отдающая метрику, даёт ноль — число не завышено",
  engagement_year: "лайки, репосты и комментарии тех же роликов за 365 дней; где сеть не отдаёт метрику — ноль",
  demographics: "ручной снимок TikTok Studio с датой: возраст, пол, страны зрителей, источники просмотров",
};

// ---------- форматирование для людей (одно на сайт, документы и проверку) ----------

const oneDecimal = (x) => {
  const s = (Math.round(x * 10) / 10).toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s.replace(".", ",");
};
/** 6 580 465 → «6,6 млн», 30 750 → «31 тыс.», 940 → «940»: честное округление (не отбрасывание дроби). */
export function fmtStat(n) {
  if (n == null || Number.isNaN(+n)) return "—";
  const x = +n;
  if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000)} млн`;
  if (x >= 1_000) return `${Math.round(x / 1000)} тыс.`;
  return String(Math.round(x));
}
/** То же для блока «In English»: 6 580 465 → «6.6M», 30 750 → «31K», 940 → «940» (точка вместо запятой, те же правила округления). */
export function fmtStatEn(n) {
  if (n == null || Number.isNaN(+n)) return "—";
  const x = +n;
  if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000).replace(",", ".")}M`;
  if (x >= 1_000) return `${Math.round(x / 1000)}K`;
  return String(Math.round(x));
}
/** Русское число с существительным: 1 ролик, 2 ролика, 5 роликов, 21 ролик, 322 ролика (forms — [один, два, пять]). */
export function pluralRu(n, forms) {
  const x = Math.abs(Math.round(+n)),
    a = x % 10,
    b = x % 100;
  return `${x} ${a === 1 && b !== 11 ? forms[0] : a >= 2 && a <= 4 && (b < 12 || b > 14) ? forms[1] : forms[2]}`;
}
/** То же для /de/: 6 580 465 → «6,6 Mio.», 30 750 → «31 Tsd.», 940 → «940» (запятая, как в русском). */
export function fmtStatDe(n) {
  if (n == null || Number.isNaN(+n)) return "—";
  const x = +n;
  if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000)} Mio.`;
  if (x >= 1_000) return `${Math.round(x / 1000)} Tsd.`;
  return String(Math.round(x));
}
/** 12,6 → «12,6%» (процент уже в процентах, одна десятая). */
export const fmtPercent = (p) =>
  p == null || Number.isNaN(+p) ? "—" : `${String(Math.round(+p * 10) / 10).replace(".", ",")}%`;
/** То же с точкой: 12.6 → «12.6%». */
export const fmtPercentEn = (p) => fmtPercent(p).replace(",", ".");
/** 537 600 → «537,6 тыс.», 66 000 → «66 тыс.», 1 200 000 → «1,2 млн» — подписи просмотров у роликов (одна десятая). */
export function fmtViews(n) {
  if (n == null || Number.isNaN(+n)) return "—";
  const x = +n;
  if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000)} млн`;
  if (x >= 1_000) return `${oneDecimal(x / 1_000)} тыс.`;
  return String(Math.round(x));
}
