// Входящие с машин (просьба Тёмы 26.11.2026, №170): общий канал NAS → сайт. Раньше каждый новый вид данных с NAS (итог
// редактора канала, каталог эмодзи) требовал новых строк в minion2.conf и закрепления нового коммита nas-update руками Тёмы.
// Теперь контейнер кладёт <вид>.json в свою папку outbox, nas-update (root, ключ сайта у него) пересылает файл, когда меняется
// его смысл, на PUT /admin/versions/<project>/<вид>, а здесь сообщение ложится по виду: последнее плюс короткая история.
// Новый вид сообщения = строка в INBOX_KINDS (PR в этот репозиторий) и запись файла в контейнере (PR в minion2) — без правки
// conf и nas-update. Неизвестный вид — 422 и строка в журнал воркера: отправитель видит отказ в своём логе, мы — в Workers Logs.
import { refuse } from "../../../shared/refusal.mjs";
import { emit } from "./events.mjs";

/** Разрешённые виды: о чём сообщение и сколько последних хранить. Имя вида — ^[a-z0-9-]{1,32}$, как файл <вид>.json в outbox.
 *  sender — чьим ключом вид пишется: machine (VERSIONS_KEY, NAS и Windows) по умолчанию или ifttt (IFTTT_KEY, апплеты IFTTT, №184);
 *  ключ одного отправителя на виды другого не действует (422). limit — свой предел тела; perHour — сколько сообщений вида в час
 *  (сверх — 429); clean — что из тела вообще попадает в базу (остальное отбрасывается до записи); refresh — пересборка по событию.
 *  about is coded words (the list GET /api/inbox answers with): the edge turns it into the line, the code alongside in about_code. */
export const INBOX_KINDS = {
  "tgedit-report": {
    about: refuse("inbox.about_tgedit_report"),
    history: 50,
  },
  "mail-in": {
    about: refuse("inbox.about_mail_in"),
    history: 500,
    sender: "ifttt",
    limit: 2000,
    perHour: 30,
    clean: mailIn,
  },
  "video-new": {
    about: refuse("inbox.about_video_new"),
    history: 200,
    sender: "ifttt",
    limit: 2000,
    perHour: 30,
    clean: videoNew,
    // утёкший ключ не должен стать потоком деплоев: одна сеть — не чаще раза в 10 минут, все вместе — не больше 12 в сутки
    refresh: { everyMs: 10 * 60_000, perDay: 12 },
  },
  "tg-comments": {
    about: refuse("inbox.about_tg_comments"),
    history: 50,
    clean: tgComments,
  },
  "tg-comment-texts": {
    about: refuse("inbox.about_tg_comment_texts"),
    history: 50,
    clean: tgCommentTexts,
  },
  "tg-drafts": {
    about: refuse("inbox.about_tg_drafts"),
    history: 20,
    clean: tgDrafts,
  },
  "post-drafts": {
    about: refuse("inbox.about_post_drafts"),
    history: 50,
    clean: postDrafts,
  },
};
export const SENDERS = ["machine", "ifttt"];
export const VIDEO_NETWORKS = ["tiktok", "youtube", "instagram"];

