// Role skills live on Google Drive (task 845), and only there (one source of truth — Tyoma, 30.12.2026): the social worker's
// folder routes on a pretend Drive (/docs/skills_list, /docs/skill_put), the texts the site serves (Drive over the repository's
// snapshot in skills/, functions/_lib/role-skills.mjs) and the registry on top — refresh platform=skills, team_skills, start: an
// edit of a file on Drive gives a new brief_hash with no deploy; team_text edits a skill there, skill_add puts a new one. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import { pretendDrive, freshKv, FOLDER, GDOC, WRITER, READER } from "./setup/pretend-drive.mjs";
import { handleTeam, tokenHash, DEFAULT_ROLES } from "../workers/go/src/team.mjs";
import { handleBoard } from "../workers/go/src/board.mjs";
import { handleGrants } from "../workers/go/src/grants.mjs";
import {
  handleDocs,
  DOCS_SKILLS_KEY,
  DOCS_SKILLS_CACHE_KEY,
  DRIVE_FILE,
  DRIVE_READONLY,
} from "../workers/social/src/docs.mjs";
import { run, COMMANDS, SKILLS, RESOURCES, briefHash } from "../functions/_lib/commands.mjs";
import { buildSkills, visibleSkills, skillsHint, readsAnySkill } from "../functions/_lib/skills.mjs";
import { mergeSkills, roleSkillTexts, skillPool } from "../functions/_lib/role-skills.mjs";
import { SKILL_FILE_BYTES, SKILLS_CACHE_MS, isSkillName, skillNameOf, skillText } from "../shared/skill-files.mjs";
import { spoken, refusalPhrase } from "../shared/phrases/refusals.mjs";
import { t } from "../shared/phrases/admin.mjs";

const OWNER_NAME = DEFAULT_ROLES.find((r) => r.kind === "owner").name;
const FOLDER_NAME = "Skills";

/** A skill file as the Agent Skills checks take it. */
const skillMd = (name, body = "Do the thing.") =>
  `---\nname: ${name}\ndescription: "What ${name} is for."\n---\n\n# ${name}\n\n${body}\n`;

/** The repository's role skills as the build lays them out (src/pages/admin/skills.json.ts). */
const REPO = {
  generated_at: "build-1",
  skills: Object.fromEntries(
    SKILLS.filter((s) => s.file).map((s) => [
      s.name,
      { file: s.file, text: fs.readFileSync(new URL(`../${s.file}`, import.meta.url), "utf8") },
    ]),
  ),
};
const REPO_NAMES = Object.keys(REPO.skills).sort();

// ---------- the social worker on the pretend Drive ----------

let kv, drive, writer, reader, now;
const social = async (tail, body = {}) => {
  const res = await handleDocs(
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
      skillsFolderName: FOLDER_NAME,
      now: () => now,
    },
  );
  return res;
};
const folderId = () => JSON.parse(kv.data.get(DOCS_SKILLS_KEY) || "{}").folder ?? null;
const later = (ms = SKILLS_CACHE_MS + 1000) => void (now += ms);

// ---------- the three parts wired as on the site: go on SQLite, social on the pretend Drive, the registry on top ----------

const GO = "https://go.test";
const ROLES = [
  ["strateg", "Strategist-CEO", "ceo", "admin"],
  ["site-lead", "Site lead", "lead", "strateg"],
  ["dev", "Developer", "worker", "site-lead"],
];
let env;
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
  now = Date.parse("2026-12-29T12:00:00Z");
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
    role: { id, name, kind, state: "active" },
    client: { ua: "claude-code/2.1" },
    callGo,
    callSocial: async (path, init = {}) => {
      const res = await social(path.replace("/docs/", ""), JSON.parse(init.body));
      return { ok: res.status < 400, status: res.status, data: spoken(res.body) };
    },
    assets: async (path) => (path === "/admin/skills.json" ? repo : null),
  };
};
const owner = (opts) => as("admin", opts);
const card = async (id) => (await callGo(`/api/team/${id}`)).data.role;
/** start as the role comes: its skills are in its card, the go worker's whois puts them on the role. */
const start = async (id, input = {}) => {
  const ctx = as(id);
  ctx.role.skills = (await card(id)).skills || [];
  return run("start", ctx, input);
};

// ---------- (a) what a skill file is ----------

