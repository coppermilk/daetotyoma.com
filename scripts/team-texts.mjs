#!/usr/bin/env node
// `npm run texts` — the only thing that rewrites the repository's copy of the team's texts. The rules (team://rules) and the
// «where things are» reference (docs://map) live in their files on Google Drive and nowhere else (one source of truth — Tyoma,
// 30.12.2026); docs/TEAM.md and docs/MAP.md are a snapshot of them: what a build without Drive serves, what the admin's
// document pages show, what the tests read. Nobody edits the snapshot by hand — data/team-texts.json keeps its hash and
// tests/team-texts.test.mjs fails on a text that did not come from here. An edit is made on Drive (Tyoma — in the document, he
// and ceo — the team_text command); then this script, `git diff docs/`, commit.
//
// It reads the two resources from the site's MCP server as any role does (the token is the routine's own: the sandbox proxy
// puts it in, as in scripts/usage-hook.mjs), so it needs the network: NODE_USE_ENV_PROXY=1 in a cloud sandbox.
// `-- --check` writes nothing and exits 1 when the snapshot is behind Drive.
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";
import { TEAM_TEXT_KEYS, isTeamText } from "../shared/team-texts.mjs";
import { RESOURCES } from "../functions/_lib/commands.mjs";

export const MANIFEST = "data/team-texts.json";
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

/** One resource as a role reads it; throws when the answer is no document (a refusal, a text that opens with no heading). */
export async function readResource(uri, fetchImpl = fetch) {
  const res = await fetchImpl(`${SITE_URL}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer dummy",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const answer = parseRpc(await res.text());
  const text = answer?.result?.contents?.[0]?.text;
  if (!isTeamText(text)) throw new Error(`${uri}: no document in the answer (HTTP ${res.status})`);
  return text;
}

async function main() {
  const check = process.argv.includes("--check");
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
  console.log(
    behind.length
      ? `[team-texts] ${check ? "behind Drive" : "updated from Drive"}: ${behind.join(", ")}`
      : "[team-texts] the snapshot is what Drive serves",
  );
  if (check && behind.length) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(`[team-texts] ${e.message}`);
    process.exit(1);
  });
