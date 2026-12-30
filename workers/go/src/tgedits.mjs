// Edits of our own published announcements without the site team lead: Tyoma or a role granted
// tgedit.edit (own — posts published on its "yes") sets an edit of the first line of a channel post published on its "yes" (tg_posts: status yes, published_at). An edit is one package
// action=edit; the worker checks it against the post text, and the /tgedit.json feed adds it to the build packages (functions/_lib/commands.mjs,
// the tgedit command); the minion2 engine runs it by the same rules as a package from a PR. No deletions, no others' posts and no manual
// "publish" here: one action, rights only by grant. A Tyoma post or another channel post that is not among the approved ones
// (a general solution, not a version history) is edited with the same action by channel post number: the text is taken from the
// channel snapshot, the right is grant tgedit.edit in scope all.
import { STYLE, plainOf } from "../../../shared/tgpost.mjs";
import { checkAuthorLine, checkBasis, checkDuration, italicRanges } from "../../../shared/tgtext.mjs";
import {
  LINK_TO,
  LINK_TO_LIMIT,
  ABOUT_LIMIT,
  PIN_STATES,
  DM_LIMIT,
  DM_PER_DAY,
  DM_TO,
} from "../../../shared/tgedit.mjs";
import { LINK_DOMAIN } from "../../../shared/site.mjs";
import { tagsInAuthorText } from "../../../shared/tgmarkup.mjs";
/** An edit of a published post changes a piece of the first line only: at most three emoji in it (the whole post text has its own limit). */
export const LINE_EMOJI_MAX = 3;
import { TEXT_LIMIT, markPublishedNow, listed, readChannel } from "./tgposts.mjs";
import { mayAct } from "./grants.mjs";
import { lastDmFile } from "./inbox.mjs";
import { US, lastWord } from "../../../shared/dm.mjs";
import { refusal } from "../../../shared/grants.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

/** How many edits of one post can be set and how long a package stays in the feed. */
export const EDITS_PER_POST = 10;
export const FEED_DAYS = 30;
export const FEED_LIMIT = 100;
/** draft_id of an edit of a channel post that has no approved post (by channel post number, the text from the channel snapshot). */
export const CHANNEL_DRAFT = "channel";

export const TG_EDITS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS tg_edits (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, post INTEGER NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL, basis TEXT NOT NULL, by TEXT NOT NULL, created_at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS tg_edits_draft ON tg_edits (draft_id, created_at)",
  "CREATE INDEX IF NOT EXISTS tg_edits_at ON tg_edits (created_at, id)",
  "CREATE INDEX IF NOT EXISTS tg_edits_post ON tg_edits (post, created_at)",
];
/** A column added after the table (schema.mjs, LATE_COLUMNS): the address the edit links to (link_to); empty — an ordinary text edit. */
export const TG_EDITS_EXTRA = ["link_to TEXT", "action TEXT"];
/** Actions that are not text edits: pinning an existing post (pin, new — on|off) and replacing the channel description (about, post 0). Older rows have an empty action — that is edit. */
export const OTHER_ACTIONS = ["pin", "about", "dm"];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const parse = (s, fallback) => {
  try {
    return JSON.parse(s) ?? fallback;
  } catch {
    return fallback;
  }
};
const TAG = /<tg-emoji emoji-id="(\d{1,20})">([^<>]{1,16})<\/tg-emoji>/g;
const unescape = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Post text by characters: { text, prot } — prot[i] is true if the character belongs to a premium emoji (the engine does not touch them, an edit that
 *  touches them is skipped). markup — the post text with markup (tg_posts.text, <a> links are stripped) or a string with tags. */
export function cellsOf(markup, escaped = true) {
  let text = "",
    prot = [];
  const add = (s, p) => {
    text += s;
    for (let i = 0; i < s.length; i++) prot.push(p);
  };
  const body = String(markup ?? "").replace(/<\/?a\b[^>]*>/g, "");
  let at = 0;
  for (const m of body.matchAll(TAG)) {
    const before = body.slice(at, m.index);
    add(escaped ? unescape(before) : before, false);
    add(escaped ? unescape(m[2]) : m[2], true);
    at = m.index + m[0].length;
  }
  const rest = body.slice(at);
  add(escaped ? unescape(rest) : rest, false);
  return { text, prot };
}

/** Where old occurs in the text (overlaps included). */
function hits(text, old) {
  const out = [];
  for (let i = text.indexOf(old); i >= 0; i = text.indexOf(old, i + 1)) out.push(i);
  return out;
}

