// Channel autopost without ping-pong: the site builds the ready post about a new video, audience-head or Tyoma says "yes",
// the minion2 userbot publishes the text it receives as is. Every 15 minutes (the go worker's wake cron)
// the worker reads the site's feed of ready posts /posts.json (docs/ANNOUNCE.md). A new id → the post is built (shared/tgpost.mjs) and waits
// for a decision, the approver gets a note on the board. The public feed /post-approvals.json gives only approved posts.
// The very first pass builds nothing: all feed ids are written as baseline — no backfill goes to the channel; a single video from the archive
// is built on request by the post_archive command (archivePost): baseline → pending, then the usual path.
// Whether a post went out the worker finds out itself — from the channel (the social worker feed): the userbot sends the site nothing.
import { mayAct } from "./grants.mjs";
import { DEFAULT_HOLDERS } from "../../../shared/grants.mjs";
// Poll: the same table and the same "yes"/rev, a row with kind = 'poll' and id poll-<8 chars>; created by the poll command
// (createPoll), not by the video feed; in the public feed it is {id, kind: "poll", question, options, approved_at}; whether it went out — by the
// question text in the channel snapshot (a poll has no links). The site writes nothing to the channel: the minion2 userbot publishes the poll (a separate PR in its repository).
import { SITE_URL, SOCIAL_URL } from "../../../shared/site.mjs";
import { STYLE, composePost, drawPicks, plainOf, revOf } from "../../../shared/tgpost.mjs";
import {
  AUTHOR_LINES_MAX,
  AUTHOR_TEXT_LIMIT,
  POST_PLAIN_LIMIT,
  checkAuthorLine,
  checkBasis,
  checkDuration,
  checkLinks,
  expandTokens,
  visibleAuthorText,
  normalizeAuthorText,
  renderAuthorLine,
  splitAuthorText,
} from "../../../shared/tgtext.mjs";
import {
  DUPLICATE_DAYS,
  POLLS_PER_DAY,
  POLLS_PER_WEEK,
  canonicalPoll,
  checkPoll,
  foldPoll,
  parsePoll,
  plainPoll,
  pollId,
} from "../../../shared/tgpoll.mjs";
import { EDIT_WINDOW_MS, OWN_LEAD_MS, isVideoSlotDay, parsePublishAt, weekdayName } from "../../../shared/schedule.mjs";
import { viennaDay } from "../../../shared/days.mjs";
import { TG_DRAFT_FILES_BATCH, draftFiles, messageHistory } from "./inbox.mjs";
import { dispatch } from "./wake.mjs";
import { PARSE_MODE, visibleTagsInHtml, visibleTagsInPlain } from "../../../shared/tgmarkup.mjs";
import { insertSystemNote } from "./board.mjs";
import { refuse, Refused } from "../../../shared/refusal.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

/** Who decides: staff role ids (admin — Tyoma). Only audience-head and Tyoma; the role ids — DEFAULT_HOLDERS in shared/grants.mjs. */
export const POST_APPROVERS = ["admin", ...DEFAULT_HOLDERS.post_approve];
/** Who creates a poll without a grant; any other role needs the `poll` action granted (shared/grants.mjs, scope all). */
export const POLL_CREATORS = ["admin", ...DEFAULT_HOLDERS.poll];
/** Who adds a text post without a video and how many such posts can be created per day (rejected ones do not count). */
export const TEXT_CREATORS = ["admin", ...DEFAULT_HOLDERS.post_own];
export const TEXT_POSTS_PER_DAY = 1;
/** Who may: a role from POST_APPROVERS or one Tyoma granted this action (grants.mjs, scope all; pause and ban are there too). */
const maySign = async (env, by, action) =>
  POST_APPROVERS.includes(by) || (await mayAct(env, by, action, { scope: "all" })).ok;
export const VERDICTS = ["yes", "no"];
export const REASON_LIMIT = 300;
/** How many drafts from the archive (baseline → pending, the post_archive command) can be built per day; rejected ones do not count. */
export const ARCHIVE_PER_DAY = 1;
/** Length of one line: a piece of the first line in an edit of a published post (tgedit_edit). The whole post text (post_text) — AUTHOR_TEXT_LIMIT. */
export const TEXT_LIMIT = 300;
/** How many latest decisions a read returns. */
export const DECIDED_LIMIT = 100;
/** How many approved and not yet published posts the public feed gives at once, oldest approved first: headroom for userbot downtime. */
export const FEED_LIMIT = 20;
/** A Tyoma draft in @draft_tg older than this many days does not hold back a personal post: otherwise a forgotten note would block posts forever. */
export const DRAFT_WATCH_DAYS = 7;
/** How many scheduled posts (publish_at ahead) a read adds to the latest decisions: room for a year of posts ahead. */
export const PLAN_LIMIT = 200;
/** Approved, but missing from a channel snapshot taken later than this after "yes" — "not published": stuck_at and a note to the approver. */
export const STUCK_MS = 6 * 3_600_000;
const NETS = STYLE.networks;
const SYSTEM = { addressee: "audience-head", voter: "system:board", author: say("board.author") };

export const TG_POSTS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS tg_posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL, links TEXT NOT NULL, cover TEXT,
    picks TEXT, status TEXT NOT NULL, reason TEXT, by TEXT, created_at TEXT NOT NULL, decided_at TEXT, published_at TEXT, channel_posts TEXT, stuck_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS tg_posts_status ON tg_posts (status, created_at)",
  // A @draft_tg message Tyoma's drafts skip without a post (tg_draft_skip): it counts as processed and does not block personal posts.
  `CREATE TABLE IF NOT EXISTS tg_draft_skips (msg_id INTEGER PRIMARY KEY, reason TEXT NOT NULL, by TEXT NOT NULL, created_at TEXT NOT NULL)`,
];
/** Late column (schema.mjs, LATE_COLUMNS): the row kind — 'post' (a post about a video), 'poll' or 'text' (a text post without a video). Old rows have 'post'. */
export const TG_POSTS_EXTRA = ["kind TEXT NOT NULL DEFAULT 'post'", "publish_at TEXT"];
/** publish_at — "not before": when an approved post may be given to the userbot, UTC ISO; empty — right after "yes". The index is for the daily limit and the feed. */
export const TG_POSTS_LATE_INDEXES = ["CREATE INDEX IF NOT EXISTS tg_posts_publish ON tg_posts (publish_at)"];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const oneLine = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
const parse = (s, fallback) => {
  try {
    return JSON.parse(s) ?? fallback;
  } catch {
    return fallback;
  }
};
/** A refusal that lists several problems, each a refusal of its own (the rules of shared/tgtext.mjs and shared/tgpoll.mjs): the
 *  wrapping code takes them as the parameter `problems` — here their codes — and the answer carries the refusals themselves
 *  under `problems`; the edge reads their phrases in the sentence (spoken, at the edge). */
export const listed = (code, problems) => ({
  ...refuse(code, { problems: problems.map((p) => p.error).join("; ") }),
  problems,
});
/** The body of a refusal out of a result { status, error, params, problems? }: the code, its parameters, the listed problems. */
const refused = (r) => ({ ...refuse(r.error, r.params), ...(r.problems ? { problems: r.problems } : {}) });

