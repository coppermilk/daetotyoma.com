// Autopost approval without the board. The minion2 userbot puts its post drafts into
// outbox/post-drafts.json, nas-update forwards the file to the inbox (kind post-drafts, inbox.mjs): the latest message of the kind is all
// drafts waiting right now. The "yes" or "no" decision is written by audience-head or Tyoma (POST_APPROVERS) with the post_approve command;
// it is stored here together with a copy of the draft text and never changes. The public feed /post-approvals.json (a Pages function)
// gives the userbot the approved texts; the userbot publishes its draft only if the text in the feed matches its own character for character.
import { messageHistory } from "./inbox.mjs";
import { mayAct } from "./grants.mjs";
import { DEFAULT_HOLDERS } from "../../../shared/grants.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const DRAFTS_KIND = "post-drafts";
/** Who decides: staff role ids (admin — Tyoma). Only audience-head and Tyoma. */
export const POST_APPROVERS = ["admin", ...DEFAULT_HOLDERS.post_approve];
export const VERDICTS = ["yes", "no"];
export const REASON_LIMIT = 300;
/** How many latest decisions a read returns: the file holds at most DRAFTS_MAX drafts, the headroom is for a late feed. */
export const DECIDED_LIMIT = 100;

export const POST_REVIEW_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS post_reviews (id TEXT PRIMARY KEY, title TEXT, text TEXT NOT NULL, verdict TEXT NOT NULL,
    reason TEXT, by TEXT NOT NULL, at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS post_reviews_at ON post_reviews (at)",
];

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

/** The latest post-drafts message: { received_at, drafts, published } or null if the userbot has not sent one yet. */
export async function latestDrafts(env) {
  const [last] = await messageHistory(env, DRAFTS_KIND, 1);
  return last ? { received_at: last.received_at, drafts: last.body.drafts, published: last.body.published } : null;
}

async function decisions(env) {
  return (
    await env.DB.prepare(
      "SELECT * FROM post_reviews /* scan: обход индекса post_reviews_at с конца, LIMIT — читается не больше DECIDED_LIMIT строк */ ORDER BY at DESC LIMIT ?1",
    )
      .bind(DECIDED_LIMIT)
      .all()
  ).results;
}

/** Drafts with status: pending — waits for a decision, yes / no — decided, published — the userbot reported the post went out.
 *  decided — the latest decisions in full: the text in them is a copy made at the moment of the decision, the public feed is built from it. */
export function draftsModel(latest, decided) {
  const byId = new Map(decided.map((d) => [d.id, d]));
  const posted = new Map((latest?.published || []).map((p) => [p.id, p.posts]));
  const state = (id) =>
    posted.has(id) ? { status: "published", posts: posted.get(id) } : { status: byId.get(id)?.verdict || "pending" };
  const drafts = (latest?.drafts || []).map((d) => {
    const r = byId.get(d.id);
    return { ...d, ...state(d.id), ...(r ? { reason: r.reason, by: r.by, at: r.at } : {}) };
  });
  return {
    received_at: latest?.received_at ?? null,
    drafts,
    decided: decided.map((d) => ({ ...d, ...state(d.id) })),
    counts: { pending: drafts.filter((d) => d.status === "pending").length, waiting: drafts.length },
  };
}

/** A decision on a draft: checks in order — who, what, does such a draft exist now, has it been decided already. A refusal is a code and
 *  parameters (shared/refusal.mjs); the first three reasons are the same as for the autopost, and their codes are its own (tgposts). */
export async function decide(env, input) {
  const by = String(input?.actor_id ?? "");
  if (!(POST_APPROVERS.includes(by) || (await mayAct(env, by, "post_approve", { scope: "all" })).ok))
    return {
      status: 403,
      ...refuse("tgposts.approve_denied", { first: POST_APPROVERS[0], second: POST_APPROVERS[1] }),
    };
  const id = String(input?.id ?? ""),
    verdict = String(input?.verdict ?? "");
  if (!VERDICTS.includes(verdict)) return { status: 400, ...refuse("tgposts.verdict_invalid") };
  const reason = oneLine(input?.reason, REASON_LIMIT);
  if (verdict === "no" && !reason) return { status: 400, ...refuse("tgposts.reason_required") };
  const latest = await latestDrafts(env);
  const draft = latest?.drafts.find((d) => d.id === id);
  if (!draft)
    return {
      status: 404,
      ...(latest?.received_at == null
        ? refuse("postreview.draft_not_found_no_file", { id })
        : refuse("postreview.draft_not_found", { id, received_at: latest.received_at })),
    };
  const at = new Date().toISOString();
  // INSERT … ON CONFLICT DO NOTHING: there is one final decision, a parallel second answer does not overwrite it
  const saved = await env.DB.prepare(
    `INSERT INTO post_reviews (id, title, text, verdict, reason, by, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (id) DO NOTHING RETURNING *`,
  )
    .bind(id, draft.title, draft.text, verdict, reason || null, by, at)
    .first();
  if (!saved) {
    const was = await env.DB.prepare("SELECT verdict, by, at FROM post_reviews WHERE id = ?1").bind(id).first();
    return {
      status: 409,
      ...refuse("postreview.already_decided", {
        id,
        verdict: String(was?.verdict),
        by: String(was?.by),
        at: String(was?.at),
      }),
    };
  }
  return { status: 201, review: saved };
}

/** Routes /api/post-reviews: GET — drafts with status and decisions; POST { id, verdict, reason, actor_id } — a decision. Access — api(). */
export async function handlePostReviews(request, env) {
  if (request.method === "GET") return json(draftsModel(await latestDrafts(env), await decisions(env)));
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const r = await decide(env, await request.json().catch(() => null));
  return r.review ? json({ ok: true, review: r.review }, r.status) : json(refuse(r.error, r.params), r.status);
}
