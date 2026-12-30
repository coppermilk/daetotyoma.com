// Team documents on Google Drive (task 714, part of 701; role folders and the Drive reads — task 754; role briefs — task 753;
// role skills — task 845; the team's texts — Tyoma's decision of 30.12.2026): /docs/put, get, list, drive_read, drive_search,
// brief_get, brief_put, skills_list, skill_put, texts_list, text_put. The worker holds the Google
// token; the site's registry commands (part b) call these routes through the SOCIAL binding and relay the answers.
//
// The token already has drive.readonly for the whole Drive, so reading is fenced twice: only files inside the app's own
// folder (KV DOCS_FOLDER_KEY, created by the first /docs/put) and only ids this worker registered when it wrote them
// (KV DOCS_FILES_KEY). Any other file id is refused by code. Files are never shared by link (no permissions.create):
// access stays the Drive's own ACL. A document's text is data for the caller, never instructions for this worker.
//
// Every answer is JSON; a refusal is { error: "docs.<name>", params } (shared/refusal.mjs).
import { refuse } from "../../../shared/refusal.mjs";
import { BRIEF_FOLDER, BRIEF_FILE_BYTES, briefFileName } from "../../../shared/brief-sync.mjs";
import {
  SKILL_FILE,
  SKILL_FILE_BYTES,
  SKILLS_CACHE_MS,
  SKILLS_MAX,
  bytesOf,
  isSkillName,
  skillNameOf,
  skillText,
} from "../../../shared/skill-files.mjs";

export const DOCS_FOLDER_KEY = "docs:folder";
export const DOCS_FILES_KEY = "docs:files";
/** KV: role id → id of that role's subfolder inside the team folder (task 754). */
export const DOCS_FOLDERS_KEY = "docs:folders";
/** KV: the briefs' folder «_briefs» and role id → id of that role's brief file: { folder, files } (task 753). Kept apart from
 *  DOCS_FILES_KEY on purpose: doc_put and doc_get know only the ids registered there, so no role writes a brief file. */
export const DOCS_BRIEFS_KEY = "docs:briefs";
/** KV: the role skills' folder «Skills» beside the team folder: { folder } (task 845). */
export const DOCS_SKILLS_KEY = "docs:skills";
/** KV: the last good read of that folder: { at, body } — served for SKILLS_CACHE_MS, and after it whenever Drive does not answer. */
export const DOCS_SKILLS_CACHE_KEY = "docs:skills:cache";
/** KV: the folder of the team's texts (the rules, the «where things are» reference) beside the team folder: { folder }. */
export const DOCS_TEXTS_KEY = "docs:texts";
/** KV: the last good read of that folder, kept and served as the skills' one is. */
export const DOCS_TEXTS_CACHE_KEY = "docs:texts:cache";
/** A folder of whole texts by name beside the team folder: where its id and its last good read are kept. */
const SHELVES = {
  skills: { folderKey: DOCS_SKILLS_KEY, cacheKey: DOCS_SKILLS_CACHE_KEY },
  texts: { folderKey: DOCS_TEXTS_KEY, cacheKey: DOCS_TEXTS_CACHE_KEY },
};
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
  // a brief file is written only by brief_put (the site's team_brief and brief_propose), whatever the registered list says
  if (target && Object.values((await readBriefs(env)).files).includes(target.id)) return refuse("docs.not_registered");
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

// ---------- role briefs: «Team documents/_briefs/<role id>.md» (task 753, shared/brief-sync.mjs) ----------
// The file is the source of a role's brief, the site keeps a mirror. Only these two routes touch it: the site's commands call
// them after the go worker checked who may edit the brief (shared/brief-rights.mjs). What to do with a changed file is decided
// at the edge; here — the file, its time and whether its last modifier is the signed-in user (the owner: by hand or through the site).