/** Apply an edit to the characters: old is already checked (one occurrence). */
function apply(cells, old, next) {
  const [i] = hits(cells.text, old);
  if (i === undefined || hits(cells.text, old).length !== 1) return cells; // an earlier edit did not apply: the engine will skip it too
  const fresh = cellsOf(italicRanges(next).text, false); // {i}…{/i} marks are not post text
  return {
    text: cells.text.slice(0, i) + fresh.text + cells.text.slice(i + old.length),
    prot: [...cells.prot.slice(0, i), ...fresh.prot, ...cells.prot.slice(i + old.length)],
  };
}

/** Post edits from build packages (data/tgedit/*.json, feed order): { post, old, new }[] → only edits of this post with a text old.
 *  Build packages live in the site's static files, the worker cannot see them, so the tgedit_edit command sends them in the request body (built). */
export function builtEditsOf(raw, post) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, FEED_LIMIT * 10)
    .filter(
      (e) =>
        e &&
        typeof e === "object" &&
        e.post === post &&
        (e.action === undefined || e.action === "edit") &&
        typeof e.old === "string" &&
        e.old &&
        typeof e.new === "string" &&
        e.old.length <= TEXT_LIMIT * 2 &&
        e.new.length <= TEXT_LIMIT * 2,
    )
    .map((e) => ({ old: e.old, new: e.new }));
}

/** Edit link address: one https address of the site — the site itself or its subdomain (short links network.daetotyoma.com and pages). → a refusal code or null. */
export function checkLinkTo(url) {
  if (typeof url !== "string" || url.length > LINK_TO_LIMIT || !LINK_TO.test(url))
    return refuse("tgedits.link_invalid");
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return refuse("tgedits.link_invalid");
  }
  if (host !== LINK_DOMAIN && !host.endsWith(`.${LINK_DOMAIN}`))
    return refuse("tgedits.link_host", { domain: LINK_DOMAIN });
  return null;
}

const oneLine = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);

/** Edit checks against the post text (a pure function, no database): a refusal as a code { error, params } (shared/refusal.mjs) or { ok: true }. cells — the post text with earlier edits.
 *  The old piece — exactly once, wholly inside the first line after "@da_eto_tyoma " (for a channel post by number, anywhere, — in any one line) and clear of premium emoji; the new one — an author line
 *  by the post_text rules (emoji only from the set, no ⬇️, at most LINE_EMOJI_MAX), no angle brackets outside tags. */
export function checkEdit(cells, old, next, { anywhere = false, link = "" } = {}) {
  // old-style posts begin with "@da_eto_tyoma ": the edit goes after it; in new-style posts the first line is the whole title
  const legacy = `${plainOf(STYLE.author)} `;
  const head = !anywhere && cells.text.startsWith(legacy) ? legacy.length : 0;
  if (!old) return refuse("tgedits.old_required");
  if (old.length > TEXT_LIMIT) return refuse("tgedits.old_too_long", { max: TEXT_LIMIT });
  if (/[\r\n]/.test(old)) return refuse("tgedits.old_multiline");
  if (!next) return refuse("tgedits.new_required");
  if (next.length > TEXT_LIMIT) return refuse("tgedits.new_too_long", { max: TEXT_LIMIT });
  if (/[\r\n]/.test(next)) return refuse("tgedits.new_multiline");
  if (next === old && !link) return refuse("tgedits.new_same");
  if (link) {
    const bad = checkLinkTo(link);
    if (bad) return bad;
    if (next.includes("<tg-emoji")) return refuse("tgedits.link_emoji");
  }
  // italic is an entity over plain words: offsets would not agree with <tg-emoji> tags, and a link entity cannot share the words
  if (italicRanges(next).ranges.length && (link || next.includes("<tg-emoji")))
    return refuse("tgedits.italic_combined");
  const rules = checkAuthorLine(next, LINE_EMOJI_MAX, { tags: false }); // tags are refused below by this module's own rule
  const bad = [...rules.errors, ...checkDuration(next)];
  if (bad.length) return listed("tgedits.new_rules", bad);
  if (/[<>]/.test(next.replace(TAG, ""))) return refuse("tgedits.new_angle_brackets");
  // the engine takes new as plain text: an HTML code (&lt;, &amp;) would stay in the post as letters (defect 687)
  const typed = tagsInAuthorText(next);
  if (typed.entities.length) return refuse("tgedits.new_entity", { entity: typed.entities[0] });
  const found = hits(cells.text, old);
  if (found.length !== 1)
    return found.length ? refuse("tgedits.old_repeated", { count: found.length }) : refuse("tgedits.old_not_found");
  const [i] = found;
  const lineEnd = cells.text.indexOf("\n") < 0 ? cells.text.length : cells.text.indexOf("\n");
  if (!anywhere && (i < head || i + old.length > lineEnd)) return refuse("tgedits.old_outside_first_line");
  if (cells.prot.slice(i, i + old.length).some(Boolean)) return refuse("tgedits.old_touches_emoji");
  return { ok: true, at: i };
}

