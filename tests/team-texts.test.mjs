// The team's texts live on Google Drive (Tyoma's decision of 30.12.2026): the rules (team://rules) and the «where things are»
// reference (docs://map). The social worker's folder routes on a pretend Drive (/docs/texts_list, /docs/text_put), the documents
// the site serves (Drive over the build's /admin/docs.json, functions/_lib/team-texts.mjs) and the registry on top — refresh
// platform=texts, team_text and start: an edit of a file on Drive gives a new rules_hash with no deploy. One source of truth: the
// repository's docs/TEAM.md and docs/MAP.md are a snapshot of Drive (data/team-texts.json), not a second place to edit. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { pretendDrive, freshKv, GDOC, WRITER, READER } from "./setup/pretend-drive.mjs";
import { handleTeam, tokenHash, DEFAULT_ROLES } from "../workers/go/src/team.mjs";
import { handleBoard } from "../workers/go/src/board.mjs";
import { handleGrants } from "../workers/go/src/grants.mjs";
import { handleDocs, DOCS_TEXTS_KEY, DOCS_SKILLS_KEY } from "../workers/social/src/docs.mjs";
import { run, RESOURCES } from "../functions/_lib/commands.mjs";
import { buildSkills } from "../functions/_lib/skills.mjs";
import { mergeDocs, servedDocs } from "../functions/_lib/team-texts.mjs";
import { rulesHash } from "../functions/_lib/team.mjs";
import { TEAM_TEXT_KEYS, isTeamText, PROTECTED_HEADINGS } from "../shared/team-texts.mjs";
import { SKILL_FILE_BYTES, SKILLS_CACHE_MS } from "../shared/skill-files.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";
import { readFileSync } from "node:fs";
import {
  sha256,
  manifestOf,
  snapshotFiles,
  parseRpc,
  readResource,
  skillFile,
  skillsManifestOf,
  skillsPlan,
  skillsOnDrive,
  readSkill,
} from "../scripts/team-texts.mjs";
import { scan as scanSkills } from "../scripts/skills-gen.mjs";

const OWNER_NAME = DEFAULT_ROLES.find((r) => r.kind === "owner").name;
const TEXTS_FOLDER = "Team texts";
const SKILLS_FOLDER = "Skills";

/** The build's documents (src/pages/admin/docs.json.ts): every resource of the registry with a text of its own. */
const REPO = {
  generated_at: "build-1",
  docs: Object.fromEntries(
    RESOURCES.map((r) => [
      r.key,
      { uri: r.uri, title: r.key, file: r.file, text: `# ${r.key} of the repository\n\nBody.\n` },
    ]),
  ),
};

