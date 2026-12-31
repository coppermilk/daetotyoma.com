// Conversation files: the go worker (workers/go/src/files.mjs), image cleaning (shared/filemeta.mjs) and the registry commands
// file_put · file_get · file_list · file_delete. R2 in memory, D1 over node:sqlite (tests/setup/d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import sqlite from "node:sqlite";
import { migratedEnv } from "./setup/d1.mjs";
import {
  handleFiles,
  handleFileLink,
  purgeFiles,
  putFile,
  OWNER_PER_DAY,
  PER_ROLE_PER_DAY,
  RETENTION_DAYS,
} from "../workers/go/src/files.mjs";
import { cleanForStorage, hasWebpMeta, sniffMime, stripJpeg, stripPng } from "../shared/filemeta.mjs";
import { run } from "../functions/_lib/commands.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const ORIGIN = "https://go.daetotyoma.com";
const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));

/** A pretend R2: put, get (body, text, arrayBuffer), delete. */
function bucket() {
  const store = new Map();
  return {
    store,
    put: async (key, bytes) => void store.set(key, new Uint8Array(bytes)),
    get: async (key) => {
      const bytes = store.get(key);
      return bytes ? { body: new Blob([bytes]).stream(), text: async () => new TextDecoder().decode(bytes) } : null;
    },
    delete: async (key) => void store.delete(key),
  };
}

const chunk = (type, data = []) => {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  return out;
};
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]));
const PNG_SIG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const PNG = (...extra) =>
  cat(PNG_SIG, chunk("IHDR", new Uint8Array(13)), ...extra, chunk("IDAT", [1, 2, 3]), chunk("IEND"));
const seg = (marker, data) => Uint8Array.of(0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data);
const JPEG = (...extra) =>
  cat(
    Uint8Array.of(0xff, 0xd8),
    seg(0xe0, enc.encode("JFIF")),
    ...extra,
    Uint8Array.of(0xff, 0xda, 0, 2, 9, 9, 0xff, 0xd9),
  );
const riff = (...chunks) => {
  const body = cat(enc.encode("WEBP"), ...chunks);
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, body.length, true);
  return cat(enc.encode("RIFF"), size, body);
};
const webpChunk = (name, n) => {
  const head = new Uint8Array(8);
  head.set(enc.encode(name));
  new DataView(head.buffer).setUint32(4, n, true);
  return cat(head, new Uint8Array(n + (n & 1)));
};

async function fixture() {
  const env = await migratedEnv(new sqlite.DatabaseSync(":memory:"));
  env.FILES = bucket();
  env.VISITOR_SALT = "salt";
  return env;
}
const put = (env, input, now) => putFile(env, { actor_id: "senior-dev", ...input }, now);
const api = (env, path, init) => {
  const url = new URL(`${ORIGIN}${path}`);
  return handleFiles(new Request(url, init), env, url, url.pathname.split("/").filter(Boolean));
};

test("text: stored and read whole, sha256 and size of the stored bytes", async () => {
  const env = await fixture();
  const r = await put(env, { name: "plan.md", text: "# план\nпривет" });
  assert.equal(r.status, 201);
  assert.match(r.file.id, /^f[a-z2-7]{10}$/);
  assert.deepEqual(
    [r.file.mime, r.file.size, r.file.author_role],
    ["text/markdown", enc.encode("# план\nпривет").length, "senior-dev"],
  );
  assert.equal(r.file.r2_key, undefined, "the bucket key does not go out");
  const got = await (await api(env, `/api/files/${r.file.id}`)).json();
  assert.equal(got.text, "# план\nпривет");
  assert.equal(got.file.sha256, r.file.sha256);
  assert.match(got.url, new RegExp(`^${ORIGIN}/f/${r.file.id}\\?e=\\d+&s=[0-9a-f]{32}$`));
});

test("refusals as codes: no storage, role, name, content, type; the type must match the bytes", async () => {
  const env = await fixture();
  const code = async (input, e = env) => (await put(e, input)).error;
  assert.equal(await code({ name: "a.txt", text: "x" }, { ...env, FILES: undefined }), "files.storage_missing");
  assert.equal((await putFile(env, { name: "a.txt", text: "x" })).error, "files.actor_required");
  assert.equal(await code({ text: "x" }), "files.name_required");
  assert.equal(await code({ name: "a.txt" }), "files.content_required");
  assert.equal(await code({ name: "a.txt", text: "x", content_base64: "eA==" }), "files.content_required");
  assert.equal(await code({ name: "a.txt", text: "" }), "files.content_required");
  assert.equal(await code({ name: "a.exe", text: "x" }), "files.mime_unsupported");
  assert.equal(await code({ name: "a.png", content_base64: "%%%" }), "files.base64_invalid");
  assert.equal(await code({ name: "a.png", content_base64: b64(enc.encode("not a png")) }), "files.mime_mismatch");
  assert.equal(
    await code({ name: "a.txt", content_base64: b64(Uint8Array.of(0xff, 0xfe, 0xfa)) }),
    "files.text_not_utf8",
  );
  assert.equal(
    await code({ name: "a.png", content_base64: b64(PNG_SIG) }),
    "files.mime_mismatch",
    "a header without chunks is not a PNG",
  );
});