/** Who edits: Tyoma (admin) always; others need grant tgedit.edit — own for posts published on their "yes" (tg_posts.by), all for any
 *  (and for any channel post by number: it has no author role). Rights by role kind give nothing: without a grant — a refusal code with a reason
 *  and a ready request (shared/grants.mjs, refusal). */
async function tgEditDenied(env, by, scope, action = "tgedit.edit") {
  if (by === "admin") return null;
  const verdict = await mayAct(env, by, action, { scope });
  if (verdict.ok) return null;
  const role = await env.DB.prepare("SELECT id, name, reports_to FROM team_roles WHERE id = ?1").bind(by).first();
  return {
    status: 403,
    ...refusal({
      role: role || { id: by },
      action,
      scope,
      why: verdict.why,
      boss: role?.reports_to || null,
    }),
  };
}

/** Save an edit against the post text (the shared tail of both paths): basis, at most EDITS_PER_POST edits, old/new checked against the text with applied edits,
 *  a write to tg_edits. cells — the post text; fresh — only edits set after this mark (for a channel post by number the text comes from the channel snapshot,
 *  which already carries what the engine applied: an edit older than the mark is not applied a second time, after it — the engine's dry check). */
async function place(env, { by, draft, post, cells, input, now, anywhere = false, builtSkip = false, since = null }) {
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const old = String(input?.old ?? ""),
    link = String(input?.link_to ?? "").trim(),
    // a link on words without replacing the text: new not passed — the words stay the same
    next = String(input?.new ?? "") || (link ? old : "");
  const earlier = (
    await env.DB.prepare(
      "SELECT old, new, created_at FROM tg_edits WHERE post = ?1 AND action IS NULL ORDER BY created_at, id",
    )
      .bind(post)
      .all()
  ).results;
  if (earlier.length >= EDITS_PER_POST)
    return { status: 429, ...refuse("tgedits.too_many_edits", { max: EDITS_PER_POST }) };
  // earlier edits of the post count as applied: one that did not apply is skipped by the engine, then this one is skipped too, and that is visible in tgedit.
  // Order as in the /tgedit.json feed: build packages first (by package number), then edits from tg_edits by time
  if (!builtSkip) for (const e of builtEditsOf(input?.built, post)) cells = apply(cells, e.old, e.new);
  for (const e of earlier) if (since === null || e.created_at > since) cells = apply(cells, e.old, e.new);
  const checked = checkEdit(cells, old, next, { anywhere, link });
  if (checked.error) return { status: 400, ...checked };
  return insertEdit(env, { draft, post, old, next, basis: why.basis, by, now, link });
}

/** Write a row to tg_edits under a free id "seconds-self": { status: 201, edit } or 409 if the ids are taken. action — pin/about; empty for a text edit. */
async function insertEdit(env, { draft, post, old, next, basis, by, now, link = "", action = null }) {
  const at = new Date(now).toISOString();
  const sec = Math.floor(now / 1000);
  for (let n = 0; n < 5; n++) {
    const id = `${sec}-self${n ? `-${n + 1}` : ""}`;
    const saved = await env.DB.prepare(
      "INSERT INTO tg_edits (id, draft_id, post, old, new, basis, by, created_at, link_to, action) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT (id) DO NOTHING RETURNING id",
    )
      .bind(id, draft, post, old, next, basis, by, at, link || null, action)
      .first();
    if (saved)
      return {
        status: 201,
        edit: {
          id,
          draft_id: draft,
          post,
          old,
          new: next,
          basis,
          by,
          at,
          ...(link ? { link_to: link } : {}),
          ...(action ? { action } : {}),
        },
      };
  }
  return { status: 409, ...refuse("tgedits.id_taken") };
}

