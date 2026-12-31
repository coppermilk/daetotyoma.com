// Pictures and files of Tyoma's @draft_tg messages (task 729): the tg-draft-files input kind puts the file into the file storage
// (R2 in memory, D1 over node:sqlite), tg_drafts shows its file_id on the message, file_get opens it, and the public feed of approved
// posts tells the userbot which messages already have a file. Voice transcripts ride in tg-drafts. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import sqlite from "node:sqlite";
import { migratedEnv } from "./setup/d1.mjs";
import {
  handleInbox,
  validateMessage,
  draftFiles,
  INBOX_KINDS,
  TG_DRAFT_FILES_AUTHOR,
  TG_DRAFT_TRANSCRIPT_LIMIT,
  TG_DRAFT_FILES_BATCH,
} from "../workers/go/src/inbox.mjs";
import { handleFiles, handleFileLink, PER_ROLE_PER_DAY } from "../workers/go/src/files.mjs";
import { approvedFeed } from "../workers/go/src/tgposts.mjs";
import { command, run } from "../functions/_lib/commands.mjs";
import { refuse } from "../shared/refusal.mjs";

const ORIGIN = "https://go.daetotyoma.com";
const KIND = "tg-draft-files";
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]));
const seg = (marker, data) => Uint8Array.of(0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data);
/** A tiny JPEG whose scan bytes are `pixels`: different pixels — different files. */
const JPEG = (pixels = [9, 9], ...extra) =>
  cat(
    Uint8Array.of(0xff, 0xd8),
    seg(0xe0, new TextEncoder().encode("JFIF")),
    ...extra,
    Uint8Array.of(0xff, 0xda, 0, 2, ...pixels, 0xff, 0xd9),
  );
const EXIF = seg(0xe1, new TextEncoder().encode("Exif\0\0GPS 48.2 16.37"));

/** A pretend R2: put, get (body, text), delete. */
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

async function fixture() {
  const env = await migratedEnv(new sqlite.DatabaseSync(":memory:"));
  env.FILES = bucket();
  env.VISITOR_SALT = "salt";
  return env;
}
const FILE = { v: 1, msg_id: 20, mime: "image/jpeg", name: "download (8).jpg", content_base64: b64(JPEG()) };
const check = (body) => validateMessage({ body }, "minion2-nas", KIND);
/** PUT /api/inbox/minion2-nas/tg-draft-files, as the site function forwards the NAS file. */
async function send(env, body) {
  const url = new URL(`${ORIGIN}/api/inbox/minion2-nas/${KIND}`);
  const res = await handleInbox(
    new Request(url, { method: "PUT", body: JSON.stringify({ host: "nas", body }) }),
    env,
    url,
    url.pathname.split("/").filter(Boolean),
  );
  return { status: res.status, ...(await res.json()) };
}
const fileApi = async (env, path) => {
  const url = new URL(`${ORIGIN}${path}`);
  return (await handleFiles(new Request(url), env, url, url.pathname.split("/").filter(Boolean))).json();
};
const rows = (env) => env.DB.raw.prepare("SELECT body FROM inbox WHERE kind = ? ORDER BY id").all(KIND);