test("a skill's name: lower-case latin, digits and single hyphens, up to 64; the file's name on Drive gives it", () => {
  for (const ok of ["tg-post-format", "a", "skill2", "a-b-c"]) assert.ok(isSkillName(ok), ok);
  for (const bad of ["", "Tg-post", "a--b", "-a", "a-", "a_b", "a b", "ñandú", "a".repeat(65), null, 7])
    assert.ok(!isSkillName(bad), String(bad));
  assert.equal(skillNameOf("tg-post-format.md"), "tg-post-format");
  assert.equal(skillNameOf("tg-post-format.MD"), "tg-post-format");
  assert.equal(skillNameOf("tg-post-format"), "tg-post-format", "a Google document or a subfolder");
  assert.equal(skillNameOf("Notes for me.md"), null);
  assert.equal(skillNameOf("../x.md"), null);
  assert.equal(skillText("\uFEFFa\r\nb\rc"), "a\nb\nc");
});

// ---------- (b) the worker: the folder, the write, the read ----------

test("skills_list: no folder yet — an empty answer, and reading never makes the folder", async () => {
  const r = await social("skills_list");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { folder: null, skills: {}, skipped: [], hand_files: false });
  assert.equal(drive.writes(), 0);
  assert.equal(folderId(), null);
});

test("skill_put: the first write makes the folder in the Drive's root and the file «<name>.md»; a repeat updates the same file", async () => {
  const text = skillMd("alpha-skill", "café ✓ naïve");
  const first = await social("skill_put", { name: "alpha-skill", text });
  assert.equal(first.status, 201);
  assert.equal(first.body.skill, "alpha-skill");
  assert.equal(first.body.name, "alpha-skill.md");
  assert.equal(first.body.created, true);
  const folder = folderId();
  assert.ok(folder, "the folder's id is kept in KV");
  assert.deepEqual(drive.files.get(folder).parents, ["root"], "beside the team folder, in the root");
  assert.equal(drive.files.get(folder).name, FOLDER_NAME);
  const [file] = drive.byName("alpha-skill.md");
  assert.equal(file.text, text, "byte for byte");
  assert.deepEqual(file.parents, [folder]);
  assert.equal(first.body.doc_id, file.id);

  const second = await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill", "v2") });
  assert.equal(second.status, 200);
  assert.equal(second.body.created, false);
  assert.equal(drive.byName("alpha-skill.md").length, 1, "no twin");
  assert.equal(drive.byName(FOLDER_NAME).length, 1);
  assert.match(file.text, /v2/);
  assert.ok(!drive.seen.some((r) => r.path.includes("permissions")), "nothing is shared by link");
});

test("skill_put refuses: a bad name, no text, a text over the limit, no Google sign-in, a sign-in without the write right", async () => {
  const put = (body) => social("skill_put", body);
  assert.equal((await put({ name: "Bad Name", text: "x" })).body.error, "docs.skill_name_invalid");
  assert.equal((await put({ name: "../etc", text: "x" })).body.error, "docs.skill_name_invalid");
  assert.equal((await put({ name: "ok-name", text: "  " })).body.error, "docs.content_required");
  const big = await put({ name: "ok-name", text: "é".repeat(SKILL_FILE_BYTES / 2 + 1) });
  assert.equal(big.status, 400);
  assert.deepEqual(big.body, { error: "docs.skill_too_big", params: { kb: SKILL_FILE_BYTES / 1024 } });
  assert.ok(refusalPhrase(big.body.error, big.body.params).includes(String(SKILL_FILE_BYTES / 1024)));
  assert.ok(refusalPhrase("docs.skill_name_invalid"));
  writer = { token: "ya29.x", scope: DRIVE_READONLY };
  assert.equal((await put({ name: "ok-name", text: "x" })).body.error, "docs.write_scope_missing");
  writer = null;
  const off = await put({ name: "ok-name", text: "x" });
  assert.equal(off.status, 503);
  assert.equal(off.body.error, "docs.google_not_connected");
  assert.equal(drive.requests(), 0, "a refusal never reaches Drive");
});

