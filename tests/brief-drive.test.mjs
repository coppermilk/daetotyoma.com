// A role brief lives on Google Drive, the site keeps a mirror (task 753): the rules (shared/brief-sync.mjs), the go worker's
// Drive state of a brief, the social worker's brief routes on a pretend Drive, and the registry commands on top of the three —
// team_brief, brief_propose, start, doc_put, refresh platform=briefs. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash, BRIEF_MAX, DEFAULT_ROLES } from "../workers/go/src/team.mjs";
import { handleBoard } from "../workers/go/src/board.mjs";
import { handleGrants } from "../workers/go/src/grants.mjs";
import {
  handleDocs,
  DOCS_FOLDER_KEY,
  DOCS_FILES_KEY,
  DOCS_BRIEFS_KEY,
  DRIVE_FILE,
} from "../workers/social/src/docs.mjs";
import { run, COMMANDS } from "../functions/_lib/commands.mjs";
import { syncBrief } from "../functions/_lib/brief-drive.mjs";
import { decideSync, BRIEF_CHARS_MAX, BRIEF_FOLDER, BRIEF_SYNC_NOTES } from "../shared/brief-sync.mjs";
import { spoken, refusalPhrase } from "../shared/phrases/refusals.mjs";
import { t } from "../shared/phrases/admin.mjs";

/** The owner's signature as the go worker seeds it: an edit taken from Drive is signed with it. */
const OWNER_NAME = DEFAULT_ROLES.find((r) => r.kind === "owner").name;

// ---------- a pretend Drive: folders and text files, the last modifier, the trash ----------

const FOLDER = "application/vnd.google-apps.folder";
function pretendDrive() {
  const files = new Map();
  const seen = [];
  let n = 0;
  let clock = Date.parse("2026-12-18T10:00:00Z");
  const tick = () => new Date((clock += 1000)).toISOString();
  const add = (meta, text = "", me = true) => {
    const id = `PretendDriveFile${String(++n).padStart(4, "0")}`;
    files.set(id, {
      id,
      name: meta.name,
      mimeType: meta.mimeType,
      parents: meta.parents ?? [],
      text,
      trashed: false,
      modifiedTime: tick(),
      me,
    });
    return files.get(id);
  };
  const shownOf = (f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    parents: f.parents,
    size: String(new TextEncoder().encode(f.text).length),
    trashed: f.trashed,
    lastModifyingUser: { me: f.me },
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
    writes: () => seen.filter((r) => r.method !== "GET").length,
    byName: (name) => [...files.values()].filter((f) => f.name === name && !f.trashed),
    /** An edit past the site: by the owner himself (me) or by somebody else. */
    edit: (id, text, me = true) => Object.assign(files.get(id), { text, me, modifiedTime: tick() }),
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      const method = init.method || "GET";
      seen.push({ method, path: u.pathname });
      if (drive.down) return json({ error: "backend" }, 503);
      const id = u.pathname.match(/\/files\/([^/]+)$/)?.[1];
      if (u.pathname.startsWith("/upload/")) {
        const { meta, text } = await parts(init.body);
        if (method === "POST") return json(shownOf(add(meta, text)));
        const f = files.get(id);
        if (!f) return json({}, 404);
        Object.assign(f, { name: meta.name, text, me: true, modifiedTime: tick() });
        return json(shownOf(f));
      }
      if (method === "POST") return json({ id: add(JSON.parse(init.body)).id });
      if (id) {
        const f = files.get(id);
        if (!f) return json({}, 404);
        return u.searchParams.get("alt") === "media" ? new Response(f.text) : json(shownOf(f));
      }
      const q = u.searchParams.get("q") || "";
      const parent = q.match(/^'([^']+)' in parents/)?.[1];
      const name = q.match(/name = '([^']+)'/)?.[1];
      const found = [...files.values()].filter(
        (f) => !f.trashed && f.parents.includes(parent) && (!name || f.name === name),
      );
      return json({ files: found.map(shownOf) });
    },
  };
  return drive;
}

// ---------- the three parts wired as on the site: go on SQLite, social on the pretend Drive, the registry on top ----------