test("tg-draft-files inbox: the machine key, its own body limit, the file leaves the body before the database", () => {
  const k = INBOX_KINDS[KIND];
  assert.equal(k.sender, undefined, "the NAS writes with the machine key");
  assert.ok(k.limit >= 500_000, "a 300 KB picture in base64 fits");
  const r = check({ ...FILE, from: "someone", extra: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(JSON.parse(r.message.body), { v: 1, msg_id: 20 }, "no base64 in what the database gets");
  assert.deepEqual(r.file, { name: FILE.name, mime: FILE.mime, content_base64: FILE.content_base64 });
  assert.equal(validateMessage({ body: FILE }, "ifttt", KIND, "ifttt").status, 422, "the IFTTT key does not fit");
  assert.equal(check({ ...FILE, content_base64: "A".repeat(k.limit) }).status, 413);
});

test("tg-draft-files inbox: a malformed body is refused with a code", () => {
  const refused = (patch) => {
    const { error, params, status } = check({ ...FILE, ...patch });
    return [status, error, params];
  };
  assert.deepEqual(refused({ msg_id: 0 }), [400, "inbox.file_msg_id_invalid", {}]);
  assert.deepEqual(refused({ msg_id: "x" }), [400, "inbox.file_msg_id_invalid", {}]);
  assert.deepEqual(refused({ name: "" }), [400, "inbox.file_name_invalid", { max: 200 }]);
  assert.deepEqual(refused({ name: "a".repeat(201) }), [400, "inbox.file_name_invalid", { max: 200 }]);
  assert.deepEqual(refused({ mime: 5 }), [400, "inbox.file_mime_invalid", {}]);
  assert.deepEqual(refused({ content_base64: "" }), [400, "inbox.file_content_invalid", {}]);
  assert.deepEqual(refused({ content_base64: undefined }), [400, "inbox.file_content_invalid", {}]);
  assert.equal(check({ ...FILE, mime: undefined }).ok, true, "the type may come from the name's extension");
});

test("tg-draft-files: the picture goes to the file storage, the row keeps the file id, file_get opens it", async () => {
  const env = await fixture();
  const r = await send(env, { ...FILE, content_base64: b64(JPEG([9, 9], EXIF)) });
  assert.equal(r.status, 201);
  assert.match(r.file.file_id, /^f[a-z2-7]{10}$/);
  assert.equal(r.file.msg_id, 20);
  assert.equal(r.message.kind, KIND);
  // the database: which file belongs to which message — and no bytes
  const [row] = rows(env);
  const body = JSON.parse(row.body);
  assert.deepEqual(Object.keys(body).sort(), ["file_id", "mime", "msg_id", "name", "sha256", "size", "v"]);
  assert.equal(body.file_id, r.file.file_id);
  assert.equal(row.body.includes("content_base64"), false);
  assert.ok(row.body.length < 400, "the row is small");
  // the storage: the same bucket and table as file_put, the metadata stripped (site rule 5)
  const stored = env.FILES.store.get(`files/${r.file.file_id}`);
  assert.deepEqual([...stored], [...JPEG()], "Exif is gone, the pixels are the same");
  const got = await fileApi(env, `/api/files/${r.file.file_id}`);
  assert.equal(got.file.name, "download (8).jpg");
  assert.equal(got.file.mime, "image/jpeg");
  assert.equal(got.file.author_role, TG_DRAFT_FILES_AUTHOR);
  assert.equal(got.file.size, stored.length);
  // the short link of file_get gives the bytes
  const link = new URL(got.url);
  const res = await handleFileLink(new Request(link), env, link);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/jpeg");
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [...stored]);
});

test("tg-draft-files: the same file again is not a second object; other bytes for the message are a new version", async () => {
  const env = await fixture();
  const first = await send(env, FILE);
  const again = await send(env, FILE);
  assert.equal(again.status, 200);
  assert.equal(again.repeat, true);
  assert.equal(again.file.file_id, first.file.file_id);
  assert.equal(again.message.kind, KIND, "the answer still names the message: the sender counts it as taken");
  assert.equal(env.FILES.store.size, 1);
  assert.equal(rows(env).length, 1);
  // metadata differs, the stored bytes do not: still the same file
  const withExif = await send(env, { ...FILE, content_base64: b64(JPEG([9, 9], EXIF)) });
  assert.equal(withExif.repeat, true);
  assert.equal(env.FILES.store.size, 1);
  // Tyoma replaced the picture in the message
  const edited = await send(env, { ...FILE, content_base64: b64(JPEG([7, 7])) });
  assert.equal(edited.status, 201);
  assert.notEqual(edited.file.file_id, first.file.file_id);
  assert.equal((await fileApi(env, `/api/files/${edited.file.file_id}`)).file.prev_id, first.file.file_id);
  assert.equal((await draftFiles(env)).get(20).file_id, edited.file.file_id, "the latest file wins");
  // another message is another file
  const other = await send(env, { ...FILE, msg_id: 21, name: "photo-21.jpg" });
  assert.equal(other.status, 201);
  assert.deepEqual([...(await draftFiles(env)).keys()].sort(), [20, 21]);
  assert.equal(env.FILES.store.size, 3);
});

const FRAME = (msg_id, pixels) => ({
  msg_id,
  mime: "image/jpeg",
  name: `photo-${msg_id}.jpg`,
  content_base64: b64(JPEG(pixels)),
});

test("tg-draft-files inbox: several files in one body — a list of one to the batch size, each of another message", () => {
  const batch = (files) => check({ v: 1, files });
  const ok = batch([FRAME(20, [1, 1]), FRAME(21, [2, 2])]);
  assert.equal(ok.ok, true);
  assert.deepEqual(JSON.parse(ok.message.body), { v: 1 }, "no base64 in what the database could get");
  assert.deepEqual(
    ok.files.map((f) => [f.body, f.file.name]),
    [
      [{ v: 1, msg_id: 20 }, "photo-20.jpg"],
      [{ v: 1, msg_id: 21 }, "photo-21.jpg"],
    ],
  );
  const refused = (files) => {
    const { error, params, status } = batch(files);
    return [status, error, params];
  };
  assert.deepEqual(refused([]), [400, "inbox.files_invalid", { max: TG_DRAFT_FILES_BATCH }]);
  assert.deepEqual(refused("x"), [400, "inbox.files_invalid", { max: TG_DRAFT_FILES_BATCH }]);
  const many = Array.from({ length: TG_DRAFT_FILES_BATCH + 1 }, (_, i) => FRAME(20 + i, [i, i]));
  assert.deepEqual(refused(many), [400, "inbox.files_invalid", { max: TG_DRAFT_FILES_BATCH }]);
  assert.equal(batch(many.slice(1)).ok, true, "exactly the batch size is accepted");
  assert.deepEqual(refused([FRAME(20, [1, 1]), FRAME(20, [2, 2])]), [400, "inbox.file_msg_id_repeated", {}]);
  assert.deepEqual(refused([FRAME(20, [1, 1]), { ...FRAME(21), name: "" }])[1], "inbox.file_name_invalid");
  assert.deepEqual(refused([FRAME(20, [1, 1]), null])[1], "inbox.file_msg_id_invalid");
  // the whole body, not each file, is measured against the limit of the kind
  const big = "A".repeat(INBOX_KINDS[KIND].limit / 2);
  assert.equal(
    batch([
      { ...FRAME(20), content_base64: big },
      { ...FRAME(21), content_base64: big },
    ]).status,
    413,
  );
  assert.match(refuse("inbox.files_invalid", { max: 8 }).error, /^inbox\./);
});

test("tg-draft-files: a body with several files stores each as if it had come alone; a repeat writes nothing", async () => {
  const env = await fixture();
  const r = await send(env, { v: 1, files: [FRAME(20, [1, 1]), FRAME(21, [2, 2]), FRAME(22, [3, 3])] });
  assert.equal(r.status, 201);
  assert.deepEqual(
    r.files.map((f) => f.msg_id),
    [20, 21, 22],
  );
  assert.equal(new Set(r.files.map((f) => f.file_id)).size, 3);
  // one row per file in the format of a single file: every reader of the kind sees what it saw before
  assert.equal(rows(env).length, 3);
  for (const row of rows(env))
    assert.deepEqual(Object.keys(JSON.parse(row.body)).sort(), [
      "file_id",
      "mime",
      "msg_id",
      "name",
      "sha256",
      "size",
      "v",
    ]);
  assert.equal(env.FILES.store.size, 3);
  assert.deepEqual((await approvedFeed(env)).draft_files, [20, 21, 22]);
  assert.equal((await fileApi(env, `/api/files/${r.files[1].file_id}`)).file.name, "photo-21.jpg");
  // the same body again (the sender lost the answer): no second object and no second row
  const again = await send(env, { v: 1, files: [FRAME(20, [1, 1]), FRAME(21, [2, 2]), FRAME(22, [3, 3])] });
  assert.equal(again.status, 200);
  assert.deepEqual(
    again.files,
    r.files.map((f) => ({ ...f, repeat: true })),
  );
  assert.equal(env.FILES.store.size, 3);
  assert.equal(rows(env).length, 3);
  // a body that mixes known files with a new one writes only the new one; a file that came alone before (other bytes for 20) is a repeat too
  await send(env, FILE);
  const mixed = await send(env, { v: 1, files: [{ ...FILE, v: undefined }, FRAME(22, [3, 3]), FRAME(23, [4, 4])] });
  assert.equal(mixed.status, 201);
  assert.deepEqual(
    mixed.files.map((f) => [f.msg_id, f.repeat === true]),
    [
      [20, true],
      [22, true],
      [23, false],
    ],
  );
  assert.equal(rows(env).length, 5, "three of the first body, the new version of 20 sent alone, and 23");
});

test("tg-draft-files: one refused file of a body does not take the others with it; nothing accepted is the refusal", async () => {
  const env = await fixture();
  const notAnImage = {
    msg_id: 31,
    mime: "image/jpeg",
    name: "broken.jpg",
    content_base64: b64(Uint8Array.of(1, 2, 3)),
  };
  const r = await send(env, { v: 1, files: [FRAME(30, [1, 1]), notAnImage] });
  assert.equal(r.status, 201);
  assert.equal(r.files[0].msg_id, 30);
  assert.match(r.files[0].file_id, /^f[a-z2-7]{10}$/);
  assert.equal(r.files[1].msg_id, 31);
  assert.match(r.files[1].error, /^files\./);
  assert.deepEqual((await approvedFeed(env)).draft_files, [30], "the receipt names only what was stored");
  const none = await send(env, { v: 1, files: [notAnImage] });
  assert.ok(none.status >= 400);
  assert.equal(none.error, r.files[1].error);
  assert.equal(rows(env).length, 1);
});

test("approved posts feed: draft_files_batch tells the userbot how many files one body may carry", async () => {
  const env = await fixture();
  assert.equal((await approvedFeed(env)).draft_files_batch, TG_DRAFT_FILES_BATCH);
  assert.ok(TG_DRAFT_FILES_BATCH > 1);
});

test("tg-draft-files: a new version after the earlier file was deleted is simply a first file again", async () => {
  const env = await fixture();
  const first = await send(env, FILE);
  env.DB.raw
    .prepare("UPDATE files SET deleted_at = ? WHERE id = ?")
    .run("2026-12-18T00:00:00.000Z", first.file.file_id);
  const next = await send(env, { ...FILE, content_base64: b64(JPEG([7, 7])) });
  assert.equal(next.status, 201);
  assert.equal((await fileApi(env, `/api/files/${next.file.file_id}`)).file.prev_id, null);
});

test("tg-draft-files: the checks of file_put apply — a foreign type, a type that is not the bytes, garbage, the daily limit", async () => {
  const env = await fixture();
  const refused = async (patch) => {
    const r = await send(env, { ...FILE, ...patch });
    return [r.status, r.error];
  };
  assert.deepEqual(await refused({ mime: "video/mp4", name: "clip.mp4" }), [400, "files.mime_unsupported"]);
  assert.deepEqual(await refused({ mime: "image/png" }), [400, "files.mime_mismatch"]);
  assert.deepEqual(await refused({ content_base64: "not base64!" }), [400, "files.base64_invalid"]);
  assert.deepEqual(await refused({ content_base64: b64(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff)) }), [
    400,
    "files.file_broken",
  ]);
  assert.equal(env.FILES.store.size, 0);
  assert.equal(rows(env).length, 0, "a refused file leaves no row");
  assert.deepEqual(await refused({}), [201, undefined]);
  // a text file is a file too: whatever file_put takes
  const note = await send(env, {
    v: 1,
    msg_id: 30,
    name: "idea.txt",
    content_base64: b64(new TextEncoder().encode("x")),
  });
  assert.equal(note.status, 201);
  assert.equal((await fileApi(env, `/api/files/${note.file.file_id}`)).text, "x");
  // no storage — 503: the sender retries later, nothing is lost
  assert.deepEqual(
    await (async () => {
      const r = await send({ ...env, FILES: undefined }, { ...FILE, msg_id: 31 });
      return [r.status, r.error];
    })(),
    [503, "files.storage_missing"],
  );
  // the daily limit of the storage holds for the inbox too: 429 is "try again later" for the sender
  const stamp = new Date().toISOString();
  const fill = env.DB.raw.prepare(
    "INSERT INTO files (id, name, mime, size, sha256, r2_key, author_role, created_at) VALUES (?, 'a.txt', 'text/plain', 1, 'x', ?, ?, ?)",
  );
  for (let i = 0; i < PER_ROLE_PER_DAY; i++) fill.run(`fill${i}`, `files/fill${i}`, TG_DRAFT_FILES_AUTHOR, stamp);
  assert.deepEqual(await refused({ msg_id: 32 }), [429, "files.rate_limit"]);
});

