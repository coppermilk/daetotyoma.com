// Shared parts of the registry commands: call context, calls to the workers, domain helpers. The commands themselves are in the
// neighbouring files; the registry ../commands.mjs assembles them.
import * as z from "zod";
import { cleanDecisions } from "../../../shared/sketch.mjs";
import { FEED_NETWORKS } from "../../../shared/networks.mjs";
import { call, socialUrl, goUrl, workerProblem, platformLimit, GO_NAME } from "../html.mjs";
import { promptCheck, rulesHash, transportOf } from "../team.mjs";
import { isFull, mayArchive as kindMayArchive, TASK_TYPES } from "../../../shared/org.mjs";
import { OWNER } from "../mcp-tokens.mjs";
import { surfaceOf, noteCommand } from "../admin-usage.mjs";
import { LINK_DOMAIN } from "../../../shared/site.mjs";
import { writtenAt } from "../cache.mjs";
import { STATUS_NAMES } from "../board.mjs";
import { RESOURCES, roleSkillsOf } from "./resources.mjs";
import { problem, workerError, workerFailed, workerRefused, ERRORS } from "./errors.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";
import { spoken } from "../../../shared/phrases/refusals.mjs";
import { t, inPseudo } from "../../../shared/phrases/admin.mjs";
import { markContent } from "../../../shared/pseudo.mjs";
import { EVENT_RULES } from "../../../shared/event-rules.mjs";
import { syncBrief } from "../brief-drive.mjs";
import { roleSkillTexts } from "../role-skills.mjs";
import { servedDocs } from "../team-texts.mjs";

/** The assembled command list: the registry (../commands.mjs) fills it once all domains are loaded. Commands read it when called. */
export const COMMANDS = [];

export const PERIOD_DAYS = [7, 30, 90, 365, 3660];
export const DAYS = { days: z.int().describe(t("fields.days")).default(30) };
export const clampDays = (d) => {
  const n = Number(d) || 30;
  return PERIOD_DAYS.includes(n) ? n : Math.min(Math.max(Math.round(n), 1), 3660);
};
export const VISITOR_BATCH = 10;
export const NAME_RE = /^[a-z0-9-]+(?:\/[a-z0-9]+)?$/;
// a link's short address as it appears in a post: [https://]word.daetotyoma.com[/code-or-name]
export const SHORT_ADDRESS_RE = new RegExp(
  `^(?:https?://)?[a-z0-9-]+\\.${LINK_DOMAIN.replace(/\./g, "\\.")}(?:/[a-z0-9/-]*)?(?:\\?.*)?$`,
);
export const ok = (data) => ({ ok: true, data });
/** The last @draft_tg file from the inbox (kind tg-drafts): { messages, generated_at, received_at } or { error } with the reason. */
export async function lastDrafts(ctx) {
  const r = await ctx.callGo("/api/inbox/tg-drafts?limit=1");
  if (!(r.ok && r.data)) return { failed: workerFailed("go", r) };
  const last = r.data.history?.[0];
  if (!last) return { failed: problem("tg_drafts_missing") };
  return {
    messages: last.body?.messages || [],
    generated_at: last.body?.generated_at ?? null,
    received_at: last.received_at,
  };
}

/** Files of @draft_tg messages that lie in the file storage (inbox kind tg-draft-files, one file per message; the worker gives at most the
 *  kind's history): msg_id → file_id of the latest one. The inbox did not answer — an empty map: tg_drafts still gives the messages. */
export async function draftFileIds(ctx) {
  const r = await ctx.callGo("/api/inbox/tg-draft-files?limit=200");
  const out = new Map();
  for (const m of (r.ok && r.data?.history) || []) {
    const { msg_id, file_id } = m.body || {};
    if (msg_id && file_id && !out.has(msg_id)) out.set(msg_id, file_id);
  }
  return out;
}

