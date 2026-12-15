// The channel rule "a post is judged by reactions after 24 h: 0 reactions — a bad post" (team rules, section «Сайт и Telegram») is checked by code,
// not by the roles' memory. Once an hour (the go worker's wake cron, no separate cron) the worker reads the channel feed from the social worker
// (/telegram/feed.json: posts with views and reactions) and for each new post that is at least 24 h old at the feed snapshot time and has 0
// reactions puts a note kind=note with the tag «для-audience-head» on the team board: post number, link, views, reactions. The tag wakes the addressee
// (wake.mjs → request). Once per post: the note ref "tg-zero-reactions:<post id>" under the unique index board_notes_ref.
// Posts without a view count (album parts: reactions are on the first message) are not checked; neither are those older than MAX_AGE_MS at snapshot time
// (that is not a "new post": the first run does not flood the board with old posts).
import { SOCIAL_URL } from "../../../shared/site.mjs";
import { dispatch } from "./wake.mjs";
import { insertSystemNote } from "./board.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

export const TG_REACT = {
  minAgeMs: 24 * 3_600_000, // 24 h after the post
  maxAgeMs: 72 * 3_600_000, // the channel feed refreshes at night: a three-day window catches every post in at least one snapshot older than a day
  addressee: "audience-head",
  refPrefix: "tg-zero-reactions:",
  voter: "system:board",
  author: say("board.author"),
};

/** Feed posts that need a note: at the snapshot time (fetched_at) they are one to three days old, have views, 0 reactions. A pure function. */
export function zeroReactionPosts(feed, o = TG_REACT) {
  const at = Date.parse(feed?.fetched_at ?? "");
  if (!Number.isFinite(at)) return [];
  const out = [];
  for (const p of feed?.posts || []) {
    const t = Date.parse(p?.date ?? ""),
      age = at - t;
    if (!Number.isInteger(p?.id) || !Number.isFinite(t) || age < o.minAgeMs || age > o.maxAgeMs) continue;
    if (p.views == null || !p.reactions || typeof p.reactions.total !== "number") continue;
    if (p.reactions.total === 0) out.push(p);
  }
  return out;
}

/** Note text: post number, link, views and reactions with the snapshot time — numbers from the feed, no judgement beyond the rule. */
export function zeroReactionText(p, fetchedAt) {
  // a note the worker posts on the board itself (the board speaks Russian): it says the phrase
  return say("tgreact.note_zero_reactions", {
    id: p.id,
    url: p.url || "",
    date: p.date,
    views: p.views,
    fetched_at: fetchedAt,
  });
}

/** Pass: feed → notes (INSERT OR IGNORE by ref) → a signal to the addressee for each new one. Returns the ids of created notes. Never throws. */
export async function checkTelegramReactions(env, o = {}) {
  try {
    const fetchFn = o.fetchFn || fetch,
      now = o.now ?? Date.now();
    const res = await fetchFn(`${SOCIAL_URL}/telegram/feed.json`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      console.error(`go: реакции канала: фид ${res.status}`);
      return [];
    }
    const feed = await res.json();
    const created = [];
    for (const p of zeroReactionPosts(feed)) {
      const at = new Date(now).toISOString();
      const id = await insertSystemNote(env, {
        author: TG_REACT.author,
        text: zeroReactionText(p, feed.fetched_at),
        tags: `для-${TG_REACT.addressee},telegram`,
        voter: TG_REACT.voter,
        ref: `${TG_REACT.refPrefix}${p.id}`,
        at,
      });
      if (id) created.push(id);
    }
    if (created.length)
      await dispatch(
        env,
        created.map((id) => ({ role: TG_REACT.addressee, event: "request", note: id, from: null, urgent: false })),
        o.wake || {},
      );
    return created;
  } catch (err) {
    console.error(`go: реакции канала: ${err?.message || err}`);
    return [];
  }
}