test("tg-draft-files: the kind keeps the last 60 messages' files and its phrases exist", async () => {
  assert.equal(INBOX_KINDS[KIND].history, 60);
  const { default: phrases } = await import("../shared/phrases/ru/refusals/inbox.mjs");
  for (const code of ["file_msg_id_invalid", "file_name_invalid", "file_mime_invalid", "file_content_invalid"])
    assert.equal(typeof phrases[code], "string", code);
  assert.deepEqual(INBOX_KINDS[KIND].about, refuse("inbox.about_tg_draft_files"));
});

test("tg_drafts command: file_id on the message that has a file, nothing on the others; a silent inbox does not hide the messages", async () => {
  const messages = [
    { msg_id: 22, at: null, text: "", media: true, grouped_id: null, kind: "photo" },
    { msg_id: 20, at: null, text: "", media: true, grouped_id: null, kind: "document" },
    { msg_id: 19, at: null, text: "note", media: false, grouped_id: null },
  ];
  const files = [
    { body: { v: 1, msg_id: 20, file_id: "fnewnewnew2" } },
    { body: { v: 1, msg_id: 20, file_id: "foldoldold2" } },
    { body: { v: 1, msg_id: 5, file_id: "fgonegonego" } },
  ];
  const ctx = (filesAnswer) => ({
    callGo: async (path) => {
      if (path === "/api/inbox/tg-drafts?limit=1")
        return { ok: true, status: 200, data: { history: [{ body: { messages }, received_at: "x" }] } };
      if (path === "/api/tg-posts") return { ok: true, status: 200, data: { drafts: [], decided: [] } };
      if (path.startsWith("/api/inbox/tg-draft-files")) return filesAnswer;
      throw new Error(`unexpected call ${path}`);
    },
  });
  const r = await command("tg_drafts").run(ctx({ ok: true, status: 200, data: { history: files } }));
  assert.deepEqual(
    r.data.messages.map((m) => [m.msg_id, m.file_id]),
    [
      [22, undefined],
      [20, "fnewnewnew2"],
      [19, undefined],
    ],
  );
  assert.equal("file_id" in r.data.messages[0], false);
  const down = await command("tg_drafts").run(ctx({ ok: false, status: 502, data: null }));
  assert.equal(down.ok, true);
  assert.equal(down.data.messages.length, 3);
});