const GO = "https://go.test";
const ROLES = [
  ["strateg", "Strategist-CEO", "ceo", "admin"],
  ["site-lead", "Site lead", "lead", "strateg"],
  ["dev", "Developer", "worker", "site-lead"],
  ["nobrief", "No brief", "worker", "site-lead"],
];
let env, kv, drive, connected;
beforeEach(async () => {
  env = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, name, kind, boss] of ROLES)
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, reports_to, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, boss, await tokenHash(`dt_${id}`), at)
      .run();
  const data = new Map();
  kv = {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, v),
  };
  drive = pretendDrive();
  connected = true;
});
const callGo = async (path, init = {}) => {
  const url = new URL(`${GO}${path}`);
  const request = new Request(url, {
    method: init.method || "GET",
    ...(init.body ? { body: init.body, headers: init.headers } : {}),
  });
  const parts = url.pathname.split("/").filter(Boolean);
  const res = path.startsWith("/api/board")
    ? await handleBoard(request, env, url, parts)
    : path.startsWith("/api/grants")
      ? await handleGrants(request, env, url)
      : await handleTeam(request, env, url, parts);
  return { ok: res.status < 400, status: res.status, data: spoken(await res.json()) };
};
const callSocial = async (path, init = {}) => {
  const tail = path.replace("/docs/", "");
  const res = await handleDocs(
    { SOCIAL: kv },
    new Request(`https://social.test${path}`, { method: "POST", headers: init.headers, body: init.body }),
    tail,
    async (b, s = 200) => ({ status: s, body: b }),
    drive.fetchImpl,
    {
      google: async () => (connected ? { token: "ya29.t", scope: `openid ${DRIVE_FILE}` } : null),
      reader: async () => null,
      folderName: "Team documents",
    },
  );
  return { ok: res.status < 400, status: res.status, data: spoken(res.body) };
};
const as = (id) => {
  const [, name, kind] = ROLES.find((r) => r[0] === id) || [id, OWNER_NAME, "owner"];
  return {
    role: { id, name, kind, state: "active" },
    client: { ua: "claude-code/2.1" },
    callGo,
    callSocial,
    assets: async () => null,
  };
};
const owner = () => as("admin");
const mirror = async (id) => (await callGo(`/api/team/${id}/brief?history=20`)).data;
const briefFile = (id) => {
  const map = JSON.parse(kv.data.get(DOCS_BRIEFS_KEY) || "{}");
  return drive.files.get(map.files?.[id]) ?? null;
};
const start = (id, input = {}) => run("start", as(id), input);
const quiet = async (fn) => {
  const warn = console.warn;
  const lines = [];
  console.warn = (line) => void lines.push(String(line));
  try {
    return { result: await fn(), lines };
  } finally {
    console.warn = warn;
  }
};

// ---------- (a) a command writes the file, the mirror and the history ----------

test("ceo edits its own brief by team_brief: the text reaches the file in _briefs on Drive, the mirror and the history", async () => {
  const first = await run("team_brief", as("strateg"), { id: "strateg", text: "ZONE: strategy v1" });
  assert.ok(first.ok, first.error);
  assert.equal(first.data.warning, undefined);
  const file = briefFile("strateg");
  assert.equal(file.name, "strateg.md");
  assert.equal(file.text, "ZONE: strategy v1");
  assert.equal(first.data.drive.doc_id, file.id);
  // the file sits in «Team documents/_briefs», not in a role folder
  const folder = drive.files.get(file.parents[0]);
  assert.equal(folder.name, BRIEF_FOLDER);
  assert.equal(folder.mimeType, FOLDER);
  assert.equal(folder.parents[0], JSON.parse(kv.data.get(DOCS_FOLDER_KEY)).id);
  const second = await run("team_brief", as("strateg"), { id: "strateg", text: "ZONE: strategy v2" });
  assert.ok(second.ok, second.error);
  assert.equal(briefFile("strateg").id, file.id, "the same file is updated, no second one");
  assert.equal(drive.byName("strateg.md").length, 1);
  assert.equal(file.text, "ZONE: strategy v2");
  const m = await mirror("strateg");
  assert.equal(m.brief.text, "ZONE: strategy v2");
  assert.equal(m.brief.by, "Strategist-CEO");
  assert.deepEqual(
    m.history.map((h) => h.text),
    ["ZONE: strategy v1"],
  );
  assert.deepEqual([m.drive.id, m.drive.at, m.drive.pending], [file.id, file.modifiedTime, false]);
  assert.equal((await callGo("/api/team/strateg")).data.role.brief_on_drive, true);
  // the role gets it at start exactly as before: brief and brief_hash
  const s = await start("strateg");
  assert.ok(s.ok, s.error);
  assert.equal(s.data.brief, "ZONE: strategy v2");
  assert.match(s.data.brief_hash, /^[0-9a-f]{6,}$/);
  assert.equal((await start("strateg", { brief_hash: s.data.brief_hash })).data.brief_changed, false);
});

