import type { APIRoute } from "astro";
import { computeTruth, publicTruth } from "../lib/truth";

/** /truth.json — the single source of truth for the site's numbers in one file: followers and views per network and in total, last
 *  365 days, demographics with the snapshot date, case videos, sources with dates and formulas in words. The same numbers are on the
 *  home page, «Collaborations», llms.txt, the media kit, JSON-LD and the admin; scripts/truth-check.mjs catches mismatches after the build. Public, no password. */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify(publicTruth(await computeTruth()), null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