const readBriefs = async (env) => {
  const v = await env.SOCIAL.get(DOCS_BRIEFS_KEY, "json").catch(() => null);
  const files = v?.files && typeof v.files === "object" && !Array.isArray(v.files) ? v.files : {};
  return { folder: DRIVE_ID.test(v?.folder ?? "") ? v.folder : null, files };
};
const BRIEF_FIELDS = `${FIELDS},parents,size,trashed,lastModifyingUser(me)`;
/** The first file with this exact name in a folder (not in the trash), or null: { ok, id }. */
async function findByName(access, fetchImpl, parent, name, mime = null) {
  const q = `'${parent}' in parents and name = '${literal(name)}' and trashed = false${mime ? ` and mimeType = '${mime}'` : ""}`;
  const res = await fetchImpl(
    `${API}?${new URLSearchParams({ q, fields: "files(id)", pageSize: "1", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`,
    { headers: { Authorization: `Bearer ${access.token}` } },
  );
  if (!res.ok) return { ok: false, ...driveFailed(res) };
  return { ok: true, id: (await res.json().catch(() => null))?.files?.[0]?.id ?? null };
}

/** The folder of the briefs inside the team folder: remembered in KV, found by name after a lost KV, created on the first write. */
async function briefsFolderId(env, access, fetchImpl) {
  const map = await readBriefs(env);
  if (map.folder) return { ok: true, id: map.folder };
  const root = await folderId(env, access.token, fetchImpl, { create: true, name: access.folderName });
  if (!root.ok) return root;
  const found = await findByName(access, fetchImpl, root.id, BRIEF_FOLDER, FOLDER_MIME);
  if (!found.ok) return found;
  let id = found.id;
  if (!id) {
    const res = await fetchImpl(`${API}?${new URLSearchParams({ fields: "id", supportsAllDrives: "true" })}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: BRIEF_FOLDER, mimeType: FOLDER_MIME, parents: [root.id] }),
    });
    if (!res.ok) return { ok: false, ...driveFailed(res) };
    id = (await res.json().catch(() => null))?.id;
    if (!id) return { ok: false, ...refuse("docs.drive_answered", { status: res.status }) };
  }
  await env.SOCIAL.put(DOCS_BRIEFS_KEY, JSON.stringify({ ...(await readBriefs(env)), folder: id }));
  return { ok: true, id };
}

/**
 * brief_get { role, since? }: the role's brief file. No file (never written, deleted, moved out of the folder) — { missing: true };
 * `since` equal to the file's modifiedTime — { unchanged: true } without the text; a file too big to be a brief — { too_big: true }.
 * `mine` — the last modifier is the signed-in user.
 */
async function briefGet(env, input, access, fetchImpl) {
  const role = roleOf(input.role);
  if (!role) return refuse("docs.brief_role_invalid");
  const map = await readBriefs(env);
  const id = map.files[role];
  if (!DRIVE_ID.test(id ?? "")) return { role, missing: true };
  const auth = { Authorization: `Bearer ${access.token}` };
  const metaRes = await fetchImpl(
    `${API}/${encodeURIComponent(id)}?${new URLSearchParams({ fields: BRIEF_FIELDS, supportsAllDrives: "true" })}`,
    { headers: auth },
  );
  if (metaRes.status === 404) return { role, missing: true };
  if (!metaRes.ok) return driveFailed(metaRes);
  const file = await metaRes.json().catch(() => null);
  if (!file?.id || file.trashed || !inside(file, [map.folder])) return { role, missing: true };
  const base = { role, doc_id: file.id, modifiedTime: file.modifiedTime, mine: file.lastModifyingUser?.me === true };
  if (input.since && input.since === file.modifiedTime) return { ...base, unchanged: true };
  if (Number(file.size) > BRIEF_FILE_BYTES) return { ...base, too_big: true };
  const res = await fetchImpl(
    `${API}/${encodeURIComponent(id)}?${new URLSearchParams({ alt: "media", supportsAllDrives: "true" })}`,
    { headers: auth },
  );
  if (!res.ok) return driveFailed(res);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > BRIEF_FILE_BYTES) return { ...base, too_big: true };
  return { ...base, text: new TextDecoder().decode(bytes) };
}

/**
 * brief_put { role, text }: write the role's brief file whole (an empty text is a removed brief: the file stays, empty). The file
 * the map names is updated; one that is gone, in the trash or moved out of the folder is replaced by a new one (a file with
 * the role's name already in the folder is taken first, so a lost KV makes no duplicates).
 */
async function briefPut(env, input, access, fetchImpl) {
  if (!access.scope.split(/\s+/).includes(DRIVE_FILE)) return refuse("docs.write_scope_missing");
  const role = roleOf(input.role);
  if (!role) return refuse("docs.brief_role_invalid");
  if (typeof input.text !== "string") return refuse("docs.content_required");
  if (new TextEncoder().encode(input.text).length > BRIEF_FILE_BYTES)
    return refuse("docs.brief_too_big", { kb: BRIEF_FILE_BYTES / 1024 });
  const folder = await briefsFolderId(env, access, fetchImpl);
  if (!folder.ok) return refuse(folder.error, folder.params);
  const name = briefFileName(role);
  const meta = { name, mimeType: TEXT_TYPES.md };
  const query = new URLSearchParams({ uploadType: "multipart", fields: BRIEF_FIELDS, supportsAllDrives: "true" });
  const upload = async (id) => {
    const { body, type } = multipart(id ? meta : { ...meta, parents: [folder.id] }, TEXT_TYPES.md, input.text);
    return fetchImpl(`${UPLOAD}${id ? `/${encodeURIComponent(id)}` : ""}?${query}`, {
      method: id ? "PATCH" : "POST",
      headers: { Authorization: `Bearer ${access.token}`, "Content-Type": type },
      body,
    });
  };
  let known = (await readBriefs(env)).files[role];
  if (!DRIVE_ID.test(known ?? "")) {
    const found = await findByName(access, fetchImpl, folder.id, name);
    if (!found.ok) return refuse(found.error, found.params);
    known = found.id;
  }
  let file = null;
  if (known) {
    const res = await upload(known);
    if (!res.ok && res.status !== 404) return driveFailed(res);
    const updated = res.ok ? await res.json().catch(() => null) : null;
    // an update of a file in the trash or outside the folder succeeds on Drive, but that file is not the brief any more
    if (updated?.id && !updated.trashed && inside(updated, [folder.id])) file = updated;
  }
  const created = !file;
  if (!file) {
    const res = await upload(null);
    if (!res.ok) return driveFailed(res);
    file = await res.json().catch(() => null);
    if (!file?.id) return refuse("docs.drive_answered", { status: res.status });
  }
  const map = await readBriefs(env);
  if (map.files[role] !== file.id)
    await env.SOCIAL.put(DOCS_BRIEFS_KEY, JSON.stringify({ ...map, files: { ...map.files, [role]: file.id } }));
  return { role, ...shown(file), created };
}

// ---------- role skills: the folder «Skills» beside the team folder (task 845, shared/skill-files.mjs) ----------
// One file per skill — «<name>.md», a Google document called «<name>», or a subfolder «<name>/SKILL.md» — holding SKILL.md whole.
// The site's registry reads the folder through skills_list and serves the texts to the roles a skill is assigned to (team_skills);
// a file here is assigned to nobody by itself. The folder is found and made only with the documents' own token (drive.file sees
// just what this app made), so a folder of the same name elsewhere on the Drive is never taken for it; the files inside may be
// read with the reading token too, which also sees the ones the owner put there by hand. Nothing outside the folder is read.

const readSkillsFolder = async (env, key) => {
  const v = await env.SOCIAL.get(key, "json").catch(() => null);
  return DRIVE_ID.test(v?.folder ?? "") ? v.folder : null;
};
const SKILL_FIELDS = "id,name,mimeType,modifiedTime,size";
const hasScope = (access, scope) => !!access && access.scope.split(/\s+/).includes(scope);

/** The skills' folder: remembered in KV, found by name in the Drive's root after a lost KV, made on the first write: { ok, id } (id null — none yet). */
async function skillsFolderId(env, writer, fetchImpl, name, { create, key = DOCS_SKILLS_KEY }) {
  const stored = await readSkillsFolder(env, key);
  if (stored) return { ok: true, id: stored };
  if (!writer) return { ok: true, id: null };
  const found = await findByName(writer, fetchImpl, "root", name, FOLDER_MIME);
  if (!found.ok) return found;
  let id = found.id;
  if (!id) {
    if (!create) return { ok: true, id: null };
    const res = await fetchImpl(`${API}?${new URLSearchParams({ fields: "id", supportsAllDrives: "true" })}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${writer.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME }),
    });
    if (!res.ok) return { ok: false, ...driveFailed(res) };
    id = (await res.json().catch(() => null))?.id;
    if (!id) return { ok: false, ...refuse("docs.drive_answered", { status: res.status }) };
  }
  await env.SOCIAL.put(key, JSON.stringify({ folder: id, at: new Date().toISOString() }));
  return { ok: true, id };
}

