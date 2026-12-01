// Автопостинг, этап 1 «каркас» (план #1546, задача №374): очередь роликов и копия файла с Google Диска во временное хранилище R2.
// Публикаций в этом этапе нет — статус «готов» значит «файл в R2, ждёт этапа 2». Очередь — один ключ KV (AUTOPOST_KEY);
// файл — R2 (привязка AUTOPOST, `wrangler.toml`), после публикации или отмены он удаляется. Входы воркера — только под паролем
// админки (dashGate в index.mjs): GET /autopost/queue.json, POST /autopost/add, POST /autopost/cancel. Админка и MCP ходят сюда
// через команды реестра autopost_queue, autopost_add, autopost_cancel (functions/_lib/commands.mjs).
import { PUBLISH_IDS, captionLimit } from "../../../shared/networks.mjs";

export const AUTOPOST_KEY = "autopost:queue";
/** Сети, в которые можно поставить ролик (порядок — как в плане #1546: этапы 2–5). Публикует воркер начиная с этапа 2. */
export const AUTOPOST_NETWORKS = PUBLISH_IDS; // сети очереди — из справочника сетей (shared/networks.mjs)
export const AUTOPOST_STATUSES = ["copying", "ready", "error", "cancelled"];
export const MAX_QUEUE = 200; // записей в очереди с отменёнными и ошибками; старые закрытые уходят первыми
export const MAX_CAPTION = 5000; // общая подпись: в сеть уходит не длиннее её предела (shared/networks.mjs, caption_limit)
export const MAX_BYTES = 1024 ** 3; // 1 ГБ: ролик-скетч в разы меньше; больше — не копируем
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;

const clean = (s, max) => [...String(s ?? "").replace(/\r\n?/g, "\n").trim()].slice(0, max).join("");

/** Проверка входа autopost_add: { ok, value } или { ok: false, error } словами. now — для проверки времени (не в прошлом дальше часа). */
export function parseAdd(input = {}, now = Date.now()) {
  const file_id = String(input.file_id ?? "").trim();
  if (!DRIVE_ID.test(file_id)) return { ok: false, error: "Нужен id файла Google Диска (file_id) — его даёт выбор файла на странице «Автопостинг»" };
  const token = String(input.access_token ?? "").trim();
  if (!token || token.length > 4096 || /\s/.test(token)) return { ok: false, error: "Нужен токен доступа Google с правом drive.file (access_token): его даёт выбор файла в админке" };
  const raw = Array.isArray(input.networks) ? input.networks : String(input.networks ?? "").split(/[\s,]+/);
  const networks = [...new Set(raw.map((n) => String(n).trim().toLowerCase()).filter(Boolean))];
  const bad = networks.filter((n) => !AUTOPOST_NETWORKS.includes(n));
  if (bad.length) return { ok: false, error: `Неизвестные сети: ${bad.join(", ")}; можно: ${AUTOPOST_NETWORKS.join(", ")}` };
  if (!networks.length) return { ok: false, error: "Выберите хотя бы одну сеть" };
  const t = Date.parse(String(input.at ?? ""));
  if (!Number.isFinite(t)) return { ok: false, error: "Нужно время публикации (at) — дата и время, например 2026-12-04T17:00:00+01:00" };
  if (t < now - 3_600_000) return { ok: false, error: "Время публикации уже прошло" };
  if (t > now + 366 * 86_400_000) return { ok: false, error: "Время публикации — не дальше года вперёд" };
  // своя подпись для сети (необязательно): { сеть: текст } — только для выбранных сетей, обрезается по пределу сети; пустая — общая
  const own = input.captions && typeof input.captions === "object" && !Array.isArray(input.captions) ? input.captions : {};
  const captions = Object.fromEntries(networks.map((n) => [n, clean(own[n], captionLimit(n))]).filter(([, text]) => text));
  return { ok: true, value: { file_id, token, networks: AUTOPOST_NETWORKS.filter((n) => networks.includes(n)), at: new Date(t).toISOString(), caption: clean(input.caption, MAX_CAPTION), captions } };
}

