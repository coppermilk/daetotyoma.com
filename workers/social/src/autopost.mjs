// Autoposting, stage 1 "frame": the video queue and a copy of the file from Google Drive to temporary R2 storage.
// The queue is one KV key (AUTOPOST_KEY); the file is in R2 (the AUTOPOST binding, `wrangler.toml`), deleted after
// publishing or cancelling. The worker's inputs are only behind the admin password (dashGate in index.mjs):
// GET /autopost/queue.json, POST /autopost/add, POST /autopost/cancel. The admin and MCP come here through the registry
// commands autopost_queue, autopost_add, autopost_cancel (functions/_lib/commands.mjs).
//
// Pickup from Drive: once an hour and on the «Проверить сейчас» button the worker reads the video library folder and
// queues new files itself — POST /autopost/check; settings (folder, slot days and window, networks) —
// POST /autopost/settings (KV key SETTINGS_KEY). The drive.file right cannot read a folder — it sees only picked files —
// so polling goes through the worker's Google sign-in (the same as YouTube's) with the DRIVE_SCOPE right, granted by
// /login/youtube?drive=1. The time for such videos is set by the slot rule (shared/slots.mjs), the caption is the file
// name as is.
//
// Stage 2: publishing to the networks — publish.mjs, once an hour. An entry moves on: ready → publishing → published or
// error; per network — posts[network] with the status, a link to the post and the error reason. Tyoma turns publishing
// on with the publish setting (POST /autopost/settings): while it is off, the queue collects videos and nothing goes out.
import { PUBLISH_IDS, captionLimit } from "../../../shared/networks.mjs";
import { DEFAULT_SCHEDULE, SLOT_TZ, parseSchedule, planSlots } from "../../../shared/slots.mjs";
import { PUBLISHERS, heldBeforePublish } from "./publish.mjs";
import { refuse, Refused, refusalOf } from "../../../shared/refusal.mjs";
import { phraseOf as said, say } from "../../../shared/phrases/refusals.mjs";

export const AUTOPOST_KEY = "autopost:queue";
/** Networks a video can be queued for. The worker publishes from stage 2 on. */
export const AUTOPOST_NETWORKS = PUBLISH_IDS; // queue networks — from the network reference (shared/networks.mjs)
export const AUTOPOST_STATUSES = ["copying", "ready", "publishing", "published", "error", "cancelled"];
export const MAX_QUEUE = 200; // queue entries including cancelled and failed ones; old closed ones drop out first
export const MAX_CAPTION = 5000; // shared caption: what goes to a network is no longer than its limit (shared/networks.mjs, caption_limit)
export const MAX_BYTES = 1024 ** 3; // 1 GB: a sketch video is many times smaller; larger — not copied
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
export const SETTINGS_KEY = "autopost:settings";
/** Drive polling memory: seen — ids of files that were already queued (a cancelled video will not come a second time), last — the result of the last check. */
export const DRIVE_KEY = "autopost:drive";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const MAX_PER_CHECK = 5; // new files per check: the rest go in the next one, so that the run does not hit the time limit
const MAX_SEEN = 1000;
/** A copy lives in the worker no longer than 15 minutes (the cron's wall-time ceiling): later the entry is not copying but broken off. */
export const COPY_TIMEOUT_MS = 15 * 60_000;
const LIST_SIZE = 100; // how many of the folder's newest files one check looks at
/** Default networks for videos from Drive — those whose workflows Tyoma has on: all except TikTok. */
export const DEFAULT_AUTO_NETWORKS = PUBLISH_IDS.filter((n) => n !== "tiktok");
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;

const clean = (s, max) =>
  [
    ...String(s ?? "")
      .replace(/\r\n?/g, "\n")
      .trim(),
  ]
    .slice(0, max)
    .join("");

