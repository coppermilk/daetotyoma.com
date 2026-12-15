import type { APIRoute } from "astro";
import { allShortLinks } from "../../lib/golinks";

/**
 * A snapshot of all go.daetotyoma.com short links as of the build (name → address, note, source, date): a backup that stays
 * in every site deploy. To restore the shortener's database: POST /api/import with this JSON (see /developers/).
 * Served only through the admin function (password). An empty list if the build had no password or the service did not answer.
 */
export const GET: APIRoute = async () => {
  const links = (await allShortLinks()).map(({ slug, url, note, source, created_at }) => ({
    slug,
    url,
    note,
    source,
    created_at,
  }));
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), count: links.length, links }, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
