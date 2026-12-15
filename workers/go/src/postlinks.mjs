// Links that appear in Telegram channel posts, and the link check.
// Telegram sends no click source: a click on a link from a post comes without a referrer and used to be recorded as direct
// (telegram got 2 clicks of 865 that way). So the worker itself knows which links are in posts: once an hour (the wake cron,
// it has no cron of its own) it reads the channel feed from the social worker (/telegram/feed.json), turns each short address of a post into a link name by the same
// rule as the redirect, and remembers the name in post_links. A click on such a link without a source and without a tag is recorded as telegram
// with the tg-post tag (postPlacement). A row in post_links is never deleted: the feed gives only the latest posts, and a link in an old post
// stays a post link. The pass result is one link_check row: GET /api/links and POST /api/sync return it, from there it goes to MCP.
import { SOCIAL_URL } from "../../../shared/site.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const POST_LINKS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS post_links (slug TEXT PRIMARY KEY, post INTEGER NOT NULL, seen_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS link_check (id INTEGER PRIMARY KEY CHECK (id = 1), at TEXT NOT NULL, result TEXT NOT NULL)",
];

/** How many post addresses are resolved at once (each is 2–3 short database queries). */
export const RESOLVE_AT_ONCE = 20;

/** The placement tag "the link is in a channel post" — the same one set by hand (?s=tg-post for tg-collabs). */
export const POST_LABEL = "tg-post";

/**
 * Click source and tag with the channel in mind. Only a click without a source (direct) changes: a tg-… placement tag (set
 * on channel links: tg-post, tg-pin, tg-desc) or a link from a post without a tag means Telegram. The rest stays as it was.
 */
export function postPlacement({ app, campaign }, inPost) {
  if (app !== "direct") return { app, campaign };
  if (/(^| )tg-/.test(campaign || "")) return { app: "telegram", campaign };
  if (!campaign && inPost) return { app: "telegram", campaign: POST_LABEL };
  return { app, campaign };
}

/** Is a link with this name in a channel post. */
export const inPost = async (env, slug) =>
  Boolean(await env.DB.prepare("SELECT 1 FROM post_links WHERE slug = ?").bind(slug).first());

/** Short addresses of feed posts: Map(address → number of the freshest post it appears in). A pure function. */
export function postHrefs(feed) {
  const out = new Map();
  for (const p of feed?.posts || []) {
    if (!Number.isInteger(p?.id)) continue;
    for (const l of p.links || [])
      if (l?.short && typeof l.href === "string" && (out.get(l.href) ?? 0) < p.id) out.set(l.href, p.id);
  }
  return out;
}

/**
 * Pass over posts: address → link name (resolve(href): name; null — no record in the database; undefined — the address is not a short link but a site
 * page) → post_links. Returns { feed, feed_at, posts, post_links, missing: [{ post, href }] }; the feed did not answer — feed: false,
 * nothing changes in the database. Does not throw on a feed failure: the check writes "posts not checked" instead of crashing.
 */
export async function syncPostLinks(env, resolve, o = {}) {
  const fetchFn = o.fetchFn || fetch,
    at = new Date(o.now ?? Date.now()).toISOString();
  let feed = null;
  try {
    const res = await fetchFn(`${SOCIAL_URL}/telegram/feed.json`, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) feed = await res.json();
  } catch {
    feed = null;
  }
  if (!Array.isArray(feed?.posts)) return { feed: false, feed_at: null, posts: 0, post_links: 0, missing: [] };
  const found = new Map(),
    missing = [];
  // Addresses are resolved in batches: one at a time it is 2–3 database queries per address in a row, and on a hundred addresses POST /api/sync did not fit
  // into the site's 25-second wait. The result order is as in the feed.
  const hrefs = [...postHrefs(feed)];
  for (let i = 0; i < hrefs.length; i += RESOLVE_AT_ONCE) {
    const batch = hrefs.slice(i, i + RESOLVE_AT_ONCE);
    const slugs = await Promise.all(batch.map(([href]) => resolve(href)));
    batch.forEach(([href, post], k) => {
      const slug = slugs[k];
      if (slug === undefined) return;
      if (slug === null) missing.push({ post, href });
      else if ((found.get(slug) ?? 0) < post) found.set(slug, post);
    });
  }
  const stmts = [...found].map(([slug, post]) =>
    env.DB.prepare(
      "INSERT INTO post_links (slug, post, seen_at) VALUES (?1, ?2, ?3) ON CONFLICT (slug) DO UPDATE SET post = ?2, seen_at = ?3",
    ).bind(slug, post, at),
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return {
    feed: true,
    feed_at: feed.fetched_at ?? null,
    posts: feed.posts.length,
    post_links: found.size + missing.length,
    missing,
  };
}

/** The check result as one line — people and roles read it in MCP (the links and sync_links commands). Only the pass numbers. */
export function checkLine(c) {
  // coded words with the numbers as parameters: the edge (call() of the site) turns them into the line under the field of
  // their own (`line`, the code alongside in `line_code`)
  return c.feed
    ? refuse("postlinks.check_line", {
        at: c.at,
        links: c.links,
        broken: c.broken.length,
        posts: c.posts,
        post_links: c.post_links,
        missing: c.missing.length,
      })
    : refuse("postlinks.check_line_no_feed", { at: c.at, links: c.links, broken: c.broken.length });
}

export async function saveCheck(env, check) {
  await env.DB.prepare(
    "INSERT INTO link_check (id, at, result) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET at = ?1, result = ?2",
  )
    .bind(check.at, JSON.stringify(check))
    .run();
}

/** The latest check or null — there has been none yet. */
export async function lastCheck(env) {
  const row = await env.DB.prepare("SELECT result FROM link_check WHERE id = 1").first();
  return row ? JSON.parse(row.result) : null;
}