test("skills_list: a .md file, a Google document and a subfolder with SKILL.md are skills; other names, kinds and sizes are named and skipped", async () => {
  await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill") });
  const folder = folderId();
  reader = READER;
  drive.hand({ name: "doc-skill", mimeType: GDOC, parents: [folder] }, skillMd("doc-skill"));
  const sub = drive.hand({ name: "folder-skill", mimeType: FOLDER, parents: [folder] });
  drive.hand({ name: "SKILL.md", mimeType: "text/markdown", parents: [sub.id] }, skillMd("folder-skill"));
  drive.hand({ name: "notes.txt", mimeType: "text/plain", parents: [sub.id] }, "not the skill");
  const empty = drive.hand({ name: "empty-folder", mimeType: FOLDER, parents: [folder] });
  drive.hand({ name: "My notes.md", mimeType: "text/markdown", parents: [folder] }, "x");
  drive.hand({ name: "picture-skill", mimeType: "image/png", parents: [folder] }, "png");
  drive.hand({ name: "huge-skill.md", mimeType: "text/markdown", parents: [folder] }, "x".repeat(SKILL_FILE_BYTES + 1));
  drive.hand({ name: "blank-skill.md", mimeType: "text/markdown", parents: [folder] }, " \n");
  // a file outside the folder is not a skill, whatever its name
  drive.hand({ name: "outside-skill.md", mimeType: "text/markdown" }, skillMd("outside-skill"));

  const r = await social("skills_list", { fresh: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.folder, folder);
  assert.equal(r.body.hand_files, true);
  assert.deepEqual(Object.keys(r.body.skills).sort(), ["alpha-skill", "doc-skill", "folder-skill"]);
  assert.equal(r.body.skills["doc-skill"].text, skillMd("doc-skill"), "the export's BOM and CRLF are gone");
  assert.equal(r.body.skills["folder-skill"].text, skillMd("folder-skill"));
  assert.ok(r.body.skills["alpha-skill"].doc_id && r.body.skills["alpha-skill"].modifiedTime);
  const why = Object.fromEntries(r.body.skipped.map((s) => [s.name, s.reason]));
  assert.deepEqual(why, {
    "My notes.md": "name",
    "picture-skill": "type",
    "huge-skill": "too_big",
    "blank-skill": "empty",
    [empty.name]: "no_file",
  });
});

test("skills_list: a file put in by hand is seen only with the reading sign-in; the documents' own token reads what the worker wrote", async () => {
  await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill") });
  drive.hand({ name: "hand-skill.md", mimeType: "text/markdown", parents: [folderId()] }, skillMd("hand-skill"));
  const narrow = await social("skills_list", { fresh: true });
  assert.deepEqual(Object.keys(narrow.body.skills), ["alpha-skill"]);
  assert.equal(narrow.body.hand_files, false);
  reader = READER;
  const wide = await social("skills_list", { fresh: true });
  assert.deepEqual(Object.keys(wide.body.skills).sort(), ["alpha-skill", "hand-skill"]);
  assert.equal(wide.body.hand_files, true);
  // the reading sign-in alone (the documents' one is off) still reads the folder it is told about
  writer = null;
  const only = await social("skills_list", { fresh: true });
  assert.deepEqual(Object.keys(only.body.skills).sort(), ["alpha-skill", "hand-skill"]);
});

test("skills_list: the newest of two entries with one name is the skill", async () => {
  await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill", "from the worker") });
  reader = READER;
  drive.hand(
    { name: "alpha-skill", mimeType: GDOC, parents: [folderId()] },
    skillMd("alpha-skill", "the owner's newer document"),
  );
  const r = await social("skills_list", { fresh: true });
  assert.match(r.body.skills["alpha-skill"].text, /the owner's newer document/);
  assert.deepEqual(r.body.skipped, []);
});

test("skills_list: five minutes from KV; a write drops the cache; Drive down — the last good read, marked stale", async () => {
  await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill", "v1") });
  const first = await social("skills_list");
  assert.ok(!first.body.cached);
  assert.ok(kv.data.has(DOCS_SKILLS_CACHE_KEY));
  const [file] = drive.byName("alpha-skill.md");
  drive.edit(file.id, skillMd("alpha-skill", "v2 by hand"));

  const before = drive.requests();
  const cached = await social("skills_list");
  assert.equal(cached.body.cached, true);
  assert.match(cached.body.skills["alpha-skill"].text, /v1/);
  assert.equal(drive.requests(), before, "the cache answers without Drive");

  later();
  const reread = await social("skills_list");
  assert.ok(!reread.body.cached);
  assert.match(reread.body.skills["alpha-skill"].text, /v2 by hand/, "the edit arrived with no deploy");

  await social("skill_put", { name: "beta-skill", text: skillMd("beta-skill") });
  assert.ok(!kv.data.has(DOCS_SKILLS_CACHE_KEY), "a write drops the cache");
  assert.deepEqual(Object.keys((await social("skills_list")).body.skills).sort(), ["alpha-skill", "beta-skill"]);

  later();
  drive.down = true;
  const stale = await social("skills_list");
  assert.equal(stale.status, 200);
  assert.equal(stale.body.stale, true);
  assert.deepEqual(Object.keys(stale.body.skills).sort(), ["alpha-skill", "beta-skill"]);

  kv.data.delete(DOCS_SKILLS_CACHE_KEY);
  const none = await social("skills_list");
  assert.equal(none.status, 502);
  assert.equal(none.body.error, "docs.drive_answered");
});

test("skills_list: one file Drive does not give this time keeps its last good text", async () => {
  await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill", "kept") });
  await social("skill_put", { name: "beta-skill", text: skillMd("beta-skill") });
  await social("skills_list");
  const [alpha] = drive.byName("alpha-skill.md");
  const real = drive.fetchImpl;
  drive.fetchImpl = (url, init) =>
    String(url).includes(`/files/${alpha.id}?`) ? Promise.resolve(new Response("", { status: 500 })) : real(url, init);
  later();
  const r = await social("skills_list");
  assert.match(r.body.skills["alpha-skill"].text, /kept/);
  assert.deepEqual(r.body.skipped, []);
});

test("a lost KV makes no second folder: the one this app made is found by its name in the root", async () => {
  await social("skill_put", { name: "alpha-skill", text: skillMd("alpha-skill") });
  const folder = folderId();
  // a folder of the same name the owner made by hand is not the app's: the documents' token does not see it and never takes it
  drive.hand({ name: FOLDER_NAME, mimeType: FOLDER });
  kv.data.clear();
  const r = await social("skills_list");
  assert.equal(r.body.folder, folder);
  assert.deepEqual(Object.keys(r.body.skills), ["alpha-skill"]);
  await social("skill_put", { name: "beta-skill", text: skillMd("beta-skill") });
  assert.equal(folderId(), folder);
  assert.equal(drive.byName(FOLDER_NAME).filter((f) => f.app).length, 1);
});

// ---------- (c) the texts the site serves: Drive over the repository ----------

test("mergeSkills: Drive's text wins by name, a skill may live on Drive alone, the repository fills the rest", async () => {
  const [first, second] = REPO_NAMES;
  const merged = await mergeSkills(REPO, {
    folder: "F",
    read_at: "2026-12-29T12:00:00.000Z",
    hand_files: true,
    skipped: [{ name: "x", reason: "type" }],
    skills: {
      [first]: { text: skillMd(first, "edited on Drive"), doc_id: "D1", modifiedTime: "2026-12-29T11:00:00.000Z" },
      "drive-only": { text: skillMd("drive-only"), doc_id: "D2", modifiedTime: "2026-12-29T11:30:00.000Z" },
    },
  });
  assert.deepEqual(Object.keys(merged.skills).sort(), [...REPO_NAMES, "drive-only"].sort());
  assert.equal(merged.skills[first].source, "drive");
  assert.match(merged.skills[first].text, /edited on Drive/);
  assert.equal(merged.skills[second].source, "repo");
  assert.equal(merged.skills[second].text, REPO.skills[second].text);
  assert.equal(merged.skills["drive-only"].source, "drive");
  assert.deepEqual(merged.drive, {
    folder: "F",
    read_at: "2026-12-29T12:00:00.000Z",
    hand_files: true,
    stale: false,
    skipped: [{ name: "x", reason: "type" }],
    invalid: [],
  });
});

test("mergeSkills: a Drive file the Agent Skills checks refuse never replaces a text that works; no Drive — the repository as it is", async () => {
  const [first] = REPO_NAMES;
  const broken = await mergeSkills(REPO, {
    folder: "F",
    skills: {
      [first]: { text: "no frontmatter at all", doc_id: "D1", modifiedTime: "t1" },
      "wrong-name": { text: skillMd("another-name"), doc_id: "D2", modifiedTime: "t2" },
      "Bad Name": { text: skillMd("bad"), doc_id: "D3", modifiedTime: "t3" },
    },
  });
  assert.equal(broken.skills[first].source, "repo");
  assert.equal(broken.skills[first].text, REPO.skills[first].text);
  assert.ok(!("wrong-name" in broken.skills) && !("Bad Name" in broken.skills));
  assert.deepEqual(broken.drive.invalid.sort(), [first, "wrong-name"].sort());

  const alone = await mergeSkills(REPO, null);
  assert.equal(alone.drive, null);
  assert.deepEqual(Object.keys(alone.skills).sort(), REPO_NAMES);
  assert.ok(Object.values(alone.skills).every((s) => s.source === "repo"));
  // the stamp functions/_lib/skills.mjs keeps its build by: it moves with a Drive edit and with nothing else
  const stamp = async (modifiedTime) =>
    (await mergeSkills(REPO, { folder: "F", skills: { [first]: { text: skillMd(first), doc_id: "D", modifiedTime } } }))
      .generated_at;
  assert.equal(await stamp("t1"), await stamp("t1"));
  assert.notEqual(await stamp("t1"), await stamp("t2"));
  assert.notEqual(await stamp("t1"), alone.generated_at);
});

test("roleSkillTexts: Drive is asked once per request; a worker that does not answer leaves the repository's texts", async () => {
  await social("skill_put", { name: "drive-only", text: skillMd("drive-only") });
  const ctx = owner();
  const before = drive.requests();
  const [a, b] = await Promise.all([roleSkillTexts(ctx), roleSkillTexts(ctx)]);
  assert.equal(a, b);
  assert.ok(drive.requests() > before);
  assert.equal(a.skills["drive-only"].source, "drive");
  assert.deepEqual(await skillPool(ctx), [...REPO_NAMES, "drive-only"].sort());

  const offline = { ...owner(), callSocial: async () => ({ ok: false, status: 0, data: null }) };
  const texts = await roleSkillTexts(offline);
  assert.equal(texts.drive, null);
  assert.deepEqual(Object.keys(texts.skills).sort(), REPO_NAMES);
  assert.deepEqual(await skillPool(offline), REPO_NAMES);
  // no worker binding and no build at all: the names the registry was built with are still the pool
  assert.deepEqual(await skillPool({}), REPO_NAMES);
});

// ---------- (d) the registry: the move, the assignment, the hash ----------

test("refresh platform=skills: every skill of the repository goes to Drive byte for byte; a repeat changes nothing; Drive's text is never overwritten", async () => {
  const r = await run("refresh", owner(), { platform: "skills" });
  assert.ok(r.ok, r.error);
  assert.deepEqual(
    r.data.skills,
    REPO_NAMES.map((name) => ({ name, status: "written" })),
  );
  assert.equal(
    r.summary,
    t("registry.refresh.skills", { n: REPO_NAMES.length, written: REPO_NAMES.length, kept: 0, differ: "", failed: "" }),
  );
  for (const name of REPO_NAMES) {
    const [file] = drive.byName(`${name}.md`);
    assert.equal(file.text, REPO.skills[name].text, `${name}: as it is in skills/`);
    assert.deepEqual(file.parents, [folderId()]);
  }
  assert.equal(drive.byName(FOLDER_NAME).length, 1);

  const [first] = REPO_NAMES;
  const [edited] = drive.byName(`${first}.md`);
  drive.edit(edited.id, skillMd(first, "the owner's edit"));
  const writes = drive.writes();
  const again = await run("refresh", owner(), { platform: "skills" });
  assert.deepEqual(
    again.data.skills.map((s) => s.status),
    REPO_NAMES.map(() => "kept"),
  );
  assert.equal(drive.writes(), writes, "idempotent");
  assert.match(edited.text, /the owner's edit/, "Drive is the source from the move on");
  assert.deepEqual(
    again.data.skills.map((s) => s.same),
    REPO_NAMES.map((name) => name !== first),
    "a kept row says whether the snapshot still is Drive's text",
  );
  assert.ok(again.summary.includes(first), "the summary names the skill the snapshot is behind on");
});

test("refresh platform=skills: Tyoma and ceo only; the edge runs it at once; an owner's file the folder does not serve gets no twin; no Google — a refusal, nothing written", async () => {
  assert.equal((await run("refresh", as("dev"), { platform: "skills" })).code, "skills_move_owner_only");
  const refresh = COMMANDS.find((c) => c.name === "refresh");
  assert.equal(refresh.task.call({ platform: "skills" }), null);
  assert.ok(refresh.input.properties.platform.enum.includes("skills"));
  assert.equal((await run("refresh", owner({ repo: null }), { platform: "skills" })).code, "skills_move_no_build");

  // the folder exists and holds the owner's own file of a repository skill's name, of a kind the folder does not serve
  await social("skill_put", { name: "seed-skill", text: skillMd("seed-skill") });
  reader = READER;
  const [first] = REPO_NAMES;
  drive.hand({ name: first, mimeType: "application/pdf", parents: [folderId()] }, "pdf");
  const moved = await run("refresh", as("strateg"), { platform: "skills" });
  assert.ok(moved.ok, moved.error);
  assert.deepEqual(moved.data.skills[0], { name: first, status: "skipped", reason: "type" });
  assert.equal(drive.byName(`${first}.md`).length, 0);
  assert.equal(moved.data.skills.filter((s) => s.status === "written").length, REPO_NAMES.length - 1);
  assert.match(moved.summary, new RegExp(`${first} \\(type\\)`));

  kv = freshKv();
  drive = pretendDrive();
  writer = null;
  reader = null;
  const off = await run("refresh", owner(), { platform: "skills" });
  assert.equal(off.ok, false);
  assert.equal(drive.requests(), 0);
});

test("team_skills takes a skill that lives only on Drive; an unknown name is still refused; the role is served Drive's text", async () => {
  await social("skill_put", { name: "drive-only", text: skillMd("drive-only", "only on Drive") });
  const refused = await run("team_skills", owner(), { id: "dev", skills: ["no-such-skill"] });
  assert.equal(refused.code, "skills_unknown");
  const assigned = await run("team_skills", owner(), { id: "dev", skills: ["drive-only"] });
  assert.ok(assigned.ok, assigned.error);
  assert.deepEqual((await card("dev")).skills, ["drive-only"]);
  assert.ok((await run("team", owner(), {})).data.skill_pool.includes("drive-only"));
  assert.equal(
    (await run("skill_propose", { ...as("dev"), canReview: false }, { name: "drive-only", text: "x", reason: "y" }))
      .code,
    "skill_propose_exists",
  );

  const docs = {
    generated_at: "docs-1",
    docs: Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}\n` }])),
  };
  const built = await buildSkills(docs, await roleSkillTexts(as("dev")));
  const dev = { id: "dev", kind: "worker", skills: ["drive-only"] };
  const mine = visibleSkills(built, dev);
  assert.ok(mine.entries.some((e) => e.frontmatter.name === "drive-only"));
  assert.match(mine.files.get("skill://drive-only/SKILL.md").text, /only on Drive/);
  const other = visibleSkills(built, { id: "site-lead", kind: "lead", skills: [] });
  assert.ok(
    !other.entries.some((e) => e.frontmatter.name === "drive-only"),
    "a file on Drive is assigned to nobody by itself",
  );
  assert.ok(!other.files.has("skill://drive-only/SKILL.md"));
  assert.match(skillsHint(dev), /drive-only/);
  assert.ok(!skillsHint({ id: "site-lead", kind: "lead", skills: [] }).includes("drive-only"));
  assert.match(skillsHint({ id: "admin", kind: "owner" }, await skillPool(owner())), /drive-only/);
});

test("a file on Drive named as a shared skill never replaces it", async () => {
  const shared = SKILLS.find((s) => !s.file).name;
  await social("skill_put", { name: shared, text: skillMd(shared, "an impostor") });
  const docs = {
    generated_at: "docs-2",
    docs: Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}\n` }])),
  };
  const built = await buildSkills(docs, await roleSkillTexts(owner()));
  assert.equal(built.entries.filter((e) => e.frontmatter.name === shared).length, 1);
  assert.equal(built.entries.find((e) => e.frontmatter.name === shared).byRole, false);
  assert.ok(!built.files.get(`skill://${shared}/SKILL.md`).text.includes("an impostor"));
});

