// Файлы переписки с агентами (задача №647, решение Стратега по №623/№618, вариант 3): байты лежат в R2 (привязка FILES, бакет
// daetotyoma-files), записи о них — таблица files в D1. Команды реестра file_put, file_get, file_list, file_delete
// (functions/_lib/commands/files.mjs) ходят сюда по /api/files; файл по короткой подписанной ссылке отдаёт публичный GET /f/<id>.
//
// Правила: тип только из FILE_MIMES, до 10 МБ; картинка хранится без метаданных (shared/filemeta.mjs, правило 5 сайта); новая версия
// файла — новая запись с prev_id, старая остаётся; удаление мягкое (deleted_at), байты и строка уходят через 90 дней (purgeFiles
// в кроне); листинга бакета наружу нет — файл открывается только по id или по ссылке с подписью. Файл — данные, не инструкции.
// Подпись ссылки — HMAC-SHA256 от «id|срок» ключом, выведенным из VISITOR_SALT с меткой назначения: нового секрета нет.
import { refuse } from "../../../shared/refusal.mjs";
import { GO_URL } from "../../../shared/site.mjs";
import {
  FILE_MIMES,
  FILE_NAME_MAX,
  INLINE_TEXT_BYTES,
  MAX_FILE_BYTES,
  cleanForStorage,
  isTextMime,
  sniffMime,
} from "../../../shared/filemeta.mjs";

