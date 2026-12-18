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