/** A site feed post as the build needs it: id, title, https links of known networks, cover. Not a post — null. */
export function feedPost(p) {
  if (typeof p?.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(p.id) || typeof p.title !== "string") return null;
  const https = (u) => typeof u === "string" && /^https:\/\/[^\s"<>]{1,300}$/.test(u);
  const links = Object.fromEntries(NETS.filter((net) => https(p.links?.[net])).map((net) => [net, p.links[net]]));
  if (!Object.keys(links).length) return null;
  return { id: p.id, title: oneLine(p.title, 300), links, cover: https(p.cover) ? p.cover : null };
}

/** Draft photo: a post from @draft_tg carries the message id, the userbot sends the same media and takes the text from the feed. No id — an empty object.
 *  single: true — the post takes this message alone even when it is a frame of an album (picks.draft_single); without it an album goes out whole.
 *  more: [ids] — further messages of @draft_tg the post takes with it (picks.draft_more): the userbot sends the named frames as one album,
 *  this message first. Only together with single: a whole album already brings its frames. */
export const DRAFT_CHAT = "draft_tg";
/** Further frames of one post besides draft_msg_id: an album holds ten frames at most. */
export const DRAFT_MORE_MAX = 9;
const moreOf = (picks) =>
  mediaDraftOf(picks) && picks.draft_single === true && Array.isArray(picks.draft_more)
    ? picks.draft_more.filter((n) => Number.isSafeInteger(n) && n > 0)
    : [];
/** draft_more of a call: no field — { given: false }; a list of up to DRAFT_MORE_MAX distinct message ids, none of them the main one — { given, value }. */
function readMore(input, main) {
  if (input?.draft_more == null) return { given: false, value: [] };
  const list = Array.isArray(input.draft_more) ? input.draft_more.map(Number) : null;
  const ok =
    list &&
    list.length <= DRAFT_MORE_MAX &&
    list.every((n) => Number.isSafeInteger(n) && n > 0 && n !== main) &&
    new Set(list).size === list.length;
  return ok
    ? { given: true, value: list }
    : { error: { status: 400, ...refuse("tgposts.draft_more_invalid", { max: DRAFT_MORE_MAX }) } };
}
const mediaDraftOf = (picks) =>
  Number.isSafeInteger(picks.draft_msg_id) && picks.draft_msg_id > 0 && picks.draft_media !== false
    ? picks.draft_msg_id
    : 0;
const draftOf = (r) => {
  const picks = parse(r.picks, {});
  // draft_media === false: the draft is text only (post_own took a message without a photo or file), the userbot has nothing to attach
  const msgId = mediaDraftOf(picks);
  return msgId
    ? {
        draft: {
          chat: DRAFT_CHAT,
          msg_id: msgId,
          ...(picks.draft_single === true ? { single: true } : {}),
          ...(moreOf(picks).length ? { more: moreOf(picks) } : {}),
        },
      }
    : {};
};

/**
 * One frame in one post. Telegram glues photos dropped together into an album, and a post may take one frame of it (draft_single), so frames
 * of one album can go to different posts — but never the same frame twice. Checked only where a single frame is involved: two posts that
 * both take a draft whole are judged as before the flag (not here). A post holds its draft while it waits or is approved (published
 * too); a declined post goes nowhere and frees it. Which messages share an album is read from the latest @draft_tg file; a message that
 * is not there any more is compared by its id alone. A post that names several frames (draft_more) holds each of them the same way.
 * → null when the draft is free, or a coded refusal.
 */
async function draftClash(env, { msgId, single, more = [], except = null }) {
  const rows = (
    await env.DB.prepare(
      // a post about a video may carry a draft photo too (post_text), so every kind is read, not only the personal posts
      "SELECT id, picks FROM tg_posts /* scan: a row per video and per personal post; reads the last 500 live ones at most */ WHERE status IN ('pending', 'yes') ORDER BY created_at DESC LIMIT 500",
    ).all()
  ).results;
  const holders = rows
    .filter((r) => r.id !== except)
    .map((r) => ({ id: r.id, picks: parse(r.picks, {}) }))
    .map((h) => ({
      id: h.id,
      msg: mediaDraftOf(h.picks),
      single: h.picks.draft_single === true,
      more: moreOf(h.picks),
    }))
    .filter((h) => h.msg);
  if (!single && !holders.some((h) => h.single)) return null; // no single frame on either side: the rule of before
  const last = (await messageHistory(env, "tg-drafts", 1))[0];
  const album = new Map((last?.body?.messages || []).map((m) => [m.msg_id, m.grouped_id ?? null]));
  const together = (a, b) => a === b || (album.get(a) != null && album.get(a) === album.get(b));
  const mine = single ? [msgId, ...more] : [];
  for (const h of holders) {
    const theirs = h.single ? [h.msg, ...h.more] : [];
    const same = mine.find((f) => theirs.includes(f));
    if (same) return { status: 409, ...refuse("tgposts.draft_frame_taken", { id: same, post: h.id }) };
    // the other post takes the whole album one of these frames sits in
    const inAlbum = h.single ? undefined : mine.find((f) => together(h.msg, f));
    if (inAlbum) return { status: 409, ...refuse("tgposts.draft_album_taken", { id: inAlbum, post: h.id }) };
    // this post would take the whole album, and one of its frames already goes with the other post
    const taken = single ? undefined : theirs.find((f) => together(f, msgId));
    if (taken)
      return { status: 409, ...refuse("tgposts.draft_frame_of_album_taken", { id: msgId, frame: taken, post: h.id }) };
  }
  return null;
}

/** A post that went out with a tag showing as letters (the publication check, task 693): { markup_error: { posts, tag, at } } in the model, nothing otherwise. */
const markupErrorOf = (r) => {
  const e = parse(r.picks, {}).markup_error;
  return e ? { markup_error: e } : {};
};
/** The publication check (task 693): the channel posts that carry the post hold a tag-like piece in their visible text (the snapshot text has no markup, so a tag
 *  there was shown to readers as letters). The first time it is seen the post gets picks.markup_error and the approver a note (ref tg-post-markup:<id>);
 *  → the note to send or null. Runs only on the pass that marks the publication, so a post is flagged once. */
async function markupAlert(env, r, hits, now) {
  const found = hits.flatMap((p) => visibleTagsInPlain(p.text).map((tag) => ({ post: p.id, tag })));
  if (!found.length) return null;
  const picks = parse(r.picks, {});
  if (picks.markup_error) return null;
  const error = { posts: [...new Set(found.map((f) => f.post))], tag: found[0].tag, at: new Date(now).toISOString() };
  await env.DB.prepare("UPDATE tg_posts SET picks = ?2 WHERE id = ?1")
    .bind(r.id, JSON.stringify({ ...picks, markup_error: error }))
    .run();
  return {
    ref: `tg-post-markup:${r.id}`,
    text: say("tgposts.note_markup", { title: r.title, id: r.id, post: found[0].post, tag: found[0].tag }),
  };
}

/** Every @draft_tg message a post took: its draft (with media or text only) and the further frames of its album. */
const framesOf = (picks) => [picks.draft_msg_id, ...moreOf(picks)].filter(Boolean);

/** A post taken from a text-only draft: the message id for the model (tg_drafts marks it used), not for the userbot feed — nothing to attach. */
const textDraftOf = (r) => {
  const picks = parse(r.picks, {});
  return picks.draft_media === false && Number.isSafeInteger(picks.draft_msg_id)
    ? { draft_msg_id: picks.draft_msg_id }
    : {};
};

/** First comment under the post ("clean sheet", task 711): plain text set by the author role, stored in picks.comment; the userbot sends it
 *  as the first comment right after the post goes out. No comment — an empty object (the feed stays as before). */
const commentOf = (r) => {
  const picks = parse(r.picks, {});
  return {
    ...(typeof picks.comment === "string" && picks.comment ? { comment: picks.comment } : {}),
    ...(Number.isSafeInteger(picks.comment_draft_msg_id) && picks.comment_draft_msg_id > 0
      ? { comment_draft_msg_id: picks.comment_draft_msg_id }
      : {}),
  };
};
/** The picture of the first comment (task 732): a message id of the latest @draft_tg file; the userbot sends that media into the discussion thread
 *  after the post goes out (the text comment, if any, is its caption). The file check is the edge's (findDraftMessage); here only the number.
 *  undefined field — leave as is; 0 (edits only) — remove. */
function readCommentDraft(input, { zeroOk = false } = {}) {
  if (input?.comment_draft_msg_id == null) return { given: false, value: null };
  const n = Number(input.comment_draft_msg_id);
  if (!(Number.isSafeInteger(n) && n >= (zeroOk ? 0 : 1)))
    return { error: { status: 400, ...refuse("tgposts.comment_draft_invalid") } };
  return { given: true, value: n || null };
}
/** The comment from a request body: undefined — the field is absent (leave as is), "" — remove, a string — set. Not a string — { error }.
 *  Plain text: line breaks kept, control characters dropped, at most POST_PLAIN_LIMIT characters like the post itself. */
function readComment(input) {
  if (input?.comment == null) return { given: false, value: null };
  if (typeof input.comment !== "string") return { error: { status: 400, ...refuse("tgposts.comment_invalid") } };
  const value = input.comment
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if ([...value].length > POST_PLAIN_LIMIT)
    return {
      error: { status: 400, ...refuse("tgposts.comment_too_long", { max: POST_PLAIN_LIMIT, now: [...value].length }) },
    };
  return { given: true, value: value || null };
}

// "Not published" is only a fact of the check against the channel (checkPublished writes stuck_at), not the clock: the channel snapshot is nightly, and a post
// that went out right after "yes" would count as an error by the clock until the next snapshot.
// scheduled — there is a "yes", but the publish time (publish_at) has not come yet: the post is not given to the userbot feed.
/** The moment Tyoma's hand edit in Telegram was noticed (task 844), or null: such a post is Telegram's, the site no longer writes to it. */
const editedAt = (r) => parse(r.picks, {}).tg_edited ?? null;
/** What that hand edit was, by the userbot's latest report (task 841): missing — the message is no longer in Telegram's queue (the owner deleted
 *  it or sent it himself), time — moved (at — where it stands now), text | caption | media | album — its content. */
const telegramChange = (r) => {
  const { tg_change: change = null, tg_at: at = null } = parse(r.picks, {});
  return { change, at };
};
const editedOut = (r) => {
  if (!editedAt(r)) return {};
  const { change, at } = telegramChange(r);
  return {
    edited_in_telegram: editedAt(r),
    ...(change ? { telegram_change: change } : {}),
    ...(at ? { telegram_at: at } : {}),
  };
};
/** A post the site withdrew whose message still waits in Telegram's "Scheduled" (picks.tg_left — when we learned it: at the withdrawal of a
 *  post the owner edited there, or from the userbot's report, inbox.mjs markLeftInTelegram): the bot does not delete the owner's message
 *  (task 844), so a double goes out unless he removes it. Shown only while its hour is ahead. */
const leftOut = (r, now) => {
  const { tg_left: since = null, tg_left_msg: msg = null, tg_at: moved = null } = parse(r.picks, {});
  if (!since || r.status === "yes" || r.published_at) return {};
  const hour = Date.parse(moved ?? r.publish_at ?? "");
  if (Number.isFinite(hour) && hour <= now) return {};
  return { left_in_telegram: since, ...(Number.isSafeInteger(msg) ? { telegram_msg: msg } : {}) };
};
const rowOut = (r, now = Date.now()) => {
  const stuck = r.status === "yes" && !r.published_at && Boolean(r.stuck_at);
  const scheduled = r.status === "yes" && !r.published_at && Boolean(r.publish_at) && Date.parse(r.publish_at) > now;
  const poll = r.kind === "poll" ? parsePoll(r.text) : null; // for a poll text is the canonical JSON of question and options, title is the question
  return {
    id: r.id,
    kind: poll ? "poll" : r.kind === "text" ? "text" : "post",
    title: r.title,
    text: r.text,
    plain: poll ? plainPoll(poll) : plainOf(r.text),
    rev: revOf(r.text),
    basis: parse(r.picks, {}).basis ?? null,
    ...draftOf(r),
    ...textDraftOf(r),
    ...markupErrorOf(r),
    ...commentOf(r),
    ...editedOut(r),
    ...leftOut(r, now),
    links: parse(r.links, {}),
    cover: r.cover,
    ...(poll ? { question: poll.question, options: poll.options } : {}),
    status: r.published_at ? "published" : stuck ? "stuck" : scheduled ? "scheduled" : r.status,
    ...(r.publish_at ? { publish_at: r.publish_at } : {}),
    ...(r.status === "pending" ? { at: r.created_at } : { reason: r.reason, by: r.by, at: r.decided_at }),
    ...(r.published_at ? { published_at: r.published_at, posts: parse(r.channel_posts, []) } : {}),
  };
};

/** Posts with status: pending — waits for a decision; yes — approved, the userbot will publish; stuck — approved, but missing from a channel
 *  snapshot taken later than STUCK_MS after "yes"; published — went out (posts — channel post ids); no — rejected. drafts — what waits for a decision,
 *  decided — the latest decisions. */
export async function postsModel(env, now = Date.now()) {
  const pending = (await env.DB.prepare("SELECT * FROM tg_posts WHERE status = 'pending' ORDER BY created_at").all())
    .results;
  const decided = (
    await env.DB.prepare("SELECT * FROM tg_posts WHERE status IN ('yes', 'no') ORDER BY created_at DESC LIMIT ?1")
      .bind(DECIDED_LIMIT)
      .all()
  ).results;
  // scheduled ones — all of them, not only among the latest DECIDED_LIMIT: a half-year plan does not push out fresh decisions
  const planned = (
    await env.DB.prepare(
      "SELECT * FROM tg_posts WHERE status = 'yes' AND published_at IS NULL AND publish_at > ?1 ORDER BY publish_at LIMIT ?2",
    )
      .bind(new Date(now).toISOString(), PLAN_LIMIT)
      .all()
  ).results;
  const seen = new Set(decided.map((r) => r.id));
  const out = [...decided, ...planned.filter((r) => !seen.has(r.id))].map((r) => rowOut(r, now));
  const scheduled = out.filter((d) => d.status === "scheduled").length;
  return {
    drafts: pending.map((r) => rowOut(r, now)),
    decided: out,
    skipped_drafts: await skippedDrafts(env),
    counts: {
      pending: pending.length,
      waiting: out.filter((d) => d.status === "yes" || d.status === "scheduled").length,

      stuck: out.filter((d) => d.status === "stuck").length,
      // waiting for a date: no row while nothing is scheduled — the answer without publish_at stays as before
      ...(scheduled ? { scheduled } : {}),
    },
  };
}

/** A decision on a post: checks in order — who, what, the same text; a refusal — { status, error, params } as a code (shared/refusal.mjs). "No" is final, "yes" is
 *  withdrawn by revoke before the post goes out (post_revoke); "yes" only for the text the approver read (rev from post_drafts): a post extended by a late network
 *  must be reread. */
export async function decide(env, input, now = Date.now()) {
  const by = String(input?.actor_id ?? "");
  if (!(await maySign(env, by, "post_approve")))
    return {
      status: 403,
      ...refuse("tgposts.approve_denied", { first: POST_APPROVERS[0], second: POST_APPROVERS[1] }),
    };
  const id = String(input?.id ?? ""),
    verdict = String(input?.verdict ?? ""),
    rev = String(input?.rev ?? "");
  if (!VERDICTS.includes(verdict)) return { status: 400, ...refuse("tgposts.verdict_invalid") };
  const reason = oneLine(input?.reason, REASON_LIMIT);
  if (verdict === "no" && !reason) return { status: 400, ...refuse("tgposts.reason_required") };
  // publish_at: "not before" — publishing by Vienna time; only with "yes"; without it the post goes out at once, as before
  const when = parsePublishAt(input?.publish_at, now);
  if (when.error) return { status: 400, ...when };
  if (when.at && verdict !== "yes") return { status: 400, ...refuse("posts.publish_at_needs_yes") };
  const row = await env.DB.prepare(
    "SELECT status, text, by, decided_at, picks, kind, publish_at FROM tg_posts WHERE id = ?1",
  )
    .bind(id)
    .first();
  if (!row || row.status === "baseline") return { status: 404, ...refuse("tgposts.not_pending", { id }) };
  // An author does not approve its own post: a role granted post_own that was also granted post_approve cannot give its own "yes"; admin and audience-head — as before.
  if (!POST_APPROVERS.includes(by) && parse(row.picks, {}).by === by)
    return {
      status: 403,
      ...refuse("tgposts.approve_own", { id, first: POST_APPROVERS[0], second: POST_APPROVERS[1] }),
    };
  if (row.status !== "pending")
    return {
      status: 409,
      ...refuse(row.status === "yes" ? "tgposts.already_decided_yes" : "tgposts.already_decided", {
        id,
        status: row.status,
        by: row.by,
        at: row.decided_at,
      }),
    };
  if (verdict === "yes" && rev !== revOf(row.text)) return { status: 409, ...refuse("tgposts.rev_mismatch", { id }) };
  // Last gate before the feed (defect 687): a post whose HTML holds an escaped tag (&lt;a href …) would show it to readers as letters
  if (verdict === "yes" && row.kind !== "poll") {
    const seen = visibleTagsInHtml(row.text);
    if (seen.length) return { status: 409, ...refuse("tgposts.markup_visible", { id, tag: seen[0] }) };
  }
  // A personal text post never goes out at once: "yes" needs a publish time (given now or already set by post_own) at least OWN_LEAD_MS
  // away, so the text can still be edited in that window (setText). Posts about videos and polls are not affected.
  if (verdict === "yes" && row.kind === "text") {
    const at = when.at ?? row.publish_at;
    if (!at || Date.parse(at) - now < OWN_LEAD_MS)
      return { status: 409, ...refuse("posts.window_required", { hours: OWN_LEAD_MS / 3_600_000 }) };
  }
  // WHERE status and text: a parallel second decision or a text edit between read and write overwrite nothing
  const saved = await env.DB.prepare(
    "UPDATE tg_posts SET status = ?2, reason = ?3, by = ?4, decided_at = ?5, publish_at = COALESCE(?7, publish_at) WHERE id = ?1 AND status = 'pending' AND text = ?6 RETURNING *",
  )
    .bind(id, verdict, reason || null, by, new Date(now).toISOString(), row.text, when.at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_deciding", { id }) };
  return { status: 201, review: { ...rowOut(saved, now), verdict } };
}

/** The approver's own text (rules as code): the author's text in blocks (the first line is the title, the rest is the body under
 *  the links), without ordinary emoji and ⬇️, emoji only
 *  as a <tg-emoji> tag with an id from Tyoma's set (shared/tgtext.mjs); a required "basis" is stored in the draft and visible in
 *  post_drafts. The video transcript is checked by the post_text command on the site side. The first line of its text is the post title, the rest is the body;
 *  the site sets the cover, the role writes the link line itself in the text ("[caption](address)", only addresses of this video, checkLinks). The text is
 *  stored in picks.announce, so a rebuild of the post by a late network does not wipe it — only
 *  rev changes, and "yes" has to be given to the new rev. An edit must be on the text that was read: rev is required.
 *  A personal text post (kind = text) is edited by the same rules as post_own (no video links, no length of the video limit), its
 *  text is the rendered markup itself. An approved post ("yes") with a publish time ahead is editable while more than EDIT_WINDOW_MS
 *  is left before publish_at and it has not gone out: the text and rev change, the post goes back to pending with the same publish_at
 *  and needs a new "yes" (a decision, its reason and author are cleared). Later, without publish_at, or published — a coded 409.
 *  Task 707: the other fields of a post are editable in the same window. An edit may carry any of: text (+ basis), publish_at (the
 *  publish time moves; a personal post follows the creation rules: at least OWN_LEAD_MS ahead, not a video slot day, the day limit
 *  of the new day without this post), draft_msg_id (the @draft_tg photo of the post, 0 — remove it; the userbot takes it from the feed
 *  at publish time). Task 711: comment — the first comment under the post (plain text, "" removes it; the userbot sends it after the post
 *  goes out). A call without text is "only time / photo / comment": the text, title and rev stay, the old "yes" is cleared all the same.
 *  no_text: true takes the text off a personal post with a photo (the photo goes out alone): a flag of its own, since an empty text has
 *  always meant "leave the text as it is".
 *  Nothing to change — a coded 400. */
export async function setText(env, input, now = Date.now()) {
  const by = String(input?.actor_id ?? "");
  if (!(await maySign(env, by, "post_text")))
    return {
      status: 403,
      ...refuse("tgposts.text_denied", { first: POST_APPROVERS[0], second: POST_APPROVERS[1] }),
    };
  const id = String(input?.id ?? ""),
    rev = String(input?.rev ?? "");
  const line = normalizeAuthorText(input?.text);
  const when = parsePublishAt(input?.publish_at, now); // the publish time is stored in the row; an empty field leaves the previous value
  if (when.error) return { status: 400, ...when };
  // the photo of the post: a message id of the latest @draft_tg file (post_own draft_msg_id); 0 removes it, no field leaves it as is
  const draftGiven = input?.draft_msg_id != null;
  const draftMsg = draftGiven ? Number(input.draft_msg_id) : null;
  if (draftGiven && !(Number.isSafeInteger(draftMsg) && draftMsg >= 0))
    return { status: 400, ...refuse("tgposts.draft_msg_invalid") };
  // "only this frame" of the draft's album: true or false sets it, no field leaves it as is (removing the photo removes it too)
  const singleGiven = typeof input?.draft_single === "boolean";
  // further frames of the post's album: a list sets them (and "only these frames" with it), [] removes them, no field leaves them as is
  const mr = readMore(input, draftMsg);
  if (mr.error) return mr.error;
  // the first comment under the post (task 711): "" removes it, no field leaves it as is
  const cm = readComment(input);
  if (cm.error) return cm.error;
  const cd = readCommentDraft(input, { zeroOk: true });
  if (cd.error) return cd.error;
  const textGiven = Boolean(line);
  const textOff = input?.no_text === true;
  if (textOff && textGiven) return { status: 400, ...refuse("tgposts.no_text_with_text") };
  if (!textGiven && !textOff && !when.at && !draftGiven && !singleGiven && !mr.given && !cm.given && !cd.given)
    return { status: 400, ...refuse("tgposts.text_required") };
  const row = await env.DB.prepare("SELECT * FROM tg_posts WHERE id = ?1").bind(id).first();
  const isOwn = row?.kind === "text";
  let tokens = { text: "", errors: [] };
  if (textGiven) {
    const shown = visibleAuthorText(line).length; // link addresses in "[caption](address)" do not count toward the character limit: the reader sees the caption
    if (!isOwn && shown > AUTHOR_TEXT_LIMIT)
      return { status: 400, ...refuse("tgposts.text_too_long", { max: AUTHOR_TEXT_LIMIT, now: shown }) };
    if (line.split("\n").length > AUTHOR_LINES_MAX)
      return { status: 400, ...refuse("tgposts.text_too_many_lines", { max: AUTHOR_LINES_MAX }) };
    if (!splitAuthorText(line).head) return { status: 400, ...refuse("tgposts.text_head_required") };
    tokens = expandTokens(line);
    // video post: links in the text — only short links of this video (post_drafts → links); a personal post has no video and no links of its own
    const own = isOwn
      ? { errors: [], text: tokens.text }
      : checkLinks(tokens.text, Object.values(parse(row?.links, {})));
    const rules = checkAuthorLine(own.text);
    const errors = [
      ...tokens.errors,
      ...own.errors,
      ...rules.errors,
      ...(isOwn ? [] : checkDuration(visibleAuthorText(tokens.text))),
    ];
    if (errors.length) return { status: 400, ...listed("tgposts.text_rules", errors) };
  }
  // the basis is required with a text; an edit of the time or the photo alone keeps the old one unless a new one is given
  const why = textGiven || input?.basis ? checkBasis(input?.basis) : { basis: null };
  if (why.error) return { status: 400, ...why };
  if (!row || row.status === "baseline") return { status: 404, ...refuse("tgposts.not_pending", { id }) };
  if (row.kind === "poll") return { status: 409, ...refuse("tgposts.text_of_poll", { id }) };
  if (editedAt(row)) return { status: 409, ...refuse("tgposts.edited_in_telegram", { id, at: editedAt(row) }) };
  // "yes" before the post goes out: editable only inside the window; every other way out is a coded refusal
  const reopen = row.status === "yes";
  if (reopen) {
    if (row.published_at) return { status: 409, ...refuse("posts.edit_published", { id }) };
    if (!row.publish_at) return { status: 409, ...refuse("posts.edit_no_window", { id }) };
    if (Date.parse(row.publish_at) - now <= EDIT_WINDOW_MS)
      return {
        status: 409,
        ...refuse("posts.edit_window_closed", { id, at: row.publish_at, minutes: EDIT_WINDOW_MS / 60_000 }),
      };
  } else if (row.status !== "pending")
    return {
      status: 409,
      ...refuse("tgposts.already_decided", { id, status: row.status, by: row.by, at: row.decided_at }),
    };
  if (rev !== revOf(row.text)) return { status: 409, ...refuse("tgposts.rev_mismatch", { id }) };
  const picksNow = parse(row.picks, {});
  const timeChanged = Boolean(when.at) && when.at !== row.publish_at;
  const photoChanged = draftGiven && (draftMsg || null) !== (picksNow.draft_msg_id || null);
  // the photo as this edit leaves it: a photo set by post_text is a media message, so the text-only mark of post_own does not survive it
  const photoNext = draftGiven ? draftMsg || 0 : mediaDraftOf(picksNow);
  // the further frames as this edit leaves them: named here, or kept while the photo stays and the post still takes single frames
  const keepMore = !photoChanged && !(singleGiven && !input.draft_single);
  const moreNext = !photoNext ? [] : mr.given ? mr.value : keepMore ? moreOf(picksNow) : [];
  if (moreNext.includes(photoNext))
    return { status: 400, ...refuse("tgposts.draft_more_invalid", { max: DRAFT_MORE_MAX }) };
  // naming further frames says "only these frames": the album around them stays in the drafts
  const singleNext = photoNext
    ? moreNext.length > 0 || (singleGiven ? input.draft_single : picksNow.draft_single === true)
    : false;
  if (((singleGiven && input.draft_single) || mr.value.length) && !photoNext)
    return { status: 400, ...refuse("tgposts.draft_single_needs_media") };
  // a post without words is its photo: words leave only a personal post that has one, and such a post keeps it
  if (isOwn ? !photoNext && !textGiven && (textOff || !row.text) : textOff)
    return { status: 400, ...refuse("tgposts.no_text_needs_photo") };
  const textCleared = textOff && Boolean(row.text);
  const singleChanged = singleNext !== (picksNow.draft_single === true);
  const moreChanged = moreNext.join() !== moreOf(picksNow).join();
  const commentChanged = cm.given && cm.value !== (picksNow.comment || null);
  const commentDraftChanged = cd.given && cd.value !== (picksNow.comment_draft_msg_id || null);
  if (
    !textGiven &&
    !textCleared &&
    !timeChanged &&
    !photoChanged &&
    !singleChanged &&
    !moreChanged &&
    !commentChanged &&
    !commentDraftChanged
  )
    return { status: 400, ...refuse("posts.edit_nothing", { id }) };
  if (photoNext && (photoChanged || singleChanged || moreChanged)) {
    const clash = await draftClash(env, { msgId: photoNext, single: singleNext, more: moreNext, except: id });
    if (clash) return clash;
  }
  // a personal post moves to a new time by the rules of its creation: the minimum lead, not a video slot day, the day limit without itself
  if (isOwn && timeChanged) {
    const bad = ownLeadRefusal(when.at, now) || slotRefusal(when.at) || (await ownDayRefusal(env, when.at, now, id));
    if (bad) return bad;
  }
  let next = { ...picksNow },
    text = row.text,
    title = row.title;
  if (why.basis) next.basis = why.basis;
  if (textCleared) {
    text = "";
    title = say("tgposts.photo_title");
  } else if (textGiven && isOwn) {
    text = renderAuthorLine(tokens.text);
    title = oneLine(plainOf(splitAuthorText(text).head), 300);
    const seen = plainOf(text).length;
    if (seen > POST_PLAIN_LIMIT)
      return { status: 400, ...refuse("tgposts.own_too_long", { now: seen, max: POST_PLAIN_LIMIT }) };
  } else if (textGiven) {
    next.announce = tokens.text;
    text = composePost({ title: row.title, links: parse(row.links, {}) }, next);
    const seen = plainOf(text).length;
    if (seen > POST_PLAIN_LIMIT)
      return { status: 400, ...refuse("tgposts.post_too_long", { now: seen, max: POST_PLAIN_LIMIT }) };
  }
  if (draftGiven) {
    if (draftMsg) next.draft_msg_id = draftMsg;
    else delete next.draft_msg_id;
    delete next.draft_media; // a photo set or removed by post_text is a media message (or none): the text-only mark of post_own no longer applies
  }
  if (singleNext) next.draft_single = true;
  else delete next.draft_single;
  if (moreNext.length) next.draft_more = moreNext;
  else delete next.draft_more;
  if (cm.given) {
    if (cm.value) next.comment = cm.value;
    else delete next.comment;
  }
  if (cd.given) {
    if (cd.value) next.comment_draft_msg_id = cd.value;
    else delete next.comment_draft_msg_id;
  }
  const picks = JSON.stringify(next);
  // WHERE status, text and time: a parallel decision or edit between read and write overwrites nothing; for "yes" also published_at and the window
  const saved = reopen
    ? await env.DB.prepare(
        "UPDATE tg_posts SET status = 'pending', reason = NULL, by = NULL, decided_at = NULL, stuck_at = NULL, text = ?2, picks = ?3, title = ?6, publish_at = COALESCE(?5, publish_at) WHERE id = ?1 AND status = 'yes' AND published_at IS NULL AND publish_at > ?7 AND text = ?4 AND publish_at IS ?8 RETURNING *",
      )
        .bind(id, text, picks, row.text, when.at, title, new Date(now + EDIT_WINDOW_MS).toISOString(), row.publish_at)
        .first()
    : await env.DB.prepare(
        "UPDATE tg_posts SET text = ?2, picks = ?3, title = ?6, publish_at = COALESCE(?5, publish_at) WHERE id = ?1 AND status = 'pending' AND text = ?4 AND publish_at IS ?7 RETURNING *",
      )
        .bind(id, text, picks, row.text, when.at, title, row.publish_at)
        .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_editing", { id }) };
  return {
    status: 201,
    draft: rowOut(saved, now),
    author_html: textGiven ? renderAuthorLine(tokens.text) : textCleared ? "" : undefined,
    changed: [
      (textGiven || textCleared) && "text",
      timeChanged && "publish_at",
      photoChanged && "draft_msg_id",
      singleChanged && "draft_single",
      moreChanged && "draft_more",
      commentChanged && "comment",
      commentDraftChanged && "comment_draft_msg_id",
    ].filter(Boolean),
    ...(reopen ? { reopened: true } : {}),
  };
}

// Approved posts that are not in the channel yet, oldest approved first: one selection for the feed and for the channel check.
// Checking a text post against the channel: letters and digits only — emoji, spaces and punctuation look different in the channel snapshot than in the text.
const letters = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]/gu, "");
// Scheduled ones (publish_at ahead) are not included until their time comes: neither in the userbot feed nor in the "did it go out" check.
const unpublished = async (env, now) =>
  (
    await env.DB.prepare(
      "SELECT * FROM tg_posts WHERE status = 'yes' AND published_at IS NULL AND (publish_at IS NULL OR publish_at <= ?1) ORDER BY decided_at LIMIT ?2",
    )
      .bind(new Date(now).toISOString(), FEED_LIMIT)
      .all()
  ).results;

