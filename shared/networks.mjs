// The network directory — one list for every screen and worker. Read by: metric formulas (shared/metrics.mjs — networks with a
// feed), «Подключения» (shared/connections.mjs — all networks in order), the publishing queue (social worker and the form —
// networks with publish), the «Сегодня», «Рост», «Источники данных» pages. A new network is a line here; its state (connected
// or not, sign-in expiry) comes from the `connections` command, which lays the worker's live status over this list.
//
// Fields: id, name; feed — the social worker reads the network's feed (followers, videos, history); audience — the network
// returns its audience; publish — the network is in the publishing queue; login — sign-in through the social worker
// (/login/<id>); login_via — the network signs in with the same sign-in as the named one (Facebook — via the Meta sign-in
// through Instagram); planned — not connected yet; kind — video (videos), channel (a channel with posts), storage (file
// storage); caption_limit — the caption limit in characters for queue networks (for YouTube it is the description: the first
// 100 characters become the title); publish_daily — how many posts a day the network accepts through its API, max_seconds —
// the video length limit in seconds (social worker, publish.mjs: longer — a queue error in words).
export const NETWORKS = [
  {
    id: "tiktok",
    name: "TikTok",
    kind: "video",
    feed: true,
    audience: true,
    publish: true,
    login: true,
    caption_limit: 2200,
  },
  {
    id: "youtube",
    name: "YouTube",
    kind: "video",
    feed: true,
    audience: true,
    publish: true,
    login: true,
    caption_limit: 5000,
    publish_daily: 100,
  },
  {
    id: "instagram",
    name: "Instagram",
    kind: "video",
    feed: true,
    audience: true,
    publish: true,
    login: true,
    caption_limit: 2200,
    publish_daily: 100,
  },
  {
    id: "pinterest",
    name: "Pinterest",
    kind: "video",
    feed: true,
    audience: false,
    publish: true,
    login: true,
    caption_limit: 500,
  },
  { id: "telegram", name: "Telegram", kind: "channel", feed: true, audience: false, publish: false, login: false },
  {
    id: "facebook",
    name: "Facebook",
    kind: "video",
    feed: false,
    audience: false,
    publish: true,
    login_via: "instagram",
    caption_limit: 5000,
    publish_daily: 30,
    max_seconds: 90,
  },
  {
    id: "threads",
    name: "Threads",
    kind: "video",
    feed: false,
    audience: false,
    publish: true,
    planned: true,
    caption_limit: 500,
    publish_daily: 250,
    max_seconds: 300,
  },
  { id: "x", name: "X", kind: "video", feed: false, audience: false, publish: true, planned: true, caption_limit: 280 },
  {
    id: "snapchat",
    name: "Snapchat",
    kind: "video",
    feed: false,
    audience: false,
    publish: true,
    planned: true,
    caption_limit: 250,
  },
  { id: "bluesky", name: "Bluesky", kind: "video", feed: false, audience: false, publish: false, planned: true },
  { id: "gdrive", name: "Google Диск", kind: "storage", feed: false, audience: false, publish: false, planned: true },
];
export const NETWORK = Object.fromEntries(NETWORKS.map((n) => [n.id, n]));
/** Network name by id; an unknown id is returned as is. */
export const networkName = (id) => NETWORK[id]?.name || String(id ?? "");
/** Networks with a feed: the social worker syncs them, followers and views are counted from them. */
export const FEED_NETWORKS = NETWORKS.filter((n) => n.feed);
/** Networks of the publishing queue (autopost). */
export const PUBLISH_NETWORKS = NETWORKS.filter((n) => n.publish);
export const PUBLISH_IDS = PUBLISH_NETWORKS.map((n) => n.id);
/** What a network can do, as keys (feed · audience · publish · files); the edge names the words for «Подключения». */
export const capabilities = (n) =>
  [
    n.feed ? "feed" : "",
    n.audience ? "audience" : "",
    n.publish ? "publish" : "",
    n.kind === "storage" ? "files" : "",
  ].filter(Boolean);
/** A network's caption limit in characters (queue networks); for an unknown one — the strictest of the long ones. */
export const captionLimit = (id) => NETWORK[id]?.caption_limit || 2200;
