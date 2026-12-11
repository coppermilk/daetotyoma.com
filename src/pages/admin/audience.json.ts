import type { APIRoute } from "astro";
import audience from "../../../data/audience.json";

/** Ручной снимок TikTok Studio (data/audience.json) как JSON админки — команда audience_snapshot реестра (functions/_lib/commands.mjs). */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify({ generated_at: new Date().toISOString(), ...audience }, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