/** A message of the last @draft_tg file: a post with draft_msg_id publishes that same attachment; a foreign id must not occur. A message without media
 *  is refused (the photo of a post needs one) unless `textOk` — post_own takes a text-only draft too: its text comes from the post, nothing is attached.
 *  The file holds the last 30 messages only, so an older one is known by its picture in the file storage: the userbot sent it from that very
 *  message, and it copies the message into the post by the same id. */
export async function findDraftMessage(ctx, msgId, { textOk = false } = {}) {
  const last = await lastDrafts(ctx);
  if (last.failed) return last;
  const m = last.messages.find((x) => x.msg_id === msgId);
  if (!m)
    return (await draftFileIds(ctx)).has(msgId)
      ? { message: { msg_id: msgId, media: true } }
      : { failed: problem("draft_msg_missing", { id: msgId }) };
  if (!m.media && !textOk) return { failed: problem("draft_msg_no_media", { id: msgId }) };
  return { message: m };
}

export const fromGo = (r) =>
  r.ok && r.data && !r.data.error
    ? ok(r.data)
    : r.data?.error && r.status !== 401 && r.status !== 429 && r.status !== 503 && !platformLimit(r)
      ? workerRefused("go", r)
      : workerFailed("go", r);
export const fromSocial = (r) => (r.ok && r.data ? ok(r.data) : workerFailed("social", r));

// The comment count under channel posts is sent by the minion2 userbot to the inbox (kind tg-comments): t.me/s/ does not have it.
export const TG_COMMENTS = "tg-comments";
/** The last tg-comments → { counts: { id: number } | null, source: { discussion, changed_at, received_at, posts, note } }; note — why
 *  posts have null (no count came, the channel has no discussion chat, the inbox is unavailable), else null.
 *  changed_at is when the count last CHANGED, not when it was read: nas-update sends the file only when the numbers change
 *  (generated_at is not part of its fingerprint), so a quiet channel and a dead userbot look the same here — whether the counter is
 *  alive is seen from the minion2-nas heartbeat in versions. */
export function commentCounts(inbox) {
  const none = (note, extra = {}) => ({
    counts: null,
    source: { discussion: null, changed_at: null, received_at: null, posts: 0, ...extra, note },
  });
  if (!(inbox?.ok && inbox.data))
    return none(t("registry.comments.inboxDown", { problem: workerProblem(inbox || {}, GO_NAME) }));
  const last = inbox.data.history?.[0];
  if (!last) return none(t("registry.comments.notYet"));
  const { discussion, generated_at: changed_at = null, posts = {} } = last.body || {};
  const meta = { discussion, changed_at, received_at: last.received_at };
  if (!discussion) return none(t("registry.comments.noDiscussion"), meta);
  return { counts: posts, source: { ...meta, posts: Object.keys(posts).length, note: null } };
}