/** Approved posts whose hour has not come: not for publishing yet, but listed so the userbot can queue them in Telegram's own scheduled
 *  messages (task 784). The same elements as posts; PLAN_LIMIT of them, the nearest first. */
const planned = async (env, now) =>
  (
    await env.DB.prepare(
      "SELECT * FROM tg_posts WHERE status = 'yes' AND published_at IS NULL AND publish_at > ?1 ORDER BY publish_at LIMIT ?2",
    )
      .bind(new Date(now).toISOString(), PLAN_LIMIT)
      .all()
  ).results;

/** Which @draft_tg messages already have their file on the site (inbox kind tg-draft-files), as message ids in ascending order: the
 *  userbot sends the files a body at a time and moves on to the next ones when it sees the ids here. Not read — null: "unknown", never "none". */
async function draftFileIds(env) {
  try {
    return [...(await draftFiles(env)).keys()].sort((a, b) => a - b);
  } catch (e) {
    console.warn(`go: tg-posts: draft_files not read: ${e?.message || e}`);
    return null;
  }
}

/** The public part: approved and not yet published posts in full — exactly what the userbot will publish. A published post leaves the feed:
 *  a userbot that lost its memory of ids repeats only what is not in the channel snapshot. Refusal reasons, authors and waiting posts are not here.
 *  draft_files — the receipt for the userbot's draft files (ids only); the key is absent when the list could not be read.
 *  draft_files_batch — how many files the inbox takes in one tg-draft-files body. */
