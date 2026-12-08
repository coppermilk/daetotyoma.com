// Правки вышедших анонсов без тимлида сайта (задача №499, №495; с №534 — по grant tgedit.edit, эпик №496): роль с выданным grant (или Тёма)
// ставит правку первой строки поста канала, который вышел по её «да» (tg_posts: status yes, published_at). Правка — один пакет
// action=edit; воркер проверяет её по тексту поста, а фид /tgedit.json добавляет его к пакетам сборки (functions/_lib/commands.mjs,
// команда tgedit), движок minion2 выполняет его по тем же правилам, что пакет из PR. Удалений, чужих постов и ручного
// «опубликовать» здесь нет: одно действие, одна роль, без новой модели прав (эпик №496 расширит это).
import { STYLE, plainOf } from "../../../shared/tgpost.mjs";
import { checkAuthorLine, checkBasis } from "../../../shared/tgtext.mjs";
/** Правка вышедшего поста меняет кусок одной первой строки: эмодзи в нём — не больше трёх (у текста поста целиком лимит свой). */
export const LINE_EMOJI_MAX = 3;
import { TEXT_LIMIT } from "./tgposts.mjs";
import { mayAct } from "./grants.mjs";
import { refusal } from "../../../shared/grants.mjs";

/** Сколько правок одного поста можно поставить и как долго пакет остаётся в фиде. */
export const EDITS_PER_POST = 10;
export const FEED_DAYS = 30;
export const FEED_LIMIT = 100;

export const TG_EDITS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS tg_edits (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, post INTEGER NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL, basis TEXT NOT NULL, by TEXT NOT NULL, created_at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS tg_edits_draft ON tg_edits (draft_id, created_at)",
  "CREATE INDEX IF NOT EXISTS tg_edits_at ON tg_edits (created_at, id)",
];

const json = (data, status = 200) => new Response(JSON.stringify(data, null, 1), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const parse = (s, fallback) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const TAG = /<tg-emoji emoji-id="(\d{1,20})">([^<>]{1,16})<\/tg-emoji>/g;
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Текст поста по знакам: { text, prot } — prot[i] true, если знак принадлежит премиум-эмодзи (движок их не трогает, правка, которая
 *  их задевает, пропускается). markup — текст поста с разметкой (tg_posts.text, ссылки <a> снимаются) или строка с тегами. */
export function cellsOf(markup, escaped = true) {
  let text = "", prot = [];
  const add = (s, p) => { text += s; for (let i = 0; i < s.length; i++) prot.push(p); };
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

/** Где old встречается в тексте (в том числе внахлёст). */
function hits(text, old) {
  const out = [];
  for (let i = text.indexOf(old); i >= 0; i = text.indexOf(old, i + 1)) out.push(i);
  return out;
}

/** Применить правку к знакам: old уже проверен (одно вхождение). */
function apply(cells, old, next) {
  const [i] = hits(cells.text, old);
  if (i === undefined || hits(cells.text, old).length !== 1) return cells; // прежняя правка не легла: движок её тоже пропустит
  const fresh = cellsOf(next, false);
  return {
    text: cells.text.slice(0, i) + fresh.text + cells.text.slice(i + old.length),
    prot: [...cells.prot.slice(0, i), ...fresh.prot, ...cells.prot.slice(i + old.length)],
  };
}

/** Правки поста из пакетов сборки (data/tgedit/*.json, порядок фида): { post, old, new }[] → только edit этого поста с текстовым old.
 *  Пакеты сборки живут в статике сайта, воркер их не видит, поэтому команда tgedit_edit присылает их в теле запроса (built). */
export function builtEditsOf(raw, post) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, FEED_LIMIT * 10)
    .filter((e) => e && typeof e === "object" && e.post === post && (e.action === undefined || e.action === "edit") && typeof e.old === "string" && e.old && typeof e.new === "string" && e.old.length <= TEXT_LIMIT * 2 && e.new.length <= TEXT_LIMIT * 2)
    .map((e) => ({ old: e.old, new: e.new }));
}