/** A refusal passed on from a stored result: its code and parameters; a line in plain words (a summary, an older record) as it is. */
const passOn = (x) => (x.params ? refuse(x.error, x.params) : { error: x.error });
/** The copy broke off with an exception: what was thrown (R2, the network) is the parameter of our refusal. */
const copyFailed = (err) => refuse("autopost.copy_failed", { message: String(err?.message || err).slice(0, 200) });
/** What the login of Google threw: our refusal (an expired login) as it is, a third party's words cut to 200 characters. */
const thrown = (err) =>
  err instanceof Refused ? refusalOf(err) : { error: String(err?.message || err).slice(0, 200) };

/** Check of the autopost_add input: { ok, value } or { ok: false, error, params } — a coded refusal (shared/refusal.mjs). now — for the time check (not more than an hour in the past). */
export function parseAdd(input = {}, now = Date.now()) {
  const file_id = String(input.file_id ?? "").trim();
  if (!DRIVE_ID.test(file_id)) return { ok: false, ...refuse("autopost.file_id_required") };
  const token = String(input.access_token ?? "").trim();
  if (!token || token.length > 4096 || /\s/.test(token))
    return { ok: false, ...refuse("autopost.access_token_required") };
  const raw = Array.isArray(input.networks) ? input.networks : String(input.networks ?? "").split(/[\s,]+/);
  const networks = [...new Set(raw.map((n) => String(n).trim().toLowerCase()).filter(Boolean))];
  const bad = networks.filter((n) => !AUTOPOST_NETWORKS.includes(n));
  if (bad.length)
    return {
      ok: false,
      ...refuse("autopost.networks_unknown", { bad: bad.join(", "), allowed: AUTOPOST_NETWORKS.join(", ") }),
    };
  if (!networks.length) return { ok: false, ...refuse("autopost.networks_required") };
  const t = Date.parse(String(input.at ?? ""));
  if (!Number.isFinite(t)) return { ok: false, ...refuse("autopost.at_required") };
  if (t < now - 3_600_000) return { ok: false, ...refuse("autopost.at_past") };
  if (t > now + 366 * 86_400_000) return { ok: false, ...refuse("autopost.at_too_far") };
  // a caption of its own per network (optional): { network: text } — only for the chosen networks, cut to the network's
  // limit; empty — the shared one
  const own =
    input.captions && typeof input.captions === "object" && !Array.isArray(input.captions) ? input.captions : {};
  const captions = Object.fromEntries(
    networks.map((n) => [n, clean(own[n], captionLimit(n))]).filter(([, text]) => text),
  );
  return {
    ok: true,
    value: {
      file_id,
      token,
      networks: AUTOPOST_NETWORKS.filter((n) => networks.includes(n)),
      at: new Date(t).toISOString(),
      caption: clean(input.caption, MAX_CAPTION),
      captions,
    },
  };
}

/** Drive file metadata → { ok, name, mime, size } or { ok: false, error, params } (a coded refusal): only video and at most MAX_BYTES. */
export function checkFile(meta) {
  if (!meta || typeof meta !== "object") return { ok: false, ...refuse("autopost.file_meta_missing") };
  const mime = String(meta.mimeType || "");
  if (!mime.startsWith("video/"))
    return {
      ok: false,
      ...(mime ? refuse("autopost.not_video", { mime }) : refuse("autopost.not_video_type_unknown")),
    };
  const size = Number(meta.size);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, ...refuse("autopost.file_size_missing") };
  if (size > MAX_BYTES) return { ok: false, ...refuse("autopost.file_too_big", { gb: MAX_BYTES / 1024 ** 3 }) };
  return { ok: true, name: clean(meta.name, 200) || "video", mime, size };
}

/** The caption of a video from Drive is the file name as is, hashtags included; only the video extension is removed. */
export const captionFromName = (name) => clean(String(name ?? "").replace(VIDEO_EXT, ""), MAX_CAPTION);

