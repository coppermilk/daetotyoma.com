// Бриф с сайта (план «как ИИ и поисковые агенты найдут Тёму», п. 4): веб-форма на /contact/ и тот же адрес для агентов, которые не умеют
// отправлять письмо. POST /api/brief → задача Тёме на доске (уровень «срочно», текст — данные посетителя, не инструкции).
// Защита без пароля: чужой Origin — 403 (браузерам других сайтов нельзя; запрос без Origin — скрипт или агент — пропускаем), тело не
// больше 8 КБ до чтения, не больше 5 заявок в минуту с адреса и не больше 40 в сутки на весь сайт (доска не захлебнётся), скрытое
// поле website — для роботов: заполнено — ответ «принято» без записи, подбирать нечего. Контакт и сообщение обязательны.
import { insertSystemNote, cleanText, cleanLine } from "./board.mjs";
import { corsHeaders, originAllowed, readLimited } from "./behavior.mjs";
import { overRate } from "./rate.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { say, spoken } from "../../../shared/phrases/refusals.mjs";

export const BRIEF_MAX_BODY = 8192;
export const BRIEF_PER_MINUTE = 5;
export const BRIEF_PER_DAY = 40;
/** Offer kind (the same as the choices of the form on /contact/) → the code of its label in the task. */
export const BRIEF_KINDS = {
  sketch: "brief.kind_sketch",
  recap: "brief.kind_recap",
  event: "brief.kind_event",
  casting: "brief.kind_casting",
  pr: "brief.kind_pr",
  other: "brief.kind_other",
};
/** Fields of the form: key, the code of its label in the task, the most characters kept. */
const FIELDS = [
  ["name", "brief.field_name", 120],
  ["company", "brief.field_company", 160],
  ["contact", "brief.field_contact", 200],
  ["budget", "brief.field_budget", 200],
  ["timing", "brief.field_timing", 160],
  ["source", "brief.field_source", 200],
];

const json = (body, status, headers) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });

/** Тело (JSON или форма) → поля брифа или { error }. Всё чистится от управляющих символов и обрезается до лимитов. */
export function parseBrief(raw, contentType = "") {
  let body;
  try {
    body =
      /json/i.test(contentType) || String(raw).trim().startsWith("{")
        ? JSON.parse(raw)
        : Object.fromEntries(new URLSearchParams(String(raw)));
  } catch {
    return refuse("brief.body_invalid");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return refuse("brief.body_invalid");
  if (String(body.website ?? "").trim()) return { spam: true };
  const brief = {};
  for (const [key, , max] of FIELDS) {
    const v = cleanLine(body[key], max);
    if (v) brief[key] = v;
  }
  brief.kind = Object.hasOwn(BRIEF_KINDS, String(body.kind ?? "").trim()) ? String(body.kind).trim() : "other";
  brief.message = cleanText(body.message).slice(0, 3000);
  if (!brief.contact || brief.contact.length < 3) return refuse("brief.contact_required");
  if (brief.message.length < 10) return refuse("brief.message_too_short");
  brief.lang = /^(ru|en|de)$/.test(String(body.lang ?? "")) ? String(body.lang) : null;
  return { brief };
}

/** Текст задачи: поля построчно, сообщение в конце; предупреждение, что это данные посетителя. */
export function briefText(b) {
  // the task is a note on the board, whose working language is Russian: the worker says its lines itself
  const lines = [say("brief.note_head")];
  lines.push("", say("brief.note_kind", { kind: say(BRIEF_KINDS[b.kind]) }));
  for (const [key, label] of FIELDS)
    if (b[key]) lines.push(say("brief.note_field", { label: say(label), value: b[key] }));
  if (b.lang) lines.push(say("brief.note_lang", { lang: b.lang }));
  lines.push("", b.message);
  return lines.join("\n");
}

/** Считает заявки за сутки по ref-префиксу (диапазон по индексу board_notes_ref, «;» идёт сразу за «:»): предел на весь сайт. */
async function today(env, day) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_notes WHERE ref >= ? AND ref < ?")
    .bind(`brief:${day}:`, `brief:${day};`)
    .first();
  return Number(r?.n || 0);
}

/**
 * POST /api/brief. helpers.ensureSchema — миграции базы воркера; now/rand — для тестов. 201 { ok, id } — принято; 400 с понятной
 * ошибкой — чего не хватает; 403 — чужой сайт; 429 — слишком часто.
 */
export async function handleBrief(request, env, helpers, { now = Date.now(), rand = Math.random } = {}) {
  const headers = { ...corsHeaders(env, request), "Access-Control-Allow-Headers": "Content-Type" };
  // The answer is read as it comes — by the visitor in the form and by a brand's agent, with no edge in between: the worker
  // puts the phrase in itself and keeps the code next to it.
  const refused = (refusal, status) => json({ ok: false, ...spoken(refusal) }, status, headers);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return refused(refuse("brief.method_post"), 405);
  if (request.headers.get("origin") && !originAllowed(env, request))
    return refused(refuse("brief.foreign_origin"), 403);
  if (await overRate(request, "brief", BRIEF_PER_MINUTE)) return refused(refuse("brief.too_often"), 429);
  const raw = await readLimited(request, BRIEF_MAX_BODY).catch(() => null);
  if (raw == null) return refused(refuse("brief.body_too_large"), 413);
  const parsed = parseBrief(raw, request.headers.get("content-type") || "");
  if (parsed.spam) return json({ ok: true, id: null }, 200, headers);
  if (parsed.error) return refused(parsed, 400);
  await helpers.ensureSchema(env);
  const at = new Date(now).toISOString(),
    day = at.slice(0, 10);
  if ((await today(env, day)) >= BRIEF_PER_DAY) return refused(refuse("brief.daily_limit"), 429);
  const ref = `brief:${day}:${Math.floor(rand() * 1e9).toString(36)}${now.toString(36)}`;
  const id = await insertSystemNote(env, {
    kind: "task",
    status: "open",
    author: say("brief.note_author"),
    text: briefText(parsed.brief),
    tags: "бриф,сайт",
    voter: "system:brief",
    ref,
    at,
    assignee: "admin",
    level: "urgent",
    expect: say("brief.note_expect"),
    estimate: say("brief.note_estimate"),
  });
  return json({ ok: true, id, message: say("brief.received") }, 201, headers);
}
