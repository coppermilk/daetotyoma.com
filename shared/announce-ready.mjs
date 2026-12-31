// When a post about a new video is ready to leave the site (docs/ANNOUNCE.md): the single rule for src/lib/announce.ts and tests.

/**
 * @param {{ nets: string[], published: string | null, now: number }} post nets — networks where the video is out
 * @param {{ platforms: string[], core_platforms?: string[], core_wait_minutes?: number, wait_hours: number }} cfg
 * Ready when: every network from `platforms` is out; or all `core_platforms` are out and `core_wait_minutes` have passed
 * since the earliest copy (a later network, e.g. Pinterest, is added by an edit of the post); or `wait_hours` have passed.
 */
export function postReady(post, cfg) {
  const missing = cfg.platforms.filter((n) => !post.nets.includes(n));
  if (missing.length === 0) return true;
  if (post.published == null) return false;
  const age = post.now - Date.parse(post.published);
  const core = cfg.core_platforms ?? [];
  if (core.length > 0 && core.every((n) => post.nets.includes(n)) && age >= (cfg.core_wait_minutes ?? 0) * 60_000)
    return true;
  return age >= cfg.wait_hours * 3_600_000;
}

/**
 * Whether a video's wait threshold (`wait_hours` after publication) fell into the window (from, to]: the moment a post
 * waiting for the other networks becomes ready by time alone, with no new video to trigger a rebuild.
 * @param {string | null} published ISO time of the video
 * @param {number} waitHours announce.json wait_hours
 * @param {{ from: number, to: number }} window epoch ms, open at `from`
 */
export function thresholdIn(published, waitHours, window) {
  const at = Date.parse(published || "");
  if (Number.isNaN(at)) return false;
  const ready = at + waitHours * 3_600_000;
  return ready > window.from && ready <= window.to;
}