const oneLine = (s, n) => String(s ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

/** Проверки правки по тексту поста (чистая функция, без базы): { error } или { ok: true }. cells — текст поста с прежними правками.
 *  Старый кусок — ровно один раз, целиком внутри первой строки после «@da_eto_tyoma » и мимо премиум-эмодзи; новый — строка автора
 *  по правилам post_text (эмодзи только из набора, без ⬇️, не больше LINE_EMOJI_MAX), без угловых скобок вне тегов. */
export function checkEdit(cells, old, next) {
  // посты прежнего вида начинаются с «@da_eto_tyoma »: правка идёт после него; у постов нового вида первая строка — заголовок целиком
  const legacy = `${plainOf(STYLE.author)} `;
  const head = cells.text.startsWith(legacy) ? legacy.length : 0;
  if (!old) return { error: "old: какой кусок первой строки поста заменить — обычным текстом, как он виден в канале" };
  if (old.length > TEXT_LIMIT) return { error: `old: не длиннее ${TEXT_LIMIT} знаков` };
  if (/[\r\n]/.test(old)) return { error: "old: только первая строка поста, без переносов" };
  if (!next) return { error: "new: новый текст не пустой" };
  if (next.length > TEXT_LIMIT) return { error: `new: не длиннее ${TEXT_LIMIT} знаков, одна строка` };
  if (/[\r\n]/.test(next)) return { error: "new: одна строка, без переносов" };
  if (next === old) return { error: "new совпадает с old: править нечего" };
  const rules = checkAuthorLine(next, LINE_EMOJI_MAX);
  if (rules.errors.length) return { error: `new: ${rules.errors.join("; ")}` };
  if (/[<>]/.test(next.replace(TAG, ""))) return { error: "new: знаки < и > в тексте не ставим" };
  const found = hits(cells.text, old);
  if (found.length !== 1) return { error: found.length ? `old встречается в посте ${found.length} раза: нужно ровно один, возьми кусок подлиннее` : "old не найден в тексте поста: правка идёт на обычный текст первой строки без эмодзи-тегов (прочитай post_drafts → decided → plain)" };
  const [i] = found;
  const lineEnd = cells.text.indexOf("\n") < 0 ? cells.text.length : cells.text.indexOf("\n");
  if (i < head || i + old.length > lineEnd) return { error: "old должен лежать в первой строке поста (в постах прежнего вида — после «@da_eto_tyoma »): строка ссылок и текст под ней — не её" };
  if (cells.prot.slice(i, i + old.length).some(Boolean)) return { error: "old задевает премиум-эмодзи поста: движок их не трогает, возьми кусок текста без них" };
  return { ok: true, at: i };
}

/** Тёма — владелец: правит без grant. Остальные — только по выданному tgedit.edit (shared/grants.mjs). */
const OWNER = "admin";

/** Автор строки поста: роль, сохранившая текст через post_text (picks.announce_by); у постов без неё — роль, давшая «да». */
const authorOf = (row) => parse(row.picks, {}).announce_by || row.by || "";

/** Отказ с причиной и готовой заявкой (refusal): { status: 403, error, request }. */
async function denied(env, by, scope, why) {
  const role = await env.DB.prepare("SELECT id, name, reports_to FROM team_roles WHERE id = ?1").bind(by).first();
  const r = refusal({ role: role || { id: by }, action: "tgedit.edit", scope, why, boss: role?.reports_to || null });
  return { status: 403, error: r.text, request: r.request };
}

/** Сохранить правку: проверки по порядку — кто, чей пост, тот ли кусок. → { status, edit } или { status, error }. */
export async function addEdit(env, input, now = Date.now()) {
  const by = String(input?.actor_id ?? "");
  // Тёма правит всё; остальным нужен выданный grant tgedit.edit (область own — свои посты, all — любые). Нет grant — отказ с готовой заявкой.
  const mine = by === OWNER ? { ok: true } : await mayAct(env, by, "tgedit.edit", { scope: "own", now });
  if (!mine.ok) return denied(env, by, "own", mine.why);
  const draft = String(input?.id ?? "");
  const row = await env.DB.prepare("SELECT id, text, status, published_at, channel_posts, kind, by, picks FROM tg_posts WHERE id = ?1").bind(draft).first();
  if (!row || row.status !== "yes") return { status: 404, error: `поста ${draft} нет среди согласованных (post_drafts → decided, status published)` };
  if (row.kind === "poll") return { status: 400, error: `${draft} — опрос: правки анонса к нему не относятся, вышедший опрос не меняется` };
  if (!row.published_at) return { status: 409, error: `пост ${draft} ещё не вышел в канал: пока он ждёт, строку меняет post_text` };
  if (by !== OWNER && authorOf(row) !== by) {
    const all = await mayAct(env, by, "tgedit.edit", { scope: "all", now });
    if (!all.ok) return denied(env, by, "all", `пост ${draft} не её: автор строки — ${authorOf(row) || "не записан"}, а у роли grant только на свои посты`);
  }
  const channel = parse(row.channel_posts, []).filter(Number.isInteger);
  const post = input?.post == null || input.post === "" ? (channel.length === 1 ? channel[0] : null) : Number(input.post);
  if (!Number.isInteger(post) || !channel.includes(post)) return { status: 400, error: `post: номер поста канала из post_drafts → posts (${channel.join(", ") || "нет"})` };
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, error: why.error };
  const old = String(input?.old ?? ""), next = String(input?.new ?? "");
  const earlier = (await env.DB.prepare("SELECT old, new FROM tg_edits WHERE draft_id = ?1 AND post = ?2 ORDER BY created_at, id").bind(draft, post).all()).results;
  if (earlier.length >= EDITS_PER_POST) return { status: 429, error: `у поста уже ${EDITS_PER_POST} правок: хватит, дальше — тимлид сайта пакетом` };
  // прежние правки поста считаем легшими: не легшая — пропущена движком, тогда эта тоже пропустится и это видно в tgedit.
  // Порядок как в фиде /tgedit.json: сначала пакеты сборки (по номеру пакета), затем правки из tg_edits по времени (№528)
  let cells = cellsOf(row.text);
  for (const e of builtEditsOf(input?.built, post)) cells = apply(cells, e.old, e.new);
  for (const e of earlier) cells = apply(cells, e.old, e.new);
  const checked = checkEdit(cells, old, next);
  if (checked.error) return { status: 400, error: checked.error };
  const at = new Date(now).toISOString();
  const sec = Math.floor(now / 1000);
  for (let n = 0; n < 5; n++) {
    const id = `${sec}-self${n ? `-${n + 1}` : ""}`;
    const saved = await env.DB.prepare("INSERT INTO tg_edits (id, draft_id, post, old, new, basis, by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (id) DO NOTHING RETURNING id")
      .bind(id, draft, post, old, next, why.basis, by, at).first();
    if (saved) return { status: 201, edit: { id, draft_id: draft, post, old, new: next, basis: why.basis, by, at } };
  }
  return { status: 409, error: "не удалось занять номер пакета: повтори через секунду" };
}

