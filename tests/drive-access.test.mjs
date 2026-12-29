// Drive access of the roles (task 754): the reach from the reports_to tree and the grants (shared/drive.mjs, go driveReach),
// the registry commands doc_* / drive_* on top of it, and the social worker's folder fencing on a Drive stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { driveAccess, reachOf, covers } from "../shared/drive.mjs";
import { ACTIONS } from "../shared/grants.mjs";
import { give, takeBack, driveReach } from "../workers/go/src/grants.mjs";
import { run } from "../functions/_lib/commands.mjs";
import {
  handleDocs,
  DOCS_FOLDER_KEY,
  DOCS_FOLDERS_KEY,
  DOCS_FILES_KEY,
  DRIVE_FILE,
} from "../workers/social/src/docs.mjs";
import { t } from "../shared/phrases/admin.mjs";
import { migratedEnv } from "./setup/d1.mjs";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const DAY = 86_400_000;
const at = (days) => new Date(NOW + days * DAY).toISOString();

// admin → boss(ceo) → lead-a → w1, w2 · boss → lead-b → w3
const TREE = [
  ["admin", "owner", null],
  ["boss", "ceo", "admin"],
  ["lead-a", "lead", "boss"],
  ["lead-b", "lead", "boss"],
  ["w1", "worker", "lead-a"],
  ["w2", "worker", "lead-a"],
  ["w3", "worker", "lead-b"],
  ["ctl", "controller", "boss"],
];
const ROLES = TREE.map(([id, kind, reports_to]) => ({ id, name: id, kind, reports_to, state: "active" }));
const by = (id) => ROLES.find((r) => r.id === id);
const reachFor = (id, grants = []) => driveAccess({ role: by(id), roles: ROLES, grants, now: NOW });
const row = (action, scope, extra = {}) => ({ action, scope, expires_at: at(30), revoked_at: null, ...extra });

async function seeded() {
  const env = await migratedEnv();
  await env.DB.prepare("DELETE FROM team_roles").run();
  for (const r of ROLES)
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at) VALUES (?1, ?1, ?2, ?3, 'active', ?4, ?4)",
    )
      .bind(r.id, r.kind, r.reports_to, at(-30))
      .run();
  return env;
}

// ---------- the rules ----------

test("reach: ceo reads everything, a lead its subtree, a worker and a controller only themselves; the tree is not a list in code", () => {
  assert.equal(reachFor("boss").read, "*");
  assert.deepEqual(reachFor("lead-a").read, ["lead-a", "w1", "w2"]);
  assert.deepEqual(reachFor("w1").read, ["w1"]);
  assert.deepEqual(reachFor("ctl").read, ["ctl"]);
  // a role hired tomorrow gets its own folder with no change anywhere
  const roles = [...ROLES, { id: "newbie", name: "newbie", kind: "worker", reports_to: "lead-b", state: "active" }];
  const out = driveAccess({ role: roles.at(-1), roles, now: NOW });
  assert.deepEqual([out.read, out.write], [["newbie"], ["newbie"]]);
  assert.deepEqual(driveAccess({ role: roles.find((r) => r.id === "lead-b"), roles, now: NOW }).read, [
    "lead-b",
    "newbie",
    "w3",
  ]);
});

test("reach: writing follows the tree only — a grant widens reading, never writing", () => {
  const widened = reachFor("w1", [row("drive_read", "all"), row("drive_search", "all")]);
  assert.deepEqual([widened.read, widened.search, widened.write], ["*", "*", ["w1"]]);
  assert.equal(reachFor("boss").write, "*");
  assert.deepEqual(reachFor("lead-a").write, ["lead-a", "w1", "w2"]);
});

test("reach: a grant is live until it expires or is revoked; a paused role keeps only the default; read and search are separate", () => {
  const read = (grants, role = by("w1")) => reachOf({ role, grants, action: "drive_read", now: NOW });
  assert.equal(read([row("drive_read", "dept")]), "dept");
  assert.equal(read([row("drive_read", "all", { expires_at: at(-1) })]), "own");
  assert.equal(read([row("drive_read", "all", { revoked_at: at(-1) })]), "own");
  assert.equal(read([row("drive_read", "all")], { ...by("w1"), state: "paused" }), "own");
  assert.equal(reachFor("w1", [row("drive_read", "all")]).search.join(), "w1");
  assert.ok(ACTIONS.drive_read && ACTIONS.drive_search);
});