test("tg-draft-files end to end: the NAS file through inbox_report, then tg_drafts and file_get by the id of message 20", async () => {
  const env = await fixture();
  const go = async (path, init = {}) => {
    const url = new URL(`${ORIGIN}${path}`);
    const parts = url.pathname.split("/").filter(Boolean);
    const req = new Request(url, init);
    let res;
    if (parts[1] === "inbox") res = await handleInbox(req, env, url, parts);
    else if (parts[1] === "files") res = await handleFiles(req, env, url, parts);
    else return { ok: true, status: 200, data: { drafts: [], decided: [] } };
    return { ok: res.ok, status: res.status, data: await res.json() };
  };
  const ctx = { callGo: go, actor: "key", role: { id: "audience-head", name: "a", kind: "lead" } };
  const drafts = { v: 1, messages: [{ msg_id: 20, at: null, text: "", media: true, grouped_id: null }] };
  assert.equal((await run("inbox_report", ctx, { project: "minion2-nas", kind: "tg-drafts", body: drafts })).ok, true);
  const sent = await run("inbox_report", ctx, { project: "minion2-nas", kind: KIND, body: FILE });
  assert.equal(sent.ok, true);
  assert.equal(sent.data.code, 201);
  const repeat = await run("inbox_report", ctx, { project: "minion2-nas", kind: KIND, body: FILE });
  assert.equal(repeat.ok, true, "a repeat is accepted: the sender must not retry it for a day");
  assert.equal(repeat.data.code, 200);
  const seen = await run("tg_drafts", ctx, {});
  const fileId = seen.data.messages.find((m) => m.msg_id === 20).file_id;
  assert.equal(fileId, sent.data.file.file_id);
  const got = await run("file_get", ctx, { id: fileId });
  assert.equal(got.ok, true);
  assert.equal(got.data.file.mime, "image/jpeg");
  assert.match(got.data.url, /^https:\/\/[^/]+\/f\/f[a-z2-7]{10}\?e=\d+&s=[0-9a-f]{32}$/);
});

