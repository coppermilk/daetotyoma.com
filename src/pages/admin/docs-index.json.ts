import type { APIRoute } from "astro";
import { mirrorAll, searchIndex } from "../../lib/docs";

/** Указатель для поиска в «Документации» (/admin/team/docs/, public/admin/docs.js): разделы всех документов текстом, под паролем админки. */
export const GET: APIRoute = async () => {
  const docs = searchIndex(await mirrorAll("/admin/docs-index.json"));
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), docs }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