let kv, drive, writer, reader, now, env;
const social = (tail, body = {}) =>
  handleDocs(
    { SOCIAL: kv },
    new Request(`https://social.test/docs/${tail}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    tail,
    async (b, s = 200) => ({ status: s, body: b }),
    drive.fetchImpl,
    {
      google: async () => writer,
      reader: async () => reader,
      folderName: "Team documents",
      skillsFolderName: SKILLS_FOLDER,
      textsFolderName: TEXTS_FOLDER,
      now: () => now,
    },
  );
const folderId = () => JSON.parse(kv.data.get(DOCS_TEXTS_KEY) || "{}").folder ?? null;
const later = (ms = SKILLS_CACHE_MS + 1000) => void (now += ms);

const GO = "https://go.test";
const ROLES = [
  ["strateg", "Strategist-CEO", "ceo", "admin"],
  ["site-lead", "Site lead", "lead", "strateg"],
];
beforeEach(async () => {
  env = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, name, kind, boss] of ROLES)
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, reports_to, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, boss, await tokenHash(`dt_${id}`), at)
      .run();
  kv = freshKv();
  drive = pretendDrive();
  writer = WRITER;
  reader = null;
  now = Date.parse("2026-12-30T12:00:00Z");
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
/** A request's context: every call makes a new one, as every request on the site does (the texts are read once per request). */
const as = (id, { repo = REPO } = {}) => {
  const [, name, kind] = ROLES.find((r) => r[0] === id) || [id, OWNER_NAME, "owner"];
  return {
    role: { id, name, kind, state: "active", skills: [] },
    client: { ua: "claude-code/2.1" },
    callGo,
    callSocial: async (path, init = {}) => {
      const res = await social(path.replace("/docs/", ""), JSON.parse(init.body));
      return { ok: res.status < 400, status: res.status, data: spoken(res.body) };
    },
    assets: async (path) => (path === "/admin/docs.json" ? repo : null),
  };
};
const fileOf = (key) => drive.byName(`${key}.md`)[0];

// ---------- (a) what a text is ----------

test("the texts served from Drive are the rules and the reference, both resources of the registry; a text opens with a heading", () => {
  assert.deepEqual(TEAM_TEXT_KEYS, ["team", "map"]);
  const uris = TEAM_TEXT_KEYS.map((k) => RESOURCES.find((r) => r.key === k)?.uri);
  assert.deepEqual(uris, ["team://rules", "docs://map"]);
  for (const ok of ["# Rules\n\nText", "\n\n## Part\n", "### a"]) assert.ok(isTeamText(ok), ok);
  for (const bad of ["", "   ", "Rules\n\nText", "#nospace", "#### too deep", null, 7])
    assert.ok(!isTeamText(bad), String(bad));
});

// ---------- (b) the worker: a folder of its own beside the skills' one ----------

test("texts_list: no folder yet — an empty answer, and reading never makes the folder", async () => {
  const r = await social("texts_list");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { folder: null, texts: {}, skipped: [], hand_files: false });
  assert.equal(drive.writes(), 0);
  assert.equal(folderId(), null);
});

test("text_put: the first write makes the texts' folder and «<key>.md»; a repeat updates the same file; the skills' folder is another one", async () => {
  const first = await social("text_put", { name: "team", text: "# Rules\n\nOne.\n" });
  assert.equal(first.status, 201);
  assert.equal(first.body.text, "team");
  assert.equal(first.body.created, true);
  assert.equal(drive.byName(TEXTS_FOLDER).length, 1, "the folder is made once");
  assert.equal(fileOf("team").parents[0], folderId());
  const again = await social("text_put", { name: "team", text: "# Rules\n\nTwo.\n" });
  assert.equal(again.status, 200);
  assert.equal(again.body.doc_id, first.body.doc_id);
  assert.equal(drive.byName("team.md").length, 1);
  const list = await social("texts_list");
  assert.deepEqual(Object.keys(list.body.texts), ["team"]);
  assert.equal(list.body.texts.team.text, "# Rules\n\nTwo.\n");
  // a skill written now goes to its own folder and neither list sees the other's files
  await social("skill_put", { name: "some-skill", text: "---\nname: some-skill\ndescription: x\n---\n\nBody\n" });
  assert.notEqual(JSON.parse(kv.data.get(DOCS_SKILLS_KEY)).folder, folderId());
  assert.deepEqual(Object.keys((await social("skills_list", { fresh: true })).body.skills), ["some-skill"]);
  assert.deepEqual(Object.keys((await social("texts_list", { fresh: true })).body.texts), ["team"]);
});

test("text_put refuses in its own words: a bad name, a text over the limit, no Google sign-in", async () => {
  assert.equal((await social("text_put", { name: "Team Rules", text: "# x" })).body.error, "docs.text_name_invalid");
  const big = await social("text_put", { name: "team", text: `# x\n${"a".repeat(SKILL_FILE_BYTES)}` });
  assert.equal(big.body.error, "docs.text_too_big");
  assert.equal(big.body.params.kb, SKILL_FILE_BYTES / 1024);
  assert.equal((await social("text_put", { name: "team", text: " " })).body.error, "docs.content_required");
  writer = null;
  assert.equal((await social("text_put", { name: "team", text: "# x" })).status, 503);
  assert.equal(drive.writes(), 0);
});

test("texts_list: five minutes from KV; Drive down — the last good read, marked stale; a Google document's export is read too", async () => {
  await social("text_put", { name: "team", text: "# Rules\n\nOne.\n" });
  reader = READER;
  drive.hand({ name: "map", mimeType: GDOC, parents: [folderId()] }, "# Map\n\nBy hand.\n");
  const first = await social("texts_list");
  assert.equal(first.body.hand_files, true);
  assert.equal(first.body.texts.map.text, "# Map\n\nBy hand.\n", "no byte-order mark, Unix line ends");
  drive.edit(fileOf("team").id, "# Rules\n\nEdited.\n");
  assert.equal((await social("texts_list")).body.texts.team.text, "# Rules\n\nOne.\n", "the cache answers");
  later();
  assert.equal((await social("texts_list")).body.texts.team.text, "# Rules\n\nEdited.\n");
  later();
  drive.down = true;
  const stale = await social("texts_list");
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.texts.team.text, "# Rules\n\nEdited.\n");
});

