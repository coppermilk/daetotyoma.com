// The channel's autocomment under a new video: the fresh-video check found a video → one comment from the channel's
// account out of the approved bank (data/comment-bank.json) → Tyoma pins it by hand (the YouTube and Instagram APIs have
// no pinning). Only pure decisions live here — what to write, whether to write at all and why not; requests to the
// networks and KV are in index.mjs.
// Publishes only when three conditions hold at once: enabled.<network> = true in the bank, the bank is not empty, the
// token has the comment right. Otherwise — dry-run: the decision and text go to the feeds_log journal, nothing goes out.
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

/** Comment text: the bank's frame with the question in place of {q}. */
export const commentText = (bank, question) => String(bank?.frame || "{q}").replace("{q}", question.q);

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
 * Decision for one video. state — the network's memory in KV: { done: { [videoId]: { at, n, mode } }, used: { [n]: at } }.
 * canComment — whether the token has the comment right (null — unknown, which means no). maxAgeHours — video age, older
 * is skipped; a publication date that did not parse is skipped too: we publish only under a video known to be fresh.
 * Returns { action: "post" | "dry-run" | "skip", reason, question?, text? } — "post" only with the flag on and the right.
 * The reason is a code with parameters: { error, params } (the phrase is in the catalog).
 */
export function decide({
  network,
  bank,
  state = {},
  video,
  canComment,
  now = Date.now(),
  maxAgeHours = FRESH_MAX_HOURS,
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
  if (!questionsOf(bank).length) return { action: "skip", reason: refuse("socialcomment.bank_empty") };
  const question = pickQuestion(bank, state.used || {}, now);
  if (!question)
    return { action: "skip", reason: refuse("socialcomment.questions_used", { days: bank.repeat_days || 30 }) };
  const text = commentText(bank, question);
  if (bank?.enabled?.[network] !== true)
    return { action: "dry-run", reason: refuse("socialcomment.disabled", { network }), question, text };
  if (!canComment)
    return {
      action: "dry-run",
      reason: refuse("socialcomment.no_scope", {
        scope: COMMENT_SCOPES[network],
        login: `/login/${network}${network === "youtube" ? "?comments=1" : ""}`,
      }),
      question,
      text,
    };
  return { action: "post", reason: refuse("socialcomment.post_ready"), question, text };
}

/** Memory after a published comment: the video marked, the question with its time. Dry-run does not touch memory. */
export function remember(state = {}, videoId, question, at, extra = {}) {
  return {
    done: { ...(state.done || {}), [videoId]: { at, n: question.n, ...extra } },
    used: { ...(state.used || {}), [question.n]: at },
  };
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
        : say("socialcomment.mode_skipped");
  const where = video?.url || video?.id || "?";
  const question = decision.text
    ? ` · ${say("socialcomment.note_question", { text: decision.text, question: decision.question.n })}`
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