export async function approvedFeed(env, now = Date.now()) {
  const rows = await unpublished(env, now);
  const ahead = await planned(env, now);
  const files = await draftFileIds(env);
  return {
    version: 2,
    generated_at: new Date(now).toISOString(),
    ...(files ? { draft_files: files } : {}),
    // how many draft files one inbox body may carry: a userbot that reads it packs several, a site without the key gets one per body
    draft_files_batch: TG_DRAFT_FILES_BATCH,
    posts: rows.map(feedItem),
    // the plan ahead (task 784): the key is absent when nothing is planned, so the feed stays as it was; an older userbot ignores it
    ...(ahead.length ? { scheduled: ahead.map(feedItem) } : {}),
  };
}

/** One element of the feed. A poll — without text, title, links and cover: an older userbot skips such an element as "not a post";
 *  publishing order is arbitrary. */
function feedItem(r) {
  const poll = r.kind === "poll" ? parsePoll(r.text) : null;
  return poll
    ? {
        id: r.id,
        kind: "poll",
        question: poll.question,
        options: poll.options,
        approved_at: r.decided_at,
        ...(r.publish_at ? { publish_at: r.publish_at } : {}),
      }
    : {
        id: r.id,
        title: r.title,
        text: r.text,
        parse_mode: PARSE_MODE,
        links: parse(r.links, {}),
        cover: r.cover,
        ...draftOf(r),
        ...commentOf(r),
        ...(editedAt(r) ? { edited_in_telegram: true } : {}),
        approved_at: r.decided_at,
        ...(r.publish_at ? { publish_at: r.publish_at } : {}),
      };
}

/** The two feeds the worker reads: the code thrown when one answers, but not with 200 (the status is its parameter). */
const POSTS_FEED = "tgposts.posts_feed_status",
  CHANNEL_FEED = "tgposts.channel_feed_status";
async function readJson(fetchFn, url, feed) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Refused(feed, { status: res.status });
  return res.json();
}
/** A feed that could not be read, as the refusal of a command: our own reason (the feed answered with a status) is one
 *  code, a third party's message (the network, a broken answer) is another and travels as text. */
const feedDown = (err, byStatus, byMessage) =>
  err instanceof Refused
    ? refuse(byStatus, { status: err.params.status })
    : refuse(byMessage, { message: String(err?.message || err) });

/** The channel snapshot of the worker social for a caller that edits a post of it (workers/go/src/tgedits.mjs): { channel } or,
 *  when it cannot be read, { down } — the refusal with its reason (a status of the feed or the message of the network). */
