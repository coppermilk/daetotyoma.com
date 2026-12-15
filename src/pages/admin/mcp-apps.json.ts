import type { APIRoute } from "astro";
import fs from "node:fs";
import path from "node:path";
import { rolldown } from "rolldown";
import { COMMANDS } from "../../../functions/_lib/commands.mjs";

/** MCP app windows (functions/_lib/mcp-server.mjs → resources/read ui://daetotyoma/<name>.html): for the app field of registry
 *  commands, src/mcp-apps/<name>.mjs is bundled into one script (rolldown, iife: host bridge, rendering, fmtStat from
 *  shared/metrics.mjs) and inlined with the app.css styles into one HTML. A window is not a site page: it lives in the host's
 *  sandbox without network (the host's default CSP allows only inline content), so the script is inside the HTML and the
 *  source is a separate file. Build JSON behind the admin password. */
const DIR = path.join(process.cwd(), "src/mcp-apps");
// A window takes only constants from the admin's server modules (ARROW from html.mjs). Their top-level code and the admin phrase
// catalogs it reaches are not needed in a window, so they are treated as side-effect free and dropped unless the window uses them.
const SERVER_ONLY = /[\\/](functions[\\/]_lib|shared[\\/]phrases)[\\/]/;

async function bundle(name: string): Promise<string> {
  const b = await rolldown({
    input: path.join(DIR, `${name}.mjs`),
    logLevel: "silent",
    treeshake: { moduleSideEffects: (id: string) => !SERVER_ONLY.test(id) },
  });
  try {
    const { output } = await b.generate({ format: "iife", minify: true });
    return output[0].code.replace(/<\/(script)/gi, "<\\/$1"); // a closing tag inside the code must not close the <script>
  } finally {
    await b.close();
  }
}

export const GET: APIRoute = async () => {
  const css = fs.readFileSync(path.join(DIR, "app.css"), "utf8").replace(/\s*\n\s*/g, "");
  const apps: Record<string, { title: string; tool: string; html: string }> = {};
  for (const c of COMMANDS as Array<{ name: string; title: string; app?: string }>) {
    if (!c.app) continue;
    const code = await bundle(c.app);
    apps[c.app] = {
      title: c.title,
      tool: c.name,
      html: `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${c.title}</title><style>${css}</style></head><body><main id="app" aria-live="polite"><p class="sub">Загружаю…</p></main><script>${code}</script></body></html>`,
    };
  }
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), apps }), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
