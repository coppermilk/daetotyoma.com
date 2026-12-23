// Pinned readable video names: tiktok.daetotyoma.com/chernyy-pidzhak.
// An address from a channel post lives for years, so a name is issued once and stored here: a caption edit, deletion of an earlier
// video or an empty feed do not change it or pass it to another video. The formula (shared/linknames.mjs) only proposes a name
// for a new video; names taken here are taken forever. A row is network/name → source and video address: a click by name is recorded
// on the video's hash link (links), the count is shared with the old address; the address is needed so the name works without the feed.

import { assignNames } from "../../../shared/linknames.mjs";

export const NAMES_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS link_names (net TEXT NOT NULL, name TEXT NOT NULL, source TEXT NOT NULL UNIQUE, url TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (net, name))",
];

/** All issued names: Map(source → name). */
export async function pinnedNames(env) {
  const rows = (
    await env.DB.prepare(
      "SELECT source, name FROM link_names /* scan: строка на ролик (сотни), читается целиком для выдачи имён */",
    ).all()
  ).results;
  return new Map(rows.map((r) => [r.source, r.name]));
}

/**
 * Issue names to feed videos that have none yet and return all issued ones. items — feed videos ({ source, url, titles, published }).
 * An empty feed (social did not answer) issues nothing and takes nothing away. A race of two requests is resolved by the database: INSERT OR IGNORE by
 * (network, name) and by source, then a reread — what was written first wins.
 */
export async function pinNames(env, items) {
  const fixed = await pinnedNames(env);
  if (!items.length) return fixed;
  const names = assignNames(items, fixed);
  const at = new Date().toISOString();
  const fresh = items.filter((it) => names.has(it.source) && !fixed.has(it.source));
  if (!fresh.length) return fixed;
  const stmts = fresh.map((it) =>
    env.DB.prepare("INSERT OR IGNORE INTO link_names (net, name, source, url, created_at) VALUES (?, ?, ?, ?, ?)").bind(
      it.source.split(":")[0],
      names.get(it.source),
      it.source,
      it.url,
      at,
    ),
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return pinnedNames(env);
}

/** A video by its name in a network: { source, url } or null — no such name was issued. */
export const nameTarget = (env, net, name) =>
  env.DB.prepare("SELECT source, url FROM link_names WHERE net = ? AND name = ?").bind(net, name).first();