test("covers: '*' covers any folder, a list only its members, nothing else covers", () => {
  assert.equal(covers("*", "x1"), true);
  assert.equal(covers(["w1"], "w1"), true);
  assert.equal(covers(["w1"], "w2"), false);
  assert.equal(covers(undefined, "w1"), false);
});

// ---------- the go worker: the database is read on every call ----------

test("go: reach comes from team_roles and live grants; no such role is a refusal", async () => {
  const env = await seeded();
  assert.deepEqual((await driveReach(env, "lead-a", NOW)).read, ["lead-a", "w1", "w2"]);
  assert.equal((await driveReach(env, "boss", NOW)).read, "*");
  const missing = await driveReach(env, "ghost", NOW);
  assert.deepEqual([missing.ok, missing.error], [false, "grants.role_missing"]);
});

test("go: a revocation takes effect at once; ceo gives, a lead passes on no more than it holds", async () => {
  const env = await seeded();
  const g = (by, role_id, action, scope) =>
    give(env, { by, role_id, action, scope, reason: "scripts for announcements" }, NOW);
  // ceo → lead-a: the whole Drive; the lead has no row of its own for search
  assert.equal((await g("boss", "lead-a", "drive_read", "all")).status, 201);
  assert.equal((await driveReach(env, "lead-a", NOW)).read, "*");
  assert.equal((await driveReach(env, "lead-a", NOW)).search.join(), "lead-a,w1,w2");
  // the lead passes on dept (narrower) but not all-search: it holds search for its department only; not to oneself or sideways
  assert.equal((await g("lead-a", "w1", "drive_read", "dept")).status, 201);
  assert.equal((await driveReach(env, "w1", NOW)).read.join(), "w1");
  const widerSearch = await g("lead-a", "w1", "drive_search", "all");
  assert.equal(widerSearch.status, 403);
  assert.equal(widerSearch.error, "grants.give_wider");
  assert.equal((await g("lead-a", "w3", "drive_read", "own")).error, "grants.give_not_below");
  assert.equal((await g("lead-a", "lead-a", "drive_read", "own")).error, "grants.give_self");
  // ceo narrows the lead to dept: it cannot hand out `all` any more
  assert.equal((await g("boss", "lead-a", "drive_read", "dept")).status, 201);
  assert.equal((await g("lead-a", "w2", "drive_read", "all")).error, "grants.give_wider");
  // the default expiry is 90 days
  const row1 = (
    await env.DB.prepare("SELECT expires_at FROM role_grants WHERE role_id = 'lead-a' AND revoked_at IS NULL").first()
  ).expires_at;
  assert.equal(row1, at(90));
  // revoking: the reach drops on the very next call (the grant w2/w1 passed on goes with it)
  assert.equal((await g("boss", "lead-a", "drive_read", "all")).status, 201);
  await takeBack(env, { by: "boss", role_id: "lead-a", action: "drive_read", reason: "no longer needed" }, NOW);
  assert.deepEqual((await driveReach(env, "lead-a", NOW)).read, ["lead-a", "w1", "w2"]);
});

// ---------- the registry commands ----------

/** A context whose go answers from the same pure rules; social calls are recorded. */
function ctxFor(id, { grants = [], social } = {}) {
  const calls = [];
  const role = by(id);
  return {
    calls,
    role,
    callGo: async () => ({ ok: true, status: 200, data: { ok: true, ...reachFor(id, grants) } }),
    callSocial: async (path, init = {}) => {
      calls.push({ path, body: JSON.parse(init.body) });
      return social ?? { ok: true, status: 200, data: { files: [], doc_id: "DocIdOfFirstDocument1", name: "a.md" } };
    },
  };
}

test("doc_put and doc_list: no folder means the caller's own; a neighbour's folder is refused without a Drive call", async () => {
  const w1 = ctxFor("w1");
  assert.equal((await run("doc_put", w1, { name: "a.md", text: "x", note_id: 1 })).ok, true);
  assert.equal(w1.calls[0].body.folder, "w1");
  assert.equal((await run("doc_list", w1, {})).ok, true);
  assert.equal(w1.calls[1].body.folder, "w1");
  for (const name of ["doc_put", "doc_list"]) {
    const refused = await run(name, w1, { folder: "w2", name: "a.md", text: "x", note_id: 1 });
    assert.equal(refused.code, "folder_denied", name);
  }
  assert.equal(w1.calls.length, 2);
  assert.equal((await run("doc_list", w1, { folder: "../w2" })).code, "folder_invalid");
});