/** Command execution context: requests to the workers under the admin password, site build JSON, environment. */
export function context(env, request, extra = {}) {
  const go = goUrl(env),
    social = socialUrl(env),
    origin = new URL(request.url).origin;
  const h = request.headers;
  const surface = surfaceOf(request, extra.actor || "admin");
  return {
    env,
    go,
    social,
    surface,
    // page cache (cache.mjs): copies older than one's last write are not fresh; timings — measurements for Server-Timing
    freshAfter: writtenAt(request),
    timings: [],
    /** run() reports every call here: the router flushes what was collected into the surface counter (admin-usage.mjs); the go worker counts MCP */
    note: (name, ok) => noteCommand(request, name, surface, ok),
    // Who calls (admin — admin password, public — the open board, key — the team board key, mcp — an MCP token) and the client behind
    // it: the human's IP and User-Agent go to the worker as headers, so the voter code on the board is counted by them, not by Pages
    actor: extra.actor || "admin",
    agent: extra.agent || null,
    // role — the role from the team (workers/go/src/team.mjs): admin password — the owner (OWNER), MCP token — the role by token
    // (functions/_lib/mcp-tokens.mjs → resolveRole). Board signature and rights only by role; author / by from the request do not count.
    role: extra.role || ((extra.actor || "admin") === "admin" ? OWNER : null),
    agentVerified: !!(extra.agentVerified && extra.agent),
    canReview: !!extra.canReview,
    client: {
      ip: h.get("cf-connecting-ip") || "",
      ua: h.get("user-agent") || "",
      country: h.get("cf-ipcountry") || null,
    },
    callGo: (path, init) => call(env, `${go}${path}`, init),
    callSocial: (path, init) => call(env, `${social}${path}`, init),
    /** JSON collected at site build (/admin/data.json, videos.json, posts.json, links.json, audience.json) */
    assets: async (path) => {
      try {
        const r = await env.ASSETS.fetch(new URL(path, origin));
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    },
    /** open JSON without a password (e.g. /status of the feeds worker) */
    // coded words in it (a warning of a status, the note of a journal: { error, params }) get their phrase, as in call(),
    // and on a pseudo-locale page what it sent is content
    fetchJson: async (url) =>
      fetch(url, { signal: AbortSignal.timeout(10_000) })
        .then((r) => (r.ok ? r.json().then((data) => spoken(inPseudo() ? markContent(data) : data)) : null))
        .catch(() => null),
  };
}

export const text = (s) => String(s ?? "").trim();
/** «YYYY-MM-DDTHH:MM» from a datetime-local field — Vienna time → ISO with a zone; the rest (ISO with a zone, empty) as is. */
export function viennaIso(v) {
  const m = String(v ?? "")
    .trim()
    .match(/^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)$/);
  if (!m) return v;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(asUtc)
      .map((p) => [p.type, p.value]),
  );
  const offset = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute) - asUtc; // Vienna offset at this moment
  return new Date(asUtc - offset).toISOString();
}
// Mail to the site address is the main goal of the funnel: counted by an IFTTT applet (kind mail-in in the go worker inbox)
export const MAIL_KIND = "mail-in";
/** Mail over days from the mail-in history (newest first): how many and from which domains; counted_since — the oldest in the history. */
export function mailCount(history, days, now = Date.now()) {
  const from = new Date(now - days * 86_400_000).toISOString();
  const rows = history.filter((m) => m.received_at >= from);
  const by_domain = {};
  for (const m of rows) by_domain[m.body?.domain] = (by_domain[m.body?.domain] || 0) + 1;
  return { source: "IFTTT", letters: rows.length, by_domain, counted_since: history.at(-1)?.received_at ?? null };
}
export const lower = (s) => text(s).toLowerCase();
// ---------- agent board: commands call /api/board* of the go worker (workers/go/src/board.mjs) ----------
export const BOARD_KINDS = ["note", "task", "idea", "report", "question"];
export const BOARD_STATUSES = ["open", "doing", "done", "approved", "rejected"];
export const clientHeaders = (ctx) => ({
  "X-Client-Ip": ctx.client?.ip || "",
  "X-Client-Ua": String(ctx.client?.ua || "")
    .replace(/[^\x20-\x7e]/g, "")
    .slice(0, 300),
  "X-Client-Country": ctx.client?.country || "",
});
/** The caller's role for the worker: actor_id (role from the team); without a role — empty, the worker answers 403: only roles write
 *  on the board. The worker sets the signature and checks the chain by role. */
export const actorBody = (ctx) => ({ actor_id: ctx.role?.id || "" });
/** Board voter — agent:<role id>; without a role voting is impossible. */
export const agentVoter = (ctx) =>
  ctx.role?.id || ctx.role?.name ? `agent:${[...String(ctx.role.id || ctx.role.name)].slice(0, 60).join("")}` : null;
/** Waiting for an answer to an ask (command ask): default and maximum (the go worker returns its own limit — wait_max_s, it wins),
 *  how often to poll the worker and send progress to the client. Ask rules (whom, how many per hour) — workers/go/src/ask.mjs. */