/** Pin an existing channel post or unpin it: input.post — the channel post number, input.state — on | off. Right — grant tg.pin (scope all);
 *  the post must be in the channel snapshot. Goes as an action=pin package; the minion2 engine applies it once, rollback — the same with the opposite state. */
async function addPin(env, input, by, now, o) {
  const denied = await tgEditDenied(env, by, "all", "tg.pin");
  if (denied) return denied;
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const post = Number(input?.post);
  if (input?.post == null || input.post === "" || !Number.isInteger(post) || post <= 0)
    return { status: 400, ...refuse("tgedits.channel_post_required") };
  const state = String(input?.state ?? "");
  if (!PIN_STATES.includes(state))
    return { status: 400, ...refuse("tgedits.pin_state", { states: PIN_STATES.join(", ") }) };
  const { channel, down } = await readChannel(o.fetchFn ?? fetch);
  if (down) return { status: 502, ...down };
  if (!(channel?.posts || []).some((p) => p?.id === post))
    return { status: 404, ...refuse("tgedits.channel_post_missing", { post }) };
  const earlier = await env.DB.prepare("SELECT COUNT(*) AS n FROM tg_edits WHERE post = ?1 AND action = 'pin'")
    .bind(post)
    .first();
  if ((earlier?.n ?? 0) >= EDITS_PER_POST)
    return { status: 429, ...refuse("tgedits.too_many_edits", { max: EDITS_PER_POST }) };
  return insertEdit(env, {
    draft: CHANNEL_DRAFT,
    post,
    old: "",
    next: state,
    basis: why.basis,
    by,
    now,
    action: "pin",
  });
}

/** Replace the channel description whole: input.old — the current description exactly (the engine checks it against the live description; the channel snapshot has no description), input.new — the new one, up to ABOUT_LIMIT characters
 *  of plain text (Telegram does not accept premium emoji in a description, so the channel rule about them does not apply here). Right — grant tg.about (scope all). Rollback — a package with old and new swapped. */
async function addAbout(env, input, by, now) {
  const denied = await tgEditDenied(env, by, "all", "tg.about");
  if (denied) return denied;
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const old = String(input?.old ?? ""),
    next = String(input?.new ?? "");
  if (!old) return { status: 400, ...refuse("tgedits.about_old_required") };
  if (!next) return { status: 400, ...refuse("tgedits.new_required") };
  if (next.length > ABOUT_LIMIT) return { status: 400, ...refuse("tgedits.about_too_long", { max: ABOUT_LIMIT }) };
  if (old.length > ABOUT_LIMIT) return { status: 400, ...refuse("tgedits.about_old_too_long", { max: ABOUT_LIMIT }) };
  if (next === old) return { status: 400, ...refuse("tgedits.new_same") };
  if (/<\/?tg-emoji|emoji-id=/.test(next)) return { status: 400, ...refuse("tgedits.about_markup") };
  const earlier = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM tg_edits WHERE post = 0 AND action = 'about'",
  ).first();
  if ((earlier?.n ?? 0) >= EDITS_PER_POST)
    return { status: 429, ...refuse("tgedits.too_many_edits", { max: EDITS_PER_POST }) };
  return insertEdit(env, { draft: CHANNEL_DRAFT, post: 0, old, next, basis: why.basis, by, now, action: "about" });
}

/** Who wrote last in the chat with an addressee, as far as the site knows: the conversation of the newest tg-dm-replies file (both sides,
 *  Tyoma's own messages in Telegram among them) and the newest tg_dm of the journal, which may still be on its way. → { from, at } or null. */
async function lastInChat(env, to) {
  const name = to.toLowerCase();
  const queued = await env.DB.prepare(
    "SELECT created_at FROM tg_edits WHERE post = 0 AND action = 'dm' AND lower(old) = ?1 ORDER BY created_at DESC LIMIT 1",
  )
    .bind(name)
    .first();
  const file = await lastDmFile(env);
  return lastWord(file?.body ?? null, name, queued?.created_at ?? null);
}

/** One private message from the userbot account: input.to — the addressee (@username), input.text — plain text up to DM_LIMIT. Right — grant tg.dm (scope all), at most DM_PER_DAY per role in 24 hours
 *  (rows of tg_edits are the journal: to whom, when, text, by whom). A sent message cannot be taken back, so the limit counts requests, not deliveries.
 *  A chat where the last word is ours and nobody answered takes no second message by itself: the same thing was sent twice when a role did not see
 *  that Tyoma, or another role, had already answered. input.followup === true says the role has read the conversation and writes a new message. */
