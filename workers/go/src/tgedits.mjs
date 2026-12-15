// Правки своих вышедших анонсов без тимлида сайта (задача №499, решение ceo по просьбе Тёмы, №495): Тёма или роль с выданным
// grant tgedit.edit (эпик №496, задача №534; own — посты, вышедшие по её «да») ставит правку первой строки поста канала, который вышел по её «да» (tg_posts: status yes, published_at). Правка — один пакет
// action=edit; воркер проверяет её по тексту поста, а фид /tgedit.json добавляет его к пакетам сборки (functions/_lib/commands.mjs,
// команда tgedit), движок minion2 выполняет его по тем же правилам, что пакет из PR. Удалений, чужих постов и ручного
// «опубликовать» здесь нет: одно действие, права — только по grant. Пост Тёмы или другой пост канала, которого нет среди согласованных
// (задача №667, «универсальное решение, а не история версий»), правится тем же действием по номеру поста канала: текст берётся из
// снимка канала, право — grant tgedit.edit в области all.
import { STYLE, plainOf } from "../../../shared/tgpost.mjs";
import { checkAuthorLine, checkBasis, checkDuration } from "../../../shared/tgtext.mjs";
import { LINK_TO, LINK_TO_LIMIT, ABOUT_LIMIT, PIN_STATES } from "../../../shared/tgedit.mjs";
import { LINK_DOMAIN } from "../../../shared/site.mjs";
/** Правка вышедшего поста меняет кусок одной первой строки: эмодзи в нём — не больше трёх (у текста поста целиком лимит свой). */
export const LINE_EMOJI_MAX = 3;
import { TEXT_LIMIT, markPublishedNow, listed, readChannel } from "./tgposts.mjs";
import { mayAct } from "./grants.mjs";
import { refusal } from "../../../shared/grants.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

/** Сколько правок одного поста можно поставить и как долго пакет остаётся в фиде. */
export const EDITS_PER_POST = 10;
export const FEED_DAYS = 30;
export const FEED_LIMIT = 100;
/** draft_id правки поста канала, у которого нет согласованного поста (по номеру поста канала, текст — из снимка канала). */
export const CHANNEL_DRAFT = "channel";

export const TG_EDITS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS tg_edits (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, post INTEGER NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL, basis TEXT NOT NULL, by TEXT NOT NULL, created_at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS tg_edits_draft ON tg_edits (draft_id, created_at)",
  "CREATE INDEX IF NOT EXISTS tg_edits_at ON tg_edits (created_at, id)",
  "CREATE INDEX IF NOT EXISTS tg_edits_post ON tg_edits (post, created_at)",
];
/** Колонка, появившаяся позже таблицы (schema.mjs, LATE_COLUMNS): адрес, на который правка ставит ссылку (link_to), пусто — обычная правка текста. */
export const TG_EDITS_EXTRA = ["link_to TEXT", "action TEXT"];
/** Действия, поставленные не правкой текста: закреп существующего поста (pin, new — on|off) и замена описания канала (about, post 0). У прежних строк action пуст — это edit. */
export const OTHER_ACTIONS = ["pin", "about"];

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

/** Текст поста по знакам: { text, prot } — prot[i] true, если знак принадлежит премиум-эмодзи (движок их не трогает, правка, которая
 *  их задевает, пропускается). markup — текст поста с разметкой (tg_posts.text, ссылки <a> снимаются) или строка с тегами. */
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

/** Адрес ссылки правки: один https-адрес сайта — сам сайт или его поддомен (короткие ссылки сети.daetotyoma.com и страницы). → код отказа или null. */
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

/** Проверки правки по тексту поста (чистая функция, без базы): отказ кодом { error, params } (shared/refusal.mjs) или { ok: true }. cells — текст поста с прежними правками.
 *  Старый кусок — ровно один раз, целиком внутри первой строки после «@da_eto_tyoma » (у поста канала по номеру, anywhere, — в любой одной строке) и мимо премиум-эмодзи; новый — строка автора
 *  по правилам post_text (эмодзи только из набора, без ⬇️, не больше LINE_EMOJI_MAX), без угловых скобок вне тегов. */
export function checkEdit(cells, old, next, { anywhere = false, link = "" } = {}) {
  // посты прежнего вида начинаются с «@da_eto_tyoma »: правка идёт после него; у постов нового вида первая строка — заголовок целиком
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
  const rules = checkAuthorLine(next, LINE_EMOJI_MAX);
  const bad = [...rules.errors, ...checkDuration(next)];
  if (bad.length) return listed("tgedits.new_rules", bad);
  if (/[<>]/.test(next.replace(TAG, ""))) return refuse("tgedits.new_angle_brackets");
  const found = hits(cells.text, old);
  if (found.length !== 1)
    return found.length ? refuse("tgedits.old_repeated", { count: found.length }) : refuse("tgedits.old_not_found");
  const [i] = found;
  const lineEnd = cells.text.indexOf("\n") < 0 ? cells.text.length : cells.text.indexOf("\n");
  if (!anywhere && (i < head || i + old.length > lineEnd)) return refuse("tgedits.old_outside_first_line");
  if (cells.prot.slice(i, i + old.length).some(Boolean)) return refuse("tgedits.old_touches_emoji");
  return { ok: true, at: i };
}

