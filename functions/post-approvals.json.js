// /post-approvals.json — approved ready channel posts for the minion2 userbot: it reads the feed without a token and publishes each
// post once by id — exactly the text sent, with markup, it assembles nothing itself. Data — the registry command post_drafts (go
// worker, workers/go/src/tgposts.mjs); only approved ones here: no pending, rejected or reasons. Posts not read — 503: the userbot
// waits for the next poll instead of concluding there are no approved posts.
import { context, run } from "./_lib/commands.mjs";
import { resolveRole } from "./_lib/mcp-tokens.mjs";

// the only reader of the plan ahead (`scheduled`): the Telegram userbot, by its own role token (SITE_BOARD_TOKEN)
const PLAN_READER = "userbot";

// a minute: the userbot polls the feed on a timer, and a human waits for «yes» — no reason to hold it longer
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "public, max-age=60",
};

const notRead = () =>
  new Response(JSON.stringify({ error: "посты не прочитаны" }), {
    status: 503,
    headers: { ...HEADERS, "Cache-Control": "no-store" },
  });

export async function onRequestGet({ request, env }) {
  const ctx = context(env, request, { actor: "public" });
  const reader = await resolveRole(env, ctx.callGo, request.headers.get("authorization"));
  if (reader?.unavailable) return notRead();
  const seesPlan = reader?.id === PLAN_READER;
  const r = await run("post_drafts", ctx, { feed: true });
  if (!r.ok) return notRead();
  // an unsigned reader gets the feed as before the plan ahead (task 784): the planned posts' text and time are not public
  const { scheduled, ...open } = r.data;
  return seesPlan
    ? new Response(JSON.stringify(r.data, null, 1), { headers: { ...HEADERS, "Cache-Control": "private, no-store" } })
    : new Response(JSON.stringify(open, null, 1), { headers: HEADERS });
}