export async function readChannel(fetchFn = fetch) {
  try {
    return { channel: await readJson(fetchFn, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED) };
  } catch (err) {
    return { down: feedDown(err, "tgedits.channel_down_status", "tgedits.channel_down") };
  }
}

// The notes for the one who decides: the worker posts them on the board itself (the board speaks Russian), so it says them.
const noteText = (p) => say("tgposts.note_new", { title: p.title, id: p.id });
const archiveNoteText = (r) => say("tgposts.note_archive", { title: r.title, id: r.id });
const pollNoteText = (r, poll) =>
  say("tgposts.note_poll", { question: poll.question, id: r.id, options: poll.options.length });
/** "Not published" in words: a userbot failure for an ordinary post; for one the owner edited in Telegram — what he did there, since neither the
 *  site nor the userbot touches such a post (task 841). */
const stuckText = (r, fetchedAt) => {
  const { title, id } = r;
  if (!editedAt(r)) return say("tgposts.note_stuck", { title, id, decided_at: r.decided_at, fetched_at: fetchedAt });
  if (telegramChange(r).change === "missing")
    return say("tgposts.note_stuck_removed", { title, id, edited_at: editedAt(r), fetched_at: fetchedAt });
  return say("tgposts.note_stuck_edited", {
    title,
    id,
    edited_at: editedAt(r),
    fetched_at: fetchedAt,
    hour: new Date(telegramHour(r)).toISOString(),
  });
};

const revokedText = (r, was, by, left = false) =>
  say(left ? "tgposts.note_revoked_left" : "tgposts.note_revoked", {
    title: r.title,
    id: r.id,
    by,
    reason: r.reason,
    decided_at: was.decided_at,
  });

async function notify(env, notes, o) {
  const created = [];
  for (const n of notes) {
    const id = await insertSystemNote(env, {
      author: SYSTEM.author,
      text: n.text,
      tags: `для-${SYSTEM.addressee},telegram`,
      voter: SYSTEM.voter,
      ref: n.ref,
      at: new Date(o.now).toISOString(),
    });
    if (id) created.push(id);
  }
  if (created.length)
    await dispatch(
      env,
      created.map((id) => ({ role: SYSTEM.addressee, event: "request", note: id, from: null, urgent: false })),
      o.wake || {},
    );
  return created;
}

/**
 * A pass over the ready posts feed. An empty table means the first run: all ids are written as baseline, nothing is built. After that: a new id —
 * built and waits for a decision; a waiting post whose title, links or cover changed in the feed (a network went out later) is rebuilt with the same
 * phrase and emoji. Decided posts are not touched. A post whose links already belong to another post is the same video under a new id: skipped.
 */
export async function syncPosts(env, o) {
  const feed = await readJson(o.fetchFn, `${SITE_URL}/posts.json`, POSTS_FEED);
  const posts = (Array.isArray(feed?.posts) ? feed.posts : []).map(feedPost).filter(Boolean);
  // polls do not take part in the video feed check: without them an "empty table" stays the first run, and the phrase choice the post history
  const known = (
    await env.DB.prepare(
      "SELECT id, title, text, links, cover, picks, status, kind FROM tg_posts /* scan: сверка фида со всеми постами, по строке на ролик */ ORDER BY created_at DESC",
    ).all()
  ).results.filter((r) => (r.kind ?? "post") === "post");
  const at = new Date(o.now).toISOString();
  const insert = (p, status, text, picks) =>
    env.DB.prepare(
      "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (id) DO NOTHING",
    )
      .bind(p.id, p.title, text, JSON.stringify(p.links), p.cover, picks ? JSON.stringify(picks) : null, status, at)
      .run();
  if (!known.length) {
    for (const p of posts) await insert(p, "baseline", "", null);
    return { baseline: posts.length, created: [], updated: [] };
  }
  const byId = new Map(known.map((r) => [r.id, r]));
  const taken = new Set(known.flatMap((r) => Object.values(parse(r.links, {}))));
  const history = known.map((r) => parse(r.picks, null)).filter(Boolean);
  const created = [],
    updated = [];
  for (const p of [...posts].reverse()) {
    // the feed is newest first: build from oldest to newest so posts are created in publishing order
    const row = byId.get(p.id);
    if (!row) {
      if (Object.values(p.links).some((u) => taken.has(u))) continue;
      const picks = drawPicks(history, o.rng);
      history.unshift(picks);
      await insert(p, "pending", composePost(p, picks), picks);
      created.push(p);
    } else if (row.status === "pending") {
      const text = composePost(p, parse(row.picks, {}));
      if (text === row.text && p.cover === row.cover) continue;
      await env.DB.prepare(
        "UPDATE tg_posts SET title = ?2, text = ?3, links = ?4, cover = ?5 WHERE id = ?1 AND status = 'pending'",
      )
        .bind(p.id, p.title, text, JSON.stringify(p.links), p.cover)
        .run();
      updated.push(p.id);
    }
  }
  await notify(
    env,
    created.map((p) => ({ ref: `tg-post:${p.id}`, text: noteText(p) })),
    o,
  );
  return { baseline: 0, created: created.map((p) => p.id), updated };
}

/** Channel snapshot posts that are this approved post: for a video post — a channel post with one of its links; for a poll — a post
 *  with the same question (poll.question block or text), for a text post — with the same letters and digits; poll and text — not before "yes". One
 *  rule for the "did it go out" check (checkPublished) and for withdrawing "yes" (revoke): what went out cannot be taken back. */
function inChannel(r, channel) {
  const links = new Set(Object.values(parse(r.links, {})));
  const asked = r.kind === "poll" ? foldPoll(parsePoll(r.text)?.question) : "";
  const own = r.kind === "text" ? letters(plainOf(r.text)) : "";
  const same = (p) => {
    if (own)
      return (!p.date || Date.parse(p.date) >= Date.parse(r.decided_at) - 60_000) && letters(p.text).includes(own);
    if (!asked || (p.date && Date.parse(p.date) < Date.parse(r.decided_at) - 60_000)) return false;
    return foldPoll(p.poll?.question) === asked || foldPoll(p.text).includes(asked);
  };
  return (channel?.posts || []).filter(
    (p) =>
      Number.isInteger(p?.id) &&
      (r.kind === "poll" || r.kind === "text" ? same(p) : (p.links || []).some((l) => links.has(l?.href))),
  );
}

/** A personal post with no letters or digits of its own — a photo without words, or with an emoji alone: its text finds nothing in the channel. */
const wordless = (r) => r.kind === "text" && !letters(plainOf(r.text));

/** How late a post without words may still be recognized: the userbot reads the feed every few minutes when the post does not stand in Telegram's queue. */
export const WORDLESS_LATE_MS = 60 * 60_000;

/** A post without words in the channel snapshot: the channel post without words nearest to its hour (EDITED_MATCH_MS before it, WORDLESS_LATE_MS
 *  after), not one that already belongs to another post. One the owner edited in Telegram is looked for by editedInChannel. */
function wordlessInChannel(r, channel, taken) {
  const hour = telegramHour(r);
  if (!wordless(r) || editedAt(r) || !Number.isFinite(hour)) return [];
  const late = (p) => Date.parse(p.date ?? "") - hour;
  return (channel?.posts || [])
    .filter((p) => Number.isInteger(p?.id) && !taken.has(p.id) && !p.poll && !letters(p.text))
    .filter((p) => late(p) >= -EDITED_MATCH_MS && late(p) <= WORDLESS_LATE_MS)
    .sort((a, b) => Math.abs(late(a)) - Math.abs(late(b)))
    .slice(0, 1);
}

/** Where one post stands in the channel snapshot: by its link or words, a post without words — by its hour. */
async function standsInChannel(env, r, channel) {
  const hits = inChannel(r, channel);
  return hits.length || !wordless(r) ? hits : wordlessInChannel(r, channel, await linkedPosts(env, []));
}

/** Mark publication now without waiting for the pass: an approved post without published_at that is already in the channel snapshot gets the mark
 *  (the same rules and the same UPDATE as in checkPublished). Needed by the edit of a published announcement (tgedit_edit): otherwise after "yes" and
 *  publication the edit answers "not published yet" until the pass runs. Snapshot unavailable
 *  or the post not in it — the row stays as it was. */
export async function markPublishedNow(env, row, o = {}) {
  if (!row || row.published_at || row.status !== "yes") return row;
  let channel;
  try {
    channel = await readJson(o.fetchFn ?? fetch, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED);
  } catch {
    return row;
  }
  const hits = await standsInChannel(env, row, channel);
  if (!hits.length) return row;
  const first =
    hits
      .map((p) => p.date)
      .filter(Boolean)
      .sort()[0] || new Date(o.now ?? Date.now()).toISOString();
  const posts = JSON.stringify(hits.map((p) => p.id).sort((a, b) => a - b));
  const marked = await env.DB.prepare(
    "UPDATE tg_posts SET published_at = ?2, channel_posts = ?3 WHERE id = ?1 AND published_at IS NULL",
  )
    .bind(row.id, first, posts)
    .run();
  if (marked.meta?.changes) {
    const alert = await markupAlert(env, row, hits, o.now ?? Date.now());
    if (alert) await notify(env, [alert], { now: o.now ?? Date.now(), wake: o.wake || {} });
  }
  return { ...row, published_at: first, channel_posts: posts };
}

/** The hour a post the owner edited in Telegram goes out at: where he moved it, else the site's own time; NaN — no hour to look for. */
const telegramHour = (r) => Date.parse(telegramChange(r).at ?? r.publish_at ?? "");

/** From when the post could have been published: "yes" or the publish time, whichever is later — "not published" is counted from here.
 *  A post the owner moved in Telegram is counted from his hour. */
const readyAt = (r) =>
  Math.max(
    Date.parse(r.decided_at),
    r.publish_at ? Date.parse(r.publish_at) : 0,
    editedAt(r) && Number.isFinite(telegramHour(r)) ? telegramHour(r) : 0,
  );

/** How far from its hour a channel post may stand to be the queued post the owner edited: Telegram sends a scheduled message at its minute. */
export const EDITED_MATCH_MS = 2 * 60_000;

/** A post the owner edited by hand in Telegram goes out with his text, picture or album, so the site's own text will not find it (task 841):
 *  it is the channel post standing at the hour the message was queued for. A deleted one (missing) has no hour: it is found only as itself. */
function editedInChannel(r, channel, taken) {
  const hour = telegramHour(r);
  if (!editedAt(r) || telegramChange(r).change === "missing" || !Number.isFinite(hour)) return [];
  return (channel?.posts || []).filter(
    (p) => Number.isInteger(p?.id) && !taken.has(p.id) && Math.abs(Date.parse(p.date ?? "") - hour) <= EDITED_MATCH_MS,
  );
}