test("size: exactly 10 MB passes, one byte more — 413", async () => {
  const env = await fixture();
  assert.equal((await put(env, { name: "big.txt", text: "a".repeat(10 * 1024 * 1024) })).status, 201);
  const over = await put(env, { name: "big2.txt", text: "a".repeat(10 * 1024 * 1024 + 1) });
  assert.deepEqual([over.status, over.error, over.params], [413, "files.too_big", { max_mb: 10 }]);
});

test("image: EXIF and text chunks are removed, pixels untouched; type by extension and by header", async () => {
  const env = await fixture();
  const exif = seg(0xe1, enc.encode("Exif\0\0GPS"));
  const jpeg = JPEG(exif, seg(0xfe, enc.encode("комментарий")));
  const j = await put(env, { name: "me.jpeg", content_base64: b64(jpeg) });
  assert.equal(j.status, 201);
  assert.equal(j.stripped, true);
  assert.equal(j.file.mime, "image/jpeg");
  const stored = env.FILES.store.get(`files/${j.file.id}`);
  assert.deepEqual([...stored], [...JPEG()], "JFIF, the scan and the end remain");
  const png = PNG(chunk("tEXt", enc.encode("GPS=48,16")), chunk("eXIf", [1, 2]));
  assert.deepEqual([...stripPng(png)], [...PNG()]);
  const clean = await put(env, { name: "plain.png", content_base64: b64(PNG()) });
  assert.equal(clean.stripped, false, "nothing to remove — the same bytes");
});

test("WebP with EXIF or XMP is rejected, a clean one accepted", async () => {
  const env = await fixture();
  const dirty = riff(webpChunk("VP8 ", 10), webpChunk("EXIF", 5));
  assert.equal(hasWebpMeta(dirty), true);
  assert.equal(hasWebpMeta(riff(webpChunk("VP8 ", 10))), false);
  assert.equal((await put(env, { name: "a.webp", content_base64: b64(dirty) })).error, "files.webp_has_meta");
  assert.equal((await put(env, { name: "b.webp", content_base64: b64(riff(webpChunk("VP8 ", 10))) })).status, 201);
});

test('a broken JPEG — refused as "file damaged", nothing in the bucket or the database', async () => {
  const env = await fixture();
  const broken = cat(Uint8Array.of(0xff, 0xd8), Uint8Array.of(0xff, 0xe1, 0xff, 0xff, 1, 2));
  assert.equal(sniffMime(broken), "image/jpeg");
  assert.throws(() => stripJpeg(broken));
  assert.equal((await put(env, { name: "x.jpg", content_base64: b64(broken) })).error, "files.file_broken");
  assert.equal(env.FILES.store.size, 0);
  assert.equal((await api(env, "/api/files").then((r) => r.json())).files.length, 0);
  assert.deepEqual(cleanForStorage(enc.encode("x"), "text/plain").bytes, enc.encode("x"));
});

test("note and previous version: must exist; a new version does not erase the old one", async () => {
  const env = await fixture();
  await env.DB.prepare(
    "INSERT INTO board_notes (id, board, kind, author, text, voter, created_at, updated_at) VALUES (7, 'admin', 'note', 'x', 't', 'v', 'a', 'a')",
  ).run();
  assert.equal((await put(env, { name: "a.txt", text: "x", note_id: 99 })).error, "files.note_not_found");
  assert.equal((await put(env, { name: "a.txt", text: "x", prev_id: "fnope" })).error, "files.prev_not_found");
  const v1 = await put(env, { name: "a.txt", text: "v1", note_id: 7 });
  const v2 = await put(env, { name: "a.txt", text: "v2", note_id: 7, prev_id: v1.file.id });
  assert.equal(v2.file.prev_id, v1.file.id);
  const list = (await (await api(env, "/api/files?note=7")).json()).files;
  assert.deepEqual(list.map((f) => f.id).sort(), [v1.file.id, v2.file.id].sort());
  assert.equal((await (await api(env, `/api/files/${v1.file.id}`)).json()).text, "v1");
});