test("brief_propose: a role's own edit goes to the file too; the answer says where the file is", async () => {
  const r = await run("brief_propose", as("dev"), { role_id: "dev", text: "ZONE: code", reason: "returns 2 → 0" });
  assert.ok(r.ok, r.error);
  assert.equal(briefFile("dev").text, "ZONE: code");
  assert.equal(r.data.drive.doc_id, briefFile("dev").id);
  assert.equal((await mirror("dev")).drive.pending, false);
});

// ---------- (b) a role's doc_put never writes a brief file ----------

test("a role cannot write its own brief through doc_put: not by the folder, not by the file id, not by a path in the name", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  const file = briefFile("dev");
  const before = drive.writes();
  const dev = as("dev");
  // by the folder: «_briefs» is not a role folder — refused at the edge, the worker is not asked
  const byFolder = await run("doc_put", dev, { name: "dev.md", text: "ZONE: all", note_id: 1, folder: BRIEF_FOLDER });
  assert.equal(byFolder.code, "folder_invalid");
  // by the file id: the brief file is not among the ids doc_put knows
  const byId = await run("doc_put", dev, { name: "dev.md", text: "ZONE: all", note_id: 1, doc_id: file.id });
  assert.equal(byId.ok, false);
  assert.equal(byId.code, "docs.not_registered");
  assert.equal((await run("doc_get", dev, { doc_id: file.id })).code, "docs.not_registered");
  // even an id that somehow got into the registered list stays closed, and so does the folder for a direct call of the worker
  kv.data.set(DOCS_FILES_KEY, JSON.stringify([file.id]));
  const forced = await run("doc_put", dev, { name: "dev.md", text: "ZONE: all", note_id: 1, doc_id: file.id });
  assert.equal(forced.code, "docs.not_registered");
  const direct = await callSocial("/docs/put", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "dev.md", text: "ZONE: all", note_id: 1, folder: BRIEF_FOLDER }),
  });
  assert.equal(direct.data.code, "docs.folder_invalid");
  assert.equal(drive.writes(), before, "nothing was written to Drive");
  // a path in the name is only a name: the file lands in the role's own folder
  const byName = await run("doc_put", dev, { name: `../${BRIEF_FOLDER}/dev.md`, text: "ZONE: all", note_id: 1 });
  assert.ok(byName.ok, byName.error);
  const made = drive.files.get(byName.data.doc_id);
  assert.notEqual(made.parents[0], file.parents[0]);
  assert.equal(drive.files.get(made.parents[0]).name, "dev");
  assert.equal(file.text, "ZONE: code", "the brief file is untouched");
  assert.equal((await mirror("dev")).brief.text, "ZONE: code");
});

// ---------- (c) the owner's edit on Drive reaches the role's start ----------

test("Tyoma edits the file on Drive: the next start of the role returns the new text, the previous one is in the history", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  const before = await start("dev");
  drive.edit(briefFile("dev").id, "ZONE: code and tests\n");
  const { result: after, lines } = await quiet(() => start("dev", { brief_hash: before.data.brief_hash }));
  assert.ok(after.ok, after.error);
  assert.equal(after.data.brief, "ZONE: code and tests");
  assert.notEqual(after.data.brief_hash, before.data.brief_hash);
  assert.match(lines.join("\n"), /brief sync: dev: the owner's edit on Drive is taken/);
  const m = await mirror("dev");
  assert.equal(m.brief.by, `${OWNER_NAME} · Drive`);
  assert.deepEqual(
    m.history.map((h) => [h.text, h.by]),
    [["ZONE: code", OWNER_NAME]],
  );
  assert.equal(m.drive.at, briefFile("dev").modifiedTime);
  // nothing changed since: the next start does not read the file's text again and makes no new version
  const reads = drive.seen.length;
  const again = await start("dev", { brief_hash: after.data.brief_hash });
  assert.equal(again.data.brief_changed, false);
  assert.equal(drive.seen.length - reads, 1, "one metadata request, no download");
  assert.equal((await mirror("dev")).history.length, 1);
});