export const ASK_WAIT = { defaultS: 300, maxS: 540, pollMs: 10_000, progressMs: 20_000 };
// NO_ROLE, REVIEW_ONLY, ARCHIVE_ONLY: the phrases in the default language, read when the module loads — for comparison only
// (tests/errors.test.mjs); a command refuses with problem(code), which speaks the language of the request.
export const NO_ROLE = ERRORS.no_role();
/** Accepting and rejecting tasks — lead, ceo and owner (whose task it is the worker decides: a lead's tasks are accepted by ceo or the
 *  boss who posted them). Archiving — management (shared/org.mjs → mayArchive: Tyoma, ceo, department leads). */
export const REVIEW = ["approved", "rejected"];
export const mayReview = (ctx) => ["owner", "lead", "ceo"].includes(ctx.role?.kind);
export const REVIEW_ONLY = ERRORS.review_only();
export const mayArchive = (ctx) => kindMayArchive(ctx.role?.kind);
export const ARCHIVE_ONLY = ERRORS.archive_only();
/** Task number №N or a note id from the command input: no wins over id; the worker's note path is /api/board/task/<№> or /api/board/<id>. */
export function noteRef(input = {}) {
  const no = Number(input.no),
    id = Number(input.id);
  if (Number.isInteger(no) && no > 0) return { path: `task/${no}`, label: `№${no}` };
  if (Number.isInteger(id) && id > 0) return { path: String(id), label: `#${id}` };
  return null;
}
/** Task statuses in words — for command summaries (a human reads the message after the action). */
export const STATUS_WORDS = STATUS_NAMES; // one dictionary with the pages (board.mjs)
/** How to show a note in command summaries: a task — №N, the rest — #id. */
export const noteLabel = (n) => (n?.task_no ? `№${n.task_no}` : `#${n?.id}`);
export async function boardAction(ctx, input, action, body) {
  const ref = noteRef(input);
  if (!ref) return problem("note_ref_required");
  if (!ctx.role) return problem("no_role");
  const voter = agentVoter(ctx);
  const r = await ctx.callGo(`/api/board/${ref.path}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
    body: JSON.stringify({ ...body, board: "admin", ...actorBody(ctx), ...(voter ? { voter } : {}) }),
  });
  return r.data?.note
    ? ok(r.data)
    : !r.data?.error && r.status === 404
      ? problem("note_not_found", {}, r.data)
      : workerError("go", r);
}
export const NO_PROP = z.int().describe(t("fields.no")).optional();
// Task type and links: rules and the check are in the go worker (board.mjs → linkFields, linksProblem), here only the input schema
export const LINK_PROPS = {
  type: z
    .enum([...TASK_TYPES, ""])
    .describe(t("fields.type"))
    .optional(),
  parent_no: z.string().describe(t("fields.parent_no")).optional(),
  related: z.string().describe(t("fields.related")).optional(),
};
export const roleOk = (ctx) => (ctx.role ? null : problem("no_role"));
// A video's short link code — the same formula as hashName in src/lib/golinks.ts and videoSlug in the go worker: 7 chars of SHA-256 of «network:id»
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export async function linkCode(source) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source)));
  return Array.from(bytes.slice(0, 7), (b) => ALPHABET[b % 31]).join("");
}
export const sourceOf = (platform, b) =>
  platform === "instagram"
    ? `instagram:${String(b?.url || "").match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1] ?? b?.id}`
    : `${platform}:${b?.id}`;
/** KV key with manual merge overrides (sketch page; open feed — functions/merge-overrides.json.js). */
export const MERGE_KEY = "video:merge";
/** Merge overrides made on the site: { merge: [{ names, at }], split: [...] }; no store or it is silent — empty. */
export async function readMerge(env) {
  try {
    return cleanDecisions((await env?.ADMIN_KV?.get(MERGE_KEY, "json")) || {});
  } catch {
    return { merge: [], split: [] };
  }
}
/** A video's text for a sketch row (video): the /admin/subtitles.json record — main track (cues, plain text, file addresses) and other — the remaining tracks; null — no text. */
export async function transcriptOf(ctx, row) {
  const id = row?.subtitles?.id;
  if (!id) return null;
  const j = await ctx.assets("/admin/subtitles.json");
  const e = (j?.entries || []).find((x) => x.id === id);
  if (!e) return null;
  const other = (e.tracks || [])
    .filter((t) => !t.primary)
    .map((t) => ({
      source: t.source,
      quality: t.quality,
      words: t.words,
      text: t.text,
      cues: t.cues_list || [],
      vtt: t.vtt,
      srt: t.srt,
    }));
  return {
    id: e.id,
    source: e.source,
    quality: e.quality,
    flags: e.flags,
    manual: e.manual,
    words: e.words,
    text: e.text,
    cues: e.cues,
    vtt: e.vtt,
    srt: e.srt,
    other,
  };
}

/** Growth over N days by the history of points { d, n, v }: the difference between the last point and a point at least N days old; null — too little history. */
export function growthOf(history, days = 7, field = "n") {
  const pts = (history || []).filter((h) => h && h[field] != null);
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1];
  const cutoff = new Date(Date.parse(last.d) - days * 86_400_000).toISOString().slice(0, 10);
  const base = [...pts].reverse().find((h) => h.d <= cutoff);
  return base ? last[field] - base[field] : null;
}
export const NET_NAMES = Object.fromEntries(FEED_NETWORKS.map((n) => [n.id, n.name])); // networks with a feed — the shared/networks.mjs reference
export const GROWTH_DAYS = [7, 30, 90];

// The last commit of the deploy branch on GitHub: first through the go worker (its secret GITHUB_TOKEN, Contents: Read), then directly —
// public repositories without a token, private ones (the site) with the optional GITHUB_TOKEN secret of the Pages project (without
// either, a private repository has no comparison with main). The answer is cached for 10 minutes through the Cache API so as not to
// hit the GitHub limit; «Versions» compares the live or reported version with it
export async function upstreamCommit(repo, branch = "main", token = "", callGo = null) {
  try {
    const url = `https://api.github.com/repos/${repo}/commits/${branch}`;
    const cache = globalThis.caches?.default;
    const key = new Request(`https://cache.daetotyoma.com/upstream/${repo}/${branch}`);
    const hit = cache ? await cache.match(key) : null;
    if (hit) return await hit.json();
    // First the go worker: it has a GitHub token (the worker's GITHUB_TOKEN secret), Pages may not have its own. If that fails — directly.
    const viaGo = callGo
      ? await callGo(`/api/upstream?repo=${encodeURIComponent(repo)}&branch=${encodeURIComponent(branch)}`).catch(
          () => null,
        )
      : null;
    if (viaGo?.ok && viaGo.data?.sha) {
      if (cache)
        await cache.put(
          key,
          new Response(JSON.stringify(viaGo.data), {
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" },
          }),
        );
      return viaGo.data;
    }
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "daetotyoma-admin",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const out = {
      sha: j.sha,
      date: j.commit?.committer?.date ?? j.commit?.author?.date ?? null,
      message: (j.commit?.message || "").split("\n")[0].slice(0, 120),
    };
    if (cache)
      await cache.put(
        key,
        new Response(JSON.stringify(out), {
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" },
        }),
      );
    return out;
  } catch {
    return null;
  }
}

