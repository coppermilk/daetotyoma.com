// Автопостинг, этап 1 «каркас» (план #1546, задача №374): очередь роликов и копия файла с Google Диска во временное хранилище R2.
// Публикаций в этом этапе нет — статус «готов» значит «файл в R2, ждёт этапа 2». Очередь — один ключ KV (AUTOPOST_KEY);
// файл — R2 (привязка AUTOPOST, `wrangler.toml`), после публикации или отмены он удаляется. Входы воркера — только под паролем
// админки (dashGate в index.mjs): GET /autopost/queue.json, POST /autopost/add, POST /autopost/cancel. Админка и MCP ходят сюда
// через команды реестра autopost_queue, autopost_add, autopost_cancel (functions/_lib/commands.mjs).
//
// Подхват с Диска (№426, эталон — описание Тёмы в №409): раз в час и по кнопке «Проверить сейчас» воркер читает папку
// видеобиблиотеки и сам ставит новые файлы в очередь — POST /autopost/check, настройки (папка, дни и окно слота, сети) —
// POST /autopost/settings (ключ KV SETTINGS_KEY). Читать папку правом drive.file нельзя — оно видит только выбранные файлы, —
// поэтому опрос идёт по входу Google воркера (тот же, что у YouTube) с правом DRIVE_SCOPE: его даёт /login/youtube?drive=1.
// Время таким роликам ставит правило слотов (shared/slots.mjs), подпись — имя файла как есть.
//
// Этап 2 (№427): публикация в сети — publish.mjs, раз в час. Запись идёт дальше: ready → publishing → published или error;
// по каждой сети — posts[сеть] со статусом, ссылкой на пост и причиной ошибки. Публикацию включает Тёма настройкой publish
// (POST /autopost/settings): пока она выключена, очередь копит ролики, а в сети ничего не уходит.
import { PUBLISH_IDS, captionLimit } from "../../../shared/networks.mjs";
import { DEFAULT_SCHEDULE, SLOT_TZ, parseSchedule, planSlots } from "../../../shared/slots.mjs";
import { PUBLISHERS, heldBeforePublish } from "./publish.mjs";
import { refuse, Refused, refusalOf } from "../../../shared/refusal.mjs";
import { refusalPhrase } from "../../../shared/phrases/refusals.mjs";

export const AUTOPOST_KEY = "autopost:queue";
/** Сети, в которые можно поставить ролик (порядок — как в плане #1546: этапы 2–5). Публикует воркер начиная с этапа 2. */
export const AUTOPOST_NETWORKS = PUBLISH_IDS; // сети очереди — из справочника сетей (shared/networks.mjs)
export const AUTOPOST_STATUSES = ["copying", "ready", "publishing", "published", "error", "cancelled"];
export const MAX_QUEUE = 200; // записей в очереди с отменёнными и ошибками; старые закрытые уходят первыми
export const MAX_CAPTION = 5000; // общая подпись: в сеть уходит не длиннее её предела (shared/networks.mjs, caption_limit)
export const MAX_BYTES = 1024 ** 3; // 1 ГБ: ролик-скетч в разы меньше; больше — не копируем
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
export const SETTINGS_KEY = "autopost:settings";
/** Память опроса Диска: seen — id файлов, которые уже вставали в очередь (отменённый ролик второй раз не придёт), last — итог последней проверки. */
export const DRIVE_KEY = "autopost:drive";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const MAX_PER_CHECK = 5; // новых файлов за одну проверку: остальные — следующей, чтобы запуск не упёрся во время
const MAX_SEEN = 1000;
/** Копия живёт в воркере не дольше 15 минут (потолок крона по времени стены): позже запись уже не копируется, а оборвалась. */
export const COPY_TIMEOUT_MS = 15 * 60_000;
const LIST_SIZE = 100; // сколько самых новых файлов папки смотрит одна проверка
/** Сети роликов с Диска по умолчанию — те, чьи воркфлоу у Тёмы включены (№409): все, кроме TikTok. */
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
/** The reason in words, for the one line this module writes for a person itself: the summary of a Drive check («file: reason; …»). */
const said = (x) => refusalPhrase(x.error, x.params) ?? x.error;
/** What the login of Google threw: our refusal (an expired login) as it is, a third party's words cut to 200 characters. */
const thrown = (err) =>
  err instanceof Refused ? refusalOf(err) : { error: String(err?.message || err).slice(0, 200) };

