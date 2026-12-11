import type { APIRoute } from "astro";
import fs from "node:fs";
import path from "node:path";
import { SKILLS } from "../../../functions/_lib/commands.mjs";

/** Скиллы ролей для MCP (functions/_lib/skills.mjs → skills/list, resources/read): файлы skills/<имя>/SKILL.md по списку SKILLS реестра
 *  как есть, JSON сборки под паролем админки (доступ по ролям проверяет сервер MCP, а не этот файл). */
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