// A hint to a network's state in words: from the service's answer in the status, tell what to do (so far one — Instagram lost the insights right)
export function hintOf(id, st) {
  const txt = `${st?.warning || ""} ${st?.error || ""}`;
  if (id === "instagram" && txt.includes("(#10)")) return t("registry.hint.instagramInsights");
  return null;
}

/** The whole catchup (a Pages wrapper over the go worker): start uses it too. */
export async function catchupRun(ctx, input = {}) {
  const no = roleOk(ctx);
  if (no) return no;
  const want = text(input.role).toLowerCase() || ctx.role.id;
  const own = want === ctx.role.id;
  if (!own && !isFull(ctx.role)) return problem("catchup_owner_only");
  const r = await ctx.callGo(
    `/api/board/catchup?role=${encodeURIComponent(want)}${own && ctx.role.kind !== "owner" ? "&mark=1" : ""}`,
  );
  if (r.status === 404 && r.data?.error === "not found")
    return problem("route_unknown", { path: "/api/board/catchup" });
  const res = fromGo(r);
  if (!res.ok) return res;
  // the template version and the rules hash are computed here, in Pages: the team://rules text is the one resources/read returns —
  // Drive's file over the build's /admin/docs.json (servedDocs)
  const rules = RESOURCES.find((x) => x.uri === "team://rules");
  const docs = await servedDocs(ctx);
  // Drive did not answer this time: the text served now is the repository's and may differ from the one the role already read.
  // Its hash is given back unchanged and nothing is called changed, or every role would read the rules twice — now and when Drive is back
  const unsure = docs?.drive?.unsure === true;
  const body = docs?.docs?.[rules.key]?.text;
  const sent = text(input.rules_hash);
  const hash = unsure && sent ? sent : body ? await rulesHash(body) : null;
  // the docs://map reference: hash of the document text the same way, the text is not put into the answer; the role reads it when map_changed
  const mapRes = RESOURCES.find((x) => x.uri === "docs://map");
  const mapBody = docs?.docs?.[mapRes.key]?.text;
  const mapSent = text(input.map_hash);
  const mhash = unsure && mapSent ? mapSent : mapBody ? await rulesHash(mapBody) : null;
  // skills — the skills assigned to the role in its card: read them before the first decision (resources/read skill://<name>/SKILL.md);
  // transport — how the role came (by User-Agent): curl means the environment lacks the ROUTINE_SETUP_LINE line
  return ok({
    ...res.data,
    ...(own && ctx.role.kind !== "owner" ? { skills: roleSkillsOf(ctx.role) } : {}),
    ...promptCheck(input.prompt_version),
    rules_hash: hash,
    ...(sent && hash && !unsure ? { rules_changed: sent !== hash } : {}),
    ...(mhash ? { map_hash: mhash } : {}),
    ...(mapSent && mhash && !unsure ? { map_changed: mapSent !== mhash } : {}),
    transport: transportOf(ctx.client?.ua),
  });
}

