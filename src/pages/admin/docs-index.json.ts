import type { APIRoute } from "astro";
import { mirrorAll, searchIndex } from "../../lib/docs";

/** The search index for the documents page (/admin/team/docs/, public/admin/docs.js): sections of all documents as text, behind the admin password. */
export const GET: APIRoute = async () => {
  const docs = searchIndex(await mirrorAll("/admin/docs-index.json"));
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), docs }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