test("an edit of a skill's file on Drive gives the role a new brief_hash and the new text, with no deploy", async () => {
  await run("refresh", owner(), { platform: "skills" });
  const [name] = REPO_NAMES;
  assert.ok((await run("team_skills", owner(), { id: "dev", skills: [name] })).ok);
  later();

  const first = await start("dev");
  assert.ok(first.ok, first.error);
  assert.deepEqual(first.data.skills, [name]);
  const same = await start("dev", { brief_hash: first.data.brief_hash });
  assert.equal(same.data.brief_changed, false);
  assert.ok(!("skills" in same.data));

  // the owner edits the document on Drive: no command, no PR, no build
  const [file] = drive.byName(`${name}.md`);
  const edited = `${REPO.skills[name].text}\n\nNew rule of the owner.\n`;
  drive.edit(file.id, edited);
  const cached = await start("dev", { brief_hash: first.data.brief_hash });
  assert.equal(cached.data.brief_changed, false, "within the worker's five minutes the role still has the read text");

  later();
  const after = await start("dev", { brief_hash: first.data.brief_hash });
  assert.notEqual(after.data.brief_hash, first.data.brief_hash);
  assert.ok(!("brief_changed" in after.data));
  assert.deepEqual(after.data.skills, [name], "the role is told to read its skills again");
  const texts = await roleSkillTexts(as("dev"));
  assert.equal(texts.skills[name].text, edited);
  assert.equal(after.data.brief_hash, await briefHash(null, [name], texts.skills));
  assert.notEqual(after.data.brief_hash, await briefHash(null, [name], { [name]: { text: REPO.skills[name].text } }));

  // Drive stops answering: the last good read is served, the hash stays, the role works on
  later();
  drive.down = true;
  const down = await start("dev", { brief_hash: after.data.brief_hash });
  assert.equal(down.data.brief_changed, false);
});

