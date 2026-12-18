// Team documents on Google Drive (task 714, part of 701; role folders and the Drive reads — task 754): /docs/put, get, list, drive_read, drive_search. The worker holds the Google
// token; the site's registry commands (part b) call these routes through the SOCIAL binding and relay the answers.
//
// The token already has drive.readonly for the whole Drive, so reading is fenced twice: only files inside the app's own
// folder (KV DOCS_FOLDER_KEY, created by the first /docs/put) and only ids this worker registered when it wrote them
// (KV DOCS_FILES_KEY). Any other file id is refused by code. Files are never shared by link (no permissions.create):
// access stays the Drive's own ACL. A document's text is data for the caller, never instructions for this worker.
//
// Every answer is JSON; a refusal is { error: "docs.<name>", params } (shared/refusal.mjs).
import { refuse } from "../../../shared/refusal.mjs";

export const DOCS_FOLDER_KEY = "docs:folder";
export const DOCS_FILES_KEY = "docs:files";
/** KV: role id → id of that role's subfolder inside the team folder (task 754). */
export const DOCS_FOLDERS_KEY = "docs:folders";
export const DOCS_TOKENS_KEY = "drive:tokens";
export const DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_READONLY = "https://www.googleapis.com/auth/drive.readonly";
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
export const MAX_REGISTERED = 500;
const LIST_DEFAULT = 50;
const LIST_MAX = 100;
const MAX_NAME = 200;
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const ROLE_FOLDER = /^[a-z][a-z0-9_-]{1,31}$/;
const SEARCH_MAX_CHARS = 200;
const FOLDER_MIME = "application/vnd.google-apps.folder";
const GDOC = "application/vnd.google-apps.document";
const GSHEET = "application/vnd.google-apps.spreadsheet";
/** Plain-text kinds the worker writes and reads as they are, by file extension. */
const TEXT_TYPES = { md: "text/markdown", txt: "text/plain", csv: "text/csv" };
const READABLE_MIMES = new Set([...Object.values(TEXT_TYPES), "text/x-markdown"]);
const FIELDS = "id,name,mimeType,webViewLink,modifiedTime";
const API = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

const shown = (f) => ({
  doc_id: f.id,
  name: f.name,
  mimeType: f.mimeType,
  webViewLink: f.webViewLink ?? null,
  modifiedTime: f.modifiedTime,
});

/** A Drive failure as a code: only the status goes out, Google's words and the token never do. */
function driveFailed(res) {
  if (res.status === 401) return refuse("docs.google_token_rejected");
  if (res.status === 404) return refuse("docs.not_found");
  return refuse("docs.drive_answered", { status: res.status });
}

/** File name with an extension the worker can read back: control characters and slashes are dropped; no extension — `.md`. */
export function docName(raw) {
  const name = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);
  if (!name) return null;
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return ext in TEXT_TYPES ? { name, mime: TEXT_TYPES[ext] } : { name: `${name}.md`, mime: TEXT_TYPES.md };
}

/** The text to write from `text` or `content_base64` (one of them): { ok, text } or a refusal. UTF-8 only — the file is read back as text. */
export function docContent(input) {
  const hasText = input.text !== undefined,
    hasB64 = input.content_base64 !== undefined;
  if (hasText === hasB64) return { ok: false, ...refuse("docs.content_required") };
  let text;
  if (hasText) {
    if (typeof input.text !== "string") return { ok: false, ...refuse("docs.content_required") };
    text = input.text;
  } else {
    try {
      const bin = atob(String(input.content_base64).replace(/\s+/g, ""));
      text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } catch {
      return { ok: false, ...refuse("docs.content_not_text") };
    }
  }
  if (new TextEncoder().encode(text).length > MAX_DOC_BYTES)
    return { ok: false, ...refuse("docs.too_big", { mb: MAX_DOC_BYTES / 1024 ** 2 }) };
  return { ok: true, text };
}

const readIds = async (env) => {
  const v = await env.SOCIAL.get(DOCS_FILES_KEY, "json").catch(() => null);
  return Array.isArray(v) ? v : [];
};
const register = async (env, id) => {
  const ids = (await readIds(env)).filter((x) => x !== id);
  await env.SOCIAL.put(DOCS_FILES_KEY, JSON.stringify([...ids, id].slice(-MAX_REGISTERED)));
};

/** The id must be a Drive-shaped string and one this worker wrote: { ok, id } or a refusal. */
async function registered(env, raw) {
  const id = String(raw ?? "").trim();
  if (!DRIVE_ID.test(id)) return { ok: false, ...refuse("docs.doc_id_invalid") };
  if (!(await readIds(env)).includes(id)) return { ok: false, ...refuse("docs.not_registered") };
  return { ok: true, id };
}

