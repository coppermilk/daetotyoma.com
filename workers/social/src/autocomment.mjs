// The channel's autocomment under a new video: the fresh-video check found a video → one comment from the channel's
// account out of the approved bank (data/comment-bank.json) → Tyoma pins it by hand (the YouTube and Instagram APIs have
// no pinning). Only pure decisions live here — what to write, whether to write at all and why not; requests to the
// networks and KV are in index.mjs.
// Publishes only when three conditions hold at once: enabled.<network> = true in the bank, the bank is not empty, the
// token has the comment right. Otherwise — dry-run: the decision and text go to the feeds_log journal, nothing goes out.
// The text of a comment is the bank's frame with a question, unless a role gave its own text for this video (the registry
// command autocomment_text): the own text of a video, then the queue "the next video of the network", then the bank.
// With no own text the bank's text waits up to HOLD_MINUTES after the video came out, so that a role has time to write one.
// The reason of a decision is a code with parameters (shared/refusal.mjs, area socialcomment: "autocomment.json" is an address
// of the worker); the line of the journal is written here, for a person, with the phrase from the catalog.
import { refuse } from "../../../shared/refusal.mjs";
import { phraseOf as said, say } from "../../../shared/phrases/refusals.mjs";

export const AUTOCOMMENT_NETWORKS = ["youtube", "instagram"];
/** The owner's comment rights: the feed does not ask for them, so as not to break its rights check (scopeOk). */
export const COMMENT_SCOPES = {
  youtube: "https://www.googleapis.com/auth/youtube.force-ssl",
  instagram: "instagram_manage_comments",
};
/** A video older than this gets no comment: turning the flag on makes nothing appear under old videos. */
export const FRESH_MAX_HOURS = 72;
const DAY = 86_400_000;
/** Without an own text the bank's comment waits this long after the video came out (counted from its publication). */
export const HOLD_MINUTES = 30;
/** An own text: no longer than this many characters (a comment, not an essay; both networks allow much more). */
export const TEXT_MAX = 500;
/** The "next video of the network" queue: at most this many own texts. */
export const QUEUE_MAX = 5;
/** Own texts for named videos kept per network (the oldest drop out first). */
export const CUSTOM_MAX = 20;
const VIDEO_ID = /^[A-Za-z0-9_-]{1,64}$/;
// control characters (newline and tab too: one line), line separators, bidi overrides, zero-width space and BOM; the joiner
// of emoji sequences stays. A lone surrogate is not text either.
const BAD_CHARS = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\u200B\uFEFF]|[\uD800-\uDFFF]/u; // in /u mode only a lone surrogate matches the last class

/** Comment text: a frame with the question in place of {q}. */
export const commentText = (frame, question) => String(frame || "{q}").replace("{q}", () => question.q);

/** The bank's frames: non-empty strings with {q}; nothing fit → the bare question. */
export const framesOf = (bank) => {
  const list = (Array.isArray(bank?.frames) ? bank.frames : []).filter(
    (f) => typeof f === "string" && f.includes("{q}"),
  );
  return list.length ? list : ["{q}"];
};

/** The frame for the next bank comment of a network: the one after the last used, so no frame repeats twice in a row (while there are two). */
export function pickFrame(bank, state = {}) {
  const frames = framesOf(bank);
  const last = Number.isInteger(state.last_frame) ? state.last_frame : -1;
  const i = (last + 1) % frames.length;
  return { i, frame: frames[i] };
}

/**
 * Checks the text a role gave: a string, trimmed, not empty, up to TEXT_MAX characters, no control characters. The text is
 * data from a role: only a checked text goes to the journal and to a network. → { ok: true, text } | { ok: false, reason }.
 */
export function checkText(raw) {
  if (typeof raw !== "string") return { ok: false, reason: refuse("socialcomment.text_empty") };
  const text = raw.trim();
  if (!text) return { ok: false, reason: refuse("socialcomment.text_empty") };
  if (BAD_CHARS.test(text)) return { ok: false, reason: refuse("socialcomment.text_chars") };
  if ([...text].length > TEXT_MAX)
    return { ok: false, reason: refuse("socialcomment.text_too_long", { max: TEXT_MAX }) };
  return { ok: true, text };
}

/**
 * Puts an own text into the network's memory. With video_id — for that video, while it has no comment (a second text for
 * the same video replaces the first); without — at the end of the "next video" queue. Returns the new memory and where the
 * text went: { ok: true, state, where: "video" | "queue", queued } | { ok: false, reason }.
 */
