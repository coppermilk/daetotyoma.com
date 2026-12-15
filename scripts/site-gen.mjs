// Writes from data/links.json to shared/links.gen.mjs only the fields shared/site.mjs derives the site and worker
// addresses from.
// Why a separate file: the Pages Functions bundler on Cloudflare (wrangler 3, old esbuild) does not understand
// `import … with { type: "json" }`, and Node 22 does not import JSON without that attribute. A plain .mjs works
// everywhere: Node, Vite, both wranglers.
// The one source is still data/links.json: prebuild rebuilds the file on every site build, and tests/secrets.test.mjs
// does not let a mismatch be committed (the workers are built from the committed file). Run: npm run site.
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const SOURCE = fileURLToPath(new URL("data/links.json", root));
export const TARGET = fileURLToPath(new URL("shared/links.gen.mjs", root));

/** The data/links.json fields shared/site.mjs needs, as they are (site.mjs normalizes them itself). */
export function extract(links) {
  return {
    domain: links.short_links?.domain ?? "",
    go: links.short_links?.go ?? "",
    telegram: links.telegram ?? "",
    tiktok: links.tiktok ?? "",
    youtube: links.youtube?.url ?? "",
    instagram: links.instagram ?? "",
    pinterest: links.pinterest ?? "",
    letterboxd: links.letterboxd ?? "",
    donate: links.donate?.revolut ?? "",
  };
}

export function render(links) {
  return `// ГЕНЕРИРУЕТСЯ: npm run site (scripts/site-gen.mjs) из data/links.json — руками не править.
// Только поля для shared/site.mjs; сверку с data/links.json делает tests/secrets.test.mjs.
export default ${JSON.stringify(extract(links), null, 2)};
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const next = render(JSON.parse(fs.readFileSync(SOURCE, "utf8")));
  const prev = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "";
  if (next !== prev) {
    fs.writeFileSync(TARGET, next);
    console.log("[site] shared/links.gen.mjs обновлён из data/links.json");
  }
}