test("approved posts feed: draft_files lists the messages whose file the site has; unreadable — the key is absent", async () => {
  const env = await fixture();
  assert.deepEqual((await approvedFeed(env)).draft_files, []);
  await send(env, { ...FILE, msg_id: 22 });
  await send(env, FILE);
  await send(env, { ...FILE, content_base64: b64(JPEG([7, 7])) });
  const feed = await approvedFeed(env);
  assert.deepEqual(feed.draft_files, [20, 22]);
  assert.equal(feed.version, 2, "the feed version is the same: an older userbot ignores the key");
  const broken = {
    ...env,
    DB: {
      ...env.DB,
      prepare: (sql) => {
        if (/FROM inbox/.test(sql)) throw new Error("no such table");
        return env.DB.prepare(sql);
      },
    },
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal("draft_files" in (await approvedFeed(broken)), false, "unknown is not an empty list");
  } finally {
    console.warn = warn;
  }
});

test("tg-drafts inbox: transcript of a voice message passes through, cut at the limit; absent stays absent; not a string — refused", () => {
  const MSG = { msg_id: 31, at: null, text: "", media: true, grouped_id: null, kind: "voice", duration: 12 };
  const result = (patch) =>
    validateMessage({ body: { v: 1, messages: [{ ...MSG, ...patch }] } }, "minion2-nas", "tg-drafts");
  const kept = (patch) => JSON.parse(result(patch).message.body).messages[0];
  assert.equal(
    kept({ transcript: "  post unchanged\u0000 \n second line " }).transcript,
    "post unchanged  \n second line",
  );
  assert.equal("transcript" in kept({}), false);
  assert.equal("transcript" in kept({ transcript: "   " }), false, "an empty transcript is no transcript");
  const long = kept({ transcript: "a".repeat(TG_DRAFT_TRANSCRIPT_LIMIT + 50) }).transcript;
  assert.equal(long.length, TG_DRAFT_TRANSCRIPT_LIMIT);
  assert.equal(long.at(-1), "…");
  assert.equal(result({ transcript: 5 }).error, "inbox.message_extras_invalid");
  assert.equal(result({ transcript: ["a"] }).error, "inbox.message_extras_invalid");
});

test("tg_drafts command: transcript of the stored message reaches the role", async () => {
  const msg = {
    msg_id: 31,
    at: null,
    text: "",
    media: true,
    grouped_id: null,
    kind: "voice",
    transcript: "Tyoma's words",
  };
  const ctx = {
    callGo: async (path) =>
      path === "/api/tg-posts"
        ? { ok: true, status: 200, data: { drafts: [], decided: [] } }
        : path.startsWith("/api/inbox/tg-draft-files")
          ? { ok: true, status: 200, data: { history: [] } }
          : { ok: true, status: 200, data: { history: [{ body: { messages: [msg] }, received_at: "x" }] } },
  };
  const r = await command("tg_drafts").run(ctx);
  assert.equal(r.data.messages[0].transcript, "Tyoma's words");
});