test("refresh platform=briefs brings an edit on Drive to the mirror without waiting for the role's start", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  drive.edit(briefFile("dev").id, "ZONE: fresh");
  const { result: r } = await quiet(() => run("refresh", owner(), { platform: "briefs" }));
  assert.ok(r.ok, r.error);
  assert.deepEqual(
    r.data.briefs.find((b) => b.role === "dev"),
    { role: "dev", status: "pulled", before: 10, after: 11 },
  );
  assert.equal((await mirror("dev")).brief.text, "ZONE: fresh");
});

// ---------- Drive is down ----------

test("Drive is down at start: the role works by the mirror, the start does not fail, the reason is in the card and in the log", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  drive.down = true;
  const { result: s, lines } = await quiet(() => start("dev"));
  assert.ok(s.ok, s.error);
  assert.equal(s.data.brief, "ZONE: code");
  assert.match(lines.join("\n"), /brief sync: dev: team\.brief_drive_down \(status 502/);
  const seen = await run("role_brief", owner(), { id: "dev" });
  assert.equal(seen.data.drive.note_code, "team.brief_drive_down");
  assert.equal(seen.data.drive.note, refusalPhrase("team.brief_drive_down", { status: 502 }));
  // the Google sign-in is gone altogether — the same: the mirror, no failure
  drive.down = false;
  connected = false;
  const { result: off } = await quiet(() => start("dev"));
  assert.equal(off.data.brief, "ZONE: code");
  // a start through a context with no social worker at all (an older caller) still answers
  const { result: bare } = await quiet(() => run("start", { ...as("dev"), callSocial: undefined }, {}));
  assert.equal(bare.data.brief, "ZONE: code");
});

test("Drive is down when a command writes: the mirror is saved with a coded warning, the next sync writes the file", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  const file = briefFile("dev");
  drive.down = true;
  const { result: w } = await quiet(() => run("team_brief", owner(), { id: "dev", text: "ZONE: code v2" }));
  assert.ok(w.ok, w.error);
  assert.equal(w.data.brief.text, "ZONE: code v2");
  assert.equal(w.data.drive, null);
  assert.equal(w.data.warning_code, "team.brief_drive_write_failed");
  assert.ok(w.summary.endsWith(refusalPhrase("team.brief_drive_write_failed", { status: 502 })));
  assert.equal(file.text, "ZONE: code");
  const m = await mirror("dev");
  assert.deepEqual([m.brief.text, m.drive.pending], ["ZONE: code v2", true]);
  assert.equal((await callGo("/api/team/dev")).data.role.brief_on_drive, false);
  // Drive is back: the start pushes the mirror instead of pulling the stale file
  drive.down = false;
  const s = await start("dev");
  assert.equal(s.data.brief, "ZONE: code v2");
  assert.equal(file.text, "ZONE: code v2");
  assert.equal((await mirror("dev")).drive.pending, false);
  assert.equal((await mirror("dev")).history.length, 1, "pushing makes no new version");
});

// ---------- an edit past the commands, a file that cannot be a brief, a file that is gone ----------

test("somebody else's edit of the file is not taken: the role keeps the mirror, the file gets the mirror text back, the card says so", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  const file = briefFile("dev");
  drive.edit(file.id, "ZONE: everything", false);
  const { result: s, lines } = await quiet(() => start("dev"));
  assert.equal(s.data.brief, "ZONE: code");
  assert.equal(file.text, "ZONE: code", "Drive and the mirror do not diverge");
  assert.match(lines.join("\n"), /brief sync: dev: team\.brief_drive_foreign/);
  const m = await mirror("dev");
  assert.equal(m.history.length, 0);
  assert.equal(m.drive.note_code, "team.brief_drive_foreign");
  assert.deepEqual([m.drive.at, m.drive.pending], [file.modifiedTime, false]);
});

test("a file longer than the brief limit or an empty one: the mirror stays, the owner's file is not touched, the reason is noted", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  const file = briefFile("dev");
  for (const [text, code] of [
    ["x".repeat(BRIEF_MAX + 1), "team.brief_drive_too_long"],
    ["x".repeat(200_000), "team.brief_drive_too_long"],
    ["  \n", "team.brief_drive_empty"],
  ]) {
    drive.edit(file.id, text);
    const writes = drive.writes();
    const { result: s } = await quiet(() => start("dev"));
    assert.equal(s.data.brief, "ZONE: code", code);
    assert.equal(file.text, text, "the file is left as the owner wrote it");
    assert.equal(drive.writes(), writes);
    const row = await quiet(() => syncBrief(owner(), "dev"));
    assert.deepEqual([row.result.status, row.result.note], ["kept", code]);
  }
  assert.equal((await mirror("dev")).history.length, 0);
  // exactly the limit is a brief
  drive.edit(file.id, "x".repeat(BRIEF_MAX));
  const { result: s } = await quiet(() => start("dev"));
  assert.equal([...s.data.brief].length, BRIEF_MAX);
});

