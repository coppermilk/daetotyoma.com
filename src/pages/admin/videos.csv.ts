import type { APIRoute } from "astro";
import { rowsCsv, sketchRows } from "../../lib/admin";

/** Export of the admin «Videos» section for Excel and Google Sheets (see src/lib/admin.ts). */
export const GET: APIRoute = async () =>
  new Response(rowsCsv(await sketchRows()), { headers: { "Content-Type": "text/csv; charset=utf-8" } });
