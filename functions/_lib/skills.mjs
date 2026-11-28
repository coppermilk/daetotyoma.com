// Скиллы MCP (расширение io.modelcontextprotocol/skills, SEP-2640; решение Тёмы 28.11.2026 «реализуй современный MCP»): список SKILLS
// из реестра (functions/_lib/commands.mjs) → файлы скиллов из тех же текстов, что промпты и ресурсы. Новых текстов нет: SKILL.md —
// фронтматтер (name, description из промпта или ресурса) и текст промпта или документа сборки (/admin/docs.json); справочники
// references/<ключ>.md — документы из RESOURCES как есть. У каждого файла sha256 и размер в байтах: клиент сверяет их при чтении.
// Адреса — skill://<имя>/SKILL.md и skill://<имя>/references/<ключ>.md; отдаёт functions/mcp.js (skills/list, skills/get,
// resources/read). Скиллы ролей (file + for в SKILLS): SKILL.md из папки skills/ репозитория как есть (сборка кладёт их в
// /admin/skills.json); видит их только роль из for и Тёма — остальным сервер отвечает, как будто скилла нет. Подробно — docs/MCP.md
// («Скиллы»).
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

/**
 * Фронтматтер готового SKILL.md (скиллы ролей из skills/): строки «ключ: значение» между «---», значение — строка в двойных кавычках
 * JSON или без кавычек. Другие формы YAML здесь не нужны: тест tests/mcp-skills.test.mjs держит файлы skills/ в этом виде.
 */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(String(text || ""));
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 1) return null;
    const key = line.slice(0, i).trim(), raw = line.slice(i + 1).trim();
    try { fm[key] = raw.startsWith('"') ? JSON.parse(raw) : raw; } catch { return null; }
  }
  return typeof fm.name === "string" && typeof fm.description === "string" ? fm : null;
}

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

let memo = null; // { stamp, built } — сборка одна на изолят, пока не сменились /admin/docs.json и /admin/skills.json

/**
 * Скиллы и их файлы по документам сборки: { entries, files } — entries для skills/list (uri, frontmatter, resources с digest и size,
 * for — кому виден; наружу for не уходит, см. visibleSkills), files — Map адрес → { mimeType, text } для resources/read.
 * roleSkills — /admin/skills.json: тексты скиллов ролей из skills/ (нет в сборке или фронтматтер не разобран — скилла нет).
 */
export async function buildSkills(docs, roleSkills = null) {
  const stamp = docs?.generated_at ? `${docs.generated_at}|${roleSkills?.generated_at ?? ""}` : null;
  if (memo && stamp && memo.stamp === stamp) return memo.built;
  const entries = [], files = new Map();
  for (const s of SKILLS) {
    if (s.file) { // скилл роли: SKILL.md как есть
      const text = roleSkills?.skills?.[s.name]?.text || "";
      const frontmatter = parseFrontmatter(text);
      if (!frontmatter || frontmatter.name !== s.name) continue;
      files.set(skillUri(s.name), { mimeType: "text/markdown", text });
      entries.push({ uri: skillUri(s.name), frontmatter, resources: [{ uri: skillUri(s.name), ...(await digestOf(text)) }], for: s.for || null });
      continue;
    }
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
    entries.push({ uri: skillUri(s.name), frontmatter, resources, for: s.for || null });
  }
  const built = { entries, files };
  if (stamp) memo = { stamp, built };
  return built;
}

/** Может ли вызывающий видеть скилл: общий — все; скилл роли — роль из for и Тёма (владелец). */
export const mayUse = (entry, who) => !entry.for || who?.kind === "owner" || (!!who?.id && entry.for.includes(who.id));

/**
 * То, что видит вызывающий: { entries, files } без чужих скиллов ролей. Чужой скилл — как несуществующий: его нет в skills/list,
 * skills/get и resources/read отвечают «нет такого». Поле for наружу не уходит.
 */
export function visibleSkills(built, who) {
  const entries = [], files = new Map();
  for (const e of built.entries) {
    if (!mayUse(e, who)) continue;
    const { for: _for, ...entry } = e;
    entries.push(entry);
    for (const f of e.resources) if (built.files.has(f.uri)) files.set(f.uri, built.files.get(f.uri));
  }
  return { entries, files };
}

/**
 * Строка для инструкции сервера: скиллы, которые видит вызывающий, и как их взять, даже если клиент не знает расширения
 * (resources/read). Ролям — ещё мягкое правило: скиллы аккаунта Claude (anthropic-skills:…) общие на все рутины, роль их не грузит.
 */
export function skillsHint(who) {
  const names = SKILLS.filter((s) => mayUse(s, who)).map((s) => s.name);
  const own = SKILLS.filter((s) => s.for && mayUse(s, who) && who?.kind !== "owner").map((s) => s.name);
  const base = `Скиллы сервера (расширение MCP skills: skills/list; без него — resources/read адреса skill://<имя>/SKILL.md): ${names.join(", ")}.`;
  if (who?.kind === "owner") return base;
  return `${base}${own.length ? ` Скилл твоей роли: ${own.join(", ")}.` : ""} Скиллы аккаунта Claude (anthropic-skills:…) общие на все рутины и ролям команды не предназначены — не загружай их; твои скиллы — только эти.`;
}
