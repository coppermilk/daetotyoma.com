import type { APIRoute } from "astro";
import fs from "node:fs";
import path from "node:path";
import { RESOURCES } from "../../../functions/_lib/commands.mjs";

/** Документы для ресурсов MCP (functions/mcp.js → resources/read): файлы docs/ по списку RESOURCES реестра, как JSON сборки под паролем админки. */
export const GET: APIRoute = async () => {
  const docs: Record<string, { uri: string; title: string; file: string; text: string }> = {};
  for (const r of RESOURCES as Array<{ uri: string; key: string; file: string; title: string }>) {
    const file = path.join(process.cwd(), r.file);
    docs[r.key] = {
      uri: r.uri,
      title: r.title,
      file: r.file,
      text: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "",
    };
  }
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), docs }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
