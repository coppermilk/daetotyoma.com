/**
 * Build switches shared by everything that runs during `astro build`.
 *
 * SNAPSHOT_WRITE=1 — the build may rewrite the tracked snapshots (`data/truth.json`, `data/youtube.json`,
 * `data/instagram-views.json`). Off by default: a plain build never touches tracked files, so the working tree stays clean.
 * The explicit command is `npm run snapshot`.
 *
 * BUILD_OFFLINE=1 — the build makes no network calls and renders from what is already on disk (the committed snapshots).
 * CI uses it to get a deterministic build that does not depend on the live workers.
 */
export const SNAPSHOT_WRITE = process.env.SNAPSHOT_WRITE === '1';
export const BUILD_OFFLINE = process.env.BUILD_OFFLINE === '1';
