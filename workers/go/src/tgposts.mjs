// Автопост канала без пинг-понга (задача №421, слова Тёмы #1911): готовый пост о новом ролике собирает сайт, «да» говорит
// audience-head или Тёма, юзербот minion2 публикует присланный текст как есть. Раз в 15 минут (крон будильника воркера go)
// воркер читает фид готовых постов сайта /posts.json (docs/ANNOUNCE.md). Новый id → пост собран (shared/tgpost.mjs) и ждёт
// решения, согласующему — заметка на доске. Публичный фид /post-approvals.json отдаёт только согласованные посты.
// Самый первый обход ничего не собирает: все id фида записываются как baseline — бекфил в канал не идёт; отдельный ролик из архива
// собирает по просьбе команда post_archive (archivePost): baseline → pending, дальше обычный путь.
// Вышел ли пост, воркер узнаёт сам — по каналу (фид воркера social): юзербот сайту ничего не шлёт.
import { mayAct } from "./grants.mjs";
// Опрос (эпик №501, дизайн №504): та же таблица и те же «да»/rev, строка с kind = 'poll' и id poll-<8 знаков>; создаёт его команда poll
// (createPoll), а не фид роликов; в публичном фиде это {id, kind: "poll", question, options, approved_at}; вышел ли он — по тексту вопроса
// в снимке канала (ссылок у опроса нет). В канал сайт ничего не пишет: опрос публикует юзербот minion2 (отдельный PR в его репозитории).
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
import { isVideoSlotDay, parsePublishAt, viennaDay, weekdayName } from "../../../shared/schedule.mjs";
import { messageHistory } from "./inbox.mjs";
import { dispatch } from "./wake.mjs";
import { insertSystemNote } from "./board.mjs";
import { refuse, Refused } from "../../../shared/refusal.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

/** Кто решает: id ролей штата (admin — Тёма). Решение по задаче №404: «только audience-head и Тёма». */
export const POST_APPROVERS = ["admin", "audience-head"];
/** Кто ставит опрос: пока те же, что решают (задача №518); общая модель прав на команды (grants, №496/№505) — отдельно, этот список заменит она. */
export const POLL_CREATORS = ["admin", "audience-head"];
/** Кто кладёт текстовый пост без ролика (№532) и сколько таких постов можно завести за сутки (отклонённые не считаются). */
export const TEXT_CREATORS = ["admin", "audience-head"];
export const TEXT_POSTS_PER_DAY = 1;
/** Кто может: роль из POST_APPROVERS или та, кому Тёма выдал это действие (grants.mjs, область all; пауза и запрет — там же). */
const maySign = async (env, by, action) =>
  POST_APPROVERS.includes(by) || (await mayAct(env, by, action, { scope: "all" })).ok;
export const VERDICTS = ["yes", "no"];
export const REASON_LIMIT = 300;
/** Сколько черновиков из архива (baseline → pending, команда post_archive) можно собрать за сутки; отклонённые не считаются. */
export const ARCHIVE_PER_DAY = 1;
/** Длина одной строки: кусок первой строки в правке вышедшего поста (tgedit_edit). Текст поста целиком (post_text) — AUTHOR_TEXT_LIMIT. */
export const TEXT_LIMIT = 300;
/** Сколько последних решений отдаёт чтение. */
export const DECIDED_LIMIT = 100;
/** Сколько согласованных и ещё не вышедших постов отдаёт публичный фид за раз, от давно согласованных: запас на простой юзербота. */
export const FEED_LIMIT = 20;
/** Черновик Тёмы в @draft_tg старше стольких дней личный пост не держит (№646): иначе забытая заметка блокировала бы посты навсегда. */
export const DRAFT_WATCH_DAYS = 7;
/** Сколько запланированных постов (publish_at впереди) добавляет чтение к последним решениям: окно в 180 дней при одном посте в день. */
export const PLAN_LIMIT = 200;
/** Согласован, а в снимке канала, снятом позже этого срока после «да», его нет — «не вышел»: stuck_at и заметка согласующему. */
export const STUCK_MS = 6 * 3_600_000;
const NETS = STYLE.networks;
const SYSTEM = { addressee: "audience-head", voter: "system:board", author: say("board.author") };