/** Письмо: из поля from («Имя <a@b.com>» или a@b.com) остаётся только домен в нижнем регистре; адрес и всё остальное — нет. */
function mailIn(body) {
  const domain = String(body.from ?? "")
    .match(/@([^\s<>@"'(),;]+)/)?.[1]
    ?.toLowerCase()
    .replace(/\.+$/, "");
  if (!domain || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return refuse("inbox.from_invalid");
  return { body: { v: BODY_VERSION, domain } };
}

function videoNew(body) {
  const network = String(body.network ?? "")
    .trim()
    .toLowerCase();
  if (!VIDEO_NETWORKS.includes(network))
    return refuse("inbox.network_invalid", { networks: VIDEO_NETWORKS.join(", ") });
  return { body: { v: BODY_VERSION, network } };
}

/** Счёт комментариев: публичная страница t.me/s/ его не показывает, юзербот видит его у каждого поста (Telethon, replies).
 *  В базу — только discussion и posts { "<id поста>": целое ≥ 0 }; число постов — не больше TG_COMMENTS_POSTS. */
export const TG_COMMENTS_POSTS = 100;
function tgComments(body) {
  if (typeof body.discussion !== "boolean") return refuse("inbox.discussion_invalid");
  const posts = isPlainObject(body.posts) ? Object.entries(body.posts) : null;
  if (!posts || posts.length > TG_COMMENTS_POSTS) return refuse("inbox.posts_invalid", { max: TG_COMMENTS_POSTS });
  const bad = posts.find(([id, n]) => !/^[1-9]\d{0,9}$/.test(id) || !Number.isSafeInteger(n) || n < 0);
  if (bad) return refuse("inbox.post_count_invalid", { id: bad[0], value: JSON.stringify(bad[1]) });
  return {
    body: {
      v: BODY_VERSION,
      generated_at: isoOrNull(body.generated_at),
      discussion: body.discussion,
      posts: Object.fromEntries(posts),
    },
  };
}

/** Тексты комментариев: чужой текст зрителей, поэтому в базу — только post (id поста), id (комментария), at, text (до 500 знаков, длиннее —
 *  обрезка с «…») и reply_to (id комментария или null). Автор (id, логин, имя), фото и любое другое поле отбрасываются до записи. */
export const TG_COMMENT_TEXTS_POSTS = 30,
  TG_COMMENT_TEXTS_MAX = 200,
  TG_COMMENT_TEXT_LIMIT = 500;
const ID_RE = /^[1-9]\d{0,9}$/;
function tgCommentTexts(body) {
  const list = Array.isArray(body.comments) ? body.comments : null;
  if (!list || list.length > TG_COMMENT_TEXTS_MAX)
    return refuse("inbox.comments_invalid", { max: TG_COMMENT_TEXTS_MAX });
  const out = [];
  for (const [i, c] of list.entries()) {
    const at = `body.comments[${i}]`;
    if (!isPlainObject(c) || !ID_RE.test(String(c.post ?? ""))) return refuse("inbox.comment_post_invalid", { at });
    if (!ID_RE.test(String(c.id ?? ""))) return refuse("inbox.comment_id_invalid", { at });
    if (typeof c.text !== "string") return refuse("inbox.comment_text_invalid", { at });
    const text = c.text
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
      .replace(/[ \t]+/g, " ")
      .trim();
    if (!text) return refuse("inbox.comment_text_empty", { at });
    const reply = c.reply_to == null ? null : String(c.reply_to);
    if (reply !== null && !ID_RE.test(reply)) return refuse("inbox.comment_reply_invalid", { at });
    out.push({
      post: Number(c.post),
      id: Number(c.id),
      at: isoOrNull(c.at),
      text: text.length > TG_COMMENT_TEXT_LIMIT ? `${text.slice(0, TG_COMMENT_TEXT_LIMIT - 1)}…` : text,
      reply_to: reply === null ? null : Number(reply),
    });
  }
  if (new Set(out.map((c) => c.post)).size > TG_COMMENT_TEXTS_POSTS)
    return refuse("inbox.comments_too_many_posts", { max: TG_COMMENT_TEXTS_POSTS });
  return { body: { v: BODY_VERSION, generated_at: isoOrNull(body.generated_at), comments: out } };
}

/** Черновики Тёмы из @draft_tg: в базу — только msg_id, at, text (до 4096 знаков, как у сообщения Telegram), media (есть ли фото или файл) и
 *  grouped_id (общий номер альбома или null). Сами файлы не передаются: фото публикует юзербот по msg_id, Telegram хранит его сам. */
export const TG_DRAFTS_MAX = 30,
  TG_DRAFT_TEXT_LIMIT = 4096;
function tgDrafts(body) {
  const list = Array.isArray(body.messages) ? body.messages : null;
  if (!list || list.length > TG_DRAFTS_MAX) return refuse("inbox.messages_invalid", { max: TG_DRAFTS_MAX });
  const out = [];
  for (const [i, m] of list.entries()) {
    const at = `body.messages[${i}]`;
    if (!isPlainObject(m) || !ID_RE.test(String(m.msg_id ?? ""))) return refuse("inbox.message_id_invalid", { at });
    if (typeof m.text !== "string" || m.text.length > TG_DRAFT_TEXT_LIMIT)
      return refuse("inbox.message_text_invalid", { at, max: TG_DRAFT_TEXT_LIMIT });
    if (typeof m.media !== "boolean") return refuse("inbox.message_media_invalid", { at });
    const group = m.grouped_id == null ? null : String(m.grouped_id);
    if (group !== null && !/^\d{1,20}$/.test(group)) return refuse("inbox.message_group_invalid", { at });
    if (!m.text.trim() && !m.media) return refuse("inbox.message_empty", { at });
    out.push({ msg_id: Number(m.msg_id), at: isoOrNull(m.at), text: m.text, media: m.media, grouped_id: group });
  }
  if (new Set(out.map((m) => m.msg_id)).size !== out.length) return refuse("inbox.message_id_repeated");
  return { body: { v: BODY_VERSION, generated_at: isoOrNull(body.generated_at), messages: out } };
}

/** Черновики автопоста: id — «<первое сообщение ролика>-<номер черновика>» (новый черновик того же ролика — новый id, старое «да»
 *  к нему не подходит), title — название ролика, text — пост целиком, как его опубликует юзербот (без обрезки и чистки: согласуют
 *  ровно его), links — сеть → https-адрес, thumb — обложка; published — какие черновики вышли и какими постами. */
export const DRAFTS_MAX = 10,
  PUBLISHED_MAX = 20,
  DRAFT_TEXT_LIMIT = 4096,
  DRAFT_ID_RE = /^\d{1,15}-\d{1,15}$/;
function postDrafts(body) {
  const drafts = Array.isArray(body.drafts) ? body.drafts : null;
  if (!drafts || drafts.length > DRAFTS_MAX) return refuse("inbox.drafts_invalid", { max: DRAFTS_MAX });
  const out = [],
    seen = new Set();
  for (const [i, d] of drafts.entries()) {
    const at = `body.drafts[${i}]`;
    if (!isPlainObject(d) || !DRAFT_ID_RE.test(String(d.id ?? ""))) return refuse("inbox.draft_id_invalid", { at });
    if (seen.has(d.id)) return refuse("inbox.draft_id_repeated", { at, id: d.id });
    seen.add(d.id);
    if (typeof d.text !== "string" || !d.text.trim() || d.text.length > DRAFT_TEXT_LIMIT)
      return refuse("inbox.draft_text_invalid", { at, max: DRAFT_TEXT_LIMIT });
    const links = isPlainObject(d.links) ? Object.entries(d.links) : [];
    if (
      links.length > 8 ||
      links.some(([k, u]) => !/^[a-z0-9-]{1,20}$/.test(k) || typeof u !== "string" || !/^https:\/\/\S{1,500}$/.test(u))
    )
      return refuse("inbox.draft_links_invalid", { at });
    const thumb = typeof d.thumb === "string" && /^https:\/\/\S{1,500}$/.test(d.thumb) ? d.thumb : null;
    out.push({ id: d.id, title: line(d.title, 200), text: d.text, links: Object.fromEntries(links), thumb });
  }
  const published = Array.isArray(body.published) ? body.published : [];
  if (
    published.length > PUBLISHED_MAX ||
    published.some(
      (p) =>
        !isPlainObject(p) ||
        !DRAFT_ID_RE.test(String(p.id ?? "")) ||
        !Array.isArray(p.posts) ||
        p.posts.length > 10 ||
        !p.posts.every((n) => Number.isSafeInteger(n) && n > 0),
    )
  )
    return refuse("inbox.published_invalid", { max: PUBLISHED_MAX });
  return {
    body: {
      v: BODY_VERSION,
      generated_at: isoOrNull(body.generated_at),
      drafts: out,
      published: published.map((p) => ({ id: p.id, posts: p.posts, at: isoOrNull(p.at) })),
    },
  };
}

/** Новые черновики Тёмы (№645): сообщения нового файла tg-drafts, которых не было в прежнем, — по одному событию на сообщение или на альбом
 *  (grouped_id): альбом, чей любой кадр уже был в прежнем файле, не новый. Прежнего файла нет — новыми считаются все (старше суток их отсеет
 *  правило tg-draft-new). → полезные нагрузки события tg_draft_new { msg_id, at } (msg_id — первое сообщение группы; at — когда написано,
 *  а без времени в сообщении — received). */
export function newDraftEvents(prev, next, received) {
  const seen = new Set((prev?.messages || []).map((m) => m.msg_id));
  const groups = new Map();
  for (const m of next?.messages || []) {
    const key = m.grouped_id ?? `m${m.msg_id}`;
    (groups.get(key) || groups.set(key, []).get(key)).push(m);
  }
  const out = [];
  for (const g of groups.values()) {
    if (g.some((m) => seen.has(m.msg_id))) continue;
    const first = g.reduce((a, b) => (b.msg_id < a.msg_id ? b : a));
    out.push({ msg_id: String(first.msg_id), at: first.at || received });
  }
  return out.sort((a, b) => Number(a.msg_id) - Number(b.msg_id));
}

export const KIND_RE = /^[a-z0-9-]{1,32}$/;
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
/** Предел тела в знаках JSON.stringify (единицы UTF-16) — столько же проверяет nas-update до отправки (report.py, OUTBOX_LIMIT). */
export const BODY_LIMIT = 16000;
export const BODY_VERSION = 1;

export const INBOX_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, project TEXT NOT NULL, host TEXT,
    body TEXT NOT NULL, sent_at TEXT, received_at TEXT NOT NULL, client_ip TEXT)`,
  "CREATE INDEX IF NOT EXISTS inbox_kind ON inbox (kind, id)",
];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const line = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n) || null;
const isoOrNull = (v) => {
  const t = Date.parse(v ?? "");
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Разбор входящего { host, sent_at, body } от отправителя sender: { ok: true, message } или { ok: false, status, error, params } —
 *  отказ кодом (shared/refusal.mjs; 422 — вид не разрешён или пишется ключом другого отправителя). */
export function validateMessage(input, project, kind, sender = "machine") {
  const p = String(project ?? "").toLowerCase();
  if (!PROJECT_RE.test(p)) return { ok: false, status: 400, ...refuse("inbox.project_invalid") };
  if (!KIND_RE.test(String(kind ?? ""))) return { ok: false, status: 400, ...refuse("inbox.kind_invalid") };
  const allowed = Object.keys(INBOX_KINDS).filter((k) => (INBOX_KINDS[k].sender || "machine") === sender);
  if (!allowed.includes(kind))
    return {
      ok: false,
      status: 422,
      ...(allowed.length
        ? refuse("inbox.kind_not_allowed", { kind, allowed: allowed.join(", ") })
        : refuse("inbox.kind_not_allowed_none", { kind })),
    };
  const k = INBOX_KINDS[kind];
  const src = isPlainObject(input) ? input : {};
  if (!isPlainObject(src.body)) return { ok: false, status: 400, ...refuse("inbox.body_required") };
  if (src.body.v !== BODY_VERSION)
    return { ok: false, status: 400, ...refuse("inbox.version_invalid", { version: BODY_VERSION }) };
  const raw = JSON.stringify(src.body),
    limit = k.limit || BODY_LIMIT;
  if (raw.length > limit)
    return { ok: false, status: 413, ...refuse("inbox.body_too_long", { length: raw.length, max: limit }) };
  const cleaned = k.clean ? k.clean(src.body) : { body: src.body };
  if (cleaned.error) return { ok: false, status: 400, ...cleaned };
  return {
    ok: true,
    message: {
      kind,
      project: p,
      host: line(src.host, 60),
      body: JSON.stringify(cleaned.body),
      sent_at: isoOrNull(src.sent_at),
    },
  };
}

const row = (r) =>
  r && {
    id: r.id,
    kind: r.kind,
    project: r.project,
    host: r.host,
    body: JSON.parse(r.body),
    sent_at: r.sent_at,
    received_at: r.received_at,
  };

const ago = (now, ms) => new Date(now - ms).toISOString();
const HOUR = 3600_000,
  DAY = 24 * HOUR;

/** Запись сообщения и обрезка истории вида до INBOX_KINDS[kind].history (по kind — индекс inbox_kind). Одним оператором, чтобы
 *  параллельные запросы не обошли пределы: perHour (сверх — null, вызывающий отвечает 429) и решение о пересборке refresh —
 *  в тело пишется refresh: true, если по этой сети за everyMs пересборки не было и за сутки их меньше perDay. */
export async function recordMessage(env, m, clientIp = null) {
  const now = Date.now(),
    received_at = new Date(now).toISOString();
  const k = INBOX_KINDS[m.kind],
    r = k.refresh;
  const saved = await env.DB.prepare(
    `INSERT INTO inbox (kind, project, host, body, sent_at, received_at, client_ip)
     SELECT ?1, ?2, ?3, CASE WHEN ?8 IS NULL THEN ?4 ELSE json_set(?4, '$.refresh', CASE
       WHEN NOT EXISTS (SELECT 1 FROM inbox WHERE kind = ?1 AND received_at >= ?8 AND json_extract(body, '$.refresh') = 1
         AND json_extract(body, '$.network') = json_extract(?4, '$.network'))
       AND (SELECT COUNT(*) FROM inbox WHERE kind = ?1 AND received_at >= ?9 AND json_extract(body, '$.refresh') = 1) < ?10
       THEN json('true') ELSE json('false') END) END, ?5, ?6, ?7
     WHERE ?11 IS NULL OR (SELECT COUNT(*) FROM inbox WHERE kind = ?1 AND received_at >= ?12) < ?11
     RETURNING id, body`,
  )
    .bind(
      m.kind,
      m.project,
      m.host,
      m.body,
      m.sent_at,
      received_at,
      clientIp,
      r ? ago(now, r.everyMs) : null,
      ago(now, DAY),
      r?.perDay ?? 0,
      k.perHour ?? null,
      ago(now, HOUR),
    )
    .first();
  if (!saved) return null;
  await env.DB.prepare(
    `DELETE FROM inbox WHERE kind = ?1 AND id <= (SELECT id FROM inbox WHERE kind = ?1 ORDER BY id DESC LIMIT 1 OFFSET ${k.history})`,
  )
    .bind(m.kind)
    .run();
  const body = JSON.parse(saved.body);
  return {
    id: saved.id,
    kind: m.kind,
    project: m.project,
    host: m.host,
    sent_at: m.sent_at,
    received_at,
    size: saved.body.length,
    ...(r ? { network: body.network, refresh: body.refresh === true } : {}),
  };
}

export async function messageHistory(env, kind, limit) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), INBOX_KINDS[kind].history);
  return (
    await env.DB.prepare("SELECT * FROM inbox WHERE kind = ?1 ORDER BY id DESC LIMIT ?2").bind(kind, n).all()
  ).results.map(row);
}

/** Все разрешённые виды с последним сообщением каждого (виды из кода, поэтому запросов столько, сколько видов, и каждый по индексу). */
export async function latestMessages(env) {
  return Promise.all(
    Object.entries(INBOX_KINDS).map(async ([kind, k]) => ({
      kind,
      about: k.about,
      history: k.history,
      latest: (await messageHistory(env, kind, 1))[0] ?? null,
    })),
  );
}

/** Маршруты /api/inbox*: GET /api/inbox — виды и последнее; GET /api/inbox/<вид>?limit= — история; PUT|POST /api/inbox/<project>/<вид> — запись.
 *  Доступ проверил вызывающий (api() воркера). */
export async function handleInbox(request, env, url, parts) {
  if (request.method === "GET") {
    if (parts.length === 2)
      return json({ generated_at: new Date().toISOString(), body_limit: BODY_LIMIT, kinds: await latestMessages(env) });
    const kind = parts[2];
    if (parts.length !== 3 || !Object.hasOwn(INBOX_KINDS, kind))
      return json(refuse("inbox.kind_unknown", { kinds: Object.keys(INBOX_KINDS).join(", ") }), 404);
    return json({ kind, history: await messageHistory(env, kind, url.searchParams.get("limit")) });
  }
  if (request.method !== "PUT" && request.method !== "POST") return json({ error: "method" }, 405);
  if (parts.length !== 4) return json(refuse("inbox.path_invalid"), 400);
  // отправителя называет функция сайта по ключу, которым пришёл запрос (X-Inbox-Sender); сюда пускает только она (доступ api())
  const sender = SENDERS.includes(request.headers.get("x-inbox-sender"))
    ? request.headers.get("x-inbox-sender")
    : "machine";
  const v = validateMessage(await request.json().catch(() => null), parts[2], parts[3], sender);
  if (!v.ok) {
    if (v.status === 422)
      console.warn(`go: inbox: отвергнут вид ${parts[3]} от ${String(parts[2]).slice(0, 40)} (${sender})`);
    return json(refuse(v.error, v.params), v.status);
  }
  const before = v.message.kind === "tg-drafts" ? (await messageHistory(env, "tg-drafts", 1))[0]?.body : null;
  const message = await recordMessage(env, v.message, request.headers.get("cf-connecting-ip"));
  if (!message)
    return json(refuse("inbox.rate_limited", { kind: v.message.kind, max: INBOX_KINDS[v.message.kind].perHour }), 429);
  // новый черновик Тёмы будит audience-head (правило tg-draft-new); сбой события входящие не роняет — файл уже записан
  if (v.message.kind === "tg-drafts") {
    try {
      for (const payload of newDraftEvents(before, JSON.parse(v.message.body), message.received_at))
        await emit(env, "tg_draft_new", payload);
    } catch (e) {
      console.warn(`go: inbox: tg_draft_new not sent: ${e?.message || e}`);
    }
  }
  return json({ ok: true, message }, 201);
}
