// Inbox from machines: a shared NAS → site channel. Before, every new kind of data from the NAS (channel
// editor result, emoji catalog) needed new lines in minion2.conf and pinning a new nas-update commit by hand.
// Now the container puts <kind>.json into its outbox folder, nas-update (root, it holds the site key) forwards the file when its
// meaning changes to PUT /admin/versions/<project>/<kind>, and here the message is filed by kind: the latest plus a short history.
// A new message kind = a line in INBOX_KINDS (a PR to this repository) and writing the file in the container (a PR to minion2) — without editing
// conf and nas-update. An unknown kind — 422 and a line in the worker log: the sender sees the refusal in its log, we see it in Workers Logs.
import { refuse } from "../../../shared/refusal.mjs";
import { emit } from "./events.mjs";

/** How many numbered files a history export may have (one kind each, see historyKinds). */
export const TG_HISTORY_PARTS = 6;

/** Allowed kinds: what the message is about and how many latest to keep. The kind name is ^[a-z0-9-]{1,32}$, like the <kind>.json file in outbox.
 *  sender — whose key writes the kind: machine (VERSIONS_KEY, NAS and Windows) by default or ifttt (IFTTT_KEY, IFTTT applets);
 *  one sender's key does not work for another's kinds (422). limit — its own body limit; perHour — how many messages of the kind per hour
 *  (above — 429); clean — what of the body gets into the database at all (the rest is dropped before the write); refresh — a rebuild on the event.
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
    // a leaked key must not become a stream of deploys: one network — at most once in 10 minutes, all together — at most 12 a day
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
  ...historyKinds(),
  "tg-drafts": {
    about: refuse("inbox.about_tg_drafts"),
    history: 20,
    // 30 messages of 4096 characters with raw do not fit the common BODY_LIMIT; nas-update checks the same number (report.py, OUTBOX_LIMITS)
    limit: 64000,
    clean: tgDrafts,
  },
  "post-drafts": {
    about: refuse("inbox.about_post_drafts"),
    history: 50,
    clean: postDrafts,
  },
  "schedule-probe": {
    about: refuse("inbox.about_schedule_probe"),
    history: 5,
    clean: scheduleProbe,
  },
};
/** The one-off export of the channel's past posts (task 741): minion2 cuts a period into at most TG_HISTORY_PARTS files
 *  tg-history-1 … tg-history-N, each within the body limit, so each part is a kind of its own. A rerun overwrites the parts, so a short history. */
function historyKinds() {
  return Object.fromEntries(
    Array.from({ length: TG_HISTORY_PARTS }, (_, i) => [
      `tg-history-${i + 1}`,
      { about: refuse("inbox.about_tg_history"), history: 3, clean: tgHistory },
    ]),
  );
}
export const SENDERS = ["machine", "ifttt"];
export const VIDEO_NETWORKS = ["tiktok", "youtube", "instagram"];

/** A letter: of the from field ("Name <a@b.com>" or a@b.com) only the lowercase domain remains; the address and everything else do not. */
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

/** Comment counts: the public t.me/s/ page does not show them, the userbot sees them for every post (Telethon, replies).
 *  The database gets only discussion and posts { "<post id>": integer ≥ 0 }; the number of posts — at most TG_COMMENTS_POSTS. */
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

/** Comment texts: viewers' text, so the database gets only post (post id), id (comment id), at, text (up to 500 characters, longer ones —
 *  cut with "…") and reply_to (comment id or null). The author (id, login, name), photo and any other field are dropped before the write. */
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

/** A part of the channel's past posts: the database gets part, of, complete and posts [{id, at, text, media, views, forwards, comments,
 *  reactions}]; reactions — [{emoji | custom | paid, count}]. Counts are null when Telegram does not show them (comments off). Posts are
 *  the channel's own text and numbers: no author or file fields exist, anything else is dropped. */
export const TG_HISTORY_POSTS_MAX = 200,
  TG_HISTORY_REACTIONS_MAX = 100;
