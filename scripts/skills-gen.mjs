// Выписывает список скиллов ролей из папки skills/ в shared/skills.gen.mjs: имя (папка) и путь к SKILL.md. Папка — единственный
// источник: новый скилл роли — это новая папка skills/<имя>/SKILL.md, строки в реестре (functions/_lib/commands.mjs) для него нет.
// Зачем отдельный файл: реестр работает в Pages Functions, где файловой системы нет, а обычный .mjs понимают все (так же устроены
// shared/links.gen.mjs и shared/agents.gen.mjs). prebuild пересобирает файл при каждой сборке сайта, а тест
// tests/mcp-skills.test.mjs не даёт закоммитить расхождение с папкой. Запуск: npm run skills.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
export const SOURCE = fileURLToPath(new URL("skills/", root));
export const TARGET = fileURLToPath(new URL("shared/skills.gen.mjs", root));

/** Имя из фронтматтера SKILL.md (строка name между первыми «---»); нет фронтматтера или строки — пусто. */
export function frontmatterName(text) {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] || "";
  const raw = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim() || "";
  return raw.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

/** Скиллы ролей из папки: каждая подпапка — скилл, по имени. Папка без SKILL.md или с другим именем во фронтматтере роняет сборку:
 *  иначе скилл молча пропал бы из карточек ролей и из MCP. */
export function scan(dir = SOURCE) {
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, "en"));
  return names.map((name) => {
    const file = path.join(dir, name, "SKILL.md");
    if (!fs.existsSync(file)) throw new Error(`skills/${name}: нет SKILL.md`);
    const declared = frontmatterName(fs.readFileSync(file, "utf8"));
    if (declared !== name)
      throw new Error(`skills/${name}/SKILL.md: name во фронтматтере «${declared}», а папка — «${name}»`);
    return { name, file: `skills/${name}/SKILL.md` };
  });
}

export function render(list) {
  return `// ГЕНЕРИРУЕТСЯ: npm run skills (scripts/skills-gen.mjs) из папки skills/ — руками не править.
// Скиллы ролей для реестра SKILLS (functions/_lib/commands.mjs); сверку с папкой делает tests/mcp-skills.test.mjs.
export default ${JSON.stringify(list, null, 2)};
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const next = render(scan());
  const prev = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "";
  if (next !== prev) {
    fs.writeFileSync(TARGET, next);
    console.log("[skills] shared/skills.gen.mjs обновлён из папки skills/");
  }
}
