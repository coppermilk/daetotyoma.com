import type { APIRoute } from "astro";
import { computeTruth } from "../lib/truth";

/** /version.json — which site build is live: commit and branch (Cloudflare Pages build variables), build time, the truth feeds' date.
 *  Read by the admin's «Versions» section (the versions command) and anyone: public, no password. */
export const GET: APIRoute = async () => {
  const truth = await computeTruth();
  const body = {
    project: "daetotyoma-site",
    host: "pages",
    commit: process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA || null,
    branch: process.env.CF_PAGES_BRANCH || process.env.GITHUB_REF_NAME || null,
    built_at: new Date().toISOString(),
    truth_as_of: truth.as_of,
    truth_stale: truth.stale,
  };
  return new Response(JSON.stringify(body, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" },
  });
};