export const TG_POSTS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS tg_posts (id TEXT PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL, links TEXT NOT NULL, cover TEXT,
    picks TEXT, status TEXT NOT NULL, reason TEXT, by TEXT, created_at TEXT NOT NULL, decided_at TEXT, published_at TEXT, channel_posts TEXT, stuck_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS tg_posts_status ON tg_posts (status, created_at)",
];
/** Поздняя колонка (schema.mjs, LATE_COLUMNS): вид строки — 'post' (пост о ролике), 'poll' (опрос) или 'text' (текстовый пост без ролика, №532). У старых строк — 'post'. */
export const TG_POSTS_EXTRA = ["kind TEXT NOT NULL DEFAULT 'post'", "publish_at TEXT"];
/** publish_at (№641) — «не раньше»: когда согласованный пост можно отдавать юзерботу, UTC ISO; пусто — сразу после «да». Индекс — для дневного лимита и фида. */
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

/** Пост фида сайта, как он нужен сборке: id, название, https-ссылки известных сетей, обложка. Не пост — null. */
export function feedPost(p) {
  if (typeof p?.id !== "string" || !/^[a-z0-9-]{1,64}$/.test(p.id) || typeof p.title !== "string") return null;
  const https = (u) => typeof u === "string" && /^https:\/\/[^\s"<>]{1,300}$/.test(u);
  const links = Object.fromEntries(NETS.filter((net) => https(p.links?.[net])).map((net) => [net, p.links[net]]));
  if (!Object.keys(links).length) return null;
  return { id: p.id, title: oneLine(p.title, 300), links, cover: https(p.cover) ? p.cover : null };
}

/** Фото черновика: пост из @draft_tg несёт id сообщения, юзербот шлёт то же медиа, а текст берёт из фида. Нет id — пустой объект. */
export const DRAFT_CHAT = "draft_tg";
const draftOf = (r) => {
  const msg_id = parse(r.picks, {}).draft_msg_id;
  return Number.isSafeInteger(msg_id) && msg_id > 0 ? { draft: { chat: DRAFT_CHAT, msg_id } } : {};
};

// «Не вышел» — только факт сверки с каналом (stuck_at пишет checkPublished), не часы: снимок канала ночной, и пост, вышедший сразу
// после «да», по часам числился бы ошибкой до следующего снимка.
// scheduled (№641) — «да» есть, а время выхода (publish_at) ещё не пришло: в фид юзерботу пост не отдаётся.
const rowOut = (r, now = Date.now()) => {
  const stuck = r.status === "yes" && !r.published_at && Boolean(r.stuck_at);
  const scheduled = r.status === "yes" && !r.published_at && Boolean(r.publish_at) && Date.parse(r.publish_at) > now;
  const poll = r.kind === "poll" ? parsePoll(r.text) : null; // у опроса text — канонический JSON вопроса и вариантов, title — вопрос
  return {
    id: r.id,
    kind: poll ? "poll" : r.kind === "text" ? "text" : "post",
    title: r.title,
    text: r.text,
    plain: poll ? plainPoll(poll) : plainOf(r.text),
    rev: revOf(r.text),
    basis: parse(r.picks, {}).basis ?? null,
    ...draftOf(r),
    links: parse(r.links, {}),
    cover: r.cover,
    ...(poll ? { question: poll.question, options: poll.options } : {}),
    status: r.published_at ? "published" : stuck ? "stuck" : scheduled ? "scheduled" : r.status,
    ...(r.publish_at ? { publish_at: r.publish_at } : {}),
    ...(r.status === "pending" ? { at: r.created_at } : { reason: r.reason, by: r.by, at: r.decided_at }),
    ...(r.published_at ? { published_at: r.published_at, posts: parse(r.channel_posts, []) } : {}),
  };
};

/** Посты со статусом: pending — ждёт решения; yes — согласован, юзербот опубликует; stuck — согласован, а в снимке канала, снятом
 *  позже STUCK_MS после «да», его нет; published — вышел (posts — id постов канала); no — отклонён. drafts — что ждёт решения,
 *  decided — последние решения. */
export async function postsModel(env, now = Date.now()) {
  const pending = (await env.DB.prepare("SELECT * FROM tg_posts WHERE status = 'pending' ORDER BY created_at").all())
    .results;
  const decided = (
    await env.DB.prepare("SELECT * FROM tg_posts WHERE status IN ('yes', 'no') ORDER BY created_at DESC LIMIT ?1")
      .bind(DECIDED_LIMIT)
      .all()
  ).results;
  // запланированные (№641) — все, а не только среди последних DECIDED_LIMIT: план на полгода не вытесняет свежие решения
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
    counts: {
      pending: pending.length,
      waiting: out.filter((d) => d.status === "yes" || d.status === "scheduled").length,

      stuck: out.filter((d) => d.status === "stuck").length,
      // ждут даты (№641): строки нет, пока ничего не запланировано — ответ без publish_at прежний
      ...(scheduled ? { scheduled } : {}),
    },
  };
}