test("doc commands: a lead works in a subordinate's folder, not in another department's; ceo writes into any role folder", async () => {
  const lead = ctxFor("lead-a");
  assert.equal((await run("doc_list", lead, { folder: "w2" })).ok, true);
  assert.equal((await run("doc_put", lead, { folder: "w1", name: "a.md", text: "x", note_id: 1 })).ok, true);
  assert.equal((await run("doc_list", lead, { folder: "w3" })).code, "folder_denied");
  assert.equal(
    (await run("doc_put", lead, { folder: "lead-b", name: "a.md", text: "x", note_id: 1 })).code,
    "folder_denied",
  );
  const ceo = ctxFor("boss");
  assert.equal((await run("doc_put", ceo, { folder: "w3", name: "a.md", text: "x", note_id: 1 })).ok, true);
  assert.equal(ceo.calls[0].body.folder, "w3");
});

test("doc_put: a grant does not let a role write into a folder it can only read", async () => {
  const w1 = ctxFor("w1", { grants: [row("drive_read", "all")] });
  assert.equal((await run("doc_list", w1, { folder: "w3" })).ok, true);
  assert.equal((await run("doc_put", w1, { folder: "w3", name: "a.md", text: "x", note_id: 1 })).code, "folder_denied");
});

test("drive_read and drive_search: the worker is handed the caller's reach and nothing the caller typed; the answer carries the notice", async () => {
  const file = { doc_id: "DocIdOfFirstDocument1", name: "script.md", mimeType: "text/markdown", text: "# scene" };
  const w1 = ctxFor("w1", { social: { ok: true, status: 200, data: { ...file, files: [file] } } });
  const read = await run("drive_read", w1, { doc_id: file.doc_id, allow: { roles: "*" } });
  assert.equal(read.ok, true);
  assert.deepEqual(w1.calls[0].body, { doc_id: file.doc_id, allow: { roles: ["w1"] } });
  assert.equal(read.data.notice, t("registry.drive.notice"));
  const found = await run("drive_search", w1, { query: "scene", allow: { roles: "*" } });
  assert.deepEqual(w1.calls[1].body, { query: "scene", limit: 20, allow: { roles: ["w1"] } });
  assert.equal(found.data.notice, read.data.notice);
  const ceo = ctxFor("boss");
  await run("drive_search", ceo, { query: "scene" });
  assert.equal(ceo.calls[0].body.allow.roles, "*");
});

test("drive commands: no role, an empty query and a link instead of an id never reach the worker", async () => {
  const none = { ...ctxFor("w1"), role: null };
  assert.equal((await run("drive_read", none, { doc_id: "DocIdOfFirstDocument1" })).code, "no_role");
  const w1 = ctxFor("w1");
  assert.equal((await run("drive_search", w1, { query: "  " })).code, "drive_query_required");
  assert.equal(
    (await run("drive_read", w1, { doc_id: "https://drive.google.com/file/d/abc/view" })).code,
    "doc_id_invalid",
  );
  assert.equal(w1.calls.length, 0);
});

test("drive commands: when the go worker cannot say what the reach is, nothing is read", async () => {
  const w1 = ctxFor("w1");
  w1.callGo = async () => ({ ok: false, status: 503, data: null });
  assert.equal((await run("drive_read", w1, { doc_id: "DocIdOfFirstDocument1" })).ok, false);
  assert.equal((await run("doc_put", w1, { name: "a.md", text: "x", note_id: 1 })).ok, false);
  assert.equal(w1.calls.length, 0);
});

// ---------- the social worker on a Drive stub ----------

