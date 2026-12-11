#!/usr/bin/env node
// `npm run snapshot` — the only command that rewrites the tracked snapshots: data/truth.json (last known truth for a build
// without feeds), data/youtube.json (YouTube cache) and data/instagram-views.json (last known reel views).
// It is a normal build with SNAPSHOT_WRITE=1 (src/lib/snapshot.ts); a plain `npm run build` never touches tracked files.
// Run it when the feeds are reachable, review `git diff data/`, commit.
import { spawnSync } from "node:child_process";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const res = spawnSync(npm, ["run", "build"], {
  stdio: "inherit",
  env: { ...process.env, SNAPSHOT_WRITE: "1" },
  shell: process.platform === "win32",
});
process.exit(res.status ?? 1);