/** Проверка входа autopost_add: { ok, value } или { ok: false, error, params } — отказ кодом (shared/refusal.mjs). now — для проверки времени (не в прошлом дальше часа). */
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
  // своя подпись для сети (необязательно): { сеть: текст } — только для выбранных сетей, обрезается по пределу сети; пустая — общая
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

/** Метаданные файла Диска → { ok, name, mime, size } или { ok: false, error, params } (отказ кодом): только видео и не больше MAX_BYTES. */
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

/** Подпись ролика с Диска — имя файла как есть, вместе с хештегами; убирается только расширение видео. */
export const captionFromName = (name) => clean(String(name ?? "").replace(VIDEO_EXT, ""), MAX_CAPTION);

/** Настройки подхвата с умолчаниями: папка не задана — опрос выключен. */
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

/** Папка из формы: адрес drive.google.com/drive/folders/<id> или сам id; пусто — опрос выключен. { ok, id } или { ok: false, error, params } — отказ кодом. */
export function parseFolder(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: true, id: null };
  const id = (raw.match(/\/folders\/([A-Za-z0-9_-]+)/) || raw.match(/[?&]id=([A-Za-z0-9_-]+)/) || [null, raw])[1];
  return DRIVE_ID.test(id) ? { ok: true, id } : { ok: false, ...refuse("autopost.folder_invalid") };
}

/**
 * Проверка входа autopost_settings поверх прежних настроек: { ok, value } или { ok: false, error, params } (отказ кодом). Новая папка — новая точка
 * отсчёта since: в очередь идут только файлы, появившиеся после неё, а не вся видеобиблиотека. publish — включить публикацию
 * в сети (true или false); не передано — остаётся как было. publish_since — момент включения публикации (переход false → true,
 * повторное включение ставит его заново): записи, созданные раньше, не публикуются (heldBeforePublish).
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

/** Новые файлы папки для очереди: которых нет ни в очереди, ни в памяти опроса; самые новые первыми, не больше limit. */
export function pickNew(files = [], items = [], seen = [], limit = MAX_PER_CHECK) {
  const known = new Set([...seen, ...items.filter((x) => !x.stale).map((x) => x.drive_id)]);
  return files
    .filter((f) => f && DRIVE_ID.test(f.id || "") && !known.has(f.id))
    .sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime)))
    .slice(0, limit);
}

/**
 * Записи, застрявшие в «копируется» дольше COPY_TIMEOUT_MS (запуск оборвался посреди копии), — в «ошибку» с причиной кодом.
 * Такая запись помечена stale: pickNew её не считает известной, и следующая проверка подхватит файл заново.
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

/** Ключ объекта в R2: id записи и безопасное имя файла. */
export const objectKey = (id, name) =>
  `autopost/${id}/${
    String(name)
      .replace(/[^\w.-]+/g, "_")
      .slice(-120) || "video"
  }`;

/** Очередь для показа: ближайшие сверху, закрытые (отмена, ошибка) — в конце, новые закрытые выше старых. */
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

/** Добавить запись, удерживая очередь в MAX_QUEUE: лишние закрытые (старые) выпадают; если открытых уже MAX_QUEUE — отказ. */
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

/** Сводка очереди: сколько в каком статусе и ближайшая публикация. */
export function summary(items = []) {
  const counts = Object.fromEntries(AUTOPOST_STATUSES.map((s) => [s, 0]));
  for (const x of items) counts[x.status] = (counts[x.status] || 0) + 1;
  const next = sortQueue(items).find((x) => x.status === "ready") || null;
  return { counts, next_at: next?.at ?? null };
}

/** Настройки выбора файла для страницы админки: ключ Picker (GOOGLE_PICKER_KEY), клиент OAuth (тот же, что у входа в YouTube)
 *  и номер проекта Google (первая часть id клиента — appId для Picker). Нет ключа или клиента — configured: false и что не так. */