async function addDm(env, input, by, now) {
  const denied = await tgEditDenied(env, by, "all", "tg.dm");
  if (denied) return denied;
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const to = String(input?.to ?? "").trim(),
    text = String(input?.text ?? "");
  if (!DM_TO.test(to)) return { status: 400, ...refuse("tgedits.dm_to") };
  if (!text.trim()) return { status: 400, ...refuse("tgedits.new_required") };
  if (text.length > DM_LIMIT) return { status: 400, ...refuse("tgedits.dm_too_long", { max: DM_LIMIT }) };
  if (/<\/?tg-emoji|emoji-id=|<a\b/i.test(text)) return { status: 400, ...refuse("tgedits.dm_markup") };
  if (input?.followup !== true) {
    const last = await lastInChat(env, to);
    if (last?.from === US) return { status: 409, ...refuse("tgedits.dm_last_is_ours", { to, at: last.at ?? "" }) };
  }
  const since = new Date(now - 86_400_000).toISOString();
  const today = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM tg_edits WHERE action = 'dm' AND by = ?1 AND created_at >= ?2",
  )
    .bind(by, since)
    .first();
  if ((today?.n ?? 0) >= DM_PER_DAY) return { status: 429, ...refuse("tgedits.dm_limit", { max: DM_PER_DAY }) };
  return insertEdit(env, {
    draft: CHANNEL_DRAFT,
    post: 0,
    old: to,
    next: text,
    basis: why.basis,
    by,
    now,
    action: "dm",
  });
}

/** Edit of a channel post by number: the post is not among the approved ones (a Tyoma post, someone else's announcement), the text comes from the social worker's channel snapshot.
 *  Right — grant tgedit.edit in scope all (such a post has no author role); edits any one line of the post, a poll post is not editable. */
async function addChannelEdit(env, input, by, now, o) {
  const denied = await tgEditDenied(env, by, "all");
  if (denied) return denied;
  const post = Number(input?.post);
  if (input?.post == null || input.post === "" || !Number.isInteger(post) || post <= 0)
    return { status: 400, ...refuse("tgedits.channel_post_required") };
  const { channel, down } = await readChannel(o.fetchFn ?? fetch);
  if (down) return { status: 502, ...down };
  const found = (channel?.posts || []).find((p) => p?.id === post);
  if (!found) return { status: 404, ...refuse("tgedits.channel_post_missing", { post }) };
  if (found.poll) return { status: 400, ...refuse("tgedits.channel_is_poll", { post }) };
  // the snapshot text is as the reader sees it, without markup: premium emoji cannot be told apart in it (the engine does not touch them and skips an edit that touches them)
  const text = String(found.text ?? "");
  const cells = { text, prot: Array.from({ length: text.length }, () => false) };
  return place(env, {
    by,
    draft: CHANNEL_DRAFT,
    post,
    cells,
    input,
    now,
    anywhere: true,
    builtSkip: true,
    since: typeof channel?.fetched_at === "string" ? channel.fetched_at : new Date(0).toISOString(),
  });
}

/** Save an edit: checks in order — who, whose post, the right piece. → { status, edit } or { status, error, params } — a refusal
 *  as a code; a rights refusal (tgEditDenied) also carries a ready request (request), as shared/grants.mjs builds them. Without an id — a channel post by number (addChannelEdit). */
export async function addEdit(env, input, now = Date.now(), o = {}) {
  const by = String(input?.actor_id ?? "");
  if (input?.action === "pin") return addPin(env, input, by, now, o);
  if (input?.action === "about") return addAbout(env, input, by, now);
  if (input?.action === "dm") return addDm(env, input, by, now);
  const draft = String(input?.id ?? "");
  if (!draft) return addChannelEdit(env, input, by, now, o);
  let row = await env.DB.prepare(
    "SELECT id, text, links, decided_at, status, by, published_at, channel_posts, kind FROM tg_posts WHERE id = ?1",
  )
    .bind(draft)
    .first();
  if (!row || row.status !== "yes") return { status: 404, ...refuse("tgedits.not_approved", { id: draft }) };
  const denied = await tgEditDenied(env, by, row.by === by ? "own" : "all");
  if (denied) return denied;
  if (row.kind === "poll") return { status: 400, ...refuse("tgedits.is_poll", { id: draft }) };
  if (!row.published_at) row = await markPublishedNow(env, row, { ...o, now }); // published, but the pass has not marked it yet: check against the channel snapshot now
  if (!row.published_at) return { status: 409, ...refuse("tgedits.not_published", { id: draft }) };
  const channel = parse(row.channel_posts, []).filter(Number.isInteger);
  const post =
    input?.post == null || input.post === "" ? (channel.length === 1 ? channel[0] : null) : Number(input.post);
  if (!Number.isInteger(post) || !channel.includes(post))
    return {
      status: 400,
      ...(channel.length
        ? refuse("tgedits.post_invalid", { posts: channel.join(", ") })
        : refuse("tgedits.post_invalid_none")),
    };
  return place(env, { by, draft, post, cells: cellsOf(row.text), input, now });
}

