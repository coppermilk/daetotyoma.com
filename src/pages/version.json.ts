import type { APIRoute } from "astro";
import { computeTruth } from "../lib/truth";

/** /version.json — какая сборка сайта стоит: коммит и ветка (переменные сборки Cloudflare Pages), время сборки, дата фидов истины.
 *  Читает раздел «Версии» админки (команда versions) и кто угодно: публично, без пароля. */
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
