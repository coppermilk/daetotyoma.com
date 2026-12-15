// /tgedit.json — the channel editor feed the minion2 engine reads. The build puts all approved packages here (src/pages/tgedit.json.ts);
// this function removes those the engine has already passed (the registry command tgedit: the engine result from version reports)
// and adds skipped — what was skipped with a reason. No result received — the build feed is returned as is: the engine will not
// apply a package twice anyway (apply_once), and a new package will not get stuck because of a report failure.
import { context, run } from "./_lib/commands.mjs";

// 5 minutes: the engine polls the feed on a timer, and a new package appears only with a deploy — nothing fresher is needed
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "public, max-age=300",
};

export async function onRequestGet({ request, env }) {
  const r = await run("tgedit", context(env, request, { actor: "public" }));
  if (r.ok) return new Response(JSON.stringify(r.data.feed, null, 1), { headers: HEADERS });
  const built = await env.ASSETS.fetch(request);
  return new Response(built.body, { status: built.status, headers: { ...HEADERS, "X-Tgedit-Report": "unavailable" } });
}
