import type { APIRoute } from "astro";
import { deadcodeReport } from "../../../scripts/deadcode.mjs";

/** Functions without calls — candidates for removal (scripts/deadcode.mjs): a static search at build time, read by the usage command. */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify({ generated_at: new Date().toISOString(), ...deadcodeReport(process.cwd()) }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