export function addText(state = {}, { network, text, video_id }, at) {
  if (!AUTOCOMMENT_NETWORKS.includes(network))
    return { ok: false, reason: refuse("socialcomment.network_unsupported", { network: String(network) }) };
  const checked = checkText(text);
  if (!checked.ok) return checked;
  if (video_id != null && video_id !== "") {
    if (typeof video_id !== "string" || !VIDEO_ID.test(video_id))
      return { ok: false, reason: refuse("socialcomment.text_video_id") };
    if (state.done?.[video_id])
      return { ok: false, reason: refuse("socialcomment.text_commented", { at: state.done[video_id].at }) };
    const custom = { ...(state.custom || {}), [video_id]: { text: checked.text, at } };
    const keep = Object.entries(custom)
      .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
      .slice(0, CUSTOM_MAX);
    return {
      ok: true,
      where: "video",
      queued: (state.queue || []).length,
      state: { ...state, custom: Object.fromEntries(keep) },
    };
  }
  const queue = Array.isArray(state.queue) ? state.queue : [];
  if (queue.some((x) => x.text === checked.text)) return { ok: false, reason: refuse("socialcomment.text_duplicate") };
  if (queue.length >= QUEUE_MAX)
    return { ok: false, reason: refuse("socialcomment.text_queue_full", { max: QUEUE_MAX }) };
  return {
    ok: true,
    where: "queue",
    queued: queue.length + 1,
    state: { ...state, queue: [...queue, { text: checked.text, at }] },
  };
}

/** The own text for a video: its own first, then the head of the queue; none → null. */
export function ownText(state = {}, videoId) {
  const mine = state.custom?.[videoId]?.text;
  if (typeof mine === "string" && mine) return { text: mine, source: "video" };
  const head = Array.isArray(state.queue) ? state.queue[0]?.text : null;
  if (typeof head === "string" && head) return { text: head, source: "queue" };
  return null;
}

/** Bank questions fit to be used: non-empty, numbered. */
const questionsOf = (bank) =>
  (Array.isArray(bank?.questions) ? bank.questions : []).filter(
    (x) => x && Number.isInteger(x.n) && typeof x.q === "string" && x.q.trim(),
  );

/**
 * Picks a question for a network: no question repeats more often than once in repeat_days days (per network — each has
 * its own used memory). First the never-used ones in bank order, then the long-used ones (oldest first). None fit → null.
 * used — { [n]: ISO time of the last comment }.
 */
export function pickQuestion(bank, used = {}, now = Date.now()) {
  const days = Number(bank?.repeat_days) > 0 ? Number(bank.repeat_days) : 30;
  const free = questionsOf(bank).filter((x) => !used[x.n] || now - Date.parse(used[x.n]) >= days * DAY);
  if (!free.length) return null;
  const fresh = free.filter((x) => !used[x.n]);
  if (fresh.length) return fresh[0];
  return free.sort((a, b) => Date.parse(used[a.n]) - Date.parse(used[b.n]))[0];
}

/**
 * Decision for one video. state — the network's memory in KV: { done: { [videoId]: { at, n?, frame?, source } }, used: { [n]: at },
 * last_frame, queue: [{ text, at }], custom: { [videoId]: { text, at } }, waiting: { [videoId]: at } }.
 * canComment — whether the token has the comment right (null — unknown, which means no). maxAgeHours — video age, older
 * is skipped; a publication date that did not parse is skipped too: we publish only under a video known to be fresh.
 * holdMinutes — how long after the video came out the bank's text waits for a role's own text (0 — does not wait).
 * Returns { action: "post" | "dry-run" | "skip" | "wait", reason, source?, question?, frame?, text? } — "post" only with the flag on
 * and the right; "wait" — the bank would post, but the own text is still awaited. source: video (own text of the video) ·
 * queue (own text, the next video of the network) · bank. The reason is a code with parameters: { error, params }.
 */
export function decide({
  network,
  bank,
  state = {},
  video,
  canComment,
  now = Date.now(),
  maxAgeHours = FRESH_MAX_HOURS,
  holdMinutes = HOLD_MINUTES,
}) {
  if (!AUTOCOMMENT_NETWORKS.includes(network))
    return { action: "skip", reason: refuse("socialcomment.network_unsupported", { network }) };
  if (!video?.id) return { action: "skip", reason: refuse("socialcomment.no_video_id") };
  if (state.done?.[video.id])
    return { action: "skip", reason: refuse("socialcomment.already_commented", { at: state.done[video.id].at }) };
  const published = Date.parse(video.published_at || "");
  if (!Number.isFinite(published))
    return {
      action: "skip",
      reason: refuse("socialcomment.no_published_at", { published_at: JSON.stringify(video.published_at ?? null) }),
    };
  if (now - published > maxAgeHours * 3600_000)
    return { action: "skip", reason: refuse("socialcomment.too_old", { hours: maxAgeHours }) };
  const own = ownText(state, video.id);
  let picked = { source: "bank" };
  if (own) picked = { source: own.source, text: own.text };
  else {
    if (!questionsOf(bank).length) return { action: "skip", reason: refuse("socialcomment.bank_empty") };
    const question = pickQuestion(bank, state.used || {}, now);
    if (!question)
      return { action: "skip", reason: refuse("socialcomment.questions_used", { days: bank.repeat_days || 30 }) };
    const { i, frame } = pickFrame(bank, state);
    picked = { source: "bank", question, frame: i, text: commentText(frame, question) };
  }
  if (bank?.enabled?.[network] !== true)
    return { action: "dry-run", reason: refuse("socialcomment.disabled", { network }), ...picked };
  if (!canComment)
    return {
      action: "dry-run",
      reason: refuse("socialcomment.no_scope", {
        scope: COMMENT_SCOPES[network],
        login: `/login/${network}${network === "youtube" ? "?comments=1" : ""}`,
      }),
      ...picked,
    };
  const left = Math.ceil((published + holdMinutes * 60_000 - now) / 60_000);
  if (!own && left > 0)
    return {
      action: "wait",
      reason: refuse("socialcomment.waiting_text", { minutes: holdMinutes, left }),
      source: "bank",
    };
  return { action: "post", reason: refuse("socialcomment.post_ready"), ...picked };
}

