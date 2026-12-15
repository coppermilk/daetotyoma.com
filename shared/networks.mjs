// Справочник сетей — один список на все экраны и воркеры (план рефакторинга админки, этап 3; раньше списков было три: 8 сетей
// в автопостинге, 9 в «Подключениях», 5 в «Обзоре» и «Фидах»). Отсюда берут: формулы метрик (shared/metrics.mjs — сети с лентой),
// «Подключения» (shared/connections.mjs — все сети по порядку), очередь публикаций (воркер social и форма — сети с publish),
// страницы «Сегодня», «Рост», «Источники данных». Новая сеть — строка здесь; состояние (подключена ли, срок входа) — команда
// connections, которая накладывает на этот список живой статус воркера.
//
// Поля: id, name; feed — воркер social читает ленту сети (подписчики, ролики, история); audience — сеть отдаёт аудиторию;
// publish — сеть есть в очереди публикаций; login — вход через воркер social (/login/<id>); login_via — сеть входит тем же входом, что указанная (Facebook — входом Meta через Instagram); planned — ещё не подключали;
// kind — video (ролики), channel (канал с постами), storage (хранилище файлов); caption_limit — предел подписи в знаках у сетей
// очереди (у YouTube это описание: заголовком станут первые 100 знаков); publish_daily — сколько постов в сутки сеть принимает
// через API, max_seconds — предел длины ролика в секундах (воркер social, publish.mjs: длиннее — ошибка в очереди словами).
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
/** Название сети по id; незнакомый id возвращается как есть. */
export const networkName = (id) => NETWORK[id]?.name || String(id ?? "");
/** Сети с лентой: их синхронизирует воркер social, по ним считаются подписчики и просмотры. */
export const FEED_NETWORKS = NETWORKS.filter((n) => n.feed);
/** Сети очереди публикаций (автопостинг). */
export const PUBLISH_NETWORKS = NETWORKS.filter((n) => n.publish);
export const PUBLISH_IDS = PUBLISH_NETWORKS.map((n) => n.id);
/** Что сеть умеет — ключами (feed · audience · publish · files); слова для справочника на «Подключениях» называет край. */
export const capabilities = (n) =>
  [
    n.feed ? "feed" : "",
    n.audience ? "audience" : "",
    n.publish ? "publish" : "",
    n.kind === "storage" ? "files" : "",
  ].filter(Boolean);
/** Предел подписи сети в знаках (сети очереди); у незнакомой — самый строгий из длинных. */
export const captionLimit = (id) => NETWORK[id]?.caption_limit || 2200;