const COUNT_FIELDS = ["views", "forwards", "comments"];
const isCount = (n) => n === null || (Number.isSafeInteger(n) && n >= 0);
function historyReactions(list) {
  if (!Array.isArray(list) || list.length > TG_HISTORY_REACTIONS_MAX) return null;
  const out = [];
  for (const r of list) {
    if (!isPlainObject(r) || !Number.isSafeInteger(r.count) || r.count < 0) return null;
    if (r.paid === true) out.push({ paid: true, count: r.count });
    else if (typeof r.custom === "string" && /^\d{1,20}$/.test(r.custom))
      out.push({ custom: r.custom, count: r.count });
    else if (typeof r.emoji === "string" && r.emoji && r.emoji.length <= 32)
      out.push({ emoji: r.emoji, count: r.count });
    else return null;
  }
  return out;
}
function tgHistory(body) {
  const list = Array.isArray(body.posts) ? body.posts : null;
  if (!list || list.length > TG_HISTORY_POSTS_MAX)
    return refuse("inbox.history_posts_invalid", { max: TG_HISTORY_POSTS_MAX });
  const { part, of } = body;
  if (!Number.isInteger(part) || !Number.isInteger(of) || part < 1 || part > of || of > TG_HISTORY_PARTS)
    return refuse("inbox.history_part_invalid", { max: TG_HISTORY_PARTS });
  if (typeof body.complete !== "boolean") return refuse("inbox.history_complete_invalid");
  const out = [];
  for (const [i, p] of list.entries()) {
    const at = `body.posts[${i}]`;
    if (!isPlainObject(p) || !ID_RE.test(String(p.id ?? ""))) return refuse("inbox.history_post_id_invalid", { at });
    if (typeof p.text !== "string" || p.text.length > TG_DRAFT_TEXT_LIMIT)
      return refuse("inbox.history_post_text_invalid", { at, max: TG_DRAFT_TEXT_LIMIT });
    if (typeof p.media !== "boolean") return refuse("inbox.history_post_media_invalid", { at });
    if (COUNT_FIELDS.some((f) => !isCount(p[f] ?? null))) return refuse("inbox.history_post_count_invalid", { at });
    const reactions = historyReactions(p.reactions ?? []);
    if (!reactions) return refuse("inbox.history_post_reactions_invalid", { at, max: TG_HISTORY_REACTIONS_MAX });
    out.push({
      id: Number(p.id),
      at: isoOrNull(p.at),
      text: p.text,
      media: p.media,
      views: p.views ?? null,
      forwards: p.forwards ?? null,
      comments: p.comments ?? null,
      reactions,
    });
  }
  if (new Set(out.map((p) => p.id)).size !== out.length) return refuse("inbox.history_post_id_repeated");
  return {
    body: {
      v: BODY_VERSION,
      generated_at: isoOrNull(body.generated_at),
      complete: body.complete,
      part,
      of,
      posts: out,
    },
  };
}

/** Tyoma's drafts from @draft_tg: the database gets only msg_id, at, text (up to 4096 characters, as a Telegram message), media (whether there is a photo or file) and
 *  grouped_id (the shared album number or null), plus custom_emoji when the text has any: [{offset, length, id}], offsets in characters
 *  of text, id — the document id as a digit string (above 2^53, so never a number). The files themselves are not sent: the userbot publishes a photo by msg_id, Telegram keeps it itself. */
export const TG_DRAFTS_MAX = 30,
  TG_DRAFT_TEXT_LIMIT = 4096,
  TG_DRAFT_EMOJI_MAX = 100,
  TG_DRAFT_RAW_LIMIT = 1500,
  TG_DRAFT_KINDS = ["photo", "document", "video", "voice", "round", "sticker", "poll", "page", "other"];
/** What Telegram says about a message besides its text, kept as sent when it is well-formed: reply_to_msg_id (+ reply_quote), kind, duration (seconds),
 *  mime, file_name, size (bytes) and raw — the compact element of the message without files. Absent stays absent; a malformed field is null → refusal. */
