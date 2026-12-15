import type { APIRoute } from "astro";
import { mediaKit } from "../lib/mediakit";
import { SITE_URL } from "../../shared/site.mjs";

/**
 * /media-kit.json — the media kit for machines (brand, studio and casting assistants): the same numbers as on the home page and
 * «Collaborations», strengths, formats, profiles, demographics from the TikTok Studio snapshot, the film, contacts and pages.
 * Public, no password. Built by src/lib/mediakit.ts → mediaKit(): the /media-kit/ page shows the same data (in English, for people).
 */
export const GET: APIRoute = async ({ site }) => {
  const kit = await mediaKit((site ?? new URL(SITE_URL)).href.replace(/\/$/, ""));
  return new Response(JSON.stringify(kit, null, 1), { headers: { "Content-Type": "application/json; charset=utf-8" } });
};