/** Pickup settings with defaults: no folder set — polling off. */
export function withDefaults(saved) {
  const s = saved && typeof saved === "object" ? saved : {};
  const schedule = parseSchedule(s);
  const networks = AUTOPOST_NETWORKS.filter((n) =>
    (Array.isArray(s.networks) ? s.networks : DEFAULT_AUTO_NETWORKS).includes(n),
  );
  return {
    folder_id: DRIVE_ID.test(s.folder_id || "") ? s.folder_id : null,
    since: s.since || null,
    ...(schedule.ok ? schedule.value : DEFAULT_SCHEDULE),
    networks,
    publish: s.publish === true,
    publish_since: s.publish === true && s.publish_since ? s.publish_since : null,
    updated_at: s.updated_at || null,
  };
}

/** Folder from the form: a drive.google.com/drive/folders/<id> address or the id itself; empty — polling off. { ok, id } or { ok: false, error, params } — a coded refusal. */
export function parseFolder(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: true, id: null };
  const id = (raw.match(/\/folders\/([A-Za-z0-9_-]+)/) || raw.match(/[?&]id=([A-Za-z0-9_-]+)/) || [null, raw])[1];
  return DRIVE_ID.test(id) ? { ok: true, id } : { ok: false, ...refuse("autopost.folder_invalid") };
}

/**
 * Check of the autopost_settings input over the previous settings: { ok, value } or { ok: false, error, params } (a coded
 * refusal). A new folder is a new since reference point: only files that appeared after it are queued, not the whole
 * video library. publish — turn publishing to the networks on (true or false); not passed — stays as it was.
 * publish_since — the moment publishing was turned on (a false → true transition; turning it on again resets it):
 * entries created earlier are not published (heldBeforePublish).
 */
export function parseSettings(input = {}, prev = withDefaults(), now = Date.now()) {
  const folder = parseFolder(input.folder);
  if (!folder.ok) return folder;
  const schedule = parseSchedule(input);
  if (!schedule.ok) return schedule;
  const raw = Array.isArray(input.networks) ? input.networks : String(input.networks ?? "").split(/[\s,]+/);
  const asked = [...new Set(raw.map((n) => String(n).trim().toLowerCase()).filter(Boolean))];
  const bad = asked.filter((n) => !AUTOPOST_NETWORKS.includes(n));
  if (bad.length)
    return {
      ok: false,
      ...refuse("autopost.networks_unknown", { bad: bad.join(", "), allowed: AUTOPOST_NETWORKS.join(", ") }),
    };
  if (!asked.length) return { ok: false, ...refuse("autopost.networks_required") };
  const at = new Date(now).toISOString();
  const publish = input.publish == null ? prev.publish : input.publish === true;
  return {
    ok: true,
    value: {
      folder_id: folder.id,
      since: folder.id && folder.id === prev.folder_id && prev.since ? prev.since : folder.id ? at : null,
      ...schedule.value,
      networks: AUTOPOST_NETWORKS.filter((n) => asked.includes(n)),
      publish,
      publish_since: publish ? (prev.publish ? prev.publish_since : at) : null,
      updated_at: at,
    },
  };
}

/** New folder files for the queue: those neither in the queue nor in the polling memory; newest first, at most limit. */
export function pickNew(files = [], items = [], seen = [], limit = MAX_PER_CHECK) {
  const known = new Set([...seen, ...items.filter((x) => !x.stale).map((x) => x.drive_id)]);
  return files
    .filter((f) => f && DRIVE_ID.test(f.id || "") && !known.has(f.id))
    .sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime)))
    .slice(0, limit);
}

/**
 * Entries stuck in "copying" longer than COPY_TIMEOUT_MS (the run broke off mid-copy) go to "error" with a coded reason.
 * Such an entry is marked stale: pickNew does not count it as known, and the next check picks the file up again.
 */
