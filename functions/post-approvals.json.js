// /post-approvals.json — approved ready channel posts for the minion2 userbot: it reads the feed without a token and publishes each
// post once by id — exactly the text sent, with markup, it assembles nothing itself. Data — the registry command post_drafts (go
// worker, workers/go/src/tgposts.mjs); only approved ones here: no pending, rejected or reasons. Posts not read — 503: the userbot
// waits for the next poll instead of concluding there are no approved posts.
import { context, run } from "./_lib/commands.mjs";

// a minute: the userbot polls the feed on a timer, and a human waits for «yes» — no reason to hold it longer
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "public, max-age=60",
};

export async function onRequestGet({ request, env }) {
  const r = await run("post_drafts", context(env, request, { actor: "public" }), { feed: true });
  if (!r.ok)
    return new Response(JSON.stringify({ error: "посты не прочитаны" }), {
      status: 503,
      headers: { ...HEADERS, "Cache-Control": "no-store" },
    });
  return new Response(JSON.stringify(r.data, null, 1), { headers: HEADERS });
}