/** Channel posts that already belong to a site post, so that a post found only by its hour never takes one of them: what this pass finds by
 *  text or link, and what the latest published posts were linked to before. */
const LINKED_LOOKBACK = 50;
async function linkedPosts(env, found) {
  const taken = new Set(found.flat().map((p) => p.id));
  const { results } = await env.DB.prepare(
    "SELECT channel_posts FROM tg_posts WHERE status = 'yes' AND published_at IS NOT NULL ORDER BY created_at DESC LIMIT ?1",
  )
    .bind(LINKED_LOOKBACK)
    .all();
  for (const row of results) for (const id of parse(row.channel_posts, [])) taken.add(id);
  return taken;
}

/** Approved posts not yet seen in the channel: a channel post with one of the post's links — it went out. Missing from a channel snapshot
 *  taken later than STUCK_MS after "yes" — stuck_at (snapshot time) and a note to the approver, one per post. The channel snapshot is refreshed
 *  at night and by the refresh button. */
export async function checkPublished(env, o) {
  const waiting = await unpublished(env, o.now);
  if (!waiting.length) return { published: [], stuck: [] };
  const channel = await readJson(o.fetchFn, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED);
  const fetched = Date.parse(channel?.fetched_at ?? "");
  const published = [],
    stuck = [],
    broken = [];
  // a post — by link; a poll has no links: a channel post with the same question (poll block poll.question or post text), not before "yes"
  const found = waiting.map((r) => inChannel(r, channel));
  const byHour = waiting.some((r, i) => !found[i].length && (editedAt(r) || wordless(r)));
  const taken = byHour ? await linkedPosts(env, found) : new Set();
  for (const [i, r] of waiting.entries()) {
    const own = found[i];
    const hits = own.length ? own : [...editedInChannel(r, channel, taken), ...wordlessInChannel(r, channel, taken)];
    for (const p of hits) taken.add(p.id);
    if (hits.length) {
      const first =
        hits
          .map((p) => p.date)
          .filter(Boolean)
          .sort()[0] || new Date(o.now).toISOString();
      await env.DB.prepare("UPDATE tg_posts SET published_at = ?2, channel_posts = ?3 WHERE id = ?1")
        .bind(r.id, first, JSON.stringify(hits.map((p) => p.id).sort((a, b) => a - b)))
        .run();
      published.push(r.id);
      // the markup check reads the site's own text: what the owner rewrote in Telegram is not ours to judge
      const alert = own.length ? await markupAlert(env, r, hits, o.now) : null;
      if (alert) broken.push(alert);
    } else if (!r.stuck_at && Number.isFinite(fetched) && fetched - readyAt(r) > STUCK_MS) {
      await env.DB.prepare("UPDATE tg_posts SET stuck_at = ?2 WHERE id = ?1").bind(r.id, channel.fetched_at).run();
      stuck.push({ ref: `tg-post-stuck:${r.id}`, text: stuckText(r, channel.fetched_at) });
    }
  }
  await notify(env, [...stuck, ...broken], o);
  return { published, stuck: stuck.map((s) => s.ref), ...(broken.length ? { broken: broken.map((b) => b.ref) } : {}) };
}

/**
 * Withdrawing "yes" (the post_revoke command): an approved post not yet in the channel goes back to "no" with a reason and
 * leaves the public feed /post-approvals.json — the userbot will not publish it. Checks in order: who (403, the same as post_approve),
 * the reason as one line (400), the post exists (404), status yes (409: a waiting one is decided by post_approve, "no" is final), the post has not gone out —
 * published_at is empty and it is not in the channel snapshot (409: "already out", from then on only an edit via a tgedit batch; snapshot unavailable — 502,
 * no blind withdrawal). The write is UPDATE … WHERE status = 'yes' AND published_at IS NULL: a check that marked publication between read and write
 * is not overwritten (409). The approver gets a "withdrawn" note (ref tg-post-revoked:<id>); if audience-head withdrew it itself — without a wake.
 * Nothing is written to the channel. A post the owner edited in Telegram keeps its message in "Scheduled" (the userbot does not delete his
 * hand, task 844): the row gets picks.tg_left, the note says so and the answer carries a warning — only the owner can take the message out.
 */
export async function revoke(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!(await maySign(env, by, "post_approve")))
    return {
      status: 403,
      ...refuse("tgposts.revoke_denied", { first: POST_APPROVERS[0], second: POST_APPROVERS[1] }),
    };
  const id = String(input?.id ?? "");
  const reason = oneLine(input?.reason, REASON_LIMIT);
  if (!reason) return { status: 400, ...refuse("tgposts.revoke_reason_required") };
  const row = await env.DB.prepare("SELECT * FROM tg_posts WHERE id = ?1").bind(id).first();
  if (!row || row.status === "baseline") return { status: 404, ...refuse("tgposts.not_approved", { id }) };
  if (row.status !== "yes")
    return {
      status: 409,
      ...refuse(row.status === "pending" ? "tgposts.no_yes_pending" : "tgposts.no_yes", { id, status: row.status }),
    };
  if (row.published_at) return { status: 409, ...refuse("tgposts.already_published", { id }) };
  const now = o.now ?? Date.now(),
    fetchFn = o.fetchFn ?? fetch;
  // a scheduled post whose time has not come could not have gone out: the channel snapshot is not needed, the withdrawal does not depend on it
  const early = Boolean(row.publish_at) && Date.parse(row.publish_at) > now;
  let channel = { posts: [] };
  try {
    if (!early) channel = await readJson(fetchFn, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED);
  } catch (err) {
    return {
      status: 502,
      ...feedDown(err, "tgposts.channel_down_revoke_status", "tgposts.channel_down_revoke"),
    };
  }
  const hits = await standsInChannel(env, row, channel);
  if (hits.length)
    return {
      status: 409,
      ...refuse("tgposts.already_published_as", {
        id,
        posts: hits
          .map((p) => p.id)
          .sort((a, b) => a - b)
          .join(", "),
      }),
    };
  const at = new Date(now).toISOString();
  // the owner's hand edit stays queued in Telegram (unless he took the message out himself, or its hour has passed)
  const hour = telegramHour(row);
  const left =
    Boolean(editedAt(row)) && telegramChange(row).change !== "missing" && !(Number.isFinite(hour) && hour <= now);
  const saved = await env.DB.prepare(
    `UPDATE tg_posts SET status = 'no', reason = ?2, by = ?3, decided_at = ?4, stuck_at = NULL${
      left ? ", picks = json_set(COALESCE(picks, '{}'), '$.tg_left', ?4)" : ""
    } WHERE id = ?1 AND status = 'yes' AND published_at IS NULL RETURNING *`,
  )
    .bind(id, reason, by, at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_revoking", { id }) };
  const n = { ref: `tg-post-revoked:${id}`, text: revokedText(saved, row, by, left) };
  if (by === SYSTEM.addressee)
    await insertSystemNote(env, {
      author: SYSTEM.author,
      text: n.text,
      tags: `для-${SYSTEM.addressee},telegram`,
      voter: SYSTEM.voter,
      ref: n.ref,
      at,
    });
  else await notify(env, [n], { now, wake: o.wake || {} });
  return {
    status: 201,
    review: { ...rowOut(saved, now), verdict: "revoked" },
    ...(left ? { warning: refuse("tgposts.revoked_left_in_telegram", { id }) } : {}),
  };
}

/** Tyoma lets the site write to a post again after his hand edit in Telegram (task 844): only actor_id admin, and only a marked post. */
export async function releaseTgEdit(env, input) {
  if (String(input?.actor_id ?? "") !== "admin") return { status: 403, ...refuse("tgposts.release_denied") };
  const id = String(input?.id ?? "");
  const saved = await env.DB.prepare(
    "UPDATE tg_posts SET picks = json_remove(picks, '$.tg_edited', '$.tg_change', '$.tg_at') WHERE id = ?1 AND json_extract(COALESCE(picks, '{}'), '$.tg_edited') IS NOT NULL RETURNING *",
  )
    .bind(id)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.not_edited_in_telegram", { id }) };
  return { status: 200, draft: rowOut(saved) };
}

/**
 * A poll in the channel (the poll command): checks in order — who, what is entered (shared/tgpoll.mjs), a repeat of the question within
 * DUPLICATE_DAYS days (409 with the previous id), limits (429: POLLS_PER_DAY per day, POLLS_PER_WEEK per seven days). Rejected polls
 * count neither as a repeat nor toward the limit: a corrected question can be posted at once. The poll waits for audience-head's "yes"
 * (post_approve with rev) and the approver gets a note, as for a video post; if audience-head created it itself — a note without a wake.
 * Nothing is written to the channel: the userbot publishes the poll after "yes" when it reads /post-approvals.json.
 */
export async function createPoll(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!(POLL_CREATORS.includes(by) || (await mayAct(env, by, "poll", { scope: "all" })).ok))
    return { status: 403, ...refuse("tgposts.poll_denied", { first: POLL_CREATORS[0], second: POLL_CREATORS[1] }) };
  const checked = checkPoll(input);
  if (checked.errors.length) return { status: 400, ...listed("tgposts.poll_rules", checked.errors) };
  const now = o.now ?? Date.now(),
    at = new Date(now).toISOString();
  const since = new Date(now - DUPLICATE_DAYS * 86_400_000).toISOString();
  const recent = (
    await env.DB.prepare(
      "SELECT id, text, created_at FROM tg_posts WHERE status IN ('pending', 'yes') AND created_at >= ?1 AND kind = 'poll' ORDER BY created_at DESC",
    )
      .bind(since)
      .all()
  ).results;
  const asked = foldPoll(checked.poll.question);
  const twin = recent.find((r) => foldPoll(parsePoll(r.text)?.question) === asked);
  if (twin)
    return {
      status: 409,
      ...refuse("tgposts.poll_duplicate", { date: twin.created_at.slice(0, 10), id: twin.id, days: DUPLICATE_DAYS }),
      duplicate_of: twin.id,
    };
  const inLast = (ms) => recent.filter((r) => Date.parse(r.created_at) > now - ms).length;
  if (inLast(86_400_000) >= POLLS_PER_DAY)
    return { status: 429, ...refuse("tgposts.polls_per_day", { max: POLLS_PER_DAY }) };
  if (inLast(7 * 86_400_000) >= POLLS_PER_WEEK)
    return { status: 429, ...refuse("tgposts.polls_per_week", { max: POLLS_PER_WEEK }) };
  const id = pollId(o.rand),
    text = canonicalPoll(checked.poll);
  const saved = await env.DB.prepare(
    "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at, kind) VALUES (?1, ?2, ?3, '{}', NULL, ?4, 'pending', ?5, 'poll') ON CONFLICT (id) DO NOTHING RETURNING *",
  )
    .bind(id, checked.poll.question, text, JSON.stringify({ basis: checked.basis, by }), at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.poll_id_taken") };
  const n = { ref: `tg-post:${id}`, text: pollNoteText(saved, checked.poll) };
  if (by === SYSTEM.addressee)
    await insertSystemNote(env, {
      author: SYSTEM.author,
      text: n.text,
      tags: `для-${SYSTEM.addressee},telegram`,
      voter: SYSTEM.voter,
      ref: n.ref,
      at,
    });
  else await notify(env, [n], { now, wake: o.wake || {} });
  return { status: 201, draft: rowOut(saved) };
}