/** Limits of the start answer: how many event threads to expand, replies per thread and text characters. */
export const START_LIMITS = { threads: 3, replies: 3, text: 700, parent: 300, reply: 400 };
const clip = (s, n) => {
  const a = [...String(s ?? "")];
  return a.length > n ? `${a.slice(0, n - 1).join("")}…` : a.join("");
};
/** A queue task in one line: «№376 doing до 2026-12-03» (+ overdue, start, returns). */
export const queueLine = (q) =>
  [
    `№${q.no}`,
    q.status,
    q.due ? t("registry.queue.due", { date: q.due.slice(5) }) : "",
    q.start ? t("registry.queue.start", { date: q.start.slice(5) }) : "",
    q.overdue ? t("registry.queue.overdue") : "",
    q.returns ? t("registry.queue.returns", { n: q.returns }) : "",
  ]
    .filter(Boolean)
    .join(" ");
/** A thread note without service fields: only what the role works by. */
const minute = (iso) => String(iso ?? "").slice(0, 16);
const lean = (n, max, me) => {
  /** @type {Record<string, any>} */
  const o = {
    id: n.id,
    ...(n.task_no ? { no: n.task_no } : {}),
    kind: n.kind,
    from: n.role || n.author,
    ...(n.human ? { human: true } : {}),
    at: minute(n.created_at),
  };
  if (n.kind === "task")
    for (const k of [
      ...(n.assignee === me ? [] : ["assignee"]),
      "type",
      "parent_no",
      "status",
      "due",
      "start",
      "level",
      "estimate",
      "metric",
      "expect",
    ])
      if (n[k] != null && n[k] !== "" && !(k === "level" && n[k] === "normal")) o[k] = n[k];
  o.text = clip(n.text, max);
  return o;
};
/**
 * Hash of the role's brief and skills: the same short SHA-256 as for the rules. The brief, the skill list or the text of one of
 * the skills changes — the hash changes, so an edit of a skill's file on Drive reaches the role at its next start, with no deploy
 * (task 845). texts — the served texts by name (roleSkillTexts); a skill with no text counts by its name alone.
 */