function draftExtras(m) {
  const out = {};
  const int = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
  if (m.reply_to_msg_id != null) {
    if (!Number.isInteger(m.reply_to_msg_id) || m.reply_to_msg_id < 1) return null;
    out.reply_to_msg_id = m.reply_to_msg_id;
  }
  if (m.reply_quote != null) {
    if (typeof m.reply_quote !== "string" || m.reply_quote.length > TG_DRAFT_TEXT_LIMIT) return null;
    if (m.reply_quote) out.reply_quote = m.reply_quote;
  }
  if (m.kind != null) {
    if (!TG_DRAFT_KINDS.includes(m.kind)) return null;
    out.kind = m.kind;
  }
  if (m.duration != null) {
    if (!int(m.duration, 86_400)) return null;
    out.duration = m.duration;
  }
  if (m.size != null) {
    if (!int(m.size, 4 * 2 ** 30)) return null;
    out.size = m.size;
  }
  for (const [key, max] of [
    ["mime", 100],
    ["file_name", 200],
  ]) {
    if (m[key] == null) continue;
    if (typeof m[key] !== "string" || m[key].length > max) return null;
    if (m[key]) out[key] = m[key];
  }
  if (m.raw != null) {
    if (!isPlainObject(m.raw) || JSON.stringify(m.raw).length > TG_DRAFT_RAW_LIMIT) return null;
    out.raw = m.raw;
  }
  return out;
}
/** The custom_emoji of one draft message as { offset, length, id }[]; null when the field is malformed (absent counts as empty). */
function draftEmoji(list, textLength) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > TG_DRAFT_EMOJI_MAX) return null;
  const out = [];
  for (const e of list) {
    if (!isPlainObject(e) || !Number.isInteger(e.offset) || !Number.isInteger(e.length)) return null;
    if (e.offset < 0 || e.length < 1 || e.offset + e.length > textLength) return null;
    if (!/^\d{1,20}$/.test(String(e.id ?? ""))) return null;
    out.push({ offset: e.offset, length: e.length, id: String(e.id) });
  }
  return out;
}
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
    const emoji = draftEmoji(m.custom_emoji, m.text.length);
    if (!emoji) return refuse("inbox.message_emoji_invalid", { at, max: TG_DRAFT_EMOJI_MAX });
    const extras = draftExtras(m);
    if (!extras) return refuse("inbox.message_extras_invalid", { at, raw: TG_DRAFT_RAW_LIMIT });
    out.push({
      msg_id: Number(m.msg_id),
      at: isoOrNull(m.at),
      text: m.text,
      media: m.media,
      grouped_id: group,
      ...(emoji.length ? { custom_emoji: emoji } : {}),
      ...extras,
    });
  }
  if (new Set(out.map((m) => m.msg_id)).size !== out.length) return refuse("inbox.message_id_repeated");
  return { body: { v: BODY_VERSION, generated_at: isoOrNull(body.generated_at), messages: out } };
}

/** Telegram's scheduled-message limits, measured by the userbot (task 738). The database gets only the whitelisted numbers: horizon_days
 *  (farthest day known to work, null — not measured), queue_len and queue_after (queued messages before and after the probe, null —
 *  unreadable), removed (probes the run scheduled and deleted), queue_limit (queue length when the fill stopped, others' messages included, null — not measured; runs of older userbots omit it) with queue_limit_exact (true — Telegram refused there, false — "at least"), limit_config (the "schedul*" entries of Telegram's client configuration
 *  with number, boolean or short string values, null — unreadable). Anything else in the body is dropped before the write. */