/** Решение по посту: проверки по порядку — кто, что, тот ли текст; отказ — { status, error, params } кодом (shared/refusal.mjs). «Нет» окончательное, «да» до выхода поста снимает revoke
 *  (post_revoke); «да» — только на текст, который согласующий прочитал (rev из post_drafts): пост, дописанный опоздавшей сетью,
 *  нужно перечитать. */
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
  // publish_at (№641): «не раньше» — выход по часам Вены; только с «да»; без него пост выходит сразу, как раньше
  const when = parsePublishAt(input?.publish_at, now);
  if (when.error) return { status: 400, ...when };
  if (when.at && verdict !== "yes") return { status: 400, ...refuse("posts.publish_at_needs_yes") };
  const row = await env.DB.prepare("SELECT status, text, by, decided_at, picks FROM tg_posts WHERE id = ?1")
    .bind(id)
    .first();
  if (!row || row.status === "baseline") return { status: 404, ...refuse("tgposts.not_pending", { id }) };
  // Автор не согласует свой пост (№658): роль с выданным post_own, которой выдали и post_approve, своё «да» не поставит; admin и audience-head — как раньше.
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
  // WHERE status и text: параллельное второе решение и правка текста между чтением и записью ничего не перепишут
  const saved = await env.DB.prepare(
    "UPDATE tg_posts SET status = ?2, reason = ?3, by = ?4, decided_at = ?5, publish_at = COALESCE(?7, publish_at) WHERE id = ?1 AND status = 'pending' AND text = ?6 RETURNING *",
  )
    .bind(id, verdict, reason || null, by, new Date(now).toISOString(), row.text, when.at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_deciding", { id }) };
  return { status: 201, review: { ...rowOut(saved, now), verdict } };
}