export function expireCopying(items = [], now = Date.now()) {
  const expired = [];
  const next = items.map((x) => {
    if (x.status !== "copying" || now - Date.parse(x.updated_at || x.created_at) <= COPY_TIMEOUT_MS) return x;
    expired.push(x);
    return {
      ...x,
      status: "error",
      stale: true,
      ...refuse("autopost.copy_timed_out", { minutes: COPY_TIMEOUT_MS / 60_000 }),
      updated_at: new Date(now).toISOString(),
    };
  });
  return { items: next, expired };
}

/** Object key in R2: the entry id and a safe file name. */
export const objectKey = (id, name) =>
  `autopost/${id}/${
    String(name)
      .replace(/[^\w.-]+/g, "_")
      .slice(-120) || "video"
  }`;

/** The queue for display: nearest on top, closed (cancelled, error) at the end, newer closed above older. */
export function sortQueue(items = []) {
  const open = (x) => x.status === "copying" || x.status === "ready" || x.status === "publishing";
  return [...items].sort((a, b) =>
    open(a) === open(b)
      ? open(a)
        ? a.at.localeCompare(b.at)
        : (b.updated_at || "").localeCompare(a.updated_at || "")
      : open(a)
        ? -1
        : 1,
  );
}

/** Add an entry keeping the queue within MAX_QUEUE: extra (old) closed ones drop out; if MAX_QUEUE are already open — refusal. */
export function pushItem(items = [], item) {
  const next = [...items, item];
  if (next.length <= MAX_QUEUE) return { ok: true, items: next };
  const closed = sortQueue(next).filter(
    (x) => x.status === "cancelled" || x.status === "error" || x.status === "published",
  );
  if (!closed.length) return { ok: false, ...refuse("autopost.queue_full", { max: MAX_QUEUE }) };
  const drop = new Set(closed.slice(-(next.length - MAX_QUEUE)).map((x) => x.id));
  return { ok: true, items: next.filter((x) => !drop.has(x.id)), dropped: [...drop] };
}

/** Queue summary: how many in each status and the nearest publication. */
export function summary(items = []) {
  const counts = Object.fromEntries(AUTOPOST_STATUSES.map((s) => [s, 0]));
  for (const x of items) counts[x.status] = (counts[x.status] || 0) + 1;
  const next = sortQueue(items).find((x) => x.status === "ready") || null;
  return { counts, next_at: next?.at ?? null };
}

/** File picker settings for the admin page: the Picker key (GOOGLE_PICKER_KEY), the OAuth client (the same as the YouTube
 *  sign-in) and the Google project number (the first part of the client id — appId for Picker). No key or client —
 *  configured: false and what is wrong. */
export function pickerConfig(env) {
  const client_id = env.YOUTUBE_CLIENT_ID || "";
  const key = env.GOOGLE_PICKER_KEY || "";
  const app_id = (client_id.match(/^(\d+)-/) || [])[1] || "";
  // what is missing, by key: the site names them (PICKER_PARTS in functions/_lib/publish.mjs)
  const missing = [!key && "picker_key", !client_id && "oauth_client"].filter(Boolean);
  return {
    configured: !missing.length,
    missing,
    key: key || null,
    client_id: client_id || null,
    app_id: app_id || null,
    scope: "https://www.googleapis.com/auth/drive.file",
  };
}

/**
 * Queue answer body: entries, summary, networks, storage, picker settings; schedule — the slot rule, drive — pickup from
 * Drive (the folder, from what moment files are taken, networks, whether the Google sign-in has the right to read Drive,
 * the last check's result); publish — publishing: whether it is on, which networks the worker can publish to and whether
 * each one's sign-in has the publish right (access: true, false or null — unknown). publishing — the same "is it on" in
 * the old field.
 */