test("start: Drive never read and not connected — the hash is by the repository's text, and a role without skills does not ask Drive", async () => {
  writer = null;
  assert.ok((await run("team_skills", owner(), { id: "dev", skills: [REPO_NAMES[0]] })).ok);
  const r = await start("dev");
  assert.ok(r.ok, r.error);
  assert.equal(r.data.brief_hash, await briefHash(null, [REPO_NAMES[0]], REPO.skills));
  let asked = 0;
  const ctx = as("site-lead");
  const real = ctx.callSocial;
  ctx.callSocial = (path, init) => {
    if (path.includes("skills_list")) asked += 1;
    return real(path, init);
  };
  assert.ok((await run("start", ctx, {})).ok);
  assert.equal(asked, 0);
});

// ---------- (e) one source of truth: a skill is edited and added on Drive, the repository holds a snapshot ----------

const notes = async (tag) => (await callGo(`/api/board?board=admin&tag=${encodeURIComponent(tag)}`)).data.notes || [];
const SKILL_TAG = t("registry.team_text.tagSkill");

test("team_text edits a role skill in its file on Drive: read fresh, written whole, a note on the board, a new brief_hash for the role", async () => {
  await run("refresh", owner(), { platform: "skills" });
  const [name] = REPO_NAMES;
  assert.ok((await run("team_skills", owner(), { id: "dev", skills: [name] })).ok);
  const before = await start("dev");
  const [file] = drive.byName(`${name}.md`);
  drive.edit(file.id, `${REPO.skills[name].text}\nOld rule of the skill.\n`);

  const r = await run("team_text", as("strateg"), { key: name, find: "Old rule of the skill.", replace: "New rule." });
  assert.ok(r.ok, r.error);
  assert.equal(r.data.key, name);
  assert.equal(r.data.after, r.data.before - "Old rule of the skill.".length + "New rule.".length);
  assert.equal(file.text, `${REPO.skills[name].text}\nNew rule.\n`, "the file on Drive is the edited text, whole");
  assert.equal(drive.byName(`${name}.md`).length, 1, "no twin beside it");

  const [note] = await notes(SKILL_TAG);
  assert.equal(note.id, r.data.note);
  assert.ok(
    note.text.includes(name) && note.text.includes("Old rule of the skill.") && note.text.includes("New rule."),
  );

  const after = await start("dev", { brief_hash: before.data.brief_hash });
  assert.notEqual(after.data.brief_hash, before.data.brief_hash, "the worker's cache was dropped by the write");
  assert.deepEqual(after.data.skills, [name]);
});