const TEAM = "TeamFolderId0000001";
const SUB = { w1: "FolderOfRoleW100001", w2: "FolderOfRoleW200002" };
const READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const kv = (seed = {}) => {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, v),
  };
};
const json = (b, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const social = (e, tail, body, scope, fetchImpl, reader) =>
  handleDocs(
    e,
    new Request(`https://social/docs/${tail}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    tail,
    async (b, s = 200) => ({ status: s, body: b }),
    fetchImpl,
    {
      google: async () => ({ token: "ya29.t", scope }),
      reader: async () => (reader === undefined ? { token: "ya29.r", scope: READ_SCOPE } : reader),
      folderName: "Team documents",
    },
  );
const stub = (handler) => {
  const seen = [];
  return {
    seen,
    fetchImpl: async (url, init = {}) => {
      seen.push({ url: String(url), method: init.method || "GET", body: init.body });
      return handler(String(url), init);
    },
  };
};

test("worker: the first doc_put of a role without documents creates a role subfolder inside the team folder and lists the file from there", async () => {
  const e = { SOCIAL: kv({ [DOCS_FOLDER_KEY]: { id: TEAM } }) };
  let created = null;
  const d = stub(async (url, init) => {
    if (init.method === "POST" && !url.includes("/upload/"))
      return ((created = JSON.parse(init.body)), json({ id: SUB.w1 }));
    if (init.method === "POST")
      return json({
        id: "NewFileId0000000001",
        name: "a.md",
        mimeType: "text/markdown",
        modifiedTime: "2026-12-18T10:00:00Z",
      });
    return json({
      files: [
        { id: "NewFileId0000000001", name: "a.md", mimeType: "text/markdown", modifiedTime: "2026-12-18T10:00:00Z" },
      ],
    });
  });
  const put = await social(
    e,
    "put",
    { name: "a.md", text: "x", note_id: 1, folder: "w1" },
    `openid ${DRIVE_FILE}`,
    d.fetchImpl,
  );
  assert.equal(put.status, 201);
  assert.deepEqual(created, { name: "w1", mimeType: "application/vnd.google-apps.folder", parents: [TEAM] });
  assert.equal(JSON.parse(e.SOCIAL.data.get(DOCS_FOLDERS_KEY)).w1, SUB.w1);
  assert.match(await d.seen.at(-1).body.text(), new RegExp(SUB.w1));
  const list = await social(e, "list", { folder: "w1" }, `openid ${DRIVE_FILE}`, d.fetchImpl);
  assert.equal(list.body.files.length, 1);
  assert.match(new URL(d.seen.at(-1).url).searchParams.get("q"), new RegExp(`'${SUB.w1}' in parents`));
  // a folder that is not a plain role id is refused before Drive
  assert.equal(
    (await social(e, "list", { folder: "../x" }, `openid ${DRIVE_FILE}`, d.fetchImpl)).body.error,
    "docs.folder_invalid",
  );
});

test("worker: drive_read opens a file only inside the folders it was handed; '*' reads outside the team folder, but nothing writes there", async () => {
  const file = (id, parents) => ({
    id,
    name: "s.md",
    mimeType: "text/markdown",
    modifiedTime: "2026-12-18T10:00:00Z",
    parents,
    size: "5",
  });
  const files = {
    InTeamFolderFile0001: file("InTeamFolderFile0001", [SUB.w1]),
    NeighbourFile0000002: file("NeighbourFile0000002", [SUB.w2]),
    OutsideTeamFile00003: file("OutsideTeamFile00003", ["SomeOtherFolder0001"]),
  };
  const e = { SOCIAL: kv({ [DOCS_FOLDER_KEY]: { id: TEAM }, [DOCS_FOLDERS_KEY]: SUB, [DOCS_FILES_KEY]: [] }) };
  const d = stub(async (url) => {
    const id = Object.keys(files).find((k) => url.includes(`/files/${k}`));
    if (!id) return json({}, 404);
    return url.includes("alt=media") ? new Response("hello") : json(files[id]);
  });
  const read = (id, roles) => social(e, "drive_read", { doc_id: id, allow: { roles } }, READ_SCOPE, d.fetchImpl);
  assert.equal((await read("InTeamFolderFile0001", ["w1"])).body.text, "hello");
  assert.equal((await read("NeighbourFile0000002", ["w1"])).body.error, "docs.not_found");
  assert.equal((await read("OutsideTeamFile00003", ["w1"])).body.error, "docs.not_found");
  assert.equal((await read("OutsideTeamFile00003", "*")).body.text, "hello");
  // the reads need the YouTube sign-in with drive.readonly: the documents' drive.file token is not used for them, and a sign-in without the right reads nothing
  const body = { doc_id: "InTeamFolderFile0001", allow: { roles: "*" } };
  const noRight = { token: "ya29.r", scope: "https://www.googleapis.com/auth/youtube.readonly" };
  for (const tail of ["drive_read", "drive_search"]) {
    const asked = { ...body, query: "x" };
    assert.equal(
      (await social(e, tail, asked, READ_SCOPE, d.fetchImpl, noRight)).body.error,
      "docs.read_scope_missing",
    );
    assert.equal((await social(e, tail, asked, READ_SCOPE, d.fetchImpl, null)).body.error, "docs.read_not_connected");
  }
  // the write route never accepts a folder outside the team folder (a folder is a role id)
  const put = await social(
    e,
    "put",
    { name: "a.md", text: "x", note_id: 1, folder: TEAM },
    `openid ${DRIVE_FILE}`,
    d.fetchImpl,
  );
  assert.equal(put.body.error, "docs.folder_invalid");
  assert.equal(d.seen.filter((r) => r.method !== "GET").length, 0);
});

test("worker: doc_put cannot update a file that lives in a neighbour's folder; doc_get honours the reach", async () => {
  const DOC = "NeighbourDoc00000001";
  const e = { SOCIAL: kv({ [DOCS_FOLDER_KEY]: { id: TEAM }, [DOCS_FOLDERS_KEY]: SUB, [DOCS_FILES_KEY]: [DOC] }) };
  const d = stub(async (url) =>
    url.includes("alt=media")
      ? new Response("secret plan")
      : json({
          id: DOC,
          name: "p.md",
          mimeType: "text/markdown",
          modifiedTime: "2026-12-18T10:00:00Z",
          parents: [SUB.w2],
          size: "11",
        }),
  );
  const patch = await social(
    e,
    "put",
    { name: "p.md", text: "x", note_id: 1, doc_id: DOC, folder: "w1" },
    `openid ${DRIVE_FILE}`,
    d.fetchImpl,
  );
  assert.equal(patch.body.error, "docs.not_in_folder");
  assert.equal(d.seen.filter((r) => r.method === "PATCH").length, 0);
  assert.equal(
    (await social(e, "get", { doc_id: DOC, allow: { roles: ["w1"] } }, READ_SCOPE, d.fetchImpl)).body.error,
    "docs.not_found",
  );
  assert.equal(
    (await social(e, "get", { doc_id: DOC, allow: { roles: ["w1", "w2"] } }, READ_SCOPE, d.fetchImpl)).body.text,
    "secret plan",
  );
});

test("worker: drive_search is limited to the handed folders, escapes the query and skips folders and the trash", async () => {
  const e = { SOCIAL: kv({ [DOCS_FOLDER_KEY]: { id: TEAM }, [DOCS_FOLDERS_KEY]: SUB }) };
  const d = stub(async () =>
    json({
      files: [
        { id: "FoundFile0000000001", name: "s.md", mimeType: "text/markdown", modifiedTime: "2026-12-18T10:00:00Z" },
      ],
    }),
  );
  const q = () => new URL(d.seen.at(-1).url).searchParams.get("q");
  assert.equal(
    (await social(e, "drive_search", { query: "it's a \\ scene", allow: { roles: ["w1"] } }, READ_SCOPE, d.fetchImpl))
      .body.files.length,
    1,
  );
  assert.match(q(), /it\\'s a \\\\ scene/);
  assert.match(q(), new RegExp(`\\('${SUB.w1}' in parents\\)`));
  assert.doesNotMatch(q(), new RegExp(SUB.w2));
  assert.match(q(), /trashed = false and mimeType != 'application\/vnd\.google-apps\.folder'/);
  await social(e, "drive_search", { query: "scene", allow: { roles: "*" } }, READ_SCOPE, d.fetchImpl);
  assert.doesNotMatch(q(), /in parents/);
  // a role whose folder does not exist yet finds nothing and asks Drive nothing
  const before = d.seen.length;
  assert.deepEqual(
    (await social(e, "drive_search", { query: "scene", allow: { roles: ["w9"] } }, READ_SCOPE, d.fetchImpl)).body,
    { files: [] },
  );
  assert.equal(d.seen.length, before);
  assert.equal(
    (await social(e, "drive_search", { query: " ", allow: { roles: "*" } }, READ_SCOPE, d.fetchImpl)).body.error,
    "docs.query_required",
  );
  assert.equal(
    (await social(e, "drive_search", { query: "x", allow: { roles: ["Bad Role"] } }, READ_SCOPE, d.fetchImpl)).body
      .error,
    "docs.allow_invalid",
  );
});