/** Кто правит: Тёма (admin) всегда; остальным нужен grant tgedit.edit — own для постов, вышедших по их «да» (tg_posts.by), all для любых
 *  (и для любого поста канала по номеру: у него нет автора-роли). Права по виду роли не дают ничего: без grant — отказ кодом с причиной
 *  и готовой заявкой (shared/grants.mjs, refusal). */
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

/** Сохранить правку по тексту поста (общий хвост обоих путей): basis, не больше EDITS_PER_POST правок, проверка old/new по тексту с легшими правками,
 *  запись в tg_edits. cells — текст поста; fresh — только правки, поставленные после этой отметки (у поста канала по номеру текст берётся из снимка
 *  канала, а он уже несёт то, что движок успел применить: старее отметки правку второй раз не накладываем, дальше — сухая сверка движка). */
async function place(env, { by, draft, post, cells, input, now, anywhere = false, builtSkip = false, since = null }) {
  const why = checkBasis(input?.basis);
  if (why.error) return { status: 400, ...why };
  const old = String(input?.old ?? ""),
    link = String(input?.link_to ?? "").trim(),
    // ссылка на слова без замены текста: new не передан — слова остаются теми же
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
  // прежние правки поста считаем легшими: не легшая — пропущена движком, тогда эта тоже пропустится и это видно в tgedit.
  // Порядок как в фиде /tgedit.json: сначала пакеты сборки (по номеру пакета), затем правки из tg_edits по времени (№528)
  if (!builtSkip) for (const e of builtEditsOf(input?.built, post)) cells = apply(cells, e.old, e.new);
  for (const e of earlier) if (since === null || e.created_at > since) cells = apply(cells, e.old, e.new);
  const checked = checkEdit(cells, old, next, { anywhere, link });
  if (checked.error) return { status: 400, ...checked };
  return insertEdit(env, { draft, post, old, next, basis: why.basis, by, now, link });
}

/** Записать строку в tg_edits под свободным id «секунды-self»: { status: 201, edit } или 409, если id заняты. action — pin/about; у правки текста пуст. */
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

/** Закрепить существующий пост канала или снять закреп (задача №692): input.post — номер поста канала, input.state — on | off. Право — grant tg.pin (область all);
 *  пост должен быть в снимке канала. Встаёт пакетом action=pin; движок minion2 применяет его один раз, откат — то же с противоположным state. */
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

/** Заменить описание канала целиком (задача №692): input.old — текущее описание точно (сверяет движок по живому описанию; в снимке канала описания нет), input.new — новое, до ABOUT_LIMIT знаков
 *  обычным текстом (Telegram не принимает премиум-эмодзи в описании, поэтому правило канала про них здесь не действует). Право — grant tg.about (область all). Откат — пакет с old и new наоборот. */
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

/** Правка поста канала по номеру (задача №667): поста нет среди согласованных (пост Тёмы, чужой анонс), текст — из снимка канала воркера social.
 *  Право — grant tgedit.edit в области all (у такого поста нет автора-роли); правит любую одну строку поста, пост-опрос не правится. */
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
  // текст снимка — как его видит читатель, без разметки: премиум-эмодзи в нём не отличить (движок их не трогает и пропустит задевшую правку)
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

/** Сохранить правку: проверки по порядку — кто, чей пост, тот ли кусок. → { status, edit } или { status, error, params } — отказ
 *  кодом; у отказа по правам (tgEditDenied) — ещё готовая заявка (request), как их собирает shared/grants.mjs. Без id — пост канала по номеру (addChannelEdit). */
export async function addEdit(env, input, now = Date.now(), o = {}) {
  const by = String(input?.actor_id ?? "");
  if (input?.action === "pin") return addPin(env, input, by, now, o);
  if (input?.action === "about") return addAbout(env, input, by, now);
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
  if (!row.published_at) row = await markPublishedNow(env, row, { ...o, now }); // вышел, а обход ещё не отметил: сверяем со снимком канала сейчас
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

/** Правка пакета по строке tg_edits: pin и about — как их читает движок (у pin old нет), прежние строки — edit. */
function feedItem(r) {
  if (r.action === "pin") return { post: r.post, action: "pin", new: r.new };
  if (r.action === "about") return { post: 0, action: "about", old: r.old, new: r.new };
  return { post: r.post, action: "edit", old: r.old, new: r.new, ...(r.link_to ? { link_to: r.link_to } : {}) };
}

/** Строка «зачем» пакета: у закрепа и описания — своя фраза, у правки поста канала по номеру — своя, у правки своего анонса — своя. */
function whyOf(r) {
  const basis = oneLine(r.basis, 160);
  if (r.action === "pin") return say("tgedits.why_pin", { post: r.post, basis });
  if (r.action === "about") return say("tgedits.why_about", { basis });
  if (r.draft_id === CHANNEL_DRAFT) return say("tgedits.why_channel", { post: r.post, basis });
  return say("tgedits.why_own", { draft: r.draft_id, post: r.post, basis });
}

/** Пакеты для /tgedit.json: по пакету на правку, за последние FEED_DAYS дней (выполненное движок не повторит — apply_once). */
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

/** Маршруты /api/tg-edits: GET — { packages, edits } (пакеты для фида и журнал с основанием за FEED_DAYS дней); POST { id, post, old, new, link_to, basis, actor_id } — правка. Доступ — api(). */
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