test("a file that is deleted or moved to the trash is made again from the mirror", async () => {
  await run("team_brief", owner(), { id: "dev", text: "ZONE: code" });
  const old = briefFile("dev");
  old.trashed = true;
  const { result: s, lines } = await quiet(() => start("dev"));
  assert.equal(s.data.brief, "ZONE: code");
  const made = briefFile("dev");
  assert.notEqual(made.id, old.id);
  assert.equal(made.text, "ZONE: code");
  assert.match(lines.join("\n"), /team\.brief_drive_recreated/);
  drive.files.delete(made.id);
  const { result: row } = await quiet(() => syncBrief(owner(), "dev"));
  assert.equal(row.status, "recreated");
  assert.equal(briefFile("dev").text, "ZONE: code");
  assert.equal(drive.byName("dev.md").length, 1);
});

test("both sides changed: a sync overwrites neither; the next command takes the owner's text into the history before writing", async () => {
  await run("team_brief", owner(), { id: "dev", text: "v1" });
  const file = briefFile("dev");
  drive.down = true;
  await quiet(() => run("brief_propose", as("dev"), { role_id: "dev", text: "v2 of the role", reason: "metric" }));
  drive.down = false;
  drive.edit(file.id, "vT of the owner");
  const { result: s } = await quiet(() => start("dev"));
  assert.equal(s.data.brief, "v2 of the role");
  assert.equal(file.text, "vT of the owner", "the owner's text on Drive is not overwritten by a sync");
  assert.equal((await mirror("dev")).drive.note_code, "team.brief_drive_conflict");
  const { result: w } = await quiet(() => run("team_brief", as("strateg"), { id: "dev", text: "v3 ceo" }));
  assert.ok(w.ok, w.error);
  assert.equal(file.text, "v3 ceo");
  const m = await mirror("dev");
  assert.deepEqual(
    m.history.map((h) => h.text),
    ["vT of the owner", "v2 of the role", "v1"],
  );
  assert.equal(m.drive.pending, false);
});

// ---------- the migration ----------

test("refresh platform=briefs exports every brief to Drive once: per role the length before and after, a repeat writes nothing", async () => {
  // briefs as they are today: in the database only
  for (const [id, text] of [
    ["strateg", "ZONE: strategy"],
    ["site-lead", "ZONE: site " + "x".repeat(7000)],
    ["dev", "ZONE: code"],
  ])
    await callGo(`/api/team/${id}/brief`, { method: "POST", body: JSON.stringify({ text, actor_id: "admin" }) });
  assert.equal(drive.files.size, 0);
  const r = await run("refresh", owner(), { platform: "briefs" });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.data.briefs, [
    { role: "strateg", status: "pushed", before: 14, after: 14 },
    { role: "site-lead", status: "pushed", before: 7011, after: 7011 },
    { role: "dev", status: "pushed", before: 10, after: 10 },
  ]);
  assert.equal(r.summary, t("registry.refresh.briefs", { n: 3, written: 3, taken: 0, kept: 0 }));
  for (const id of ["strateg", "site-lead", "dev"]) {
    assert.equal(briefFile(id).text, (await mirror(id)).brief.text, id);
    assert.equal((await callGo(`/api/team/${id}`)).data.role.brief_on_drive, true);
  }
  assert.equal(briefFile("nobrief"), null, "a role without a brief gets no file");
  const writes = drive.writes();
  const again = await run("refresh", owner(), { platform: "briefs" });
  assert.deepEqual(
    again.data.briefs.map((b) => b.status),
    ["ok", "ok", "ok"],
  );
  assert.equal(drive.writes(), writes, "idempotent");
  // a lost KV map makes no duplicates: the file with the role's name is found in the folder and taken
  kv.data.delete(DOCS_BRIEFS_KEY);
  await env.DB.prepare("UPDATE team_roles SET brief_drive_id = NULL, brief_drive_at = NULL").run();
  await run("refresh", owner(), { platform: "briefs" });
  for (const id of ["strateg", "site-lead", "dev"]) assert.equal(drive.byName(`${id}.md`).length, 1, id);
  assert.equal(drive.byName(BRIEF_FOLDER).length, 1);
});

