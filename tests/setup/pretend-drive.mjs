// A pretend Google Drive and a pretend KV for the tests of the folders the social worker keeps there (the role skills —
// tests/skills-drive.test.mjs, the team's texts — tests/team-texts.test.mjs). No network: the worker gets drive.fetchImpl.
import { DRIVE_FILE, DRIVE_READONLY } from "../../workers/social/src/docs.mjs";

export const FOLDER = "application/vnd.google-apps.folder";
export const GDOC = "application/vnd.google-apps.document";
export const WRITER = { token: "ya29.writer", scope: `openid ${DRIVE_FILE}` };
export const READER = { token: "ya29.reader", scope: `openid ${DRIVE_READONLY}` };

// ---------- a pretend Drive: folders and files; the documents' token sees only what the app made, the reading token — everything ----------

export function pretendDrive() {
  const files = new Map();
  const seen = [];
  let n = 0;
  let clock = Date.parse("2026-12-29T10:00:00Z");
  const tick = () => new Date((clock += 1000)).toISOString();
  const add = (meta, text = "", app = true) => {
    const id = `PretendDriveFile${String(++n).padStart(4, "0")}`;
    files.set(id, {
      id,
      name: meta.name,
      mimeType: meta.mimeType,
      parents: meta.parents?.length ? meta.parents : ["root"],
      text,
      trashed: false,
      modifiedTime: tick(),
      app,
    });
    return files.get(id);
  };
  const shownOf = (f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    parents: f.parents,
    trashed: f.trashed,
    ...(f.mimeType === GDOC || f.mimeType === FOLDER ? {} : { size: String(new TextEncoder().encode(f.text).length) }),
  });
  const json = (b, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const parts = async (body) => {
    const raw = await body.text();
    const [, meta, text] = raw.match(/\r\n\r\n(\{.*?\})\r\n--[^\r\n]+\r\n[^\r\n]+\r\n\r\n([\s\S]*)\r\n--[^\r\n]+--$/);
    return { meta: JSON.parse(meta), text };
  };
  const drive = {
    files,
    seen,
    down: false,
    requests: () => seen.length,
    writes: () => seen.filter((r) => r.method !== "GET").length,
    byName: (name) => [...files.values()].filter((f) => f.name === name && !f.trashed),
    /** A file or folder the owner made by hand, past the app: the documents' token does not see it. */
    hand: (meta, text = "") => add(meta, text, false),
    /** An edit of a file's text in Drive. */
    edit: (id, text) => Object.assign(files.get(id), { text, modifiedTime: tick() }),
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method || "GET";
      const token = String(init.headers?.Authorization || "").replace(/^Bearer /, "");
      seen.push({ method, path: u.pathname, token });
      if (drive.down) return json({ error: "backend" }, 503);
      const sees = (f) => f && (token === READER.token || f.app);
      const [, id, exported] = u.pathname.match(/\/files\/([^/]+)(\/export)?$/) || [];
      if (u.pathname.startsWith("/upload/")) {
        const { meta, text } = await parts(init.body);
        if (method === "POST") return json(shownOf(add(meta, text)));
        const f = files.get(id);
        if (!sees(f)) return json({}, 404);
        Object.assign(f, { name: meta.name, text, modifiedTime: tick() });
        return json(shownOf(f));
      }
      if (method === "POST") return json({ id: add(JSON.parse(init.body)).id });
      if (id) {
        const f = files.get(id);
        if (!sees(f)) return json({}, 404);
        if (exported) return new Response(`\uFEFF${f.text.replace(/\n/g, "\r\n")}`); // a Google document's export: a BOM and CRLF
        return u.searchParams.get("alt") === "media" ? new Response(f.text) : json(shownOf(f));
      }
      const q = u.searchParams.get("q") || "";
      const parent = q.match(/^'([^']+)' in parents/)?.[1];
      const name = q.match(/name = '([^']+)'/)?.[1];
      const mime = q.match(/mimeType = '([^']+)'/)?.[1];
      const found = [...files.values()]
        .filter(
          (f) =>
            sees(f) &&
            !f.trashed &&
            f.parents.includes(parent) &&
            (!name || f.name === name) &&
            (!mime || f.mimeType === mime),
        )
        .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
      return json({ files: found.map(shownOf) });
    },
  };
  return drive;
}

/** A KV namespace in memory. */
export function freshKv() {
  const data = new Map();
  return {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, v),
    delete: async (k) => void data.delete(k),
  };
}