const rowOut = (r) => ({
  id: r.id,
  draft_id: r.draft_id,
  post: r.post,
  old: r.old,
  new: r.new,
  basis: r.basis,
  by: r.by,
  at: r.created_at,
  ...(r.link_to ? { link_to: r.link_to } : {}),
  ...(r.action ? { action: r.action } : {}),
});

/** The package edit from a tg_edits row: pin and about — as the engine reads them (pin has no old), older rows — edit. */
function feedItem(r) {
  if (r.action === "pin") return { post: r.post, action: "pin", new: r.new };
  if (r.action === "about") return { post: 0, action: "about", old: r.old, new: r.new };
  if (r.action === "dm") return { post: 0, action: "dm", old: r.old, new: r.new };
  const { text, ranges } = italicRanges(r.new); // the engine gets plain words plus italic entities, never marks
  return {
    post: r.post,
    action: "edit",
    old: r.old,
    new: text,
    ...(ranges.length ? { italic: ranges } : {}),
    ...(r.link_to ? { link_to: r.link_to } : {}),
  };
}

/** The "why" line of a package: pin and description have their own phrase, an edit of a channel post by number its own, an edit of our own announcement its own. */
function whyOf(r) {
  const basis = oneLine(r.basis, 160);
  if (r.action === "pin") return say("tgedits.why_pin", { post: r.post, basis });
  if (r.action === "about") return say("tgedits.why_about", { basis });
  if (r.action === "dm") return say("tgedits.why_dm", { to: r.old, basis });
  if (r.draft_id === CHANNEL_DRAFT) return say("tgedits.why_channel", { post: r.post, basis });
  return say("tgedits.why_own", { draft: r.draft_id, post: r.post, basis });
}

/** Packages for /tgedit.json: one package per edit, for the last FEED_DAYS days (the engine does not repeat what is done — apply_once). */
export async function editsFeed(env, now = Date.now()) {
  const since = new Date(now - FEED_DAYS * 86_400_000).toISOString();
  const rows = (
    await env.DB.prepare("SELECT * FROM tg_edits WHERE created_at >= ?1 ORDER BY created_at, id LIMIT ?2")
      .bind(since, FEED_LIMIT)
      .all()
  ).results;
  return rows.map((r) => ({
    id: r.id,
    author: r.by,
    why: whyOf(r),
    edits: [feedItem(r)],
  }));
}

/** Routes /api/tg-edits: GET — { packages, edits } (packages for the feed and the log with the basis for FEED_DAYS days); POST { id, post, old, new, link_to, basis, actor_id } — an edit. Access — api(). */
export async function handleTgEdits(request, env) {
  if (request.method === "GET") {
    const since = new Date(Date.now() - FEED_DAYS * 86_400_000).toISOString();
    const log = (
      await env.DB.prepare("SELECT * FROM tg_edits WHERE created_at >= ?1 ORDER BY created_at DESC, id DESC LIMIT ?2")
        .bind(since, FEED_LIMIT)
        .all()
    ).results;
    return json({
      packages: await editsFeed(env),
      edits: log.map(rowOut),
      limits: { per_post: EDITS_PER_POST, emoji: LINE_EMOJI_MAX },
    });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const r = await addEdit(env, await request.json().catch(() => null));
  return r.edit
    ? json({ ok: true, edit: r.edit }, r.status)
    : json(
        {
          // a refusal of ours is a code with parameters (and the listed problems); the one about rights comes with a request
          error: r.error,
          ...(r.params ? { params: r.params } : {}),
          ...(r.problems ? { problems: r.problems } : {}),
          ...(r.request ? { request: r.request } : {}),
        },
        r.status,
      );
}