test("team_text on a skill: an unknown key, a skill not on Drive, a piece that is missing or stands twice, an edit that breaks the frontmatter — a refusal, nothing written; Tyoma and ceo only", async () => {
  await run("refresh", owner(), { platform: "skills" });
  const [name] = REPO_NAMES;
  const writes = drive.writes();
  const edit = (who, input) => run("team_text", who, { key: name, find: "x", replace: "y", ...input });
  const nameLine = REPO.skills[name].text.split("\n").find((line) => line.startsWith("name:"));
  assert.equal((await edit(as("dev"), {})).code, "text_edit_owner_only");
  assert.equal((await edit(owner(), { key: "Not A Name" })).code, "text_edit_key_unknown");
  assert.equal((await edit(owner(), { key: "no-such-skill" })).code, "skill_edit_not_on_drive");
  assert.equal((await edit(owner(), { find: "no such piece anywhere in the skill" })).code, "text_edit_find_missing");
  assert.equal((await edit(owner(), { find: "\n" })).code, "text_edit_find_required");
  assert.equal((await edit(owner(), { find: "-", replace: "+" })).code, "text_edit_find_many");
  assert.equal(
    (await edit(owner(), { find: nameLine, replace: "name: another-name" })).code,
    "skill_edit_not_a_skill",
    "the name in the frontmatter is the file's name",
  );
  assert.equal(drive.writes(), writes);
  assert.equal((await notes(SKILL_TAG)).length, 0);
  assert.equal(drive.byName(`${name}.md`)[0].text, REPO.skills[name].text);
});