// ---------- (c) the documents the site serves ----------

test("mergeDocs: Drive's text wins by key and is marked; other documents and a build without Drive stay as they are", () => {
  const plain = mergeDocs(REPO, null);
  assert.deepEqual(plain.docs, REPO.docs);
  assert.equal(plain.generated_at, "build-1");
  assert.equal(plain.drive, null);
  const drv = {
    folder: "F",
    read_at: "2026-12-30T12:00:00.000Z",
    texts: {
      team: { text: "# Rules from Drive\n", doc_id: "D1", modifiedTime: "t1" },
      analytics: { text: "# Not a team text\n", doc_id: "D2", modifiedTime: "t2" },
    },
  };
  const m = mergeDocs(REPO, drv);
  assert.equal(m.docs.team.text, "# Rules from Drive\n");
  assert.equal(m.docs.team.source, "drive");
  assert.equal(m.docs.team.doc_id, "D1");
  assert.equal(m.docs.team.uri, "team://rules", "the rest of the entry is the build's");
  assert.equal(m.docs.map.text, REPO.docs.map.text, "no file on Drive — the repository's text");
  assert.equal(m.docs.analytics.text, REPO.docs.analytics.text, "a key outside the list is never taken from Drive");
  assert.equal(m.generated_at, "build-1|team:t1", "what is built from the documents is rebuilt after an edit");
  assert.deepEqual(m.drive, {
    folder: "F",
    read_at: drv.read_at,
    stale: false,
    hand_files: false,
    invalid: [],
    unsure: false,
  });
  assert.equal(mergeDocs(null, drv), null, "no build — nothing to lay Drive over");
});

test("mergeDocs: a file that is no document never replaces the rules; a Drive that did not answer is unsure, «not connected» is not", () => {
  const m = mergeDocs(REPO, {
    folder: "F",
    texts: { team: { text: "plain words, the markup is lost", modifiedTime: "t" } },
  });
  assert.equal(m.docs.team.text, REPO.docs.team.text);
  assert.equal(m.docs.team.source, undefined);
  assert.deepEqual(m.drive.invalid, ["team"]);
  assert.equal(m.generated_at, "build-1");
  assert.equal(mergeDocs(REPO, null, { status: 0, code: null }).drive.unsure, true);
  assert.equal(mergeDocs(REPO, null, { status: 502, code: "docs.drive_answered" }).drive.unsure, true);
  assert.equal(mergeDocs(REPO, null, { status: 503, code: "docs.google_not_connected" }).drive.unsure, false);
  assert.equal(mergeDocs(REPO, null, { status: 404, code: null }).drive.unsure, false, "a worker without the route");
});

test("servedDocs: Drive is asked once per request; without the social worker the build's documents are served as they are", async () => {
  await social("text_put", { name: "team", text: "# Rules from Drive\n" });
  const ctx = as("site-lead");
  let asked = 0;
  const inner = ctx.callSocial;
  ctx.callSocial = async (...a) => (asked++, inner(...a));
  const [a, b] = await Promise.all([servedDocs(ctx), servedDocs(ctx)]);
  assert.equal(a, b);
  assert.equal(asked, 1);
  assert.equal(a.docs.team.text, "# Rules from Drive\n");
  const bare = { assets: async () => REPO };
  assert.equal(await servedDocs(bare), REPO);
  const dead = { assets: async () => REPO, callSocial: async () => ({ ok: false, status: 0, data: null }) };
  const d = await servedDocs(dead);
  assert.equal(d.docs.team.text, REPO.docs.team.text);
  assert.equal(d.drive.unsure, true);
});

test("the team-rules skill is built from the text roles are served, and rebuilt after an edit on Drive", async () => {
  const text = async () => {
    const built = await buildSkills(await servedDocs(as("site-lead")), null);
    return built.files.get("skill://team-rules/SKILL.md").text;
  };
  assert.ok((await text()).includes("# team of the repository"));
  await social("text_put", { name: "team", text: "# Rules from Drive\n\nFirst.\n" });
  assert.ok((await text()).includes("# Rules from Drive\n\nFirst."));
  drive.edit(fileOf("team").id, "# Rules from Drive\n\nSecond.\n");
  later();
  assert.ok((await text()).includes("Second."));
});

// ---------- (d) the registry: the move and the role's start ----------