/** Свой текст согласующего (задача №498: правила кодом): текст автора блоками (первая строка — заголовок, остальное — тело под
 *  ссылками; слова Тёмы 08.12.2026), без обычных эмодзи и ⬇️, эмодзи только
 *  тегом <tg-emoji> с id набора Тёмы (shared/tgtext.mjs); обязательное «основание» (basis) сохраняется в черновике и видно в
 *  post_drafts. Транскрипт ролика проверяет команда post_text на стороне сайта. Первая строка его текста — заголовок поста, остальные — тело;
 *  обложку ставит сайт, строку ссылок — роль сама в тексте («[подпись](адрес)», только адреса этого ролика, checkLinks). Текст хранится в picks.announce, поэтому пересборка поста опоздавшей сетью её не затирает — меняется
 *  только rev, и «да» нужно давать на новый rev. Правка нужна на прочитанный текст: rev обязателен. */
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
  if (!line) return { status: 400, ...refuse("tgposts.text_required") };
  const shown = visibleAuthorText(line).length; // адреса ссылок «[подпись](адрес)» в лимит знаков не идут: читатель видит подпись
  if (shown > AUTHOR_TEXT_LIMIT)
    return { status: 400, ...refuse("tgposts.text_too_long", { max: AUTHOR_TEXT_LIMIT, now: shown }) };
  if (line.split("\n").length > AUTHOR_LINES_MAX)
    return { status: 400, ...refuse("tgposts.text_too_many_lines", { max: AUTHOR_LINES_MAX }) };
  if (!splitAuthorText(line).head) return { status: 400, ...refuse("tgposts.text_head_required") };
  const tokens = expandTokens(line);
  const why = checkBasis(input?.basis);
  const when = parsePublishAt(input?.publish_at, now); // №641: время выхода хранится в строке; пустое поле прежнее значение не трогает
  if (when.error) return { status: 400, ...when };
  const row = await env.DB.prepare("SELECT * FROM tg_posts WHERE id = ?1").bind(id).first();
  // ссылки в тексте — только короткие ссылки этого ролика (post_drafts → links); без них в тексте — как проверяли раньше
  const own = checkLinks(tokens.text, Object.values(parse(row?.links, {})));
  const rules = checkAuthorLine(own.text);
  const errors = [...tokens.errors, ...own.errors, ...rules.errors, ...checkDuration(visibleAuthorText(tokens.text))];
  if (errors.length) return { status: 400, ...listed("tgposts.text_rules", errors) };
  if (why.error) return { status: 400, ...why };
  if (!row || row.status === "baseline") return { status: 404, ...refuse("tgposts.not_pending", { id }) };
  if (row.kind === "poll") return { status: 409, ...refuse("tgposts.text_of_poll", { id }) };
  if (row.kind === "text") return { status: 409, ...refuse("tgposts.text_of_own", { id }) };
  if (row.status !== "pending")
    return {
      status: 409,
      ...refuse("tgposts.already_decided", { id, status: row.status, by: row.by, at: row.decided_at }),
    };
  if (rev !== revOf(row.text)) return { status: 409, ...refuse("tgposts.rev_mismatch", { id }) };
  const next = { ...parse(row.picks, {}), announce: tokens.text, basis: why.basis };
  const text = composePost({ title: row.title, links: parse(row.links, {}) }, next);
  const seen = plainOf(text).length;
  if (seen > POST_PLAIN_LIMIT)
    return { status: 400, ...refuse("tgposts.post_too_long", { now: seen, max: POST_PLAIN_LIMIT }) };
  const picks = JSON.stringify(next);
  const saved = await env.DB.prepare(
    "UPDATE tg_posts SET text = ?2, picks = ?3, publish_at = COALESCE(?5, publish_at) WHERE id = ?1 AND status = 'pending' AND text = ?4 RETURNING *",
  )
    .bind(id, text, picks, row.text, when.at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_editing", { id }) };
  return { status: 201, draft: rowOut(saved, now), author_html: renderAuthorLine(tokens.text) };
}

// Согласованные посты, которых ещё нет в канале, от давно согласованных: одна выборка для фида и для сверки с каналом.
// Сверка текстового поста с каналом: только буквы и цифры — эмодзи, пробелы и знаки в снимке канала выглядят иначе, чем в тексте.
const letters = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]/gu, "");
// Запланированные (publish_at впереди, №641) сюда не попадают, пока время не пришло: ни в фид юзерботу, ни в сверку «вышел ли».
const unpublished = async (env, now) =>
  (
    await env.DB.prepare(
      "SELECT * FROM tg_posts WHERE status = 'yes' AND published_at IS NULL AND (publish_at IS NULL OR publish_at <= ?1) ORDER BY decided_at LIMIT ?2",
    )
      .bind(new Date(now).toISOString(), FEED_LIMIT)
      .all()
  ).results;

