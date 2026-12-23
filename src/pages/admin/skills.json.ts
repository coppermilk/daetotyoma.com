import type { APIRoute } from "astro";
import fs from "node:fs";
import path from "node:path";
import { SKILLS } from "../../../functions/_lib/commands.mjs";

/** Role skills for MCP (functions/_lib/skills.mjs → skills/list, resources/read): skills/<name>/SKILL.md files by the registry's
 *  SKILLS list as is, build JSON behind the admin password (the MCP server checks per-role access, not this file). */
export const GET: APIRoute = async () => {
  const skills: Record<string, { file: string; text: string }> = {};
  for (const s of SKILLS as Array<{ name: string; file?: string }>) {
    if (!s.file) continue;
    const file = path.join(process.cwd(), s.file);
    skills[s.name] = { file: s.file, text: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "" };
  }
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), skills }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
