// Выписывает из .github/agents.json в shared/agents.gen.mjs только то, что нужно сайту: id агента, роль на доске, модель по умолчанию
// и список models (из чего руководитель может выбирать модель роли). Провайдеры и зоны записи на сайт не попадают.
// Зачем отдельный файл: сборщик Pages Functions (wrangler 3) не понимает `import … with { type: "json" }`, обычный .mjs понимают все
// (так же устроен shared/links.gen.mjs, scripts/site-gen.mjs). Единственный источник — .github/agents.json: prebuild пересобирает
// файл при каждой сборке сайта, а тест tests/role-model.test.mjs не даёт закоммитить расхождение. Запуск: npm run agents:gen.
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const SOURCE = fileURLToPath(new URL(".github/agents.json", root));
export const TARGET = fileURLToPath(new URL("shared/agents.gen.mjs", root));

export function extract(registry) {
  return (registry.agents || []).map((a) => ({
    id: a.id,
    role: a.role || a.id,
    model: a.model,
    models: Array.isArray(a.models) ? a.models : [],
  }));
}

export function render(registry) {
  return `// ГЕНЕРИРУЕТСЯ: npm run agents:gen (scripts/agents-gen.mjs) из .github/agents.json — руками не править.
// Только поля для shared/agent-registry.mjs; сверку с .github/agents.json делает tests/role-model.test.mjs.
export default ${JSON.stringify(extract(registry), null, 2)};
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const next = render(JSON.parse(fs.readFileSync(SOURCE, "utf8")));
  const prev = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "";
  if (next !== prev) {
    fs.writeFileSync(TARGET, next);
    console.log("[agents] shared/agents.gen.mjs обновлён из .github/agents.json");
  }
}
