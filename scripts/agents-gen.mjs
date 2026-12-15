// Writes from .github/agents.json to shared/agents.gen.mjs only what the site needs: the agent id, the role on the board,
// the default model and the models list (what a lead may choose a role's model from). Providers and write zones do not
// reach the site.
// Why a separate file: the Pages Functions bundler (wrangler 3) does not understand `import … with { type: "json" }`, a
// plain .mjs works everywhere (shared/links.gen.mjs and scripts/site-gen.mjs work the same way). The one source is
// .github/agents.json: prebuild rebuilds the file on every site build, and tests/role-model.test.mjs does not let a
// mismatch be committed. Run: npm run agents:gen.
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