test("skill_add puts a new role skill on Drive and assigns nobody; a taken name, a shared skill's name and a text that is no skill are refused", async () => {
  await run("refresh", owner(), { platform: "skills" });
  const writes = drive.writes();
  const add = (who, input) => run("skill_add", who, { name: "new-doctrine", text: skillMd("new-doctrine"), ...input });
  assert.equal((await add(as("dev"), {})).code, "skill_add_owner_only");
  assert.equal((await add(owner(), { name: "Bad Name" })).code, "skill_add_name_invalid");
  assert.equal((await add(owner(), { text: "  " })).code, "skill_add_text_required");
  assert.equal((await add(owner(), { text: "# no frontmatter\n" })).code, "skill_add_not_a_skill");
  assert.equal((await add(owner(), { text: skillMd("another-name") })).code, "skill_add_not_a_skill");
  assert.equal((await add(owner(), { name: REPO_NAMES[0], text: skillMd(REPO_NAMES[0]) })).code, "skill_add_exists");
  const shared = SKILLS.find((s) => !s.file).name;
  assert.equal((await add(owner(), { name: shared, text: skillMd(shared) })).code, "skill_add_exists");
  assert.equal(drive.writes(), writes, "a refusal writes nothing");

  const r = await add(as("strateg"), { text: skillMd("new-doctrine").replace(/\n/g, "\r\n") });
  assert.ok(r.ok, r.error);
  assert.equal(r.data.name, "new-doctrine");
  const [file] = drive.byName("new-doctrine.md");
  assert.equal(file.text, skillMd("new-doctrine"), "written as Drive serves it: Unix line ends");
  assert.deepEqual(file.parents, [folderId()]);
  assert.equal(r.data.bytes, skillMd("new-doctrine").length);
  const [note] = await notes(SKILL_TAG);
  assert.equal(note.id, r.data.note);
  assert.ok(note.text.includes("new-doctrine"));

  const team = (await run("team", owner(), {})).data;
  assert.ok(team.skill_pool.includes("new-doctrine"));
  assert.ok(
    team.roles.every((role) => !(role.skills || []).includes("new-doctrine")),
    "nobody is assigned",
  );
  assert.equal(
    (await add(owner(), {})).code,
    "skill_add_exists",
    "a second time the name is taken: an edit is team_text",
  );
  assert.ok((await run("team_skills", owner(), { id: "dev", skills: ["new-doctrine"] })).ok);
});