export function pickerConfig(env) {
  const client_id = env.YOUTUBE_CLIENT_ID || "";
  const key = env.GOOGLE_PICKER_KEY || "";
  const app_id = (client_id.match(/^(\d+)-/) || [])[1] || "";
  const missing = [!key && "ключ Google Picker", !client_id && "клиент Google OAuth"].filter(Boolean);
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
 * Тело ответа очереди: записи, сводка, сети, хранилище, настройки выбора; schedule — правило слотов, drive — подхват с Диска
 * (папка, с какого момента берутся файлы, сети, есть ли у входа Google право читать Диск, итог последней проверки); publish —
 * публикация: включена ли, в какие сети воркер умеет публиковать и есть ли у входа каждой право публикации (access: true,
 * false или null — неизвестно). publishing — то же «включена ли» прежним полем.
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
  }; // ключ файла — только воркеру
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** Из тела ошибки Drive: { reason, message } — причина Google (errors[0].reason или details[].reason) и её текст, до 200 знаков, без токенов. */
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

/** Итог входа ?drive=1: выдал ли Google право читать Диск — по scope из его ответа. */
export const driveLine = (scope) =>
  String(scope || "")
    .split(/\s+/)
    .includes(DRIVE_SCOPE)
    ? "Право на Диск: есть."
    : "Право на Диск: нет (галочку не поставили): войдите ещё раз по /login/youtube?drive=1 и оставьте галочку Диска.";

/**
 * Причина отказа Drive кодом (№479; фраза — в каталоге): «войдите заново» — только для права и для 401, остальное названо своим именем.
 * what — "folder" или "file"; 404 и отказ по самому объекту — «не открыто аккаунту», API выключен — «включить в проекте».
 * Ответ Google без названной нами причины — его статус, причина и сообщение параметрами.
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

/** Видео папки, появившиеся после since: { ok, files: [{ id, name, mimeType, size, createdTime }] } — самые новые первыми. */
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

/** Скопировать файл Диска в R2 по токену Google. Токен никуда не сохраняется: он живёт час и нужен только на эту копию. */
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
  // R2 принимает поток только известной длины: длину берём из метаданных Диска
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
/** Расставить ролики с Диска по слотам заново — после отмены, смены расписания и новых файлов. */
async function replan(env, settings, now = Date.now()) {
  const items = await readQueue(env),
    planned = planSlots(items, settings, now);
  if (planned.some((x, i) => x.at !== items[i].at)) await writeQueue(env, planned);
  return planned;
}
/** Поменять одну запись по id в свежем чтении очереди (между копией и записью очередь могли поменять). */
export async function patchItem(env, id, patch) {
  const items = await readQueue(env);
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return null;
  items[i] = { ...items[i], ...patch, updated_at: new Date().toISOString() };
  await writeQueue(env, items);
  return items[i];
}

/**
 * Проверить папку Диска и поставить новые файлы в очередь. google — () => { token, scope } входа Google воркера или null.
 * Итог { at, reason, ok, found, added, error, params } пишется в память опроса (last) и возвращается; настроек нет — { ok: false, idle: true }
 * без записи. Запись в очередь идёт до копии: параллельная проверка увидит файл и не возьмёт его второй раз.
 * Отказ проверки — код и параметры (shared/refusal.mjs). Не скопировались файлы — error одной строкой «файл: причина; …»: эту
 * сводку воркер пишет для человека сам, причины в ней — фразами каталога; те же причины кодом — в failed: [{ file, error, params }].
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
  // ролик с ошибкой слот не держит: остальные встают ближе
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
 * Входы /autopost/* (пароль уже проверен в index.mjs). deps — что знает только index.mjs: google() — вход Google воркера
 * { token, scope }, scope() — права этого входа без обновления токена, publishAccess() — есть ли у входов сетей право
 * публикации ({ сеть: true | false | null }), log(last) — запись проверки Диска в журнал.
 * json(data, status) — ответ воркера, ctx — для waitUntil: копия идёт под waitUntil, чтобы обрыв соединения со стороны сайта
 * не оставил запись в «копируется».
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
  // Запись — только сервер-сервер от функции сайта (без Sec-Fetch-Site) или с этого же адреса: браузер с сохранённым паролем
  // не должен ставить ролики по чужой странице (как у /refresh)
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
    // ролик уже у сетей: снять запись — не значит снять посты, а файл нужен публикации до её итога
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