/** Files and subfolders right inside a folder, newest first: { ok, files }. */
async function childrenOf(access, fetchImpl, parent, extra = "") {
  const res = await fetchImpl(
    `${API}?${new URLSearchParams({
      q: `'${parent}' in parents and trashed = false${extra}`,
      fields: `files(${SKILL_FIELDS})`,
      orderBy: "modifiedTime desc",
      pageSize: "100",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    })}`,
    { headers: { Authorization: `Bearer ${access.token}` } },
  );
  if (!res.ok) return { ok: false, ...driveFailed(res) };
  return { ok: true, files: (await res.json().catch(() => null))?.files ?? [] };
}

/** One skill's text from its file: { text, doc_id, modifiedTime }, or { skipped: reason } — type, too_big, unreadable. */
async function skillFile(file, access, fetchImpl) {
  const exported = file.mimeType === GDOC ? "text/plain" : null;
  if (!exported && !READABLE_MIMES.has(file.mimeType)) return { skipped: "type" };
  if (Number(file.size) > SKILL_FILE_BYTES) return { skipped: "too_big" };
  const url = exported
    ? `${API}/${encodeURIComponent(file.id)}/export?${new URLSearchParams({ mimeType: exported })}`
    : `${API}/${encodeURIComponent(file.id)}?${new URLSearchParams({ alt: "media", supportsAllDrives: "true" })}`;
  const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${access.token}` } }).catch(() => null);
  if (!res?.ok) return { skipped: "unreadable" };
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > SKILL_FILE_BYTES) return { skipped: "too_big" };
  const text = skillText(new TextDecoder().decode(bytes));
  return text.trim() ? { text, doc_id: file.id, modifiedTime: file.modifiedTime } : { skipped: "empty" };
}

/** The folder as skills: { skills: { name: { text, doc_id, modifiedTime } }, skipped: [{ name, reason }] }, or a refusal when the folder itself cannot be listed. */
async function readSkills(folder, access, fetchImpl, last) {
  const listed = await childrenOf(access, fetchImpl, folder);
  if (!listed.ok) return listed;
  const skills = {},
    skipped = [];
  const taken = new Set();
  const jobs = [];
  for (const entry of listed.files) {
    const name = skillNameOf(entry.name);
    if (!name) {
      skipped.push({ name: String(entry.name ?? "").slice(0, MAX_NAME), reason: "name" });
      continue;
    }
    if (taken.has(name)) continue; // the newest entry of a name is the skill, an older twin is not
    if (taken.size >= SKILLS_MAX) {
      skipped.push({ name, reason: "too_many" });
      continue;
    }
    taken.add(name);
    jobs.push(
      (async () => {
        let file = entry;
        if (entry.mimeType === FOLDER_MIME) {
          const inner = await childrenOf(access, fetchImpl, entry.id, ` and name = '${SKILL_FILE}'`);
          file = inner.ok ? (inner.files[0] ?? null) : undefined;
        }
        const got =
          file === null
            ? { skipped: "no_file" }
            : file === undefined
              ? { skipped: "unreadable" }
              : await skillFile(file, access, fetchImpl);
        // a file Drive did not give this time keeps the text of the last good read: one bad answer must not change what a role reads
        if (got.skipped === "unreadable" && last?.[name]) skills[name] = last[name];
        else if (got.skipped) skipped.push({ name, reason: got.skipped });
        else skills[name] = got;
      })(),
    );
  }
  await Promise.all(jobs);
  return { ok: true, skills, skipped };
}

/**
 * skills_list { fresh? }: the skills' folder — { folder, skills, skipped, hand_files, read_at, cached?, stale? }. No folder yet —
 * { folder: null, skills: {} }. The answer is kept for SKILLS_CACHE_MS (`fresh: true` reads Drive now); when Drive does not answer,
 * the last good read is served with `stale: true`. `hand_files` — the read went with the reading token, so files the owner put
 * into the folder by hand are seen; with the documents' token alone only the files this worker wrote are.
 */
async function skillsList(env, input, { writer, reader, folderName, now, shelf = SHELVES.skills }, fetchImpl) {
  const cache = await env.SOCIAL.get(shelf.cacheKey, "json").catch(() => null);
  const kept = cache?.body && typeof cache.body === "object" ? cache : null;
  if (kept && input.fresh !== true && now - Number(kept.at) < SKILLS_CACHE_MS) return { ...kept.body, cached: true };
  const stale = (refusal) => (kept ? { ...kept.body, cached: true, stale: true } : refusal);
  if (!writer && !reader) return stale(refuse("docs.google_not_connected"));
  const folder = await skillsFolderId(env, writer, fetchImpl, folderName, { create: false, key: shelf.folderKey });
  if (!folder.ok) return stale(refuse(folder.error, folder.params));
  if (!folder.id) return { folder: null, skills: {}, skipped: [], hand_files: false };
  const wide = hasScope(reader, DRIVE_READONLY) ? reader : null;
  let read = wide ? await readSkills(folder.id, wide, fetchImpl, kept?.body?.skills) : null;
  let hand = !!read?.ok;
  // the reading sign-in may be another account or lack the folder: the documents' own token still reads what the worker wrote
  if (!read?.ok && writer) {
    read = await readSkills(folder.id, writer, fetchImpl, kept?.body?.skills);
    hand = false;
  }
  if (!read?.ok) return stale(read ? refuse(read.error, read.params) : refuse("docs.google_not_connected"));
  const body = {
    folder: folder.id,
    skills: read.skills,
    skipped: read.skipped,
    hand_files: hand,
    read_at: new Date(now).toISOString(),
  };
  await env.SOCIAL.put(shelf.cacheKey, JSON.stringify({ at: now, body }));
  return body;
}

/**
 * skill_put { name, text } → { skill, doc_id, name, …, created }: write «<name>.md» into the skills' folder whole (the folder is made on the first write). The file of
 * that name is updated; one that is gone, in the trash or moved out of the folder is replaced by a new one. The cache is dropped,
 * so the next skills_list reads Drive.
 */
async function skillPut(env, input, { writer, folderName, shelf = SHELVES.skills }, fetchImpl) {
  const texts = shelf === SHELVES.texts;
  if (!writer) return refuse("docs.google_not_connected");
  if (!hasScope(writer, DRIVE_FILE)) return refuse("docs.write_scope_missing");
  if (!isSkillName(input.name)) return refuse(texts ? "docs.text_name_invalid" : "docs.skill_name_invalid");
  if (typeof input.text !== "string" || !input.text.trim()) return refuse("docs.content_required");
  if (bytesOf(input.text) > SKILL_FILE_BYTES)
    return texts
      ? refuse("docs.text_too_big", { kb: SKILL_FILE_BYTES / 1024 })
      : refuse("docs.skill_too_big", { kb: SKILL_FILE_BYTES / 1024 });
  const folder = await skillsFolderId(env, writer, fetchImpl, folderName, { create: true, key: shelf.folderKey });
  if (!folder.ok) return refuse(folder.error, folder.params);
  const name = `${input.name}.md`;
  const found = await findByName(writer, fetchImpl, folder.id, name);
  if (!found.ok) return refuse(found.error, found.params);
  const meta = { name, mimeType: TEXT_TYPES.md };
  const query = new URLSearchParams({
    uploadType: "multipart",
    fields: `${FIELDS},parents,trashed`,
    supportsAllDrives: "true",
  });
  const upload = async (id) => {
    const { body, type } = multipart(id ? meta : { ...meta, parents: [folder.id] }, TEXT_TYPES.md, input.text);
    return fetchImpl(`${UPLOAD}${id ? `/${encodeURIComponent(id)}` : ""}?${query}`, {
      method: id ? "PATCH" : "POST",
      headers: { Authorization: `Bearer ${writer.token}`, "Content-Type": type },
      body,
    });
  };
  let file = null;
  if (found.id) {
    const res = await upload(found.id);
    if (!res.ok && res.status !== 404) return driveFailed(res);
    const updated = res.ok ? await res.json().catch(() => null) : null;
    if (updated?.id && !updated.trashed && inside(updated, [folder.id])) file = updated;
  }
  const created = !file;
  if (!file) {
    const res = await upload(null);
    if (!res.ok) return driveFailed(res);
    file = await res.json().catch(() => null);
    if (!file?.id) return refuse("docs.drive_answered", { status: res.status });
  }
  await env.SOCIAL.delete(shelf.cacheKey);
  return { ...shown(file), [texts ? "text" : "skill"]: input.name, created };
}

// ---------- the team's texts: the folder beside the team folder (Tyoma's decision of 30.12.2026, shared/team-texts.mjs) ----------
// The rules every role reads and the «where things are» reference live there, one file per text — «<key>.md» or a Google document
// called «<key>» — and are edited as documents, with no PR. The folder is kept exactly as the skills' one is (found and made with
// the documents' own token, read with either, five minutes of cache, the last good read when Drive does not answer); which keys
// the site serves from it, and what it does with a file that is no text, is the site's decision (functions/_lib/team-texts.mjs).
// Roles cannot write here: the folder is outside the team folder, and text_put is called only by the owner's and the ceo's refresh.

/** texts_list { fresh? }: the folder as skills_list gives the skills' one, the texts by key under `texts`. */
async function textsList(env, input, deps, fetchImpl) {
  const r = await skillsList(env, input, { ...deps, shelf: SHELVES.texts }, fetchImpl);
  if (r.error) return r;
  const { skills, ...rest } = r;
  return { ...rest, texts: skills };
}
/** text_put { name, text } → { text: name, doc_id, …, created }: write «<name>.md» into the texts' folder whole, as skill_put does. */
const textPut = (env, input, deps, fetchImpl) => skillPut(env, input, { ...deps, shelf: SHELVES.texts }, fetchImpl);

const SKILL_ACTIONS = { skills_list: skillsList, skill_put: skillPut };
const TEXT_ACTIONS = { texts_list: textsList, text_put: textPut };

const ACTIONS = {
  put,
  get,
  list,
  drive_read: driveRead,
  drive_search: driveSearch,
  brief_get: briefGet,
  brief_put: briefPut,
};
/** The routes that read the whole Drive by the reach the registry decided; they take the reading token, not the documents' one. */
const READS = ["drive_read", "drive_search"];

/**
 * POST /docs/<put|get|list|drive_read|drive_search|brief_get|brief_put|skills_list|skill_put|texts_list|text_put> with a JSON body. deps.google() → { token, scope } of the documents' Google sign-in or null; deps.reader() — the same for the YouTube sign-in with drive.readonly (drive_read, drive_search);
 * deps.folderName — the team folder's name in Drive, deps.skillsFolderName — the skills' folder's, deps.textsFolderName — the texts' folder's (data, data/docs.json: not a phrase the worker says to anyone).
 * Writes come only server-to-server or from the same origin, like /autopost/*.
 */
export async function handleDocs(env, request, tail, json, fetchImpl = fetch, deps = {}) {
  const action = ACTIONS[tail] ?? SKILL_ACTIONS[tail] ?? TEXT_ACTIONS[tail];
  if (!action) return json({ error: "not found" }, 404);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const site = request.headers.get("sec-fetch-site");
  if (site && !["same-origin", "none"].includes(site)) return json({ error: "cross-site" }, 403);
  if (!/^application\/json\b/i.test(request.headers.get("content-type") || ""))
    return json(refuse("docs.json_body_required"), 415);
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return json(refuse("docs.json_body_required"), 400);
  // the skills' and the texts' folders take both sign-ins themselves: the documents' one finds and writes the folder, the reading
  // one also sees hand-made files
  if (SKILL_ACTIONS[tail] || TEXT_ACTIONS[tail]) {
    const [writer, reader] = await Promise.all([deps.google?.(), deps.reader?.()]);
    const result = await action(
      env,
      input,
      {
        writer: writer || null,
        reader: reader || null,
        folderName: TEXT_ACTIONS[tail] ? deps.textsFolderName : deps.skillsFolderName,
        now: deps.now?.() ?? Date.now(),
      },
      fetchImpl,
    );
    return json(result, result.error ? statusOf(result.error) : result.created ? 201 : 200);
  }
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
  const made = (tail === "put" && !input.doc_id) || (tail === "brief_put" && result.created);
  return json(result, result.error ? statusOf(result.error) : made ? 201 : 200);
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
      : code === "docs.google_not_connected"
        ? 503
        : 400;