const rowOut = (r) => ({ id: r.id, draft_id: r.draft_id, post: r.post, old: r.old, new: r.new, basis: r.basis, by: r.by, at: r.created_at });

/** Пакеты для /tgedit.json: по пакету на правку, за последние FEED_DAYS дней (выполненное движок не повторит — apply_once). */
export async function editsFeed(env, now = Date.now()) {
  const since = new Date(now - FEED_DAYS * 86_400_000).toISOString();
  const rows = (await env.DB.prepare("SELECT * FROM tg_edits WHERE created_at >= ?1 ORDER BY created_at, id LIMIT ?2").bind(since, FEED_LIMIT).all()).results;
  return rows.map((r) => ({
    id: r.id, author: r.by,
    why: `правка своего анонса ${r.draft_id} (пост ${r.post}) без тимлида сайта · ${oneLine(r.basis, 160)}`,
    edits: [{ post: r.post, action: "edit", old: r.old, new: r.new }],
  }));
}

/** Маршруты /api/tg-edits: GET — { packages, edits } (пакеты для фида и журнал с основанием за FEED_DAYS дней); POST { id, post, old, new, basis, actor_id } — правка. Доступ — api(). */
export async function handleTgEdits(request, env) {
  if (request.method === "GET") {
    const since = new Date(Date.now() - FEED_DAYS * 86_400_000).toISOString();
    const log = (await env.DB.prepare("SELECT * FROM tg_edits WHERE created_at >= ?1 ORDER BY created_at DESC, id DESC LIMIT ?2").bind(since, FEED_LIMIT).all()).results;
    return json({ packages: await editsFeed(env), edits: log.map(rowOut), limits: { per_post: EDITS_PER_POST, emoji: LINE_EMOJI_MAX } });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const r = await addEdit(env, await request.json().catch(() => null));
  return r.edit ? json({ ok: true, edit: r.edit }, r.status) : json({ error: r.error, ...(r.request ? { request: r.request } : {}) }, r.status);
}