/** Метаданные файла Диска → { ok, name, mime, size } или { ok: false, error }: только видео и не больше MAX_BYTES. */
export function checkFile(meta) {
  if (!meta || typeof meta !== "object") return { ok: false, error: "Google Диск не отдал сведения о файле" };
  const mime = String(meta.mimeType || "");
  if (!mime.startsWith("video/")) return { ok: false, error: `Это не видео (${mime || "тип неизвестен"})` };
  const size = Number(meta.size);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "У файла нет размера: это ярлык или документ Google, а не загруженное видео" };
  if (size > MAX_BYTES) return { ok: false, error: `Файл больше ${MAX_BYTES / 1024 ** 3} ГБ` };
  return { ok: true, name: clean(meta.name, 200) || "video", mime, size };
}

/** Ключ объекта в R2: id записи и безопасное имя файла. */
export const objectKey = (id, name) => `autopost/${id}/${String(name).replace(/[^\w.-]+/g, "_").slice(-120) || "video"}`;

/** Очередь для показа: ближайшие сверху, закрытые (отмена, ошибка) — в конце, новые закрытые выше старых. */
export function sortQueue(items = []) {
  const open = (x) => x.status === "copying" || x.status === "ready";
  return [...items].sort((a, b) => (open(a) === open(b) ? (open(a) ? a.at.localeCompare(b.at) : (b.updated_at || "").localeCompare(a.updated_at || "")) : open(a) ? -1 : 1));
}

/** Добавить запись, удерживая очередь в MAX_QUEUE: лишние закрытые (старые) выпадают; если открытых уже MAX_QUEUE — отказ. */
export function pushItem(items = [], item) {
  const next = [...items, item];
  if (next.length <= MAX_QUEUE) return { ok: true, items: next };
  const closed = sortQueue(next).filter((x) => x.status === "cancelled" || x.status === "error");
  if (!closed.length) return { ok: false, error: `В очереди уже ${MAX_QUEUE} роликов — отмените лишние` };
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
  return { configured: !missing.length, missing, key: key || null, client_id: client_id || null, app_id: app_id || null, scope: "https://www.googleapis.com/auth/drive.file" };
}