export const briefHash = async (brief, skills, texts = null) => {
  const names = [...(skills || [])].sort();
  const marks = await Promise.all(
    names.map(async (n) => [n, typeof texts?.[n]?.text === "string" ? await rulesHash(texts[n].text) : null]),
  );
  return rulesHash(JSON.stringify([brief?.text ?? null, marks]));
};

/** The thread of one event: the note (usually a task), its parent and the last replies — one worker call per thread and one for the parent. */
async function eventThread(ctx, id) {
  const me = ctx.role.id;
  const r = await ctx.callGo(`/api/board/${id}?board=admin`);
  const note = r.ok ? r.data?.note : null;
  if (!note)
    return { id, error: r.status === 404 ? t("registry.start.noNote") : r.data?.error || workerProblem(r, GO_NAME) };
  const all = (r.data.replies || []).filter((x) => !x.hidden);
  const out = { ...lean(note, START_LIMITS.text, me) };
  if (note.parent_id) {
    const p = await ctx.callGo(`/api/board/${note.parent_id}?board=admin`);
    if (p.ok && p.data?.note) out.parent = lean(p.data.note, START_LIMITS.parent, me);
  }
  out.replies = all.slice(-START_LIMITS.replies).map((x) => lean(x, START_LIMITS.reply, me));
  if (all.length > START_LIMITS.replies) out.replies_more = all.length - START_LIMITS.replies;
  return out;
}

/** start: catchup + wake event threads + a compact queue; brief and skills only when the hash changes. */
/** Roles woken by a new draft of Tyoma (rule tg-draft-new): start shows them a line about drafts. */
const DRAFT_WATCHERS = EVENT_RULES.find((r) => r.id === "tg-draft-new")?.wake ?? [];

/** Tyoma's drafts for start: «черновиков Тёмы: N, новых: M» — N messages in the last @draft_tg file, M of them not yet a post
 *  (their msg_id is not in draft.msg_id of post_drafts posts: pending and decided). No file from the NAS or the worker did not answer —
 *  «нет данных: …», without numbers. */
export async function draftsDigest(ctx) {
  const last = await lastDrafts(ctx);
  if (last.failed)
    return {
      total: null,
      new: null,
      line: last.failed.code === "tg_drafts_missing" ? t("start.draftsNoFile") : t("start.draftsNoInbox"),
    };
  const model = (await ctx.callGo("/api/tg-posts")).data;
  if (!model || model.error) return { total: null, new: null, line: t("start.draftsNoPosts") };
  const used = new Set([...(model.drafts || []), ...(model.decided || [])].map((p) => p.draft?.msg_id).filter(Boolean));
  const fresh = last.messages.filter((m) => !used.has(m.msg_id)).length;
  return {
    total: last.messages.length,
    new: fresh,
    generated_at: last.generated_at,
    received_at: last.received_at,
    line: t("start.draftsLine", { total: last.messages.length, fresh }),
  };
}

