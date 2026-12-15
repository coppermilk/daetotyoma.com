import type { APIRoute } from "astro";
import audience from "../../../data/audience.json";

/** The manual TikTok Studio snapshot (data/audience.json) as admin JSON — the registry's audience_snapshot command (functions/_lib/commands.mjs). */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify({ generated_at: new Date().toISOString(), ...audience }, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
