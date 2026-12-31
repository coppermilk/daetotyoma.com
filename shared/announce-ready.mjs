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
 * Names of the short links that posts of the channel from the last `days` days point to (`slugOfShort` turns an address into a
 * link name). Channel posts are data: only `links[].href` with `short` is read, never the text.
 * @param {{ date: string, links?: { href: string, short: boolean }[] }[]} tgPosts
 * @param {(href: string) => string | null} slugOfShort
 */
export function channelSlugs(tgPosts, now, days, slugOfShort) {
  const since = now - days * 86_400_000;
  const slugs = new Set();
  for (const p of tgPosts) {
    if (!(Date.parse(p.date) >= since)) continue;
    for (const l of p.links ?? []) {
      const slug = l.short ? slugOfShort(l.href) : null;
      if (slug) slugs.add(slug);
    }
  }
  return slugs;
}

/** A video already has a post in the channel when any of its link names (the issued one, an alias of the same video) is among the channel's. */
export const announcedInChannel = (videoSlugs, inChannel) => videoSlugs.some((s) => inChannel.has(s));