test("team: skill_drive names the skills Drive serves — what the snapshot takes; null when Drive was not read", async () => {
  await social("skill_put", { name: "drive-only", text: skillMd("drive-only") });
  await social("skill_put", { name: REPO_NAMES[0], text: REPO.skills[REPO_NAMES[0]].text });
  assert.deepEqual((await run("team", owner(), {})).data.skill_drive, ["drive-only", REPO_NAMES[0]].sort());
  writer = null;
  kv = freshKv();
  const off = (await run("team", owner(), {})).data;
  assert.equal(off.skill_drive, null, "Drive did not answer: nothing can be said, the snapshot is left as it is");
  assert.deepEqual(off.skill_pool, REPO_NAMES);
});

test("a skill's file by its address: ceo and a controller read any, a lead and a worker only their own; nobody's list grows", async () => {
  const docs = {
    generated_at: "docs-3",
    docs: Object.fromEntries(RESOURCES.map((r) => [r.key, { text: `# ${r.title}\n` }])),
  };
  const built = await buildSkills(docs, await roleSkillTexts(owner()));
  const [name] = REPO_NAMES;
  const ceo = { id: "strateg", kind: "ceo", state: "active", skills: [] };
  const controller = { id: "repo-agent", kind: "controller", state: "active", skills: [] };
  assert.equal(readsAnySkill(ceo), true);
  assert.equal(readsAnySkill(controller), true);
  assert.equal(readsAnySkill({ ...ceo, state: "paused" }), false);
  assert.equal(readsAnySkill({ id: "site-lead", kind: "lead", state: "active" }), false);
  assert.equal(readsAnySkill({ id: "dev", kind: "worker", state: "active" }), false);
  assert.equal(readsAnySkill(null), false);
  for (const who of [ceo, controller]) {
    const seen = visibleSkills(built, who);
    assert.ok(!seen.entries.some((e) => e.frontmatter.name === name), "the list is still the role's own");
    assert.ok(!seen.files.has(`skill://${name}/SKILL.md`));
  }
  assert.equal(built.files.get(`skill://${name}/SKILL.md`).text, REPO.skills[name].text);
});