export const SCHEDULE_PROBE_CONFIG_MAX = 20;
function scheduleProbe(body) {
  const count = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100_000;
  const countOrNull = (v) => v === null || count(v);
  if (body.horizon_days !== null && !(count(body.horizon_days) && body.horizon_days <= 36_500))
    return refuse("inbox.probe_field_invalid", { field: "horizon_days" });
  if (!count(body.queue_len)) return refuse("inbox.probe_field_invalid", { field: "queue_len" });
  if (!countOrNull(body.queue_after)) return refuse("inbox.probe_field_invalid", { field: "queue_after" });
  if (!count(body.removed)) return refuse("inbox.probe_field_invalid", { field: "removed" });
  const limit = body.queue_limit ?? null;
  const exact = body.queue_limit_exact ?? null;
  if (!countOrNull(limit)) return refuse("inbox.probe_field_invalid", { field: "queue_limit" });
  if (exact !== null && typeof exact !== "boolean")
    return refuse("inbox.probe_field_invalid", { field: "queue_limit_exact" });
  const config = scheduleConfig(body.limit_config);
  if (config === undefined) return refuse("inbox.probe_field_invalid", { field: "limit_config" });
  return {
    body: {
      v: BODY_VERSION,
      horizon_days: body.horizon_days,
      queue_len: body.queue_len,
      limit_config: config,
      removed: body.removed,
      queue_after: body.queue_after,
      queue_limit: limit,
      queue_limit_exact: exact,
      at: isoOrNull(body.at),
    },
  };
}

/** The scheduling entries of the client configuration: a plain object, or null; undefined — malformed (the caller refuses). */
function scheduleConfig(value) {
  if (value === null) return null;
  if (!isPlainObject(value)) return undefined;
  const entries = Object.entries(value);
  const simple = ([k, v]) =>
    /^[A-Za-z0-9_.-]{1,64}$/.test(k) &&
    (typeof v === "boolean" || Number.isFinite(v) || (typeof v === "string" && v.length <= 80));
  if (entries.length > SCHEDULE_PROBE_CONFIG_MAX || !entries.every(simple)) return undefined;
  return Object.fromEntries(entries);
}

/** Autopost drafts: id — "<first message of the video>-<draft number>" (a new draft of the same video is a new id, an old "yes"
 *  does not fit it), title — the video title, text — the whole post as the userbot will publish it (no cutting or cleaning: exactly this is
 *  approved), links — network → https address, thumb — cover; published — which drafts went out and as which posts. */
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

/** Tyoma's new drafts: messages of the new tg-drafts file that were not in the previous one — one event per message or per album
 *  (grouped_id): an album any frame of which was already in the previous file is not new. No previous file — all count as new (the tg-draft-new
 *  rule filters out those older than a day). → payloads of the tg_draft_new event { msg_id, at } (msg_id — the first message of the group; at — when written,
 *  or received when the message has no time). */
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
/** Body limit in JSON.stringify characters (UTF-16 units) — nas-update checks the same before sending (report.py, OUTBOX_LIMIT). */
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

/** Parse an incoming { host, sent_at, body } from the sender: { ok: true, message } or { ok: false, status, error, params } —
 *  a refusal as a code (shared/refusal.mjs; 422 — the kind is not allowed or is written with another sender's key). */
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

/** Write a message and trim the kind's history to INBOX_KINDS[kind].history (by kind — the inbox_kind index). One statement, so
 *  parallel requests cannot get around the limits: perHour (above — null, the caller answers 429) and the refresh rebuild decision —
 *  refresh: true is written into the body if there was no rebuild for this network within everyMs and fewer than perDay in a day. */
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

/** All allowed kinds with the latest message of each (kinds come from the code, so there are as many queries as kinds, each by index). */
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

/** Routes /api/inbox*: GET /api/inbox — kinds and the latest; GET /api/inbox/<kind>?limit= — history; PUT|POST /api/inbox/<project>/<kind> — write.
 *  Access was checked by the caller (the worker's api()). */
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
  // the sender is named by the site function from the key the request came with (X-Inbox-Sender); only it is let in here (access api())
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
  // a new Tyoma draft wakes audience-head (the tg-draft-new rule); an event failure does not break the inbox — the file is already written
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