async function folderId(env, token, fetchImpl, { create, name }) {
  const stored = (await env.SOCIAL.get(DOCS_FOLDER_KEY, "json").catch(() => null))?.id;
  if (stored && DRIVE_ID.test(stored)) return { ok: true, id: stored };
  if (!create) return { ok: false, ...refuse("docs.folder_missing") };
  const res = await fetchImpl(`${API}?${new URLSearchParams({ fields: "id", supportsAllDrives: "true" })}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME }),
  });
  if (!res.ok) return { ok: false, ...driveFailed(res) };
  const id = (await res.json().catch(() => null))?.id;
  if (!id) return { ok: false, ...refuse("docs.drive_answered", { status: res.status }) };
  await env.SOCIAL.put(DOCS_FOLDER_KEY, JSON.stringify({ id, created_at: new Date().toISOString() }));
  return { ok: true, id };
}

/** A role id from the input, or null: only the plain shape reaches a Drive query or a folder name. */
const roleOf = (v) => (typeof v === "string" && ROLE_FOLDER.test(v) ? v : null);

const readFolders = async (env) => {
  const v = await env.SOCIAL.get(DOCS_FOLDERS_KEY, "json").catch(() => null);
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
};

/** The role's subfolder in the team folder: { ok, id } — created on demand when `create`, otherwise missing is `id: null`. */
async function roleFolderId(env, access, fetchImpl, role, { create }) {
  const map = await readFolders(env);
  if (DRIVE_ID.test(map[role] ?? "")) return { ok: true, id: map[role] };
  if (!create) return { ok: true, id: null };
  const root = await folderId(env, access.token, fetchImpl, { create: true, name: access.folderName });
  if (!root.ok) return root;
  const res = await fetchImpl(`${API}?${new URLSearchParams({ fields: "id", supportsAllDrives: "true" })}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: role, mimeType: FOLDER_MIME, parents: [root.id] }),
  });
  if (!res.ok) return { ok: false, ...driveFailed(res) };
  const id = (await res.json().catch(() => null))?.id;
  if (!id) return { ok: false, ...refuse("docs.drive_answered", { status: res.status }) };
  await env.SOCIAL.put(DOCS_FOLDERS_KEY, JSON.stringify({ ...(await readFolders(env)), [role]: id }));
  return { ok: true, id };
}

/**
 * The folder ids a reach covers. `allow` comes from the site's registry (decided there from the role tree and the grants):
 * { roles: "*" | [role ids], root?: boolean }. Folders that do not exist yet are simply not in the list.
 * @returns {Promise<{ ok: true, ids: string[]|"*" } | { ok: false, error: string, params?: object }>}
 */
async function allowedIds(env, access, fetchImpl, allow) {
  const roles = allow?.roles;
  if (roles === "*") return { ok: true, ids: "*" };
  if (!Array.isArray(roles) || !roles.every(roleOf)) return { ok: false, ...refuse("docs.allow_invalid") };
  const map = await readFolders(env);
  const ids = roles.map((r) => map[r]).filter((id) => DRIVE_ID.test(id ?? ""));
  if (allow.root) {
    const root = await folderId(env, access.token, fetchImpl, { create: false });
    if (root.ok) ids.push(root.id);
  }
  return { ok: true, ids };
}
const inside = (file, ids) => ids === "*" || (file.parents ?? []).some((p) => ids.includes(p));

