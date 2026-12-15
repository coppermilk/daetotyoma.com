import type { APIRoute } from "astro";
import { announceFeed } from "../lib/announce";

/** /posts.json — the same feed of ready posts as /admin/posts.json (docs/ANNOUNCE.md), open, no password: the userbot on the
 *  NAS (minion2, the grid engine) reads it and appends networks that came out after publishing to the post. It holds only what
 *  is in the channel anyway: title, YouTube cover, short links. The userbot needs no key — as for /tgedit.json. The site is
 *  static, so noindex is a line in public/_headers, not a response header (the build loses it). */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify(await announceFeed(), null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