/** Публичная часть: согласованные и ещё не вышедшие посты целиком — ровно то, что юзербот опубликует. Вышедший пост из фида уходит:
 *  юзербот, потерявший память id, повторит только то, чего нет в снимке канала. Причин отказа, авторов и ждущих здесь нет. */
export async function approvedFeed(env, now = Date.now()) {
  const rows = await unpublished(env, now);
  return {
    version: 2,
    generated_at: new Date(now).toISOString(),
    // опрос — без text, title, links и cover: юзербот прежней версии такой элемент пропускает как «не пост», порядок выкладки любой
    posts: rows.map((r) => {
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
            links: parse(r.links, {}),
            cover: r.cover,
            ...draftOf(r),
            approved_at: r.decided_at,
            ...(r.publish_at ? { publish_at: r.publish_at } : {}),
          };
    }),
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
const stuckText = (r, fetchedAt) =>
  say("tgposts.note_stuck", { title: r.title, id: r.id, decided_at: r.decided_at, fetched_at: fetchedAt });

const revokedText = (r, was, by) =>
  say("tgposts.note_revoked", { title: r.title, id: r.id, by, reason: r.reason, decided_at: was.decided_at });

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
 * Обход фида готовых постов. Пустая таблица — первый запуск: все id записаны как baseline, ничего не собрано. Дальше: новый id —
 * собран и ждёт решения; ждущий пост, у которого в фиде сменились название, ссылки или обложка (сеть вышла позже), пересобран с теми
 * же фразой и эмодзи. Решённые посты не трогаются. Пост, чьи ссылки уже есть у другого поста, — тот же ролик под новым id: пропущен.
 */
export async function syncPosts(env, o) {
  const feed = await readJson(o.fetchFn, `${SITE_URL}/posts.json`, POSTS_FEED);
  const posts = (Array.isArray(feed?.posts) ? feed.posts : []).map(feedPost).filter(Boolean);
  // опросы в сверке фида роликов не участвуют: без них «пустая таблица» остаётся первым запуском, а выбор фраз — историей постов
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
    // фид — новые сверху: собираем от старых к новым, чтобы посты создавались по порядку выхода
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

/** Посты снимка канала, которые и есть этот согласованный пост: у поста о ролике — пост канала с одной из его ссылок; у опроса — пост
 *  с тем же вопросом (блок poll.question или текст), у текстового — с теми же буквами и цифрами; опрос и текст — не раньше «да». Одно
 *  правило для сверки «вышел ли» (checkPublished) и для отзыва «да» (revoke): что вышло, снять уже нельзя. */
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

/** Отметить выход сейчас, не дожидаясь обхода: согласованный пост без published_at, который уже есть в снимке канала, получает отметку
 *  (те же правила и тот же UPDATE, что в checkPublished). Нужно правке вышедшего анонса (tgedit_edit): иначе после «да» и выхода поста
 *  правка отвечает «ещё не вышел», пока не пройдёт обход (№600: пост 1186 вышел в 18:09, а правка ждала отметки). Снимок недоступен
 *  или поста в нём нет — строка как была. */
export async function markPublishedNow(env, row, o = {}) {
  if (!row || row.published_at || row.status !== "yes") return row;
  let channel;
  try {
    channel = await readJson(o.fetchFn ?? fetch, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED);
  } catch {
    return row;
  }
  const hits = inChannel(row, channel);
  if (!hits.length) return row;
  const first =
    hits
      .map((p) => p.date)
      .filter(Boolean)
      .sort()[0] || new Date(o.now ?? Date.now()).toISOString();
  const posts = JSON.stringify(hits.map((p) => p.id).sort((a, b) => a - b));
  await env.DB.prepare(
    "UPDATE tg_posts SET published_at = ?2, channel_posts = ?3 WHERE id = ?1 AND published_at IS NULL",
  )
    .bind(row.id, first, posts)
    .run();
  return { ...row, published_at: first, channel_posts: posts };
}

/** С какого момента пост можно было публиковать: «да» или время выхода, что позже (№641) — отсюда считается «не вышел». */
const readyAt = (r) => Math.max(Date.parse(r.decided_at), r.publish_at ? Date.parse(r.publish_at) : 0);

/** Согласованные посты, которых ещё не видели в канале: пост канала с одной из ссылок поста — он вышел. Нет его в снимке канала,
 *  снятом позже STUCK_MS после «да», — stuck_at (время снимка) и заметка согласующему, одна на пост. Снимок канала обновляется
 *  ночью и кнопкой «Обновить». */
export async function checkPublished(env, o) {
  const waiting = await unpublished(env, o.now);
  if (!waiting.length) return { published: [], stuck: [] };
  const channel = await readJson(o.fetchFn, `${SOCIAL_URL}/telegram/feed.json`, CHANNEL_FEED);
  const fetched = Date.parse(channel?.fetched_at ?? "");
  const published = [],
    stuck = [];
  for (const r of waiting) {
    // пост — по ссылке; опрос ссылок не имеет: пост канала с тем же вопросом (блок опроса poll.question или текст поста), не раньше «да»
    const hits = inChannel(r, channel);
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
    } else if (!r.stuck_at && Number.isFinite(fetched) && fetched - readyAt(r) > STUCK_MS) {
      await env.DB.prepare("UPDATE tg_posts SET stuck_at = ?2 WHERE id = ?1").bind(r.id, channel.fetched_at).run();
      stuck.push({ ref: `tg-post-stuck:${r.id}`, text: stuckText(r, channel.fetched_at) });
    }
  }
  await notify(env, stuck, o);
  return { published, stuck: stuck.map((s) => s.ref) };
}

/**
 * Отзыв «да» (команда post_revoke, задача №555): согласованный пост, которого ещё нет в канале, возвращается в «нет» с причиной и
 * уходит из публичного фида /post-approvals.json — юзербот его не опубликует. Проверки по порядку: кто (403, те же, что у post_approve),
 * причина одной строкой (400), пост есть (404), статус yes (409: ждущий решается post_approve, «нет» окончательное), пост не вышел —
 * published_at пуст и его нет в снимке канала (409: «уже вышел», дальше только правка пакетом tgedit; снимок недоступен — 502, вслепую
 * не отзываем). Запись — UPDATE … WHERE status = 'yes' AND published_at IS NULL: сверка, отметившая выход между чтением и записью,
 * не будет перетёрта (409). Согласующему — заметка «отозвано» (ref tg-post-revoked:<id>); отозвал сам audience-head — без будильника.
 * В канал ничего не пишется.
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
  // запланированный пост, чьё время не пришло (№641), выйти не мог: снимок канала не нужен, отзыв не зависит от него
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
  const hits = inChannel(row, channel);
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
  const saved = await env.DB.prepare(
    "UPDATE tg_posts SET status = 'no', reason = ?2, by = ?3, decided_at = ?4, stuck_at = NULL WHERE id = ?1 AND status = 'yes' AND published_at IS NULL RETURNING *",
  )
    .bind(id, reason, by, at)
    .first();
  if (!saved) return { status: 409, ...refuse("tgposts.changed_while_revoking", { id }) };
  const n = { ref: `tg-post-revoked:${id}`, text: revokedText(saved, row, by) };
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
  return { status: 201, review: { ...rowOut(saved, now), verdict: "revoked" } };
}

/**
 * Опрос в канале (команда poll, задача №518): проверки по порядку — кто, что вводится (shared/tgpoll.mjs), повтор вопроса за
 * DUPLICATE_DAYS дней (409 с id прежнего), лимиты (429: POLLS_PER_DAY за сутки, POLLS_PER_WEEK за семь дней). Отклонённые опросы
 * не считаются ни повтором, ни лимитом: исправленный вопрос можно поставить сразу. Опрос встаёт ждать «да» audience-head
 * (post_approve с rev) и согласующему идёт заметка, как у поста о ролике; создал сам audience-head — заметка без будильника.
 * Ничего в канал не пишется: опрос публикует юзербот после «да», когда прочитает /post-approvals.json.
 */
export async function createPoll(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!POLL_CREATORS.includes(by))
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

const textNoteText = (r) => say("tgposts.note_own", { id: r.id });

/**
 * Текстовый пост без ролика (команда post_own, задача №532): личный пост канала по образцу опроса. Проверки по порядку — кто (403),
 * текст по правилам post_text (блоки, эмодзи только {eN}, не больше 12, без ⬇️, адреса — 400), весь пост до POST_PLAIN_LIMIT знаков,
 * основание от 20 знаков, не больше TEXT_POSTS_PER_DAY в сутки (429). Строка kind = 'text', id own-<8 знаков>, links '{}', cover NULL;
 * в text — разметка поста как у post_text. Дальше путь обычный: заметка согласующему, post_approve с rev, фид /post-approvals.json.
 */
export async function createTextPost(env, input, o = {}) {
  const by = String(input?.actor_id ?? "");
  if (!(TEXT_CREATORS.includes(by) || (await mayAct(env, by, "post_own", { scope: "all" })).ok))
    return { status: 403, ...refuse("tgposts.own_denied", { first: TEXT_CREATORS[0], second: TEXT_CREATORS[1] }) };
  const line = normalizeAuthorText(input?.text);
  if (!line) return { status: 400, ...refuse("tgposts.own_text_required") };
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
  const now = o.now ?? Date.now(),
    at = new Date(now).toISOString();
  const when = parsePublishAt(input?.publish_at, now);
  if (when.error) return { status: 400, ...when };
  // Слоты (№646): пн и чт — посты о роликах. День выхода — по Вене: publish_at, если задан, иначе сегодня (план вперёд не ломаем).
  const outDay = viennaDay(when.at || at);
  if (isVideoSlotDay(outDay))
    return { status: 409, ...refuse("posts.video_slot", { day: outDay, weekday: weekdayName(outDay) }) };
  // Черновики Тёмы (№646): пост не по черновику (без draft_msg_id) не уходит, пока в последнем файле @draft_tg лежит необработанный.
  // Файла нет — не блок, а предупреждение в ответе (№627).
  const unseen = draftMsg === null ? await unprocessedDrafts(env, now) : { ids: [] };
  if (unseen.ids.length)
    return {
      status: 409,
      ...refuse("posts.draft_pending", { count: unseen.ids.length, ids: unseen.ids.slice(0, 5).join(", ") }),
    };
  // Лимит (№641): с publish_at — по дню выхода по Вене (в тот день уже стоит пост — 429), без него — как раньше, по сутки от создания;
  // стоящий на сегодня по publish_at пост занимает и сегодняшний «сразу». Берём живые посты за двое суток и всё, что назначено позже.
  const since = new Date(now - 2 * 86_400_000).toISOString();
  const live = (
    await env.DB.prepare(
      "SELECT id, created_at, publish_at FROM tg_posts WHERE kind = 'text' AND status IN ('pending', 'yes') AND (created_at >= ?1 OR publish_at >= ?1)",
    )
      .bind(since)
      .all()
  ).results;
  const dayOf = (r) => viennaDay(r.publish_at || r.created_at);
  if (when.at) {
    const taken = live.find((r) => dayOf(r) === viennaDay(when.at));
    if (taken)
      return {
        status: 429,
        ...refuse("posts.day_taken", { max: TEXT_POSTS_PER_DAY, day: viennaDay(when.at), id: taken.id }),
      };
  } else {
    const day = live.find((r) =>
      r.publish_at ? dayOf(r) === viennaDay(at) : Date.parse(r.created_at) >= now - 86_400_000,
    );
    if (day) return { status: 429, ...refuse("tgposts.own_per_day", { max: TEXT_POSTS_PER_DAY, id: day.id }) };
  }
  const id = `own-${(o.rand ?? (() => crypto.randomUUID().replace(/-/g, "").slice(0, 8)))()}`;
  const title = oneLine(plainOf(splitAuthorText(text).head), 300);
  const saved = await env.DB.prepare(
    "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at, kind, publish_at) VALUES (?1, ?2, ?3, '{}', NULL, ?4, 'pending', ?5, 'text', ?6) ON CONFLICT (id) DO NOTHING RETURNING *",
  )
    .bind(
      id,
      title,
      text,
      JSON.stringify({ basis: why.basis, by, ...(draftMsg ? { draft_msg_id: draftMsg } : {}) }),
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

/**
 * Необработанные черновики Тёмы (№646): сообщения последнего файла @draft_tg (вид tg-drafts), чей msg_id не стоит в draft_msg_id ни одного
 * поста (ждущего и решённого). Альбом (grouped_id) — один черновик: обработан, если взят любой его кадр. Старше DRAFT_WATCH_DAYS дней
 * (по `at`) не считаются. Файла нет — { unchecked: true }, без блока. → { ids: id первых сообщений групп, unchecked }
 */
async function unprocessedDrafts(env, now) {
  const last = (await messageHistory(env, "tg-drafts", 1))[0];
  if (!last) return { ids: [], unchecked: true };
  const rows = (
    await env.DB.prepare(
      "SELECT picks FROM tg_posts /* scan: own posts, at most one a day; reads the last 200 at most */ WHERE kind = 'text' ORDER BY created_at DESC LIMIT 200",
    ).all()
  ).results;
  const used = new Set(rows.map((r) => parse(r.picks, {}).draft_msg_id).filter(Boolean));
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
 * Черновик поста из архива (команда post_archive, задача №522): ролик, записанный в первый обход как baseline (пустой текст, в post_text
 * и post_approve его нет), собирается как новый — composePost + drawPicks по истории постов. Проверки по порядку: кто (403), основание
 * от 20 знаков (400), строка есть и это baseline (404/409), не больше ARCHIVE_PER_DAY из архива за сутки (429), ролик ещё в фиде сайта
 * /posts.json и ни одна его ссылка не стоит в чужом посте и в снимке канала social (409: тот же ролик уже вышел), фиды недоступны — 502,
 * вслепую черновик не собирается. Запись — UPDATE … WHERE status = 'baseline': параллельный второй вызов получит 409. Дальше путь
 * обычный: заметка для-audience-head, post_text, post_approve. В канал ничего не пишется.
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
  // pending и yes — по индексу статуса; решённые «нет» не считаются ни лимитом, ни занятой ссылкой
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
  // история выбора фраз — как у обхода фида: свежие посты первыми, только настоящие (с picks)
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

/** Шаг крона: фид постов, затем сверка с каналом. Никогда не бросает; сбой одного шага не мешает другому. */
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

/** Маршруты /api/tg-posts: GET — посты со статусом; GET ?feed=1 — публичная часть; POST { id, verdict, rev, reason, actor_id } — решение; POST { revoke: true, id, reason, actor_id } — отзыв «да» до выхода поста (№555); POST { id, rev, text, basis, actor_id } — своя строка поста; POST { own: true, text, basis, actor_id } — текстовый пост без ролика (№532); POST { question, options, basis, actor_id } — опрос; POST { archive: true, id, basis, actor_id } — черновик из архива (baseline → pending). Доступ — api(). */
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
    return v.review ? json({ ok: true, review: v.review }, v.status) : json(refused(v), v.status);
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
      ? json({ ok: true, draft: t.draft, author_html: t.author_html }, t.status)
      : json(refused(t), t.status);
  }
  const r = await decide(env, body, now);
  return r.review ? json({ ok: true, review: r.review }, r.status) : json(refused(r), r.status);
}