/** Тело ответа очереди: записи, сводка, сети, хранилище, настройки выбора. */
export function queueView(env, items) {
  return { generated_at: new Date().toISOString(), stage: 1, publishing: false, storage: !!env.AUTOPOST, networks: AUTOPOST_NETWORKS, picker: pickerConfig(env), ...summary(items), items: sortQueue(items) };
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** Скопировать файл Диска в R2 по токену drive.file. Токен никуда не сохраняется: он живёт час и нужен только на эту копию. */
export async function copyFromDrive(env, { file_id, token }, id, fetchImpl = fetch) {
  const auth = { Authorization: `Bearer ${token}` };
  const metaRes = await fetchImpl(`${DRIVE}/${encodeURIComponent(file_id)}?fields=name,mimeType,size&supportsAllDrives=true`, { headers: auth });
  if (!metaRes.ok) return { ok: false, error: metaRes.status === 404 ? "Файл не найден: выберите его ещё раз через «Выбрать на Диске» (право drive.file видит только выбранные файлы)" : metaRes.status === 401 ? "Токен Google истёк — выберите файл ещё раз" : `Google Диск ответил ${metaRes.status}` };
  const file = checkFile(await metaRes.json().catch(() => null));
  if (!file.ok) return file;
  const key = objectKey(id, file.name);
  const res = await fetchImpl(`${DRIVE}/${encodeURIComponent(file_id)}?alt=media&supportsAllDrives=true`, { headers: auth });
  if (!res.ok || !res.body) return { ok: false, error: `Скачать с Диска не вышло: ${res.status}` };
  // R2 принимает поток только известной длины: длину берём из метаданных Диска
  const body = typeof FixedLengthStream === "function" ? res.body.pipeThrough(new FixedLengthStream(file.size)) : res.body;
  await env.AUTOPOST.put(key, body, { httpMetadata: { contentType: file.mime }, customMetadata: { drive_id: file_id, queue_id: id } });
  return { ok: true, key, name: file.name, mime: file.mime, size: file.size };
}

const readQueue = async (env) => { const v = await env.SOCIAL.get(AUTOPOST_KEY, "json").catch(() => null); return Array.isArray(v) ? v : []; };
const writeQueue = (env, items) => env.SOCIAL.put(AUTOPOST_KEY, JSON.stringify(items));
/** Поменять одну запись по id в свежем чтении очереди (между копией и записью очередь могли поменять). */
async function patchItem(env, id, patch) {
  const items = await readQueue(env);
  const i = items.findIndex((x) => x.id === id);
  if (i < 0) return null;
  items[i] = { ...items[i], ...patch, updated_at: new Date().toISOString() };
  await writeQueue(env, items);
  return items[i];
}

/**
 * Входы /autopost/* (пароль уже проверен в index.mjs). json(data, status) — ответ воркера, ctx — для waitUntil:
 * копия идёт под waitUntil, чтобы обрыв соединения со стороны сайта не оставил запись в «копируется».
 */
export async function handleAutopost(env, request, tail, ctx, json, fetchImpl = fetch) {
  if (tail === "queue.json" && request.method === "GET") return json(queueView(env, await readQueue(env)));
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // Запись — только сервер-сервер от функции сайта (без Sec-Fetch-Site) или с этого же адреса: браузер с сохранённым паролем
  // не должен ставить ролики по чужой странице (как у /refresh)
  const site = request.headers.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) return json({ error: "cross-site" }, 403);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || "")) return json({ error: "Нужно тело JSON (Content-Type: application/json)" }, 415);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Нужно тело JSON" }, 400);
  if (tail === "add") {
    if (!env.AUTOPOST) return json({ error: "У воркера social нет хранилища R2 (привязка AUTOPOST): PR этапа 1 ещё не слит или бакет не создан — docs/DEPLOY.md" }, 503);
    const p = parseAdd(input);
    if (!p.ok) return json({ error: p.error }, 400);
    const now = new Date().toISOString();
    const id = crypto.randomUUID().slice(0, 8);
    const item = { id, status: "copying", at: p.value.at, networks: p.value.networks, caption: p.value.caption, captions: p.value.captions, drive_id: p.value.file_id, name: null, size: null, key: null, error: null, created_at: now, updated_at: now };
    const pushed = pushItem(await readQueue(env), item);
    if (!pushed.ok) return json({ error: pushed.error }, 409);
    await writeQueue(env, pushed.items);
    const work = (async () => {
      try {
        const c = await copyFromDrive(env, p.value, id, fetchImpl);
        return await patchItem(env, id, c.ok ? { status: "ready", name: c.name, size: c.size, key: c.key } : { status: "error", error: c.error });
      } catch (err) {
        return await patchItem(env, id, { status: "error", error: `Копия не удалась: ${String(err?.message || err).slice(0, 200)}` });
      }
    })();
    ctx?.waitUntil?.(work);
    const done = await work;
    return done?.status === "ready" ? json({ ok: true, item: done }, 201) : json({ error: done?.error || "Копия не удалась", item: done }, 502);
  }
  if (tail === "cancel") {
    const id = String(input.id ?? "").trim();
    const items = await readQueue(env);
    const cur = items.find((x) => x.id === id);
    if (!cur) return json({ error: "Нет такой записи в очереди" }, 404);
    if (cur.status === "cancelled") return json({ ok: true, item: cur });
    if (cur.key && env.AUTOPOST) await env.AUTOPOST.delete(cur.key).catch(() => {});
    const item = await patchItem(env, id, { status: "cancelled", key: null });
    return json({ ok: true, item });
  }
  return json({ error: "not found" }, 404);
}