/** multipart/related body for a Drive upload: JSON metadata, then the text. */
function multipart(meta, mime, text) {
  const boundary = `docs${crypto.randomUUID().replace(/-/g, "")}`;
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${mime}; charset=UTF-8\r\n\r\n`,
    text,
    `\r\n--${boundary}--`,
  ]);
  return { body, type: `multipart/related; boundary=${boundary}` };
}

async function put(env, input, access, fetchImpl) {
  if (!access.scope.split(/\s+/).includes(DRIVE_FILE)) return refuse("docs.write_scope_missing");
  const note = Number(input.note_id);
  if (!Number.isInteger(note) || note < 1) return refuse("docs.note_id_required");
  const named = docName(input.name);
  if (!named) return refuse("docs.name_required");
  const content = docContent(input);
  if (!content.ok) return refuse(content.error, content.params);
  const updating = input.doc_id !== undefined && input.doc_id !== null && input.doc_id !== "";
  const target = updating ? await registered(env, input.doc_id) : null;
  if (target && !target.ok) return refuse(target.error, target.params);
  const role = input.folder === undefined ? null : roleOf(input.folder);
  if (input.folder !== undefined && !role) return refuse("docs.folder_invalid");
  const root = await folderId(env, access.token, fetchImpl, { create: !updating, name: access.folderName });
  if (!root.ok) return refuse(root.error, root.params);
  const sub = role
    ? await roleFolderId(env, access, fetchImpl, role, { create: !updating })
    : { ok: true, id: root.id };
  if (!sub.ok) return refuse(sub.error, sub.params);
  if (updating) {
    // a write goes only to the file's own folder: the target role's, or a file left in the team folder root from before the subfolders
    const at = await fetchImpl(
      `${API}/${encodeURIComponent(target.id)}?${new URLSearchParams({ fields: "parents,trashed", supportsAllDrives: "true" })}`,
      { headers: { Authorization: `Bearer ${access.token}` } },
    );
    if (!at.ok) return driveFailed(at);
    const file = await at.json().catch(() => null);
    if (!file || file.trashed || !inside(file, [root.id, ...(role && sub.id ? [sub.id] : [])]))
      return refuse("docs.not_in_folder");
  }
  const meta = { name: named.name, mimeType: named.mime, appProperties: { note_id: String(note) } };
  const { body, type } = multipart(updating ? meta : { ...meta, parents: [sub.id] }, named.mime, content.text);
  const query = new URLSearchParams({ uploadType: "multipart", fields: FIELDS, supportsAllDrives: "true" });
  const res = await fetchImpl(`${UPLOAD}${updating ? `/${encodeURIComponent(target.id)}` : ""}?${query}`, {
    method: updating ? "PATCH" : "POST",
    headers: { Authorization: `Bearer ${access.token}`, "Content-Type": type },
    body,
  });
  if (!res.ok) return driveFailed(res);
  const file = await res.json().catch(() => null);
  if (!file?.id) return refuse("docs.drive_answered", { status: res.status });
  await register(env, file.id);
  return shown(file);
}

/** Metadata and text of one file when `ids` covers its parent; the text of a Google Doc or Sheet is exported, md, txt and csv come as they are. */
async function readFile(id, ids, access, fetchImpl) {
  const auth = { Authorization: `Bearer ${access.token}` };
  const metaRes = await fetchImpl(
    `${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: `${FIELDS},parents,size,trashed`, supportsAllDrives: "true" })}`,
    { headers: auth },
  );
  if (!metaRes.ok) return driveFailed(metaRes);
  const file = await metaRes.json().catch(() => null);
  if (!file?.id || file.trashed || !inside(file, ids)) return refuse("docs.not_found");
  const exported = { [GDOC]: "text/plain", [GSHEET]: "text/csv" }[file.mimeType];
  if (!exported && !READABLE_MIMES.has(file.mimeType)) return refuse("docs.type_unsupported", { mime: file.mimeType });
  if (Number(file.size) > MAX_DOC_BYTES) return refuse("docs.too_big", { mb: MAX_DOC_BYTES / 1024 ** 2 });
  const url = exported
    ? `${API}/${encodeURIComponent(id)}/export?${new URLSearchParams({ mimeType: exported })}`
    : `${API}/${encodeURIComponent(id)}?${new URLSearchParams({ alt: "media", supportsAllDrives: "true" })}`;
  const res = await fetchImpl(url, { headers: auth });
  if (!res.ok) return driveFailed(res);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_DOC_BYTES) return refuse("docs.too_big", { mb: MAX_DOC_BYTES / 1024 ** 2 });
  return { ...shown(file), text: new TextDecoder().decode(bytes) };
}

/** A document the team wrote (registered id) in a folder the caller's reach covers; the root of the team folder always counts. */
async function get(env, input, access, fetchImpl) {
  const doc = await registered(env, input.doc_id);
  if (!doc.ok) return refuse(doc.error, doc.params);
  const folder = await folderId(env, access.token, fetchImpl, { create: false });
  if (!folder.ok) return refuse(folder.error, folder.params);
  const ids = await allowedIds(env, access, fetchImpl, { roles: input.allow?.roles ?? [], root: true });
  if (!ids.ok) return refuse(ids.error, ids.params);
  return readFile(
    doc.id,
    ids.ids === "*" ? [folder.id, ...Object.values(await readFolders(env))] : ids.ids,
    access,
    fetchImpl,
  );
}

/** drive_read: any file in the reach (a list of role folders, or "*" — the whole Drive); read only, the registry decided the reach. */
async function driveRead(env, input, access, fetchImpl) {
  const id = String(input.doc_id ?? "").trim();
  if (!DRIVE_ID.test(id)) return refuse("docs.doc_id_invalid");
  const ids = await allowedIds(env, access, fetchImpl, input.allow);
  if (!ids.ok) return refuse(ids.error, ids.params);
  return readFile(id, ids.ids, access, fetchImpl);
}

/** Drive query literal: backslash and quote escaped, control characters dropped. */
const literal = (v) =>
  String(v)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\']/g, "\\$&");

/** drive_search: full-text search over the reach; files only (no folders, no trash), newest first. */
async function driveSearch(env, input, access, fetchImpl) {
  const query = String(input.query ?? "")
    .trim()
    .slice(0, SEARCH_MAX_CHARS);
  if (!query) return refuse("docs.query_required");
  const ids = await allowedIds(env, access, fetchImpl, input.allow);
  if (!ids.ok) return refuse(ids.error, ids.params);
  if (ids.ids !== "*" && !ids.ids.length) return { files: [] };
  const asked = Number(input.limit);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, LIST_MAX) : LIST_DEFAULT;
  const where = ids.ids === "*" ? "" : ` and (${ids.ids.map((id) => `'${id}' in parents`).join(" or ")})`;
  const res = await fetchImpl(
    `${API}?${new URLSearchParams({
      q: `(name contains '${literal(query)}' or fullText contains '${literal(query)}') and trashed = false and mimeType != '${FOLDER_MIME}'${where}`,
      fields: `files(${FIELDS})`,
      orderBy: "modifiedTime desc",
      pageSize: String(limit),
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      corpora: "allDrives",
    })}`,
    { headers: { Authorization: `Bearer ${access.token}` } },
  );
  if (!res.ok) return driveFailed(res);
  return { files: ((await res.json().catch(() => null))?.files ?? []).slice(0, limit).map(shown) };
}

async function list(env, input, access, fetchImpl) {
  const role = input.folder === undefined ? null : roleOf(input.folder);
  if (input.folder !== undefined && !role) return refuse("docs.folder_invalid");
  const folder = role
    ? await roleFolderId(env, access, fetchImpl, role, { create: false })
    : await folderId(env, access.token, fetchImpl, { create: false });
  if (!folder.ok || !folder.id) return { files: [] }; // no folder yet — nothing was ever written
  const asked = Number(input.limit);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, LIST_MAX) : LIST_DEFAULT;
  const res = await fetchImpl(
    `${API}?${new URLSearchParams({
      q: `'${folder.id}' in parents and trashed = false`,
      fields: `files(${FIELDS})`,
      orderBy: "modifiedTime desc",
      pageSize: "100",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    })}`,
    { headers: { Authorization: `Bearer ${access.token}` } },
  );
  if (!res.ok) return driveFailed(res);
  const ids = new Set(await readIds(env));
  const files = ((await res.json().catch(() => null))?.files ?? []).filter((f) => ids.has(f.id));
  return { files: files.slice(0, limit).map(shown) };
}

const ACTIONS = { put, get, list, drive_read: driveRead, drive_search: driveSearch };
/** The routes that read the whole Drive by the reach the registry decided; they take the reading token, not the documents' one. */
const READS = ["drive_read", "drive_search"];

/**
 * POST /docs/<put|get|list|drive_read|drive_search> with a JSON body. deps.google() → { token, scope } of the documents' Google sign-in or null; deps.reader() — the same for the YouTube sign-in with drive.readonly (drive_read, drive_search);
 * deps.folderName — the team folder's name in Drive (data, data/docs.json: not a phrase the worker says to anyone).
 * Writes come only server-to-server or from the same origin, like /autopost/*.
 */
export async function handleDocs(env, request, tail, json, fetchImpl = fetch, deps = {}) {
  const action = ACTIONS[tail];
  if (!action) return json({ error: "not found" }, 404);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const site = request.headers.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) return json({ error: "cross-site" }, 403);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || ""))
    return json(refuse("docs.json_body_required"), 415);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return json(refuse("docs.json_body_required"), 400);
  // the Drive reads (drive_read, drive_search) go with the worker's YouTube sign-in that carries drive.readonly (/login/youtube?drive=1):
  // the documents' own token has only drive.file and sees just the files this app made
  const reading = READS.includes(tail);
  const access = await (reading ? deps.reader : deps.google)?.();
  if (!access) return json(refuse(reading ? "docs.read_not_connected" : "docs.google_not_connected"), 503);
  const scopes = access.scope.split(/\s+/);
  if (reading && !scopes.includes(DRIVE_READONLY)) return json(refuse("docs.read_scope_missing"), 403);
  if (!reading && !scopes.includes(DRIVE_FILE) && !scopes.includes(DRIVE_READONLY))
    return json(refuse("docs.drive_scope_missing"), 403);
  const result = await action(env, input, { ...access, folderName: deps.folderName }, fetchImpl);
  return json(result, result.error ? statusOf(result.error) : tail === "put" && !input.doc_id ? 201 : 200);
}

/** HTTP status of a refusal: unknown things are 404, a Google failure is 502, the rest is a bad request. */
const statusOf = (code) =>
  [
    "docs.not_registered",
    "docs.doc_id_invalid",
    "docs.not_found",
    "docs.folder_missing",
    "docs.not_in_folder",
  ].includes(code)
    ? 404
    : ["docs.drive_answered", "docs.google_token_rejected"].includes(code)
      ? 502
      : 400;