/** A personal post never stands on a video slot day (Mon, Thu by Vienna): a refusal or null. @param {string} iso */
function slotRefusal(iso) {
  const day = viennaDay(iso);
  return isVideoSlotDay(day)
    ? { status: 409, ...refuse("posts.video_slot", { day, weekday: weekdayName(day) }) }
    : null;
}

/** A personal post's publish time needs at least OWN_LEAD_MS ahead (exactly that passes), so the window to edit it exists. */
function ownLeadRefusal(iso, now) {
  return Date.parse(iso) - now < OWN_LEAD_MS
    ? { status: 409, ...refuse("posts.window_required", { hours: OWN_LEAD_MS / 3_600_000 }) }
    : null;
}

/**
 * The daily limit of personal posts (TEXT_POSTS_PER_DAY): with a publish time — by its day in Vienna (a post already stands on that day — 429),
 * without it — as before, per day since creation; a post scheduled for today by publish_at also takes today's "at once". Live posts of the
 * last two days and everything scheduled later are taken; `exceptId` — the post being moved (it does not take its own day). null — free.
 * @param {*} env @param {string | null} at publish_at (UTC ISO) or null @param {number} now @param {string} [exceptId]
 */
async function ownDayRefusal(env, at, now, exceptId = "") {
  const created = new Date(now).toISOString();
  const since = new Date(now - 2 * 86_400_000).toISOString();
  const live = (
    await env.DB.prepare(
      "SELECT id, created_at, publish_at FROM tg_posts WHERE kind = 'text' AND status IN ('pending', 'yes') AND (created_at >= ?1 OR publish_at >= ?1)",
    )
      .bind(since)
      .all()
  ).results.filter((r) => r.id !== exceptId);
  const dayOf = (r) => viennaDay(r.publish_at || r.created_at);
  if (at) {
    const taken = live.find((r) => dayOf(r) === viennaDay(at));
    return taken
      ? { status: 429, ...refuse("posts.day_taken", { max: TEXT_POSTS_PER_DAY, day: viennaDay(at), id: taken.id }) }
      : null;
  }
  const day = live.find((r) =>
    r.publish_at ? dayOf(r) === viennaDay(created) : Date.parse(r.created_at) >= now - 86_400_000,
  );
  return day ? { status: 429, ...refuse("tgposts.own_per_day", { max: TEXT_POSTS_PER_DAY, id: day.id }) } : null;
}

const textNoteText = (r) => say("tgposts.note_own", { id: r.id });

/**
 * A text post without a video (the post_own command): a personal channel post modelled on the poll. Checks in order — who (403),
 * text by the post_text rules (blocks, emoji only {eN}, at most 12, no ⬇️, addresses — 400), the whole post up to POST_PLAIN_LIMIT characters,
 * a basis of 20+ characters, at most TEXT_POSTS_PER_DAY per day (429). Row kind = 'text', id own-<8 chars>, links '{}', cover NULL;
 * text holds the post markup as in post_text; with a draft that has a photo or file the text may be empty — the photo goes out alone, the title
 * is then a stand-in phrase. Then the usual path: a note to the approver, post_approve with rev, the /post-approvals.json feed.
 */
export async function createTextPost(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!(TEXT_CREATORS.includes(by) || (await mayAct(env, by, "post_own", { scope: "all" })).ok))
    return { status: 403, ...refuse("tgposts.own_denied", { first: TEXT_CREATORS[0], second: TEXT_CREATORS[1] }) };
  const line = normalizeAuthorText(input?.text);
  // a post needs words or a photo: without words it goes out as the photo of its draft
  if (!line && !(Number(input?.draft_msg_id) > 0 && input?.draft_media !== false))
    return { status: 400, ...refuse("tgposts.own_text_required") };
  const tokens = expandTokens(line);
  const rules = checkAuthorLine(tokens.text);
  const errors = [...tokens.errors, ...rules.errors];
  if (line.split("\n").length > AUTHOR_LINES_MAX)
    errors.push(refuse("tgposts.too_many_lines", { max: AUTHOR_LINES_MAX }));
  if (errors.length) return { status: 400, ...listed("tgposts.text_rules", errors) };
  const text = renderAuthorLine(tokens.text),
    seen = plainOf(text).length;
  if (seen > POST_PLAIN_LIMIT)
    return { status: 400, ...refuse("tgposts.own_too_long", { now: seen, max: POST_PLAIN_LIMIT }) };
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const draftMsg = input?.draft_msg_id == null ? null : Number(input.draft_msg_id);
  if (draftMsg !== null && !(Number.isSafeInteger(draftMsg) && draftMsg > 0))
    return { status: 400, ...refuse("tgposts.draft_msg_invalid") };
  // "only this frame": the post takes the named message alone, not the album it sits in; it needs a message with a photo or file
  // further frames (draft_more) say the same for each of them: the post takes exactly the named frames, as one album
  const mr = readMore(input, draftMsg);
  if (mr.error) return mr.error;
  const single = input?.draft_single === true || mr.value.length > 0;
  const withMedia = Boolean(draftMsg) && input?.draft_media !== false;
  if (single && !withMedia) return { status: 400, ...refuse("tgposts.draft_single_needs_media") };
  const cm = readComment(input);
  if (cm.error) return cm.error;
  const cd = readCommentDraft(input);
  if (cd.error) return cd.error;
  const now = o.now ?? Date.now(),
    at = new Date(now).toISOString();
  const when = parsePublishAt(input?.publish_at, now);
  if (when.error) return { status: 400, ...when };
  // Slots: Mon and Thu are video posts. The publish day is by Vienna time: publish_at if set, otherwise today (planning ahead is not broken).
  const slot = slotRefusal(when.at || at);
  if (slot) return slot;
  // Tyoma's drafts: a post not based on a draft (no draft_msg_id) does not go while the latest @draft_tg file holds an unprocessed one.
  // No file — not a block but a warning in the answer.
  const unseen = draftMsg === null ? await unprocessedDrafts(env, now) : { ids: [] };
  if (unseen.ids.length)
    return {
      status: 409,
      ...refuse("posts.draft_pending", { count: unseen.ids.length, ids: unseen.ids.slice(0, 5).join(", ") }),
    };
  const limit = await ownDayRefusal(env, when.at, now);
  if (limit) return limit;
  if (withMedia) {
    const clash = await draftClash(env, { msgId: draftMsg, single, more: mr.value });
    if (clash) return clash;
  }
  const id = `own-${(o.rand ?? (() => crypto.randomUUID().replace(/-/g, "").slice(0, 8)))()}`;
  const title = text ? oneLine(plainOf(splitAuthorText(text).head), 300) : say("tgposts.photo_title");
  const saved = await env.DB.prepare(
    "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at, kind, publish_at) VALUES (?1, ?2, ?3, '{}', NULL, ?4, 'pending', ?5, 'text', ?6) ON CONFLICT (id) DO NOTHING RETURNING *",
  )
    .bind(
      id,
      title,
      text,
      JSON.stringify({
        basis: why.basis,
        by,
        ...(draftMsg ? { draft_msg_id: draftMsg } : {}),
        ...(draftMsg && input?.draft_media === false ? { draft_media: false } : {}),
        ...(single ? { draft_single: true } : {}),
        ...(mr.value.length ? { draft_more: mr.value } : {}),
        ...(cm.value ? { comment: cm.value } : {}),
        ...(cd.value ? { comment_draft_msg_id: cd.value } : {}),
      }),
      at,
      when.at,
    )
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.own_id_taken") };
  const n = { ref: `tg-post:${id}`, text: textNoteText(saved) };
  if (by === SYSTEM.addressee)
    await insertSystemNote(env, {
      author: SYSTEM.author,
      text: n.text,
      tags: `для-${SYSTEM.addressee},telegram`,
      voter: SYSTEM.voter,
      ref: n.ref,
      at,
    });
  else await notify(env, [n], { now, wake: o.wake || {} });
  return {
    status: 201,
    draft: rowOut(saved, now),
    author_html: renderAuthorLine(tokens.text),
    ...(unseen.unchecked ? { warning: refuse("posts.drafts_unchecked") } : {}),
  };
}

/** Skipped @draft_tg messages, newest first: [{ msg_id, reason, by, at }]. The table is tiny (a skip is a rare manual decision), read whole up to SKIPS_LIMIT. */
export const SKIPS_LIMIT = 200;
export const SKIP_REASON_MAX = 200;
export async function skippedDrafts(env) {
  const rows = (
    await env.DB.prepare(
      "SELECT msg_id, reason, by, created_at FROM tg_draft_skips /* scan: skips are rare, read the latest SKIPS_LIMIT */ ORDER BY created_at DESC LIMIT ?1",
    )
      .bind(SKIPS_LIMIT)
      .all()
  ).results;
  return rows.map((r) => ({ msg_id: r.msg_id, reason: r.reason, by: r.by, at: r.created_at }));
}

/**
 * Skip a Tyoma draft without a post (the tg_draft_skip command): msg_id is marked processed with a one-line reason, no post is made. Who — as post_own
 * (TEXT_CREATORS or a grant); the id must be in the latest @draft_tg file and not yet taken by a post or skipped. → { status: 201, skipped } or a refusal.
 */
export async function skipDraft(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!(TEXT_CREATORS.includes(by) || (await mayAct(env, by, "post_own", { scope: "all" })).ok))
    return { status: 403, ...refuse("tgposts.own_denied", { first: TEXT_CREATORS[0], second: TEXT_CREATORS[1] }) };
  const msgId = Number(input?.msg_id);
  if (!(Number.isSafeInteger(msgId) && msgId > 0)) return { status: 400, ...refuse("tgposts.draft_msg_invalid") };
  const reason = oneLine(input?.reason, SKIP_REASON_MAX + 1);
  if (!reason) return { status: 400, ...refuse("tgposts.skip_reason_required") };
  if ([...reason].length > SKIP_REASON_MAX)
    return { status: 400, ...refuse("tgposts.skip_reason_long", { max: SKIP_REASON_MAX }) };
  const last = (await messageHistory(env, "tg-drafts", 1))[0];
  if (!(last?.body?.messages || []).some((m) => m.msg_id === msgId))
    return { status: 404, ...refuse("tgposts.skip_msg_missing", { id: msgId }) };
  const rows = (
    await env.DB.prepare(
      "SELECT picks FROM tg_posts /* scan: own posts, at most one a day; reads the last 200 at most */ WHERE kind = 'text' ORDER BY created_at DESC LIMIT 200",
    ).all()
  ).results;
  if (rows.some((r) => framesOf(parse(r.picks, {})).includes(msgId)))
    return { status: 409, ...refuse("tgposts.skip_taken", { id: msgId }) };
  const at = new Date(o.now ?? Date.now()).toISOString();
  const saved = await env.DB.prepare(
    "INSERT INTO tg_draft_skips (msg_id, reason, by, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (msg_id) DO NOTHING RETURNING msg_id",
  )
    .bind(msgId, reason, by, at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.skip_taken", { id: msgId }) };
  return { status: 201, skipped: { msg_id: msgId, reason, by, at } };
}