export async function startRun(ctx, input = {}) {
  const no = roleOk(ctx);
  if (no) return no;
  if (ctx.role.kind === "owner") return problem("start_role_only");
  const c = await catchupRun(ctx, {
    prompt_version: input.prompt_version,
    rules_hash: input.rules_hash,
    map_hash: input.map_hash,
  });
  if (!c.ok) return c;
  const d = c.data;
  // the brief's source is its file on Drive (task 753): an edit of the owner there reaches the mirror here, before the role reads
  // it; Drive is down — the role works by the mirror as catchup gave it (syncBrief never throws and never fails a start)
  const synced = await syncBrief(ctx, ctx.role.id);
  if (synced.status === "pulled" && synced.brief) d.brief = synced.brief;
  const skills = d.skills || [];
  // the skills' texts are asked only for a role that has skills: Drive first, the repository when Drive does not answer
  const bhash = await briefHash(d.brief, skills, skills.length ? (await roleSkillTexts(ctx)).skills : null);
  const briefSame = text(input.brief_hash) === bhash;
  // event threads: unique note ids, newest first (the wake named the freshest last), at most START_LIMITS.threads
  const ids = [];
  for (const e of [...(d.events?.items || [])].reverse()) if (e.id && !ids.includes(e.id)) ids.push(e.id);
  const threads = await Promise.all(ids.slice(0, START_LIMITS.threads).map((id) => eventThread(ctx, id)));
  const drafts = DRAFT_WATCHERS.includes(ctx.role.id) ? await draftsDigest(ctx) : null;
  const short = (x) =>
    [
      `№${x.no}`,
      x.title ? `«${clip(x.title.replace(/^[^·]*·\s*/, ""), 60)}»` : "",
      x.from ? t("registry.start.from", { role: x.from }) : "",
    ]
      .filter(Boolean)
      .join(" ");
  return ok({
    role: d.role,
    since: d.since,
    ...(d.next_since ? { next_since: d.next_since } : {}),
    note: t("registry.start.note"),
    ...(d.waiting_on_me ? { waiting_on_me: d.waiting_on_me } : {}),
    ...(d.prompt_outdated ? { prompt_outdated: d.prompt_outdated } : {}),
    ...(d.rules_hash ? { rules_hash: d.rules_hash } : {}),
    ...("rules_changed" in d ? { rules_changed: d.rules_changed } : {}),
    ...(d.map_hash ? { map_hash: d.map_hash } : {}),
    ...("map_changed" in d ? { map_changed: d.map_changed } : {}),
    brief_hash: bhash,
    ...(briefSame ? { brief_changed: false } : { brief: d.brief ? d.brief.text : null, skills }),
    ...(d.transport !== "mcp" ? { transport: d.transport } : {}),
    memo: d.memo ? d.memo.text : null,
    ...(d.grants?.length ? { grants: d.grants } : {}),
    counts: d.counts,
    ...(drafts ? { drafts } : {}),
    queue: (d.queue?.items || []).map(queueLine).join("; "),
    ...(d.queue?.more ? { queue_more: d.queue.more } : {}),
    ...(d.review?.items?.length ? { review: d.review.items.map(short) } : {}),
    ...(d.handed?.items?.length ? { handed: d.handed.items.map(short) } : {}),
    ...(d.replies?.items?.length
      ? {
          replies: d.replies.items.map((x) => ({
            id: x.id,
            thread: x.thread,
            ...(x.no ? { no: x.no } : {}),
            from: x.from,
            at: minute(x.at),
            text: x.text,
          })),
        }
      : {}),
    events: (d.events?.items || [])
      .map((e) => [e.event, e.no ? `№${e.no}` : e.id ? `#${e.id}` : "", minute(e.at)].filter(Boolean).join(" "))
      .join("; "),
    threads,
    ...(ids.length > START_LIMITS.threads ? { threads_more: ids.slice(START_LIMITS.threads) } : {}),
  });
}