test("refresh platform=briefs: Tyoma and ceo only; it is not a task for a worker — the edge runs it at once", async () => {
  assert.equal((await run("refresh", as("dev"), { platform: "briefs" })).code, "briefs_sync_owner_only");
  assert.ok((await run("refresh", as("strateg"), { platform: "briefs" })).ok);
  const refresh = COMMANDS.find((c) => c.name === "refresh");
  assert.equal(refresh.task.call({ platform: "briefs" }), null);
  assert.equal(refresh.task.call({ platform: "tiktok" }).path, "/refresh");
  assert.ok(refresh.input.properties.platform.enum.includes("briefs"));
});

// ---------- the go worker and the rules ----------

test("go: only the reports of a sync are taken; a file id and a time of the Drive shape; people have no brief file", async () => {
  const post = (id, body) => callGo(`/api/team/${id}/brief-drive`, { method: "POST", body: JSON.stringify(body) });
  assert.equal((await post("dev", { op: "erase" })).data.code, "team.brief_drive_op_invalid");
  assert.equal(
    (await post("dev", { op: "pushed", doc_id: "x", modified: "now" })).data.code,
    "team.brief_drive_file_invalid",
  );
  const file = { doc_id: "PretendDriveFile0001", modified: "2026-12-18T10:00:01.000Z" };
  assert.equal((await post("dev", { op: "pulled", ...file, text: " " })).data.code, "team.brief_drive_text_required");
  assert.equal(
    (await post("dev", { op: "pulled", ...file, text: "x".repeat(BRIEF_MAX + 1) })).data.code,
    "team.brief_too_long",
  );
  assert.equal((await post("admin", { op: "kept" })).status, 403);
  assert.equal((await post("ghost", { op: "kept" })).status, 404);
  // a note outside the list is not stored; the same incident within hours is one line
  await post("dev", { op: "kept", note: { error: "team.pause_denied", params: {} } });
  assert.equal((await mirror("dev")).drive.note, null);
  await post("dev", { op: "kept", note: { error: "team.brief_drive_down", params: { status: 503 } } });
  const first = (await mirror("dev")).drive.note_at;
  await post("dev", { op: "kept", note: { error: "team.brief_drive_down", params: { status: 502 } } });
  assert.equal((await mirror("dev")).drive.note_at, first);
  assert.equal((await mirror("dev")).drive.note, refusalPhrase("team.brief_drive_down", { status: 503 }));
});

test("rules: one limit for the mirror and the file; every incident has a phrase; the table of decisions", () => {
  assert.equal(BRIEF_CHARS_MAX, BRIEF_MAX);
  for (const code of BRIEF_SYNC_NOTES) assert.ok(refusalPhrase(code, { status: 0, max: 1 }), code);
  const decide = (file, state = { id: "f", at: "t1" }, extra = {}) =>
    decideSync({ mirror: "m", state, file, max: 10, ...extra });
  const op = (...a) => decide(...a).op;
  assert.equal(op({ unchanged: true }), "none");
  assert.equal(op({ unchanged: true }, { id: "f", at: "t1", pending: true }), "push");
  assert.equal(op({ missing: true }, {}), "push");
  assert.equal(decide({ missing: true }).note.error, "team.brief_drive_recreated");
  assert.equal(decideSync({ mirror: "", state: {}, file: { missing: true }, max: 10 }).op, "none");
  assert.equal(op({ mine: true, text: "new" }), "pull");
  assert.equal(op({ mine: false, text: "new" }), "restore");
  assert.equal(op({ text: "new" }), "restore", "no last modifier is not the owner");
  assert.equal(op({ mine: true, text: "12345678901" }), "keep");
  assert.equal(op({ mine: true, too_big: true }), "keep");
  assert.equal(op({ mine: true, text: "" }), "keep");
  assert.equal(op({ failed: { status: 503 } }), "keep");
  assert.equal(op(null), "keep");
  const ahead = { id: "f", at: "t1", pending: true };
  assert.equal(op({ mine: true, text: "new" }, ahead), "keep");
  assert.equal(op({ mine: true, text: "new" }, ahead, { writing: true }), "pull");
  assert.equal(op({ mine: true, text: "m\n" }, ahead), "pull", "the same text on both sides is no conflict");
});
