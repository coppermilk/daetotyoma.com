// /merge-overrides.json — manual merge overrides of videos into sketches made on the admin sketch page («Merge with…» and «Split»
// buttons; command video_merge, KV ADMIN_KV, key video:merge). An open feed without secrets: names are short link codes of copies.
// The build step scripts/fetch-feeds.mjs reads it and puts it next to the network feeds; the merge (src/lib/shorts.ts) adds it to
// the repository file data/merge_overrides.json. The format is the same as the file's: { merge: [[names]], split: [[names]] }.
import { readMerge } from "./_lib/commands.mjs";

export async function onRequestGet({ env }) {
  const d = await readMerge(env); // the store is unavailable — an empty feed: the build keeps the previous file
  const body = {
    generated_at: new Date().toISOString(),
    storage: !!env.ADMIN_KV,
    merge: d.merge.map((x) => x.names),
    split: d.split.map((x) => x.names),
  };
  return new Response(JSON.stringify(body, null, 1), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
