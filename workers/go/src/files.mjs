// Files exchanged with agents: bytes live in R2 (binding FILES, bucket
// daetotyoma-files), records about them in the files table in D1. The registry commands file_put, file_get, file_list, file_delete
// (functions/_lib/commands/files.mjs) call here via /api/files; the public GET /f/<id> serves a file by a short signed link.
//
// Rules: type only from FILE_MIMES, up to 10 MB; an image is stored without metadata (shared/filemeta.mjs, site rule 5); a new version
// of a file is a new record with prev_id, the old one stays; deletion is soft (deleted_at), bytes and row go after 90 days (purgeFiles
// in the cron); there is no bucket listing outside — a file opens only by id or by a signed link. A file is data, not instructions.
// The link signature is HMAC-SHA256 of "id|expiry" with a key derived from VISITOR_SALT with a purpose label: no new secret.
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

/** How many days a soft-deleted file waits before bytes and row go for good. */
export const RETENTION_DAYS = 90;
/** How many files a role may put per day: protects the bucket from a looping agent. */
export const PER_ROLE_PER_DAY = 50;
/** Tyoma's own files a day: every picture he drops into @draft_tg lands under his name (inbox kind tg-draft-files), and one evening of
 *  albums is more than a role puts in a day. */
export const OWNER_PER_DAY = 300;
const perDay = (actor) => (actor === "admin" ? OWNER_PER_DAY : PER_ROLE_PER_DAY);
/** How long a link from file_get lives. */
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
/** File name: no paths or control characters, not longer than the limit. */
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
/** File type: named by the caller (without parameters like charset) or by the name's extension. */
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

/** Signature comparison without early exit: the time does not depend on which character they differ at. */
const sameText = (a, b) =>
  a.length === b.length && [...a].reduce((diff, c, i) => diff | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

/** How a D1 row looks from outside: r2_key is internal and does not go out. */
export const shape = ({ r2_key: _key, ...row }) => row;

// ---------- signed link ----------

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

/** Short link to a file: https://<worker>/f/<id>?e=<expiry, seconds>&s=<signature>; without a salt there is nothing to sign with — null. */
export async function linkOf(env, origin, id, now = Date.now()) {
  if (!env.VISITOR_SALT) return null;
  const exp = Math.floor(now / 1000) + LINK_TTL_S;
  return {
    url: `${origin}/f/${id}?e=${exp}&s=${await sign(env, id, exp)}`,
    expires_at: new Date(exp * 1000).toISOString(),
  };
}

// ---------- writing ----------

/** What a file is checked against before anything is written: name, type, content, size, and an image stripped of its metadata.
 *  → { name, mime, bytes, sha256 (of the bytes as stored), stripped } or a refusal { status, error, params }. input: name, text | content_base64, mime?. */
export async function prepareFile(input) {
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
  return {
    name,
    mime,
    bytes: clean.bytes,
    sha256: await sha256(clean.bytes),
    stripped: clean.bytes.length !== raw.length,
  };
}

/** Put a file: { status, file } or { status, error, params }. input: actor_id, name, text | content_base64, mime?, note_id?, prev_id?.
 *  ready — the same file already checked by prepareFile (the inbox compares its hash before it writes); without it the input is checked here. */
export async function putFile(env, input, now = Date.now(), ready = null) {
  if (!env.FILES) return { status: 503, ...refuse("files.storage_missing") };
  const actor = String(input?.actor_id ?? "");
  if (!actor) return { status: 403, ...refuse("files.actor_required") };
  const checked = ready ?? (await prepareFile(input));
  if (checked.error) return checked;
  const { name, mime, bytes } = checked;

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
  if (n >= perDay(actor)) return { status: 429, ...refuse("files.rate_limit", { max: perDay(actor) }) };

  const id = newId(),
    key = `files/${id}`,
    row = {
      id,
      name,
      mime,
      size: bytes.length,
      sha256: checked.sha256,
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
    await env.FILES.delete(key).catch(() => {}); // no row — the bytes have no business in the bucket
    throw err;
  }
  return { status: 201, file: shape(row), stripped: checked.stripped };
}

// ---------- reading ----------

async function liveRow(env, id) {
  return ID_RE.test(id)
    ? env.DB.prepare("SELECT * FROM files WHERE id = ?1 AND deleted_at IS NULL").bind(id).first()
    : null;
}

/** File by id: metadata, a short link and — for text up to INLINE_TEXT_BYTES — the text itself. */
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

/** Files of a note and/or role, newest first; without filters — the latest. Deleted ones are not shown. */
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

/** Soft delete: the author or the owner (admin); bytes and row go after RETENTION_DAYS. */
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

/** Cleanup by age: deleted more than RETENTION_DAYS days ago — bytes from the bucket, then the row. Returns how many went. */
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

// ---------- routes ----------

/** /api/files: GET — list (?note=&role=&limit=), POST — put, GET /<id> — file, POST /<id>/delete { actor_id } — delete. Access — api(). */
export async function handleFiles(request, env, url, parts) {
  const origin = GO_URL; // the worker's public address: a request to the internal entry (binding) arrives with a foreign host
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

/** Public GET /f/<id>?e=&s=: a file by a signed link until it expires. Any failure is the same 404: what is in the bucket cannot be guessed. */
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