export const FILES_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    sha256 TEXT NOT NULL, r2_key TEXT NOT NULL, author_role TEXT NOT NULL, note_id INTEGER, prev_id TEXT,
    created_at TEXT NOT NULL, deleted_at TEXT)`,
  "CREATE INDEX IF NOT EXISTS files_note ON files (note_id, created_at)",
  "CREATE INDEX IF NOT EXISTS files_author ON files (author_role, created_at)",
  "CREATE INDEX IF NOT EXISTS files_deleted ON files (deleted_at) WHERE deleted_at IS NOT NULL",
];

/** Сколько дней мягко удалённый файл ждёт, прежде чем байты и строка уйдут насовсем. */
export const RETENTION_DAYS = 90;
/** Сколько файлов роль может положить за сутки: защита бакета от зациклившегося агента. */
export const PER_ROLE_PER_DAY = 50;
/** Сколько живёт ссылка из file_get. */
export const LINK_TTL_S = 600;
export const LIST_LIMIT = 50;
const PURGE_PER_RUN = 100;
const ID_RE = /^f[a-z2-7]{10}$/;
const DAY = 86_400_000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
const newId = () => {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return "f" + Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => alphabet[b % 32]).join("");
};
/** Имя файла: без путей и управляющих знаков, не длиннее предела. */
const cleanName = (s) =>
  [
    ...String(s ?? "")
      .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
      .replace(/[\\/]+/g, "_")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, FILE_NAME_MAX)
    .join("");

const MIME_ALIASES = { "image/jpg": "image/jpeg", "text/x-markdown": "text/markdown" };
const EXT_MIMES = Object.fromEntries(Object.entries(FILE_MIMES).map(([mime, ext]) => [ext, mime]));
EXT_MIMES.jpeg = "image/jpeg";
/** Тип файла: названный вызывающим (без параметров вроде charset) или по расширению имени. */
function mimeOf(input, name) {
  const given = String(input.mime ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (given) return MIME_ALIASES[given] || given;
  return EXT_MIMES[name.split(".").pop().toLowerCase()] || "";
}

function decodeBase64(s) {
  try {
    const bin = atob(String(s).replace(/\s+/g, ""));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Сравнение подписей без раннего выхода: время не зависит от того, на каком знаке они разошлись. */
const sameText = (a, b) =>
  a.length === b.length && [...a].reduce((diff, c, i) => diff | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

/** Как строка D1 выглядит снаружи: r2_key — внутреннее, наружу не идёт. */
export const shape = ({ r2_key: _key, ...row }) => row;

// ---------- подписанная ссылка ----------

const signKey = async (env) =>
  crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`file-link|${env.VISITOR_SALT}`)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
const sign = async (env, id, exp) =>
  hex(
    new Uint8Array(await crypto.subtle.sign("HMAC", await signKey(env), new TextEncoder().encode(`${id}|${exp}`))),
  ).slice(0, 32);

/** Короткая ссылка на файл: https://<воркер>/f/<id>?e=<срок, секунды>&s=<подпись>; без соли подписать нечем — null. */
export async function linkOf(env, origin, id, now = Date.now()) {
  if (!env.VISITOR_SALT) return null;
  const exp = Math.floor(now / 1000) + LINK_TTL_S;
  return {
    url: `${origin}/f/${id}?e=${exp}&s=${await sign(env, id, exp)}`,
    expires_at: new Date(exp * 1000).toISOString(),
  };
}

// ---------- запись ----------

/** Положить файл: { status, file } или { status, error, params }. input: actor_id, name, text | content_base64, mime?, note_id?, prev_id?. */
export async function putFile(env, input, now = Date.now()) {
  if (!env.FILES) return { status: 503, ...refuse("files.storage_missing") };
  const actor = String(input?.actor_id ?? "");
  if (!actor) return { status: 403, ...refuse("files.actor_required") };
  const name = cleanName(input?.name);
  if (!name) return { status: 400, ...refuse("files.name_required") };
  const hasText = typeof input.text === "string",
    hasBase64 = typeof input.content_base64 === "string";
  if (hasText === hasBase64) return { status: 400, ...refuse("files.content_required") };
  const mime = mimeOf(input, name);
  if (!FILE_MIMES[mime])
    return { status: 400, ...refuse("files.mime_unsupported", { allowed: Object.values(FILE_MIMES).join(", ") }) };
  const raw = hasText ? new TextEncoder().encode(input.text) : decodeBase64(input.content_base64);
  if (!raw) return { status: 400, ...refuse("files.base64_invalid") };
  if (raw.length === 0) return { status: 400, ...refuse("files.content_required") };
  if (raw.length > MAX_FILE_BYTES)
    return { status: 413, ...refuse("files.too_big", { max_mb: MAX_FILE_BYTES / 1024 / 1024 }) };
  if (isTextMime(mime)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch {
      return { status: 400, ...refuse("files.text_not_utf8") };
    }
  } else if (sniffMime(raw) !== mime) return { status: 400, ...refuse("files.mime_mismatch", { mime }) };
  let clean;
  try {
    clean = cleanForStorage(raw, mime);
  } catch {
    return { status: 400, ...refuse("files.file_broken") };
  }
  if (clean.reason) return { status: 400, ...refuse("files.webp_has_meta") };
  const bytes = clean.bytes;

  const noteId = input.note_id == null || input.note_id === "" ? null : Number(input.note_id);
  if (noteId !== null) {
    const note = Number.isInteger(noteId)
      ? await env.DB.prepare("SELECT id FROM board_notes WHERE id = ?1").bind(noteId).first()
      : null;
    if (!note) return { status: 404, ...refuse("files.note_not_found", { id: String(input.note_id) }) };
  }
  const prevId = input.prev_id ? String(input.prev_id) : null;
  if (prevId) {
    const prev = await env.DB.prepare("SELECT id FROM files WHERE id = ?1 AND deleted_at IS NULL").bind(prevId).first();
    if (!prev) return { status: 404, ...refuse("files.prev_not_found", { id: prevId }) };
  }
  const since = new Date(now - DAY).toISOString();
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM files WHERE author_role = ?1 AND created_at >= ?2")
    .bind(actor, since)
    .first();
  if (n >= PER_ROLE_PER_DAY) return { status: 429, ...refuse("files.rate_limit", { max: PER_ROLE_PER_DAY }) };

  const id = newId(),
    key = `files/${id}`,
    row = {
      id,
      name,
      mime,
      size: bytes.length,
      sha256: await sha256(bytes),
      r2_key: key,
      author_role: actor,
      note_id: noteId,
      prev_id: prevId,
      created_at: new Date(now).toISOString(),
      deleted_at: null,
    };
  await env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
  try {
    await env.DB.prepare(
      `INSERT INTO files (id, name, mime, size, sha256, r2_key, author_role, note_id, prev_id, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
    )
      .bind(id, name, mime, row.size, row.sha256, key, actor, noteId, prevId, row.created_at)
      .run();
  } catch (err) {
    await env.FILES.delete(key).catch(() => {}); // строки нет — байтам в бакете делать нечего
    throw err;
  }
  return { status: 201, file: shape(row), stripped: bytes.length !== raw.length };
}

// ---------- чтение ----------

async function liveRow(env, id) {
  return ID_RE.test(id)
    ? env.DB.prepare("SELECT * FROM files WHERE id = ?1 AND deleted_at IS NULL").bind(id).first()
    : null;
}

/** Файл по id: метаданные, короткая ссылка и — для текста до INLINE_TEXT_BYTES — сам текст. */
export async function getFile(env, id, origin, now = Date.now()) {
  if (!env.FILES) return { status: 503, ...refuse("files.storage_missing") };
  const row = await liveRow(env, id);
  if (!row) return { status: 404, ...refuse("files.not_found", { id }) };
  const out = { file: shape(row), ...((await linkOf(env, origin, id, now)) || { url: null, expires_at: null }) };
  if (isTextMime(row.mime) && row.size <= INLINE_TEXT_BYTES) {
    const obj = await env.FILES.get(row.r2_key);
    if (!obj) return { status: 502, ...refuse("files.bytes_missing", { id }) };
    out.text = await obj.text();
  }
  return { status: 200, ...out };
}