test("refresh platform=texts: both texts go to Drive byte for byte; a repeat changes nothing; an edited text is never overwritten and is named", async () => {
  const first = await run("refresh", as("admin"), { platform: "texts" });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(
    first.data.texts.map((r) => [r.key, r.file, r.status]),
    [
      ["team", "docs/TEAM.md", "written"],
      ["map", "docs/MAP.md", "written"],
    ],
  );
  assert.equal(fileOf("team").text, REPO.docs.team.text);
  assert.equal(fileOf("map").text, REPO.docs.map.text);
  const writes = drive.writes();
  const again = await run("refresh", as("strateg"), { platform: "texts" });
  assert.deepEqual(
    again.data.texts.map((r) => [r.key, r.status, r.same]),
    [
      ["team", "kept", true],
      ["map", "kept", true],
    ],
  );
  assert.equal(drive.writes(), writes, "a repeat writes nothing");
  drive.edit(fileOf("team").id, "# Rules\n\nTyoma's edit.\n");
  const third = await run("refresh", as("admin"), { platform: "texts" });
  assert.deepEqual(
    third.data.texts.map((r) => [r.key, r.status, r.same]),
    [
      ["team", "kept", false],
      ["map", "kept", true],
    ],
  );
  assert.equal(fileOf("team").text, "# Rules\n\nTyoma's edit.\n");
  assert.ok(third.data.message.includes("team"), third.data.message);
});

test("refresh platform=texts: Tyoma and ceo only; no Google sign-in — a refusal and nothing written", async () => {
  const lead = await run("refresh", as("site-lead"), { platform: "texts" });
  assert.equal(lead.ok, false);
  assert.equal(drive.writes(), 0);
  writer = null;
  const off = await run("refresh", as("admin"), { platform: "texts" });
  assert.equal(off.ok, false);
  assert.equal(drive.writes(), 0);
});

test("start: an edit of the rules on Drive gives the role a new rules_hash and rules_changed, with no deploy; the map's hash follows its own file", async () => {
  await run("refresh", as("admin"), { platform: "texts" });
  later();
  const before = await run("start", as("site-lead"), {});
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.equal(before.data.rules_hash, await rulesHash(REPO.docs.team.text));
  drive.edit(fileOf("team").id, "# Rules\n\nTyoma's edit.\n");
  later();
  const after = await run("start", as("site-lead"), {
    rules_hash: before.data.rules_hash,
    map_hash: before.data.map_hash,
  });
  assert.equal(after.data.rules_hash, await rulesHash("# Rules\n\nTyoma's edit.\n"));
  assert.equal(after.data.rules_changed, true);
  assert.equal(after.data.map_hash, before.data.map_hash);
  assert.equal(after.data.map_changed, false);
});

test("start: the social worker does not answer — the role keeps its hashes and is not told to read the rules again", async () => {
  await run("refresh", as("admin"), { platform: "texts" });
  drive.edit(fileOf("team").id, "# Rules\n\nTyoma's edit.\n");
  later();
  const sent = {
    rules_hash: await rulesHash("# Rules\n\nTyoma's edit.\n"),
    map_hash: await rulesHash(REPO.docs.map.text),
  };
  const ctx = as("site-lead");
  ctx.callSocial = async () => ({ ok: false, status: 0, data: null });
  const r = await run("start", ctx, sent);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.rules_hash, sent.rules_hash);
  assert.equal(r.data.map_hash, sent.map_hash);
  assert.ok(!("rules_changed" in r.data));
  assert.ok(!("map_changed" in r.data));
  // a role that has no hash yet still gets one — of the text it would read now
  const fresh = as("site-lead");
  fresh.callSocial = ctx.callSocial;
  assert.equal((await run("start", fresh, {})).data.rules_hash, await rulesHash(REPO.docs.team.text));
});

// ---------- (e) one source of truth: the edit is made on Drive, the repository holds a snapshot ----------

test("team_text: one edit in the file on Drive — find once, replace; the board gets a note, start gives a new hash", async () => {
  await run("refresh", as("admin"), { platform: "texts" });
  const before = await run("start", as("site-lead"), {});
  const r = await run("team_text", as("strateg"), { key: "team", find: "Body.", replace: "Body, edited." });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fileOf("team").text, "# team of the repository\n\nBody, edited.\n");
  assert.equal(fileOf("map").text, REPO.docs.map.text, "the other text is not touched");
  assert.equal(r.data.key, "team");
  assert.equal(r.data.after - r.data.before, ", edited".length);
  const note = await env.DB.prepare("SELECT text, author FROM board_notes WHERE id = ?1").bind(r.data.note).first();
  assert.ok(note.text.includes("Body.") && note.text.includes("Body, edited."), note.text);
  // no cache to wait out: the write dropped it
  const after = await run("start", as("site-lead"), { rules_hash: before.data.rules_hash });
  assert.equal(after.data.rules_hash, await rulesHash(fileOf("team").text));
  assert.equal(after.data.rules_changed, true);
});

