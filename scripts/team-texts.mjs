#!/usr/bin/env node
// `npm run texts` — the only thing that rewrites the repository's copy of the team's texts. The rules (team://rules), the
// «where things are» reference (docs://map) and the role skills live in their files on Google Drive and nowhere else (one source
// of truth — Tyoma, 30.12.2026); docs/TEAM.md, docs/MAP.md and skills/<name>/SKILL.md are a snapshot of them: what a build
// without Drive serves, what the admin's document pages show, what the tests read. Nobody edits the snapshot by hand —
// data/team-texts.json and data/role-skills.json keep its hashes and tests/team-texts.test.mjs fails on a text that did not
// come from here. An edit is made on Drive (Tyoma — in the document, he and ceo — the team_text command; a new skill —
// skill_add); then this script, `git diff docs/ skills/`, commit.
//
// It reads the resources from the site's MCP server as a role does (the token is the routine's own: the sandbox proxy puts it
// in, as in scripts/usage-hook.mjs), so it needs the network: NODE_USE_ENV_PROXY=1 in a cloud sandbox. A skill's file is read by
// its address, which the server allows Tyoma, ceo and a controller (functions/_lib/skills.mjs: readsAnySkill).
// `-- --check` writes nothing and exits 1 when the snapshot is behind Drive. A skill the snapshot holds and Drive does not
// serve is only named: `-- --prune` removes it from the snapshot (the way a skill deleted on Drive leaves the repository).
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";
import { TEAM_TEXT_KEYS, isTeamText } from "../shared/team-texts.mjs";
import { isSkillName } from "../shared/skill-files.mjs";
import { RESOURCES } from "../functions/_lib/commands.mjs";
import { scan, render, TARGET } from "./skills-gen.mjs";

export const MANIFEST = "data/team-texts.json";
export const SKILLS_MANIFEST = "data/role-skills.json";
const SKILLS_DIR = "skills";
export const skillFile = (name) => `${SKILLS_DIR}/${name}/SKILL.md`;
const TIMEOUT_MS = 30_000;

export const sha256 = (text) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

/** The texts the snapshot holds: key → { file, uri } from the registry's resources. */
export const snapshotFiles = () =>
  Object.fromEntries(
    TEAM_TEXT_KEYS.map((key) => {
      const r = RESOURCES.find((x) => x.key === key);
      return [key, { file: r.file, uri: r.uri }];
    }),
  );

/** What data/team-texts.json says for these texts: key → { file, sha256 }. */
export const manifestOf = (texts) =>
  Object.fromEntries(
    Object.entries(snapshotFiles()).map(([key, { file }]) => [key, { file, sha256: sha256(texts[key]) }]),
  );

/** The answer of the stateless MCP endpoint: plain JSON or one server-sent event. */
export function parseRpc(raw) {
  const line = raw.split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(line ? line.slice(6) : raw);
}