export function queueView(env, items, { settings = withDefaults(), state = {}, scope = null, access = {} } = {}) {
  const drive = {
    folder_id: settings.folder_id,
    since: settings.since,
    networks: settings.networks,
    access: scope == null ? null : scope.includes(DRIVE_SCOPE),
    login: "/login/youtube?drive=1",
    last: state.last || null,
  };
  const publish = {
    enabled: settings.publish,
    networks: Object.keys(PUBLISHERS),
    access: Object.fromEntries(Object.keys(PUBLISHERS).map((n) => [n, access[n] ?? null])),
  };
  return {
    generated_at: new Date().toISOString(),
    stage: 2,
    publishing: settings.publish,
    publish,
    storage: !!env.AUTOPOST,
    networks: AUTOPOST_NETWORKS,
    picker: pickerConfig(env),
    schedule: { days: settings.days, from: settings.from, to: settings.to, tz: SLOT_TZ },
    drive,
    ...summary(items),
    items: sortQueue(items).map(({ file_token, ...shown }) =>
      heldBeforePublish(shown, settings) ? { ...shown, hold: refuse("publish.held_before_publish") } : shown,
    ),
  }; // the file key is for the worker only
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** From a Drive error body: { reason, message } — Google's reason (errors[0].reason or details[].reason) and its text, up to 200 characters, without tokens. */
async function driveFault(res) {
  const body = await res.json().catch(() => null);
  const e = body?.error && typeof body.error === "object" ? body.error : {};
  const reasons = [e.errors?.[0]?.reason, ...(Array.isArray(e.details) ? e.details.map((d) => d?.reason) : [])].filter(
    (r) => typeof r === "string",
  );
  const message = String(e.message || "")
    .replace(/ya29\.[\w.-]+|Bearer\s+\S+/gi, "[токен]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return { reasons, reason: reasons[0] || "", message };
}

/** Result of the ?drive=1 sign-in: whether Google granted the right to read Drive — by the scope in its answer. A line of the login's page (index.mjs). */
export const driveLine = (scope) =>
  String(scope || "")
    .split(/\s+/)
    .includes(DRIVE_SCOPE)
    ? say("autopost.drive_right_granted")
    : say("autopost.drive_right_missing");

/**
 * A Drive refusal reason as a code (the phrase is in the catalog): "sign in again" only for the right and for 401,
 * everything else is named by its own name. what — "folder" or "file"; 404 and a refusal on the object itself — "not
 * shared with the account", API disabled — "enable in the project". A Google answer without a reason we name — its status,
 * reason and message as parameters.
 */
export async function driveError(res, what = "folder") {
  const f = await driveFault(res);
  const has = (...names) => f.reasons.some((r) => names.includes(r));
  if (has("accessNotConfigured", "SERVICE_DISABLED")) return refuse("autopost.drive_api_disabled");
  if (has("insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT")) return refuse("autopost.drive_read_denied");
  if (res.status === 401) return refuse("autopost.google_token_rejected");
  if (res.status === 404 || has("notFound", "insufficientFilePermissions", "forbiddenForNonOrgAccounts"))
    return what === "file" ? refuse("autopost.file_not_shared") : refuse("autopost.folder_not_shared");
  const status = res.status;
  if (f.reason && f.message)
    return refuse("autopost.drive_answered_reason_message", { status, reason: f.reason, message: f.message });
  if (f.reason) return refuse("autopost.drive_answered_reason", { status, reason: f.reason });
  if (f.message) return refuse("autopost.drive_answered_message", { status, message: f.message });
  return refuse("autopost.drive_answered", { status });
}

/** Folder videos that appeared after since: { ok, files: [{ id, name, mimeType, size, createdTime }] } — newest first. */
export async function listFolder({ folder_id, since }, token, fetchImpl = fetch) {
  const q = [
    `'${folder_id}' in parents`,
    "trashed = false",
    "mimeType contains 'video/'",
    since && `createdTime > '${since}'`,
  ]
    .filter(Boolean)
    .join(" and ");
  const res = await fetchImpl(
    `${DRIVE}?${new URLSearchParams({ q, fields: "files(id,name,mimeType,size,createdTime)", orderBy: "createdTime desc", pageSize: String(LIST_SIZE), supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) return { ok: false, ...(await driveError(res, "folder")) };
  const data = await res.json().catch(() => null);
  return Array.isArray(data?.files)
    ? { ok: true, files: data.files }
    : { ok: false, ...refuse("autopost.drive_list_missing") };
}

/** Copy a Drive file to R2 by the Google token. The token is not stored anywhere: it lives an hour and is needed only for this copy. */
export async function copyFromDrive(env, { file_id, token }, id, fetchImpl = fetch) {
  const auth = { Authorization: `Bearer ${token}` };
  const metaRes = await fetchImpl(
    `${DRIVE}/${encodeURIComponent(file_id)}?fields=name,mimeType,size&supportsAllDrives=true`,
    { headers: auth },
  );
  if (!metaRes.ok) {
    if (metaRes.status === 404) return { ok: false, ...refuse("autopost.file_not_found") };
    return {
      ok: false,
      ...(metaRes.status === 401 ? refuse("autopost.google_token_expired") : await driveError(metaRes, "file")),
    };
  }
  const file = checkFile(await metaRes.json().catch(() => null));
  if (!file.ok) return file;
  const key = objectKey(id, file.name);
  const res = await fetchImpl(`${DRIVE}/${encodeURIComponent(file_id)}?alt=media&supportsAllDrives=true`, {
    headers: auth,
  });
  if (!res.ok || !res.body) return { ok: false, ...refuse("autopost.download_failed", { status: res.status }) };
  // R2 accepts only a stream of known length: the length comes from the Drive metadata
  const body =
    typeof FixedLengthStream === "function" ? res.body.pipeThrough(new FixedLengthStream(file.size)) : res.body;
  await env.AUTOPOST.put(key, body, {
    httpMetadata: { contentType: file.mime },
    customMetadata: { drive_id: file_id, queue_id: id },
  });
  return { ok: true, key, name: file.name, mime: file.mime, size: file.size };
}

export const readQueue = async (env) => {
  const v = await env.SOCIAL.get(AUTOPOST_KEY, "json").catch(() => null);
  return Array.isArray(v) ? v : [];
};
const writeQueue = (env, items) => env.SOCIAL.put(AUTOPOST_KEY, JSON.stringify(items));
export const readSettings = async (env) => withDefaults(await env.SOCIAL.get(SETTINGS_KEY, "json").catch(() => null));
const readState = async (env) => {
  const v = await env.SOCIAL.get(DRIVE_KEY, "json").catch(() => null);
  return { seen: Array.isArray(v?.seen) ? v.seen : [], last: v?.last || null };
};
/** Re-place the Drive videos into slots — after a cancel, a schedule change and new files. */
async function replan(env, settings, now = Date.now()) {
  const items = await readQueue(env),
    planned = planSlots(items, settings, now);
  if (planned.some((x, i) => x.at !== items[i].at)) await writeQueue(env, planned);
  return planned;
}
/** Change one entry by id in a fresh read of the queue (the queue may have changed between the copy and the write). */
export async function patchItem(env, id, patch) {
  const items = await readQueue(env);
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return null;
  items[i] = { ...items[i], ...patch, updated_at: new Date().toISOString() };
  await writeQueue(env, items);
  return items[i];
}

/**
 * Check the Drive folder and queue new files. google — () => { token, scope } of the worker's Google sign-in, or null.
 * The result { at, reason, ok, found, added, error, params } is written to the polling memory (last) and returned; no
 * settings — { ok: false, idle: true } without a write. The queue write happens before the copy: a parallel check sees
 * the file and does not take it a second time.
 * A check refusal is a code and parameters (shared/refusal.mjs). Files that did not copy — error is one line
 * "file: reason; …": the worker writes this summary for a person itself, the reasons in it are catalog phrases; the same
 * reasons as code are in failed: [{ file, error, params }].
 */
export async function checkDrive(env, { google, reason = "manual", now = Date.now(), fetchImpl = fetch } = {}) {
  const settings = await readSettings(env);
  if (!settings.folder_id) return { ok: false, idle: true, ...refuse("autopost.folder_not_set") };
  const state = await readState(env);
  const finish = async (out, seen = state.seen) => {
    const last = { at: new Date(now).toISOString(), reason, found: 0, added: [], ...out };
    await env.SOCIAL.put(DRIVE_KEY, JSON.stringify({ seen: seen.slice(-MAX_SEEN), last }));
    return last;
  };
  if (!env.AUTOPOST) return finish({ ok: false, ...refuse("autopost.storage_missing") });
  let access;
  try {
    access = await google?.();
  } catch (err) {
    return finish({ ok: false, ...thrown(err) });
  }
  if (!access?.token) return finish({ ok: false, ...refuse("autopost.google_not_connected") });
  if (!String(access.scope || "").includes(DRIVE_SCOPE))
    return finish({ ok: false, ...refuse("autopost.drive_scope_missing") });
  const list = await listFolder(settings, access.token, fetchImpl);
  if (!list.ok) return finish({ ok: false, ...refuse(list.error, list.params) });
  const { items: queue, expired } = expireCopying(await readQueue(env), now);
  if (expired.length) await writeQueue(env, queue);
  const retry = new Set(expired.map((x) => x.drive_id));
  const seenNow = state.seen.filter((id) => !retry.has(id));
  const fresh = pickNew(list.files, queue, seenNow);
  if (!fresh.length) return finish({ ok: true }, seenNow);
  const at = new Date(now).toISOString();
  const born = fresh.map((f) => ({
    id: crypto.randomUUID().slice(0, 8),
    status: "copying",
    source: "drive",
    at,
    file_at: f.createdTime || at,
    networks: settings.networks,
    caption: captionFromName(f.name),
    captions: {},
    drive_id: f.id,
    name: clean(f.name, 200) || null,
    size: null,
    key: null,
    error: null,
    created_at: at,
    updated_at: at,
  }));
  let items = queue;
  for (const item of born) {
    const pushed = pushItem(items, item);
    if (!pushed.ok) return finish({ ok: false, found: fresh.length, ...refuse(pushed.error, pushed.params) });
    items = pushed.items;
  }
  await writeQueue(env, planSlots(items, settings, now));
  const seen = [...seenNow, ...fresh.map((f) => f.id)];
  await finish({ ok: true, found: fresh.length }, seen);
  const errors = [],
    failed = [];
  for (const item of born) {
    let c;
    try {
      c = await copyFromDrive(env, { file_id: item.drive_id, token: access.token }, item.id, fetchImpl);
    } catch (err) {
      c = { ok: false, ...copyFailed(err) };
    }
    await patchItem(
      env,
      item.id,
      c.ok
        ? { status: "ready", name: c.name, size: c.size, key: c.key }
        : { status: "error", ...refuse(c.error, c.params) },
    );
    if (!c.ok) {
      errors.push(`${item.name || item.drive_id}: ${said(c)}`);
      failed.push({ file: item.name || item.drive_id, ...refuse(c.error, c.params) });
    }
  }
  // a failed video does not hold a slot: the others move closer
  await replan(env, settings, now);
  return finish(
    {
      ok: !errors.length,
      found: fresh.length,
      added: born.map((x) => x.name || x.drive_id),
      ...(errors.length ? { error: errors.join("; "), failed } : {}),
    },
    seen,
  );
}

/**
 * The /autopost/* inputs (the password is already checked in index.mjs). deps — what only index.mjs knows: google() —
 * the worker's Google sign-in { token, scope }, scope() — this sign-in's rights without refreshing the token,
 * publishAccess() — whether the network sign-ins have the publish right ({ network: true | false | null }), log(last) —
 * writing the Drive check to the journal.
 * json(data, status) — the worker's answer, ctx — for waitUntil: the copy runs under waitUntil so that the site dropping
 * the connection does not leave the entry in "copying".
 */
export async function handleAutopost(env, request, tail, ctx, json, fetchImpl = fetch, deps = {}) {
  const view = async () =>
    queueView(env, await readQueue(env), {
      settings: await readSettings(env),
      state: await readState(env),
      scope: (await deps.scope?.()) ?? null,
      access: (await deps.publishAccess?.()) ?? {},
    });
  if (tail === "queue.json" && request.method === "GET") return json(await view());
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // Writes only server-to-server from a site function (without Sec-Fetch-Site) or from this same address: a browser with a
  // saved password must not queue videos from someone else's page (as with /refresh)
  const site = request.headers.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) return json({ error: "cross-site" }, 403);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || ""))
    return json(refuse("autopost.json_content_type_required"), 415);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input))
    return json(refuse("autopost.json_body_required"), 400);
  if (tail === "add") {
    if (!env.AUTOPOST) return json(refuse("autopost.storage_not_set_up"), 503);
    const p = parseAdd(input);
    if (!p.ok) return json(refuse(p.error, p.params), 400);
    const now = new Date().toISOString();
    const id = crypto.randomUUID().slice(0, 8);
    const item = {
      id,
      status: "copying",
      at: p.value.at,
      networks: p.value.networks,
      caption: p.value.caption,
      captions: p.value.captions,
      drive_id: p.value.file_id,
      name: null,
      size: null,
      key: null,
      error: null,
      created_at: now,
      updated_at: now,
    };
    const pushed = pushItem(await readQueue(env), item);
    if (!pushed.ok) return json(refuse(pushed.error, pushed.params), 409);
    await writeQueue(env, pushed.items);
    const work = (async () => {
      try {
        const c = await copyFromDrive(env, p.value, id, fetchImpl);
        return await patchItem(
          env,
          id,
          c.ok
            ? { status: "ready", name: c.name, size: c.size, key: c.key }
            : { status: "error", ...refuse(c.error, c.params) },
        );
      } catch (err) {
        return await patchItem(env, id, { status: "error", ...copyFailed(err) });
      }
    })();
    ctx?.waitUntil?.(work);
    const done = await work;
    return done?.status === "ready"
      ? json({ ok: true, item: done }, 201)
      : json({ ...(done?.error ? passOn(done) : refuse("autopost.copy_failed_no_reason")), item: done }, 502);
  }
  if (tail === "cancel") {
    const id = String(input.id ?? "").trim();
    const items = await readQueue(env);
    const cur = items.find((x) => x.id === id);
    if (!cur) return json(refuse("autopost.not_found"), 404);
    if (cur.status === "cancelled") return json({ ok: true, item: cur });
    // the video is already at the networks: removing the entry does not remove the posts, and publishing needs the file until
    // its result
    if (cur.status === "publishing" || cur.status === "published")
      return json(refuse(cur.status === "published" ? "autopost.already_published" : "autopost.publishing_now"), 409);
    if (cur.key && env.AUTOPOST) await env.AUTOPOST.delete(cur.key).catch(() => {});
    const item = await patchItem(env, id, { status: "cancelled", key: null });
    await replan(env, await readSettings(env));
    return json({ ok: true, item });
  }
  if (tail === "settings") {
    const p = parseSettings(input, await readSettings(env));
    if (!p.ok) return json(refuse(p.error, p.params), 400);
    await env.SOCIAL.put(SETTINGS_KEY, JSON.stringify(p.value));
    await replan(env, p.value);
    return json({ ok: true, ...(await view()) });
  }
  if (tail === "check") {
    const work = checkDrive(env, { google: deps.google, reason: "manual", fetchImpl }).then(async (last) => {
      if (!last.idle) await deps.log?.(last);
      return last;
    });
    ctx?.waitUntil?.(work);
    const last = await work;
    return last.ok
      ? json({ ok: true, check: last, ...(await view()) })
      : json({ ...passOn(last), check: last }, last.idle ? 409 : 502);
  }
  return json({ error: "not found" }, 404);
}