test("list: by role and by note, deleted ones are not visible", async () => {
  const env = await fixture();
  const a = await put(env, { name: "a.txt", text: "a" });
  await putFile(env, { actor_id: "marketer", name: "b.txt", text: "b" });
  assert.equal((await (await api(env, "/api/files?role=marketer")).json()).files.length, 1);
  assert.equal((await (await api(env, "/api/files")).json()).files.length, 2);
  await api(env, `/api/files/${a.file.id}/delete`, {
    method: "POST",
    body: JSON.stringify({ actor_id: "senior-dev" }),
  });
  assert.deepEqual(
    (await (await api(env, "/api/files")).json()).files.map((f) => f.name),
    ["b.txt"],
  );
});

test("deletion: the author or admin; someone else — 403; then the file is in neither get nor the link; the bytes go after 90 days", async () => {
  const env = await fixture();
  const f = await put(env, { name: "a.txt", text: "a" }, Date.parse("2026-01-01T00:00:00Z"));
  const del = (actor) =>
    api(env, `/api/files/${f.file.id}/delete`, { method: "POST", body: JSON.stringify({ actor_id: actor }) });
  const link = (await (await api(env, `/api/files/${f.file.id}`)).json()).url;
  assert.equal((await del("marketer")).status, 403);
  assert.equal((await del("admin")).status, 200);
  assert.equal((await del("admin")).status, 404, "the second time — the file is already gone");
  assert.equal((await api(env, `/api/files/${f.file.id}`)).status, 404);
  const url = new URL(link);
  assert.equal((await handleFileLink(new Request(url), env, url)).status, 404, "the link is dead");
  assert.equal(env.FILES.store.size, 1, "the bytes are still there");
  assert.equal(await purgeFiles(env, Date.now() + (RETENTION_DAYS - 1) * 86_400_000), 0);
  assert.equal(await purgeFiles(env, Date.now() + (RETENTION_DAYS + 1) * 86_400_000), 1);
  assert.equal(env.FILES.store.size, 0);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM files").first()).n, 0);
});

test("link: opens the bytes with execution bans; a foreign signature, expiry and a foreign id — the same 404", async () => {
  const env = await fixture();
  const f = await put(env, { name: "cover.png", content_base64: b64(PNG()) });
  const { url } = await (await api(env, `/api/files/${f.file.id}`)).json();
  const open = (u) => handleFileLink(new Request(u), env, new URL(u));
  const ok = await open(url);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/png");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.match(ok.headers.get("content-security-policy"), /sandbox/);
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [...PNG()]);
  const u = new URL(url);
  const forged = new URL(url);
  forged.searchParams.set("s", "0".repeat(32));
  const longer = new URL(url);
  longer.searchParams.set("e", String(Number(u.searchParams.get("e")) + 600));
  const stale = new URL(url);
  stale.searchParams.set("e", "1000");
  const other = new URL(url.replace(f.file.id, "fabcdefghij"));
  for (const bad of [forged, longer, stale, other]) assert.equal((await open(bad.href)).status, 404, bad.search);
  assert.equal((await handleFileLink(new Request(url, { method: "POST" }), env, u)).status, 404);
  assert.equal(
    (await handleFileLink(new Request(url), { ...env, VISITOR_SALT: "" }, u)).status,
    404,
    "no salt — no links",
  );
});

test("a file over 200 KB of text comes as a link, without text; without salt — url null", async () => {
  const env = await fixture();
  const f = await put(env, { name: "long.txt", text: "a".repeat(200 * 1024 + 1) });
  const got = await (await api(env, `/api/files/${f.file.id}`)).json();
  assert.equal(got.text, undefined);
  assert.ok(got.url);
  const nosalt = await (
    await handleFiles(
      new Request(`${ORIGIN}/api/files/${f.file.id}`),
      { ...env, VISITOR_SALT: "" },
      new URL(`${ORIGIN}/api/files/${f.file.id}`),
      ["api", "files", f.file.id],
    )
  ).json();
  assert.equal(nosalt.url, null);
});

