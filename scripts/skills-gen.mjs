// Writes the list of role skills from the skills/ folder to shared/skills.gen.mjs: the name (folder) and the path to
// SKILL.md. The folder is a snapshot of the «Skills» folder on Google Drive, where the skills live (one source of truth — Tyoma,
// 30.12.2026): `npm run texts` (scripts/team-texts.mjs) writes it and runs this; a new role skill is a file on Drive (the
// skill_add command), not a new folder here, and the registry (functions/_lib/commands.mjs) has no line for it.
// Why a separate file: the registry runs in Pages Functions, which have no file system, and a plain .mjs works everywhere
// (shared/links.gen.mjs and shared/agents.gen.mjs work the same way). prebuild rebuilds the file on every site build, and
// tests/mcp-skills.test.mjs does not let a mismatch with the folder be committed. Run: npm run skills.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
export const SOURCE = fileURLToPath(new URL("skills/", root));
export const TARGET = fileURLToPath(new URL("shared/skills.gen.mjs", root));

/** The name from the SKILL.md frontmatter (the name line between the first "---"); no frontmatter or line — empty. */
export function frontmatterName(text) {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] || "";
  const raw = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim() || "";
  return raw.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

/** Role skills from the folder: each subfolder is a skill, by name. A folder without SKILL.md or with another name in the
 *  frontmatter fails the build: otherwise the skill would silently vanish from role cards and from MCP. */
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
