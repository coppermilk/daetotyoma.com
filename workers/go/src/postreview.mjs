// Согласование автопоста без доски (решение Тёмы #1851/#1852, задача №404). Юзербот minion2 кладёт свои черновики постов в
// outbox/post-drafts.json, nas-update пересылает файл во входящие (вид post-drafts, inbox.mjs): последнее сообщение вида — все
// черновики, которые сейчас ждут. Решение «да» или «нет» пишет audience-head или Тёма (POST_APPROVERS) командой post_approve;
// оно ложится сюда вместе с копией текста черновика и больше не меняется. Публичный фид /post-approvals.json (функция Pages)
// отдаёт юзерботу согласованные тексты; юзербот публикует свой черновик, только если текст в фиде совпал с его текстом знак в знак.
import { messageHistory } from "./inbox.mjs";
import { mayAct } from "./grants.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const DRAFTS_KIND = "post-drafts";
/** Кто решает: id ролей штата (admin — Тёма). Решение по задаче №404: «только audience-head и Тёма». */
export const POST_APPROVERS = ["admin", "audience-head"];
export const VERDICTS = ["yes", "no"];
export const REASON_LIMIT = 300;
/** Сколько последних решений отдаёт чтение: черновиков в файле не больше DRAFTS_MAX, запас — на опоздавший фид. */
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

/** Последнее сообщение вида post-drafts: { received_at, drafts, published } или null, если юзербот ещё не присылал. */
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

/** Черновики со статусом: pending — ждёт решения, yes / no — решено, published — юзербот сообщил, что пост вышел.
 *  decided — последние решения целиком: текст в них — копия, сделанная в миг решения, из неё строится публичный фид. */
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

/** Решение по черновику: проверки по порядку — кто, что, есть ли такой черновик сейчас, не решён ли он уже. Отказ — код и
 *  параметры (shared/refusal.mjs); три первые причины — те же, что у автопоста, и коды у них его (tgposts). */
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
  // INSERT … ON CONFLICT DO NOTHING: решение одно и окончательное, параллельный второй ответ его не перепишет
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

/** Маршруты /api/post-reviews: GET — черновики со статусом и решения; POST { id, verdict, reason, actor_id } — решение. Доступ — api(). */
export async function handlePostReviews(request, env) {
  if (request.method === "GET") return json(draftsModel(await latestDrafts(env), await decisions(env)));
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const r = await decide(env, await request.json().catch(() => null));
  return r.review ? json({ ok: true, review: r.review }, r.status) : json(refuse(r.error, r.params), r.status);
}
