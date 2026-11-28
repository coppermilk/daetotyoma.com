// Скиллы MCP (расширение io.modelcontextprotocol/skills, SEP-2640; решение Тёмы 28.11.2026 «реализуй современный MCP»): список SKILLS
// из реестра (functions/_lib/commands.mjs) → файлы скиллов из тех же текстов, что промпты и ресурсы. Новых текстов нет: SKILL.md —
// фронтматтер (name, description из промпта или ресурса) и текст промпта или документа сборки (/admin/docs.json); справочники
// references/<ключ>.md — документы из RESOURCES как есть. У каждого файла sha256 и размер в байтах: клиент сверяет их при чтении.
// Адреса — skill://<имя>/SKILL.md и skill://<имя>/references/<ключ>.md; отдаёт functions/mcp.js (skills/list, skills/get,
// resources/read). Подробно — docs/MCP.md («Скиллы»).
import { SKILLS, RESOURCES, PROMPTS } from "./commands.mjs";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SCHEME = "skill://";
/** Имя скилла по Agent Skills: строчные латинские буквы, цифры и одиночные дефисы, до 64 знаков. */
export const NAME_RE = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DESCRIPTION_MAX = 1024;

export const isSkillUri = (uri) => String(uri || "").startsWith(SCHEME);
const skillUri = (name) => `${SCHEME}${name}/SKILL.md`;
const refUri = (name, key) => `${SCHEME}${name}/references/${key}.md`;

/** Фронтматтер SKILL.md: name — без кавычек (он и так из [a-z0-9-]), description — строкой в двойных кавычках JSON (это и YAML). */
const frontmatterText = (fm) => `---\nname: ${fm.name}\ndescription: ${JSON.stringify(fm.description)}\n---\n\n`;

const resourceByKey = (key) => RESOURCES.find((r) => r.key === key) || null;
const promptByName = (name) => PROMPTS.find((p) => p.name === name) || null;
const docText = (docs, r) => docs?.docs?.[r.key]?.text || `(${r.file} не попал в сборку сайта)\n`;

/** Текст скилла из промпта: заголовок, описание, параметры, сам промпт (обязательные параметры — заглушкой из их описания), справочники. */
function promptBody(skill, p) {
  const args = p.arguments || [];
  const fill = Object.fromEntries(args.filter((a) => a.required).map((a) => [a.name, `<${a.description}>`]));
  const params = args.length ? `\n\nПараметры: ${args.map((a) => `${a.name} — ${a.description}${a.required ? " (обязательный)" : ""}`).join("; ")}.` : "";
  const refs = (skill.refs || []).map(resourceByKey).filter(Boolean);
  const refList = refs.length ? `\n\n## Справочники\n\n${refs.map((r) => `- [references/${r.key}.md](references/${r.key}.md) — ${r.title}: ${r.description}`).join("\n")}` : "";
  return `# ${p.title}\n\n${p.description}${params}\n\n${p.text(fill)}${refList}\n`;
}

const encoder = new TextEncoder();
async function digestOf(text) {
  const bytes = encoder.encode(text);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { digest: `sha256:${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`, size: bytes.length };
}

let memo = null; // { stamp, built } — сборка одна на изолят, пока не сменился /admin/docs.json

/**
 * Скиллы и их файлы по документам сборки: { entries, files } — entries для skills/list (uri, frontmatter, resources с digest и size),
 * files — Map адрес → { mimeType, text } для resources/read.
 */
export async function buildSkills(docs) {
  const stamp = docs?.generated_at ?? null;
  if (memo && stamp && memo.stamp === stamp) return memo.built;
  const entries = [], files = new Map();
  for (const s of SKILLS) {
    const p = s.prompt ? promptByName(s.prompt) : null;
    const r = s.resource ? resourceByKey(s.resource) : null;
    if (!p && !r) continue;
    const frontmatter = { name: s.name, description: (p || r).description.slice(0, DESCRIPTION_MAX) };
    const own = [[skillUri(s.name), frontmatterText(frontmatter) + (p ? promptBody(s, p) : docText(docs, r))]];
    for (const key of p ? s.refs || [] : []) { const ref = resourceByKey(key); if (ref) own.push([refUri(s.name, key), docText(docs, ref)]); }
    const resources = [];
    for (const [uri, text] of own) {
      files.set(uri, { mimeType: "text/markdown", text });
      resources.push({ uri, ...(await digestOf(text)) });
    }
    entries.push({ uri: skillUri(s.name), frontmatter, resources });
  }
  const built = { entries, files };
  if (stamp) memo = { stamp, built };
  return built;
}

/** Строка для инструкции сервера: какие скиллы есть и как их взять, даже если клиент не знает расширения (resources/read). */
export function skillsHint() {
  const names = SKILLS.map((s) => s.name);
  return `Скиллы сервера (расширение MCP skills: skills/list; без него — resources/read адреса skill://<имя>/SKILL.md): ${names.join(", ")}.`;
}