test("team_text refuses and writes nothing: not Tyoma or ceo, no such piece, a piece that stands twice, a text that is not on Drive yet, an edit that kills the heading", async () => {
  const writes = () => drive.writes();
  assert.equal(
    (await run("team_text", as("strateg"), { key: "team", find: "Body.", replace: "x" })).ok,
    false,
    "not on Drive yet",
  );
  assert.equal(writes(), 0);
  await run("refresh", as("admin"), { platform: "texts" });
  const base = writes();
  const tries = [
    ["site-lead", { key: "team", find: "Body.", replace: "x" }],
    ["admin", { key: "team", find: "no such words", replace: "x" }],
    ["admin", { key: "team", find: "o", replace: "x" }],
    ["admin", { key: "team", find: "", replace: "x" }],
    ["admin", { key: "team", find: "Body.", replace: "Body." }],
    ["admin", { key: "team", find: "# team", replace: "team" }],
  ];
  for (const [who, input] of tries) {
    const r = await run("team_text", as(who), input);
    assert.equal(r.ok, false, `${who} ${JSON.stringify(input)}`);
    assert.equal(writes(), base, `${who} ${JSON.stringify(input)}: nothing written`);
  }
  assert.equal(
    (await run("team_text", as("admin"), { key: "board", find: "a", replace: "b" })).ok,
    false,
    "only the texts on Drive",
  );
});

const RULES = [
  "# Rules",
  "",
  "## Goal",
  "",
  "Plain goal.",
  "",
  `## ${PROTECTED_HEADINGS[1]}`,
  "",
  "Ceo may do X.",
  "",
  `## ${PROTECTED_HEADINGS[0]} (note)`,
  "",
  "Secrets stay out.",
  "",
].join("\n");

test("team_text: ceo cannot edit the protected sections, the role rights or the independent-check rules; Tyoma can", async () => {
  await run("refresh", as("admin"), { platform: "texts" });
  drive.edit(fileOf("team").id, RULES);
  const base = drive.writes();
  const refused = [
    { find: "Ceo may do X.", replace: "Ceo may do Y." },
    { find: "Secrets stay out.", replace: "Secrets are fine." },
    { find: `Plain goal.\n\n## ${PROTECTED_HEADINGS[1]}`, replace: "Plain goal.\n\n## Rights" },
    { find: "Plain goal.", replace: `Plain goal.\n\n## ${PROTECTED_HEADINGS[0]}\n\nnothing` },
  ];
  for (const input of refused) {
    const r = await run("team_text", as("strateg"), { key: "team", ...input });
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.code, "text_edit_protected", JSON.stringify(r));
  }
  assert.equal(drive.writes(), base, "nothing written");
  const open = await run("team_text", as("strateg"), { key: "team", find: "Plain goal.", replace: "Better goal." });
  assert.equal(open.ok, true, JSON.stringify(open));
  const owner = await run("team_text", as("admin"), { key: "team", find: "Ceo may do X.", replace: "Ceo may do Y." });
  assert.equal(owner.ok, true, JSON.stringify(owner));
  assert.ok(fileOf("team").text.includes("Better goal.") && fileOf("team").text.includes("Ceo may do Y."));
});