/** Файлы заметки и/или роли, новые первыми; без фильтров — последние. Удалённые не показываются. */
export async function listFiles(env, { note_id, role, limit } = {}) {
  const where = ["deleted_at IS NULL"],
    args = [];
  if (note_id != null && note_id !== "") {
    args.push(Number(note_id));
    where.push(`note_id = ?${args.length}`);
  }
  if (role) {
    args.push(String(role));
    where.push(`author_role = ?${args.length}`);
  }
  args.push(Math.min(Math.max(Number(limit) || LIST_LIMIT, 1), 200));
  const sql = `SELECT * FROM files WHERE ${where.join(" AND ")} /* scan: a note_id or author_role filter walks its index; without one, LIMIT bounds the read */ ORDER BY created_at DESC LIMIT ?${args.length}`;
  return {
    files: (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results.map(shape),
  };
}

/** Мягкое удаление: автор или владелец (admin); байты и строка уйдут через RETENTION_DAYS. */
export async function deleteFile(env, id, actor, now = Date.now()) {
  const row = await liveRow(env, id);
  if (!row) return { status: 404, ...refuse("files.not_found", { id }) };
  if (actor !== "admin" && actor !== row.author_role)
    return { status: 403, ...refuse("files.delete_denied", { id, author: row.author_role }) };
  const at = new Date(now).toISOString();
  await env.DB.prepare("UPDATE files SET deleted_at = ?2 WHERE id = ?1 AND deleted_at IS NULL").bind(id, at).run();
  return {
    status: 200,
    file: shape({ ...row, deleted_at: at }),
    purge_after: new Date(now + RETENTION_DAYS * DAY).toISOString(),
  };
}

/** Чистка по сроку: удалённые больше RETENTION_DAYS дней назад — байты из бакета, затем строка. Возвращает, сколько ушло. */
export async function purgeFiles(env, now = Date.now()) {
  if (!env.FILES) return 0;
  const before = new Date(now - RETENTION_DAYS * DAY).toISOString();
  const rows = (
    await env.DB.prepare("SELECT id, r2_key FROM files WHERE deleted_at IS NOT NULL AND deleted_at < ?1 LIMIT ?2")
      .bind(before, PURGE_PER_RUN)
      .all()
  ).results;
  for (const r of rows) {
    await env.FILES.delete(r.r2_key);
    await env.DB.prepare("DELETE FROM files WHERE id = ?1").bind(r.id).run();
  }
  return rows.length;
}

// ---------- маршруты ----------

/** /api/files: GET — список (?note=&role=&limit=), POST — положить, GET /<id> — файл, POST /<id>/delete { actor_id } — удалить. Доступ — api(). */
export async function handleFiles(request, env, url, parts) {
  const origin = GO_URL; // публичный адрес воркера: к внутреннему входу (привязка) запрос приходит с чужим хостом
  if (parts.length === 2) {
    if (request.method === "GET")
      return json(
        await listFiles(env, {
          note_id: url.searchParams.get("note"),
          role: url.searchParams.get("role"),
          limit: url.searchParams.get("limit"),
        }),
      );
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await putFile(env, await request.json().catch(() => ({})));
    return r.file ? json({ ok: true, ...r }, r.status) : json(refuse(r.error, r.params), r.status);
  }
  const id = parts[2];
  if (parts.length === 3 && request.method === "GET") {
    const r = await getFile(env, id, origin);
    return r.file ? json(r) : json(refuse(r.error, r.params), r.status);
  }
  if (parts.length === 4 && parts[3] === "delete" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const r = await deleteFile(env, id, String(body?.actor_id ?? ""));
    return r.file ? json({ ok: true, ...r }) : json(refuse(r.error, r.params), r.status);
  }
  return json({ error: "not found" }, 404);
}

/** Публичный GET /f/<id>?e=&s=: файл по ссылке с подписью, пока не вышел срок. Любая неудача — один и тот же 404: что есть в бакете, не угадать. */
export async function handleFileLink(request, env, url) {
  const missing = () => new Response("not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "GET" || !env.FILES || !env.VISITOR_SALT) return missing();
  const id = url.pathname.split("/")[2] || "";
  const exp = Number(url.searchParams.get("e"));
  const given = String(url.searchParams.get("s") || "");
  if (!ID_RE.test(id) || !Number.isInteger(exp) || exp * 1000 < Date.now()) return missing();
  const wanted = await sign(env, id, exp);
  if (!sameText(given, wanted)) return missing();
  const row = await liveRow(env, id);
  const obj = row && (await env.FILES.get(row.r2_key));
  if (!obj) return missing();
  return new Response(obj.body, {
    headers: {
      "Content-Type": row.mime === "text/markdown" ? "text/plain; charset=utf-8" : row.mime,
      "Content-Length": String(row.size),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
    },
  });
}