/**
 * Tyoma's unprocessed drafts: messages of the latest @draft_tg file (kind tg-drafts) whose msg_id is not in draft_msg_id of any
 * post (waiting or decided). An album (grouped_id) is one draft: processed if any of its frames was taken. Older than DRAFT_WATCH_DAYS days
 * (by `at`) do not count. No file — { unchecked: true }, no block. → { ids: ids of the first messages of groups, unchecked }
 */
async function unprocessedDrafts(env, now) {
  const last = (await messageHistory(env, "tg-drafts", 1))[0];
  if (!last) return { ids: [], unchecked: true };
  const rows = (
    await env.DB.prepare(
      "SELECT picks FROM tg_posts /* scan: own posts, at most one a day; reads the last 200 at most */ WHERE kind = 'text' ORDER BY created_at DESC LIMIT 200",
    ).all()
  ).results;
  const used = new Set(rows.flatMap((r) => framesOf(parse(r.picks, {}))));
  for (const k of await skippedDrafts(env)) used.add(k.msg_id);
  const since = now - DRAFT_WATCH_DAYS * 86_400_000;
  const groups = new Map();
  for (const m of last.body?.messages || []) {
    if (m.at && Date.parse(m.at) < since) continue;
    const key = m.grouped_id ?? `m${m.msg_id}`;
    (groups.get(key) || groups.set(key, []).get(key)).push(m.msg_id);
  }
  const ids = [...groups.values()]
    .filter((g) => !g.some((id) => used.has(id)))
    .map((g) => Math.min(...g))
    .sort((a, b) => a - b);
  return { ids, unchecked: false };
}

/**
 * A post draft from the archive (the post_archive command): a video recorded as baseline on the first pass (empty text, not in post_text
 * or post_approve) is built as new — composePost + drawPicks over the post history. Checks in order: who (403), a basis
 * of 20+ characters (400), the row exists and is baseline (404/409), at most ARCHIVE_PER_DAY from the archive per day (429), the video is still in the site feed
 * /posts.json and none of its links is in another post or in the social channel snapshot (409: the same video already went out), feeds unavailable — 502,
 * no blind build. The write is UPDATE … WHERE status = 'baseline': a parallel second call gets 409. Then the usual
 * path: a для-audience-head note, post_text, post_approve. Nothing is written to the channel.
 */
export async function archivePost(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!POST_APPROVERS.includes(by))
    return {
      status: 403,
      ...refuse("tgposts.archive_denied", { first: POST_APPROVERS[0], second: POST_APPROVERS[1] }),
    };
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const id = String(input?.id ?? "");
  const row = await env.DB.prepare("SELECT id, status, kind FROM tg_posts WHERE id = ?1").bind(id).first();
  if (!row || row.kind === "poll" || row.kind === "text")
    return { status: 404, ...refuse("tgposts.archive_not_recorded", { id }) };
  if (row.status !== "baseline")
    return { status: 409, ...refuse("tgposts.archive_not_baseline", { id, status: row.status }) };
  const now = o.now ?? Date.now(),
    at = new Date(now).toISOString(),
    fetchFn = o.fetchFn ?? fetch;
  // pending and yes — by the status index; decided "no" counts neither toward the limit nor as a taken link
  const live = (
    await env.DB.prepare(
      "SELECT id, links, picks, kind FROM tg_posts WHERE status IN ('pending', 'yes') ORDER BY created_at DESC",
    ).all()
  ).results.filter((r) => (r.kind ?? "post") === "post");
  const day = live.filter((r) => Date.parse(parse(r.picks, {}).archive?.at ?? "") > now - 86_400_000);
  if (day.length >= ARCHIVE_PER_DAY)
    return { status: 429, ...refuse("tgposts.archive_per_day", { max: ARCHIVE_PER_DAY, id: day[0].id }) };
  let feed, channel;
  try {
    feed = await readJson(fetchFn, `${SITE_URL}/posts.json`, POSTS_FEED);
  } catch (err) {
    return { status: 502, ...feedDown(err, "tgposts.posts_feed_down_status", "tgposts.posts_feed_down") };
  }
  const p = (Array.isArray(feed?.posts) ? feed.posts : [])
    .map(feedPost)
    .filter(Boolean)
    .find((x) => x.id === id);
  if (!p) return { status: 404, ...refuse("tgposts.archive_not_in_feed", { id }) };
  try {
    channel = await readJson(fetchFn, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED);
  } catch (err) {
    return {
      status: 502,
      ...feedDown(err, "tgposts.channel_down_archive_status", "tgposts.channel_down_archive"),
    };
  }
  const links = new Set(Object.values(p.links));
  const out = (channel?.posts || []).find((x) => (x?.links || []).some((l) => links.has(l?.href)));
  if (out)
    return {
      status: 409,
      // a post of the channel without a number reads without it: another wording, another code
      ...(out.id == null || out.id === ""
        ? refuse("tgposts.archive_in_channel", { id })
        : refuse("tgposts.archive_in_channel_post", { post: out.id, id })),
    };
  const taken = live.find((r) => Object.values(parse(r.links, {})).some((u) => links.has(u)));
  if (taken) return { status: 409, ...refuse("tgposts.archive_link_taken", { post: taken.id }) };
  // phrase choice history — as in the feed pass: fresh posts first, only real ones (with picks)
  const history = (
    await env.DB.prepare(
      "SELECT picks, kind FROM tg_posts WHERE status IN ('pending', 'yes', 'no') ORDER BY created_at DESC LIMIT 50",
    ).all()
  ).results
    .filter((r) => (r.kind ?? "post") === "post")
    .map((r) => parse(r.picks, null))
    .filter(Boolean);
  const picks = { ...drawPicks(history, o.rng ?? Math.random), basis: why.basis, archive: { at, by } };
  const saved = await env.DB.prepare(
    "UPDATE tg_posts SET title = ?2, links = ?3, cover = ?4, text = ?5, picks = ?6, status = 'pending', created_at = ?7 WHERE id = ?1 AND status = 'baseline' RETURNING *",
  )
    .bind(id, p.title, JSON.stringify(p.links), p.cover, composePost(p, picks), JSON.stringify(picks), at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_archiving", { id }) };
  const n = { ref: `tg-post:${id}`, text: archiveNoteText(saved) };
  if (by === SYSTEM.addressee)
    await insertSystemNote(env, {
      author: SYSTEM.author,
      text: n.text,
      tags: `для-${SYSTEM.addressee},telegram`,
      voter: SYSTEM.voter,
      ref: n.ref,
      at,
    });
  else await notify(env, [n], { now, wake: o.wake || {} });
  return { status: 201, draft: rowOut(saved) };
}

/** Cron step: the posts feed, then the channel check. Never throws; a failure of one step does not stop the other. */
export async function tgPostsTick(env, opts = {}) {
  const o = { fetchFn: fetch, now: Date.now(), rng: Math.random, ...opts };
  const safe = (step, what) =>
    step(env, o).catch((err) => {
      // a feed that answered with a status is thrown as a code: the log line carries it with its parameters
      const why = err instanceof Refused ? `${err.code} ${JSON.stringify(err.params)}` : err?.message || err;
      console.error(`go: автопост: ${what}: ${why}`);
      return null;
    });
  return { sync: await safe(syncPosts, "фид постов"), channel: await safe(checkPublished, "сверка с каналом") };
}

/** Routes /api/tg-posts: GET — posts with status; GET ?feed=1 — the public part; POST { id, verdict, rev, reason, actor_id } — a decision; POST { revoke: true, id, reason, actor_id } — withdraw "yes" before the post goes out; POST { id, rev, text, basis, actor_id } — own post line; POST { own: true, text, basis, actor_id } — a text post without a video; POST { skip_draft: true, msg_id, reason, actor_id } — skip a Tyoma draft without a post; POST { question, options, basis, actor_id } — a poll; POST { archive: true, id, basis, actor_id } — a draft from the archive (baseline → pending). Access — api(). */
export async function handleTgPosts(request, env, url, opts = {}) {
  const now = opts.now ?? Date.now();
  if (request.method === "GET")
    return json(url.searchParams.get("feed") ? await approvedFeed(env, now) : await postsModel(env, now));
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = await request.json().catch(() => null);
  if (body?.archive === true) {
    const a = await archivePost(env, body, opts);
    return a.draft ? json({ ok: true, draft: a.draft }, a.status) : json(refused(a), a.status);
  }
  if (body?.revoke === true) {
    const v = await revoke(env, body, opts);
    return v.review
      ? json({ ok: true, review: v.review, ...(v.warning ? { warning: v.warning } : {}) }, v.status)
      : json(refused(v), v.status);
  }
  if (body?.release_tg_edit === true) {
    const l = await releaseTgEdit(env, body);
    return l.draft ? json({ ok: true, draft: l.draft }, l.status) : json(refused(l), l.status);
  }
  if (body?.skip_draft === true) {
    const k = await skipDraft(env, body, opts);
    return k.skipped ? json({ ok: true, skipped: k.skipped }, k.status) : json(refused(k), k.status);
  }
  if (body?.own === true) {
    const t = await createTextPost(env, body, opts);
    return t.draft
      ? json(
          { ok: true, draft: t.draft, author_html: t.author_html, ...(t.warning ? { warning: t.warning } : {}) },
          t.status,
        )
      : json(refused(t), t.status);
  }
  if (body && "question" in body) {
    const p = await createPoll(env, body);
    return p.draft
      ? json({ ok: true, draft: p.draft }, p.status)
      : json({ ...refused(p), ...(p.duplicate_of ? { duplicate_of: p.duplicate_of } : {}) }, p.status);
  }
  if (body && "text" in body) {
    const t = await setText(env, body, now);
    return t.draft
      ? json(
          {
            ok: true,
            draft: t.draft,
            author_html: t.author_html,
            changed: t.changed,
            ...(t.reopened ? { reopened: true } : {}),
          },
          t.status,
        )
      : json(refused(t), t.status);
  }
  const r = await decide(env, body, now);
  return r.review ? json({ ok: true, review: r.review }, r.status) : json(refused(r), r.status);
}