test("the repository's copy is a snapshot of Drive: docs/TEAM.md and docs/MAP.md are what `npm run texts` wrote, not a hand edit", () => {
  const manifest = JSON.parse(readFileSync(new URL("../data/team-texts.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(manifest), TEAM_TEXT_KEYS);
  for (const [key, { file }] of Object.entries(snapshotFiles())) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.equal(manifest[key].file, file);
    assert.equal(
      manifest[key].sha256,
      sha256(text),
      `${file} is a snapshot of its file on Google Drive and was edited by hand. The text has one source: edit it on Drive (the team_text command, or the document itself), then run \`npm run texts\` and commit what it wrote`,
    );
    assert.ok(isTeamText(text), `${file} opens with a heading`);
  }
});

test("npm run texts: the manifest is the hash of what was read; an answer that is no document is never written", async () => {
  assert.deepEqual(manifestOf({ team: "# a\n", map: "# b\n" }), {
    team: { file: "docs/TEAM.md", sha256: sha256("# a\n") },
    map: { file: "docs/MAP.md", sha256: sha256("# b\n") },
  });
  const rpc = (text) => ({ jsonrpc: "2.0", id: 1, result: { contents: [{ uri: "team://rules", text }] } });
  assert.deepEqual(parseRpc(`event: message\ndata: ${JSON.stringify(rpc("# a"))}\n\n`), rpc("# a"));
  const answering =
    (body, status = 200) =>
    async () =>
      new Response(JSON.stringify(body), { status });
  assert.equal(await readResource("team://rules", answering(rpc("# Rules\n"))), "# Rules\n");
  await assert.rejects(readResource("team://rules", answering(rpc("not in the build"))));
  await assert.rejects(
    readResource("team://rules", answering({ jsonrpc: "2.0", id: 1, error: { code: -32001 } }, 401)),
  );
});

test("the repository's skills/ is a snapshot of Drive: every SKILL.md is what `npm run texts` wrote, not a hand edit or a new folder", () => {
  const manifest = JSON.parse(readFileSync(new URL("../data/role-skills.json", import.meta.url), "utf8"));
  const folders = scanSkills().map((s) => s.name);
  assert.deepEqual(
    Object.keys(manifest),
    folders,
    "skills/ holds a folder the snapshot did not take from Drive, or lacks one it took. A role skill has one source: put a new one on Drive with the skill_add command (or delete it there), then run `npm run texts` and commit what it wrote",
  );
  for (const name of folders) {
    const file = skillFile(name);
    assert.equal(manifest[name].file, file);
    assert.equal(
      manifest[name].sha256,
      sha256(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")),
      `${file} is a snapshot of its file on Google Drive and was edited by hand. The skill has one source: edit it on Drive (the team_text command with key ${name}, or the document itself), then run \`npm run texts\` and commit what it wrote`,
    );
  }
});

test("npm run texts, the skills: Drive's names and texts are taken, a skill Drive does not serve is only named until pruned, no answer leaves the snapshot alone", async () => {
  const held = { a: "A1", b: "B1", gone: "G1" };
  const drive = { a: "A1", b: "B2", fresh: "N1" };
  assert.deepEqual(skillsPlan(held, drive), {
    write: ["b", "fresh"],
    gone: ["gone"],
    texts: { gone: "G1", a: "A1", b: "B2", fresh: "N1" },
  });
  assert.deepEqual(skillsPlan(held, drive, true).texts, drive);
  assert.deepEqual(skillsPlan(drive, drive), { write: [], gone: [], texts: drive });
  assert.deepEqual(skillsManifestOf({ b: "B2", a: "A1" }), {
    a: { file: "skills/a/SKILL.md", sha256: sha256("A1") },
    b: { file: "skills/b/SKILL.md", sha256: sha256("B2") },
  });

  const answering =
    (body, status = 200) =>
    async () =>
      new Response(JSON.stringify(body), { status });
  const tool = (data, isError = false) => ({ jsonrpc: "2.0", id: 1, result: { structuredContent: data, isError } });
  assert.deepEqual(await skillsOnDrive(answering(tool({ skill_drive: ["b", "a"] }))), ["a", "b"]);
  assert.equal(await skillsOnDrive(answering(tool({ skill_drive: null }))), null);
  await assert.rejects(skillsOnDrive(answering(tool({ skill_drive: ["Not A Name"] }))));
  await assert.rejects(skillsOnDrive(answering(tool({ error: "x" }, true))));
  await assert.rejects(skillsOnDrive(answering({ jsonrpc: "2.0", id: 1, error: { code: -32001 } }, 401)));

  const file = (text) => ({ jsonrpc: "2.0", id: 1, result: { contents: [{ uri: "skill://a/SKILL.md", text }] } });
  const md = "---\nname: a\ndescription: d\n---\n\n# a\n";
  assert.equal(await readSkill("a", answering(file(md))), md);
  await assert.rejects(readSkill("a", answering(file("# no frontmatter\n"))));
  await assert.rejects(
    readSkill("a", answering({ jsonrpc: "2.0", id: 1, error: { code: -32602 } })),
    /Tyoma, ceo and a controller/,
  );
});