/**
 * Memory after a published comment: the video marked (with where the text came from), a bank question with its time and frame,
 * an own text taken off the queue or off the video. Dry-run does not touch memory. The other fields stay as they are.
 * decision — what decide() returned for the video.
 */
export function remember(state = {}, videoId, decision, at, extra = {}) {
  const { source = "bank", question = null, frame = null } = decision || {};
  const next = {
    ...state,
    done: {
      ...(state.done || {}),
      [videoId]: { at, source, ...(question ? { n: question.n } : {}), ...(frame != null ? { frame } : {}), ...extra },
    },
  };
  if (question) next.used = { ...(state.used || {}), [question.n]: at };
  if (frame != null) next.last_frame = frame;
  if (source === "queue") {
    const queue = Array.isArray(state.queue) ? [...state.queue] : [];
    const k = queue.findIndex((x) => x.text === decision.text);
    if (k >= 0) queue.splice(k, 1);
    next.queue = queue;
  }
  if (source === "video" && state.custom)
    next.custom = Object.fromEntries(Object.entries(state.custom).filter(([id]) => id !== videoId));
  return clearWait(next, videoId);
}

/** The video is waiting for an own text since `at` (the first time only: the moment is not moved). */
/** How many of the latest commented videos the status shows. */
export const RECENT_MAX = 10;

/** The latest commented videos of a network, newest first: which video, when, where the text came from (video — an own text for that video,
 *  queue — an own text for the next video, bank — a question from the bank with its number and frame). The comment's own id stays in the memory. */
export function recent(state = {}, max = RECENT_MAX) {
  return Object.entries(state.done || {})
    .map(([id, d]) => ({
      id,
      at: d.at ?? null,
      source: d.source ?? "bank", // the default of remember(): a record without a source was a bank question
      ...(d.n != null ? { n: d.n } : {}),
      ...(d.frame != null ? { frame: d.frame } : {}),
    }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, max);
}

export const markWait = (state = {}, videoId, at) =>
  state.waiting?.[videoId] ? state : { ...state, waiting: { ...(state.waiting || {}), [videoId]: at } };

/** The video no longer waits (commented, skipped, too old). */
export function clearWait(state = {}, videoId) {
  if (!state.waiting?.[videoId]) return state;
  const { [videoId]: _, ...rest } = state.waiting;
  return { ...state, waiting: rest };
}

/** A feeds_log journal line (platform: autocomment) for a decision. error: the network's words or our refusal ({ error, params }). */
export function logEntry({ network, video, decision, at, error = null, source = "fresh" }) {
  // the line is put together here from phrases of the catalog: the mode, the text with its question, the reason
  const mode = error
    ? say("socialcomment.mode_error")
    : decision.action === "post"
      ? say("socialcomment.mode_posted")
      : decision.action === "dry-run"
        ? say("socialcomment.mode_dry_run")
        : decision.action === "wait"
          ? say("socialcomment.mode_waiting")
          : say("socialcomment.mode_skipped");
  const where = video?.url || video?.id || "?";
  const question = decision.text
    ? ` · ${
        decision.question
          ? say("socialcomment.note_question", { text: decision.text, question: decision.question.n })
          : say("socialcomment.note_own", {
              text: decision.text,
              source:
                decision.source === "video"
                  ? say("socialcomment.source_video")
                  : decision.source === "queue"
                    ? say("socialcomment.source_queue")
                    : say("socialcomment.source_bank"),
            })
      }`
    : "";
  const note = `${network} · ${where} · ${mode}${question} · ${said(decision.reason)}`;
  return {
    at,
    platform: "autocomment",
    source,
    ok: !error,
    items: decision.action === "post" && !error ? 1 : 0,
    note,
    ...(error ? (typeof error === "object" ? error : { error }) : {}),
  };
}
