import { createRequire } from "node:module";
import path from "node:path";

/** Playwright берём откуда есть: из проекта, из глобальных модулей (NODE_PATH) или через import. */
export async function loadPlaywright() {
  for (const from of [import.meta.url, path.join(process.cwd(), "x.js")]) {
    try {
      return createRequire(from)("playwright");
    } catch {}
  }
  try {
    return await import("playwright");
  } catch {}
  console.error("Не найден playwright. Поставьте: npm i -D playwright && npx playwright install chromium");
  process.exit(1);
}