test("no more than 50 files a day per role; another role and a new day count afresh", async () => {
  const env = await fixture();
  const t0 = Date.parse("2026-02-01T00:00:00Z");
  for (let i = 0; i < PER_ROLE_PER_DAY; i++)
    assert.equal((await put(env, { name: `${i}.txt`, text: "x" }, t0)).status, 201);
  const over = await put(env, { name: "z.txt", text: "x" }, t0 + 1000);
  assert.deepEqual([over.status, over.error], [429, "files.rate_limit"]);
  assert.equal((await putFile(env, { actor_id: "marketer", name: "z.txt", text: "x" }, t0)).status, 201);
  assert.equal((await put(env, { name: "z.txt", text: "x" }, t0 + 25 * 3_600_000)).status, 201);
});

test("Tyoma's own files have a wider daily limit: an evening of albums in his drafts does not stop at 50", async () => {
  const env = await fixture();
  const t0 = Date.parse("2026-02-01T00:00:00Z");
  const own = (name) => putFile(env, { actor_id: "admin", name, text: "x" }, t0);
  for (let i = 0; i < OWNER_PER_DAY; i++) assert.equal((await own(`${i}.txt`)).status, 201);
  const over = await own("z.txt");
  assert.deepEqual([over.status, over.error, over.params], [429, "files.rate_limit", { max: OWNER_PER_DAY }]);
});

test("a database write failure leaves no bytes in the bucket", async () => {
  const env = await fixture();
  const real = env.DB.prepare.bind(env.DB);
  env.DB = {
    ...env.DB,
    prepare: (sql) =>
      sql.startsWith("INSERT INTO files")
        ? {
            bind: () => ({
              run: async () => {
                throw new Error("d1 down");
              },
            }),
          }
        : real(sql),
  };
  await assert.rejects(put(env, { name: "a.txt", text: "x" }), /d1 down/);
  assert.equal(env.FILES.store.size, 0);
});

// ---------- registry commands ----------

/** Command context: callGo calls go straight to the worker's handler. */
function ctxOf(env, role = { id: "senior-dev" }) {
  return {
    role,
    callGo: async (path, init = {}) => {
      const url = new URL(`${ORIGIN}${path}`);
      const res = await handleFiles(new Request(url, init), env, url, url.pathname.split("/").filter(Boolean));
      return { ok: res.ok, status: res.status, data: await res.json() };
    },
  };
}

test("commands: file_put → file_get → file_list → file_delete, the server sets the role signature", async () => {
  const env = await fixture();
  const ctx = ctxOf(env);
  const put1 = await run("file_put", ctx, { name: "note.json", text: '{"a":1}' });
  assert.equal(put1.ok, true, put1.error);
  assert.equal(put1.data.file.author_role, "senior-dev");
  const id = put1.data.file.id;
  const got = await run("file_get", ctx, { id });
  assert.equal(got.data.text, '{"a":1}');
  assert.match(got.summary, /текст в ответе/);
  assert.equal((await run("file_list", ctx, { role: "senior-dev" })).data.files.length, 1);
  assert.equal((await run("file_delete", ctxOf(env, { id: "marketer" }), { id })).code, "files.delete_denied");
  const del = await run("file_delete", ctx, { id });
  assert.equal(del.ok, true);
  assert.match(del.summary, /байты уйдут/);
  const gone = await run("file_get", ctx, { id });
  assert.equal(gone.ok, false);
  assert.equal(gone.code, "files.not_found");
  assert.match(gone.error, /файла .* нет или он удалён/);
});

test("commands: no role — no write; the worker's refusal arrives as a code and a phrase", async () => {
  const env = await fixture();
  assert.equal((await run("file_put", ctxOf(env, null), { name: "a.txt", text: "x" })).code, "no_role");
  assert.equal((await run("file_delete", ctxOf(env, null), { id: "fxxxxxxxxxx" })).code, "no_role");
  const refused = await run("file_put", ctxOf(env), { name: "a.exe", text: "x" });
  assert.equal(refused.code, "files.mime_unsupported");
  assert.match(refused.error, /png, jpg, webp, pdf, txt, json, md/);
});

test("commands: schema and rights — write for file_put and file_delete, read for file_get and file_list", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  const by = Object.fromEntries(COMMANDS.filter((c) => c.name.startsWith("file_")).map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(by).sort(), ["file_delete", "file_get", "file_list", "file_put"]);
  assert.deepEqual(
    Object.values(by)
      .map((c) => c.scope)
      .sort(),
    ["read", "read", "write", "write"],
  );
  assert.deepEqual(by.file_put.input.required, ["name"]);
  assert.ok(Object.values(by).every((c) => c.brief.length <= 200));
  assert.equal(spoken({ error: "files.too_big", params: { max_mb: 10 } }).error, "файл больше 10 МБ");
});
