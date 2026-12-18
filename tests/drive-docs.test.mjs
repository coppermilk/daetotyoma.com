// Team documents on Google Drive: /docs/put, /docs/get, /docs/list on a fetch stub (workers/social/src/docs.mjs).
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handleDocs,
  docName,
  docContent,
  DOCS_FOLDER_KEY,
  DOCS_FILES_KEY,
  DRIVE_FILE,
  MAX_DOC_BYTES,
  MAX_REGISTERED,
} from "../workers/social/src/docs.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";

const FOLDER_NAME = "Team documents";
const FOLDER = "FolderIdOfTeamDocs1";
const DOC = "DocIdOfFirstDocument1";
const OTHER = "SomeoneElsesFileId123";
const WRITE = { token: "ya29.t", scope: `openid ${DRIVE_FILE}` };
const READ = { token: "ya29.t", scope: "https://www.googleapis.com/auth/drive.readonly" };

function kv(seed = {}) {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, v),
  };
}
const env = (seed) => ({ SOCIAL: kv(seed) });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const call = (e, tail, body, access = WRITE, fetchImpl, headers = {}) =>
  handleDocs(
    e,
    new Request(`https://social/docs/${tail}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    tail,
    async (b, s = 200) => ({ status: s, body: b }),
    fetchImpl,
    { google: async () => access, folderName: FOLDER_NAME },
  );
/** A Drive stub that records every request; `routes` answer by "METHOD url-substring". */
function drive(routes) {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const rec = { url: String(url), method: init.method || "GET", headers: init.headers, body: init.body };
    seen.push(rec);
    const key = Object.keys(routes).find((k) => `${rec.method} ${rec.url}`.includes(k));
    assert.ok(key, `unexpected request ${rec.method} ${rec.url}`);
    return routes[key](rec);
  };
  return { seen, fetchImpl };
}
const filed = {
  id: DOC,
  name: "plan.md",
  mimeType: "text/markdown",
  webViewLink: "https://drive.google.com/file/d/x/view",
  modifiedTime: "2026-12-16T07:00:00.000Z",
};
const SEED = { [DOCS_FOLDER_KEY]: { id: FOLDER }, [DOCS_FILES_KEY]: [DOC] };

test("put: the first write creates the folder, stores its id and registers the file; no sharing call is made", async () => {
  const e = env();
  const d = drive({
    "POST https://www.googleapis.com/drive/v3/files?": () => json({ id: FOLDER }),
    "POST https://www.googleapis.com/upload/drive/v3/files?": () => json(filed),
  });
  const r = await call(e, "put", { name: "plan", text: "# Plan café ✓", note_id: 714 }, WRITE, d.fetchImpl);
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, {
    doc_id: DOC,
    name: "plan.md",
    mimeType: "text/markdown",
    webViewLink: filed.webViewLink,
    modifiedTime: filed.modifiedTime,
  });
  assert.equal(JSON.parse(e.SOCIAL.data.get(DOCS_FOLDER_KEY)).id, FOLDER);
  assert.deepEqual(JSON.parse(e.SOCIAL.data.get(DOCS_FILES_KEY)), [DOC]);
  const [mk, up] = d.seen;
  assert.equal(JSON.parse(mk.body).name, FOLDER_NAME);
  const text = await up.body.text();
  assert.match(text, /"parents":\["FolderIdOfTeamDocs1"\]/);
  assert.match(text, /"appProperties":\{"note_id":"714"\}/);
  assert.match(text, /# Plan café ✓/);
  assert.ok(
    d.seen.every((x) => !/permissions/.test(x.url)),
    "a link share is never created",
  );
  assert.equal(up.headers.Authorization, "Bearer ya29.t");
});

test("put: with doc_id the registered file is updated in place (PATCH), the folder is not asked again", async () => {
  const d = drive({
    "GET https://www.googleapis.com/drive/v3/files/DocIdOfFirstDocument1?": () => json({ parents: [FOLDER] }),
    "PATCH https://www.googleapis.com/upload/drive/v3/files/DocIdOfFirstDocument1?": () => json(filed),
  });
  const r = await call(
    env(SEED),
    "put",
    { name: "plan.md", text: "v2", note_id: 714, doc_id: DOC },
    WRITE,
    d.fetchImpl,
  );
  assert.equal(r.status, 200);
  assert.equal(d.seen.length, 2); // the parent check, then the PATCH
  assert.doesNotMatch(await d.seen[1].body.text(), /parents/);
});

test("put: updating an id the worker never wrote is refused by code, without a Drive request", async () => {
  const d = drive({});
  const r = await call(env(SEED), "put", { name: "a.md", text: "x", note_id: 1, doc_id: OTHER }, WRITE, d.fetchImpl);
  assert.deepEqual(r, { status: 404, body: { error: "docs.not_registered", params: {} } });
  assert.equal(d.seen.length, 0);
});

test("put: a sign-in with only drive.readonly cannot write; bad input is refused before any request", async () => {
  const d = drive({});
  const e = env(SEED);
  assert.equal(
    (await call(e, "put", { name: "a", text: "x", note_id: 1 }, READ, d.fetchImpl)).body.error,
    "docs.write_scope_missing",
  );
  assert.equal(
    (await call(e, "put", { name: "a", text: "x" }, WRITE, d.fetchImpl)).body.error,
    "docs.note_id_required",
  );
  assert.equal(
    (await call(e, "put", { name: " ", text: "x", note_id: 1 }, WRITE, d.fetchImpl)).body.error,
    "docs.name_required",
  );
  assert.equal(
    (await call(e, "put", { name: "a", note_id: 1 }, WRITE, d.fetchImpl)).body.error,
    "docs.content_required",
  );
  assert.equal(
    (await call(e, "put", { name: "a", text: "x", content_base64: "eA==", note_id: 1 }, WRITE, d.fetchImpl)).body.error,
    "docs.content_required",
  );
  assert.equal(d.seen.length, 0);
});

test("name and content: extension kept or .md added, slashes dropped; base64 must be UTF-8 text; the size is capped", () => {
  assert.deepEqual(docName("notes.CSV"), { name: "notes.CSV", mime: "text/csv" });
  assert.deepEqual(docName("a/b\\c"), { name: "a b c.md", mime: "text/markdown" });
  assert.deepEqual(docName("photo.png"), { name: "photo.png.md", mime: "text/markdown" });
  assert.equal(docName("\n/ "), null);
  assert.deepEqual(docContent({ content_base64: btoa("hi") }), { ok: true, text: "hi" });
  assert.equal(docContent({ content_base64: "/w==" }).error, "docs.content_not_text");
  assert.equal(docContent({ content_base64: "!!!" }).error, "docs.content_not_text");
  assert.equal(docContent({ text: "x".repeat(MAX_DOC_BYTES + 1) }).error, "docs.too_big");
  assert.deepEqual(docContent({ text: "" }), { ok: true, text: "" }, "an empty document is allowed");
});

test("get: a Google Doc is exported as plain text, a markdown file is read as it is", async () => {
  const gdoc = { ...filed, mimeType: "application/vnd.google-apps.document", parents: [FOLDER] };
  const d1 = drive({
    "GET https://www.googleapis.com/drive/v3/files/DocIdOfFirstDocument1?fields": () => json(gdoc),
    "/export?mimeType=text%2Fplain": () => new Response("document body café ✓"),
  });
  const r1 = await call(env(SEED), "get", { doc_id: DOC }, READ, d1.fetchImpl);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.text, "document body café ✓");
  assert.equal(r1.body.doc_id, DOC);
  assert.equal("parents" in r1.body, false, "internal metadata is not passed on");
  const d2 = drive({
    "GET https://www.googleapis.com/drive/v3/files/DocIdOfFirstDocument1?fields": () =>
      json({ ...filed, parents: [FOLDER], size: "6" }),
    "alt=media": () => new Response("# text"),
  });
  assert.equal((await call(env(SEED), "get", { doc_id: DOC }, READ, d2.fetchImpl)).body.text, "# text");
});

test("get: a file that is not registered, or not in the team folder, or trashed, or an unreadable type, is refused", async () => {
  const d = drive({});
  assert.equal((await call(env(SEED), "get", { doc_id: OTHER }, READ, d.fetchImpl)).body.error, "docs.not_registered");
  assert.equal((await call(env(SEED), "get", { doc_id: "../x" }, READ, d.fetchImpl)).body.error, "docs.doc_id_invalid");
  assert.equal(d.seen.length, 0, "nothing reached Drive");
  const meta = (extra) =>
    drive({
      "GET https://www.googleapis.com/drive/v3/files/DocIdOfFirstDocument1?fields": () =>
        json({ ...filed, parents: [FOLDER], ...extra }),
    });
  assert.equal(
    (await call(env(SEED), "get", { doc_id: DOC }, READ, meta({ parents: ["ElsewhereFolder123"] }).fetchImpl)).body
      .error,
    "docs.not_found",
  );
  assert.equal(
    (await call(env(SEED), "get", { doc_id: DOC }, READ, meta({ trashed: true }).fetchImpl)).body.error,
    "docs.not_found",
  );
  const png = await call(env(SEED), "get", { doc_id: DOC }, READ, meta({ mimeType: "image/png" }).fetchImpl);
  assert.deepEqual(png.body, { error: "docs.type_unsupported", params: { mime: "image/png" } });
  assert.equal(
    (await call(env(SEED), "get", { doc_id: DOC }, READ, meta({ size: String(MAX_DOC_BYTES + 1) }).fetchImpl)).body
      .error,
    "docs.too_big",
  );
  assert.equal(
    (await call(env({ [DOCS_FILES_KEY]: [DOC] }), "get", { doc_id: DOC }, READ, d.fetchImpl)).body.error,
    "docs.folder_missing",
  );
});

test("list: only registered files of the team folder, newest first, limited; no folder yet — an empty list", async () => {
  const files = [OTHER, DOC, "SecondRegisteredDoc12"].map((id, i) => ({ ...filed, id, name: `f${i}.md` }));
  const d = drive({ "GET https://www.googleapis.com/drive/v3/files?q=": () => json({ files }) });
  const e = env({ ...SEED, [DOCS_FILES_KEY]: [DOC, "SecondRegisteredDoc12"] });
  const r = await call(e, "list", { limit: 1 }, READ, d.fetchImpl);
  assert.deepEqual(
    r.body.files.map((f) => f.doc_id),
    [DOC],
  );
  const q = decodeURIComponent(new URL(d.seen[0].url).searchParams.get("q"));
  assert.equal(q, `'${FOLDER}' in parents and trashed = false`);
  assert.equal((await call(e, "list", {}, READ, d.fetchImpl)).body.files.length, 2);
  assert.deepEqual((await call(env(), "list", {}, READ, drive({}).fetchImpl)).body, { files: [] });
});

test("access and transport: not connected, no Drive right, wrong method, cross-site, no JSON — all coded; Google failures keep only the status", async () => {
  const d = drive({});
  assert.equal((await call(env(), "list", {}, null, d.fetchImpl)).body.error, "docs.google_not_connected");
  assert.equal((await call(env(), "list", {}, { token: "t", scope: "openid" }, d.fetchImpl)).status, 403);
  assert.equal((await call(env(), "list", {}, READ, d.fetchImpl, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await call(env(), "nope", {}, READ, d.fetchImpl)).status, 404);
  const get = await handleDocs(
    env(),
    new Request("https://social/docs/list"),
    "list",
    async (b, s) => ({ status: s, body: b }),
    d.fetchImpl,
    { google: async () => READ },
  );
  assert.equal(get.status, 405);
  const failing = drive({
    "GET https://www.googleapis.com/drive/v3/files?q=": () => json({ error: { message: "Bearer ya29.leak" } }, 500),
  });
  const r = await call(env(SEED), "list", {}, READ, failing.fetchImpl);
  assert.deepEqual(r, { status: 502, body: { error: "docs.drive_answered", params: { status: 500 } } });
  assert.doesNotMatch(JSON.stringify(r), /leak/);
});

test("registry keeps the newest ids only; every refusal code has a phrase", async () => {
  const many = Array.from({ length: MAX_REGISTERED }, (_, i) => `RegisteredDocument${String(i).padStart(4, "0")}`);
  const e = env({ ...SEED, [DOCS_FILES_KEY]: many });
  const d = drive({ "POST https://www.googleapis.com/upload/drive/v3/files?": () => json(filed) });
  await call(e, "put", { name: "a", text: "x", note_id: 1 }, WRITE, d.fetchImpl);
  const ids = JSON.parse(e.SOCIAL.data.get(DOCS_FILES_KEY));
  assert.equal(ids.length, MAX_REGISTERED);
  assert.equal(ids.at(-1), DOC);
  assert.equal(ids.includes(many[0]), false);
  for (const code of ["not_registered", "write_scope_missing", "too_big", "drive_answered"])
    assert.ok(refusalPhrase(`docs.${code}`, { mb: 10, status: 500, mime: "x" }), code);
});