const rpc = async (method, params, fetchImpl) => {
  const res = await fetchImpl(`${SITE_URL}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer dummy",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: res.status, answer: parseRpc(await res.text()) };
};

/** One resource as a role reads it; throws when the answer is no document (a refusal, a text that opens with no heading). */
export async function readResource(uri, fetchImpl = fetch) {
  const { status, answer } = await rpc("resources/read", { uri }, fetchImpl);
  const text = answer?.result?.contents?.[0]?.text;
  if (!isTeamText(text)) throw new Error(`${uri}: no document in the answer (HTTP ${status})`);
  return text;
}

/** The role skills Drive serves now, by name (the `team` command: skill_drive); null — Drive was not read, nothing can be said. */
export async function skillsOnDrive(fetchImpl = fetch) {
  const { status, answer } = await rpc("tools/call", { name: "team", arguments: {} }, fetchImpl);
  const data = answer?.result?.structuredContent;
  if (!data || answer.result.isError) throw new Error(`team: no answer to read the skills from (HTTP ${status})`);
  if (data.skill_drive == null) return null;
  if (!Array.isArray(data.skill_drive) || !data.skill_drive.every(isSkillName))
    throw new Error("team: skill_drive is not a list of skill names");
  return [...data.skill_drive].sort();
}

/** One role skill's SKILL.md as the server serves it; throws when the answer is not that skill's file. */
export async function readSkill(name, fetchImpl = fetch) {
  const uri = `skill://${name}/SKILL.md`;
  const { status, answer } = await rpc("resources/read", { uri }, fetchImpl);
  const text = answer?.result?.contents?.[0]?.text;
  if (typeof text !== "string" || !text.startsWith("---\n"))
    throw new Error(
      `${uri}: no skill file in the answer (HTTP ${status}); the address is read by Tyoma, ceo and a controller`,
    );
  return text;
}

/** What data/role-skills.json says for these skills: name → { file, sha256 }, by name. */
export const skillsManifestOf = (texts) =>
  Object.fromEntries(
    Object.keys(texts)
      .sort()
      .map((name) => [name, { file: skillFile(name), sha256: sha256(texts[name]) }]),
  );

/**
 * What a run does with the skills: `write` — names whose file differs from Drive's (or is not there yet), `gone` — names the
 * snapshot holds and Drive does not serve, `texts` — the snapshot after the run (Drive's text for every served name; a `gone`
 * one keeps its own unless pruned).
 */
export function skillsPlan(held, drive, prune = false) {
  const write = Object.keys(drive)
    .filter((n) => held[n] !== drive[n])
    .sort();
  const gone = Object.keys(held)
    .filter((n) => !(n in drive))
    .sort();
  const texts = { ...(prune ? {} : Object.fromEntries(gone.map((n) => [n, held[n]]))), ...drive };
  return { write, gone, texts };
}

/** The snapshot's skills as they are on disk: name → text. */
const heldSkills = (root) =>
  Object.fromEntries(scan().map((s) => [s.name, fs.readFileSync(new URL(s.file, root), "utf8")]));

/** The skills' part of a run: lines to print and whether the snapshot is behind. */
async function syncSkills(root, { check, prune }) {
  const names = await skillsOnDrive();
  if (!names)
    return { lines: ["[team-texts] Drive did not answer about the skills: skills/ is left as it is"], behind: false };
  const drive = {};
  for (const name of names) drive[name] = await readSkill(name);
  const { write, gone, texts } = skillsPlan(heldSkills(root), drive, prune);
  const lines = [];
  if (write.length)
    lines.push(`[team-texts] ${check ? "behind Drive" : "updated from Drive"}: ${write.map(skillFile).join(", ")}`);
  if (gone.length)
    lines.push(
      `[team-texts] ${prune && !check ? "removed, not on Drive" : "not on Drive (remove with -- --prune)"}: ${gone.map(skillFile).join(", ")}`,
    );
  if (!check) {
    for (const name of write) {
      fs.mkdirSync(new URL(`${SKILLS_DIR}/${name}/`, root), { recursive: true });
      fs.writeFileSync(new URL(skillFile(name), root), drive[name]);
    }
    if (prune) for (const name of gone) fs.rmSync(new URL(`${SKILLS_DIR}/${name}/`, root), { recursive: true });
    fs.writeFileSync(new URL(SKILLS_MANIFEST, root), `${JSON.stringify(skillsManifestOf(texts), null, 2)}\n`);
    fs.writeFileSync(TARGET, render(scan())); // the registry's list of role skills follows the folder
  }
  return { lines, behind: write.length > 0 || (prune && gone.length > 0) };
}

async function main() {
  const check = process.argv.includes("--check");
  const prune = process.argv.includes("--prune");
  const root = new URL("../", import.meta.url);
  const files = snapshotFiles();
  const texts = {};
  const behind = [];
  for (const [key, { file, uri }] of Object.entries(files)) {
    texts[key] = await readResource(uri);
    const path = new URL(file, root);
    const held = fs.existsSync(path) ? fs.readFileSync(path, "utf8") : null;
    if (held === texts[key]) continue;
    behind.push(file);
    if (!check) fs.writeFileSync(path, texts[key]);
  }
  if (!check) fs.writeFileSync(new URL(MANIFEST, root), `${JSON.stringify(manifestOf(texts), null, 2)}\n`);
  const skills = await syncSkills(root, { check, prune });
  if (behind.length) console.log(`[team-texts] ${check ? "behind Drive" : "updated from Drive"}: ${behind.join(", ")}`);
  for (const line of skills.lines) console.log(line);
  if (!behind.length && !skills.lines.length) console.log("[team-texts] the snapshot is what Drive serves");
  if (check && (behind.length || skills.behind)) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(`[team-texts] ${e.message}`);
    process.exit(1);
  });
