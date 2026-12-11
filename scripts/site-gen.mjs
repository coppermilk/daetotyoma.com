// Выписывает из data/links.json в shared/links.gen.mjs только те поля, из которых shared/site.mjs выводит адреса сайта и воркеров.
// Зачем отдельный файл: сборщик Pages Functions на Cloudflare (wrangler 3, старый esbuild) не понимает `import … with { type: "json" }`,
// а Node 22 без этого атрибута JSON не импортирует. Обычный .mjs понимают все: Node, Vite, оба wrangler.
// Единственный источник по-прежнему data/links.json: prebuild пересобирает файл при каждой сборке сайта, а тест
// tests/secrets.test.mjs не даёт закоммитить расхождение (воркеры собираются из закоммиченного файла). Запуск: npm run site.
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const SOURCE = fileURLToPath(new URL("data/links.json", root));
export const TARGET = fileURLToPath(new URL("shared/links.gen.mjs", root));

/** Поля data/links.json, нужные shared/site.mjs, как есть (нормализует сам site.mjs). */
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
