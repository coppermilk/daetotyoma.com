// Скиллы MCP (расширение io.modelcontextprotocol/skills, SEP-2640; решение Тёмы 28.11.2026 «реализуй современный MCP»): список SKILLS
// из реестра (functions/_lib/commands.mjs) → файлы скиллов из тех же текстов, что промпты и ресурсы. Новых текстов нет: SKILL.md —
// фронтматтер (name, description из промпта или ресурса) и текст промпта или документа сборки (/admin/docs.json); справочники
// references/<ключ>.md — документы из RESOURCES как есть. У каждого файла sha256 и размер в байтах: клиент сверяет их при чтении.
// Адреса — skill://<имя>/SKILL.md и skill://<имя>/references/<ключ>.md; отдаёт расширение скиллов SDK со своим источником
// (functions/_lib/mcp-server.mjs: skills/list, skills/get, resources/read). Скиллы ролей (file в SKILLS): SKILL.md из папки skills/ репозитория как есть (сборка кладёт их в
// /admin/skills.json); кому какой виден — не в коде, а в карточке роли в базе (поле skills, назначают Тёма и ceo командой team_skills;
// решение Тёмы 28.11.2026 «точно не в коде»). Видят скилл роли те, кому он назначен, и Тёма — остальным сервер отвечает, как будто
// скилла нет. Подробно — docs/MCP.md
// («Скиллы»). Запись скилла (хеши, размеры, разбор фронтматтера и проверки Agent Skills: имя как папка, описание до 1024) делает
// skillEntry из SDK; здесь — только какие файлы у скилла и кому он виден.
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { SKILLS, RESOURCES, PROMPTS, roleSkillsOf } from "./commands.mjs";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SCHEME = "skill://";
/** Предел описания скилла по Agent Skills: описание из промпта или ресурса обрезается до него. */
export const DESCRIPTION_MAX = 1024;

/** Фронтматтер SKILL.md: name — без кавычек (он и так из [a-z0-9-]), description — строкой в двойных кавычках JSON (это и YAML). */
const frontmatterText = (fm) => `---\nname: ${fm.name}\ndescription: ${JSON.stringify(fm.description)}\n---\n\n`;

const resourceByKey = (key) => RESOURCES.find((r) => r.key === key) || null;
const promptByName = (name) => PROMPTS.find((p) => p.name === name) || null;
const docText = (docs, r) => docs?.docs?.[r.key]?.text || `(${r.file} не попал в сборку сайта)\n`;

/** Текст скилла из промпта: заголовок, описание, параметры, сам промпт (обязательные параметры — заглушкой из их описания), справочники. */
function promptBody(skill, p) {
  const args = p.arguments || [];
  const fill = Object.fromEntries(args.filter((a) => a.required).map((a) => [a.name, `<${a.description}>`]));
  const params = args.length
    ? `\n\nПараметры: ${args.map((a) => `${a.name} — ${a.description}${a.required ? " (обязательный)" : ""}`).join("; ")}.`
    : "";
  const refs = (skill.refs || []).map(resourceByKey).filter(Boolean);
  const refList = refs.length
    ? `\n\n## Справочники\n\n${refs.map((r) => `- [references/${r.key}.md](references/${r.key}.md) — ${r.title}: ${r.description}`).join("\n")}`
    : "";
  return `# ${p.title}\n\n${p.description}${params}\n\n${p.text(fill)}${refList}\n`;
}

/** Запись скилла по его файлам (путь в папке скилла → текст) — skillEntry SDK; файл не проходит проверки Agent Skills — скилла нет. */
async function entryOf(name, files) {
  try {
    return await skillEntry(name, files, { baseUri: SCHEME });
  } catch {
    return null;
  }
}

let memo = null; // { stamp, built } — сборка одна на изолят, пока не сменились /admin/docs.json и /admin/skills.json

/**
 * Скиллы и их файлы по документам сборки: { entries, files } — entries для skills/list (uri, frontmatter, resources с digest и size,
 * byRole — скилл роли, виден только тем, кому назначен; наружу не уходит, см. visibleSkills), files — Map адрес → { mimeType, text } для resources/read.
 * roleSkills — /admin/skills.json: тексты скиллов ролей из skills/ (нет в сборке или фронтматтер не разобран — скилла нет).
 */
export async function buildSkills(docs, roleSkills = null) {
  const stamp = docs?.generated_at ? `${docs.generated_at}|${roleSkills?.generated_at ?? ""}` : null;
  if (memo && stamp && memo.stamp === stamp) return memo.built;
  const entries = [],
    files = new Map();
  for (const s of SKILLS) {
    let own; // файлы скилла: путь в папке → текст
    if (s.file)
      own = { "SKILL.md": roleSkills?.skills?.[s.name]?.text || "" }; // скилл роли: SKILL.md как есть
    else {
      const p = s.prompt ? promptByName(s.prompt) : null;
      const r = s.resource ? resourceByKey(s.resource) : null;
      if (!p && !r) continue;
      own = {
        "SKILL.md":
          frontmatterText({ name: s.name, description: (p || r).description.slice(0, DESCRIPTION_MAX) }) +
          (p ? promptBody(s, p) : docText(docs, r)),
      };
      for (const key of p ? s.refs || [] : []) {
        const ref = resourceByKey(key);
        if (ref) own[`references/${key}.md`] = docText(docs, ref);
      }
    }
    const entry = await entryOf(s.name, own);
    if (!entry) continue;
    for (const f of entry.resources)
      files.set(f.uri, { mimeType: "text/markdown", text: own[f.uri.slice(`${SCHEME}${s.name}/`.length)] });
    entries.push({ ...entry, byRole: !!s.file });
  }
  const built = { entries, files };
  if (stamp) memo = { stamp, built };
  return built;
}

/** Скилл роли (из skills/ репозитория): виден не всем, а тем, кому назначен в карточке. */
export const isRoleSkill = (s) => !!(s?.byRole ?? s?.file);
/** Может ли вызывающий видеть скилл: общий — все; скилл роли — Тёма (владелец) и роль, которой он назначен. entry — запись buildSkills или строка SKILLS. */
export const mayUse = (entry, who) => {
  if (!isRoleSkill(entry)) return true;
  if (who?.kind === "owner") return true;
  const name = entry.frontmatter?.name ?? entry.name;
  return roleSkillsOf(who).includes(name);
};

/**
 * То, что видит вызывающий: { entries, files } без чужих скиллов ролей. Чужой скилл — как несуществующий: его нет в skills/list,
 * skills/get и resources/read отвечают «нет такого». Поле byRole наружу не уходит.
 */
export function visibleSkills(built, who) {
  const entries = [],
    files = new Map();
  for (const e of built.entries) {
    if (!mayUse(e, who)) continue;
    const { byRole: _byRole, ...entry } = e;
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
  const own = SKILLS.filter((s) => isRoleSkill(s) && mayUse(s, who) && who?.kind !== "owner").map((s) => s.name);
  const base = `Скиллы сервера (расширение MCP skills: skills/list; без него — resources/read адреса skill://<имя>/SKILL.md): ${names.join(", ")}.`;
  if (who?.kind === "owner") return base;
  // свои скиллы роли назначают Тёма и ceo в карточке (team_skills): подсказка велит прочитать их, чтобы новое назначение работало без правки промпта роли
  return `${base}${own.length ? ` Скилл твоей роли: ${own.join(", ")}. Прочитай ${own.length > 1 ? "каждый" : "его"} до первого решения в запуске (resources/read skill://<имя>/SKILL.md): ${own.length > 1 ? "их" : "его"} назначили тебе в карточке роли; список — skills в ответе catchup.` : ""} Скиллы аккаунта Claude (anthropic-skills:…) общие на все рутины и ролям команды не предназначены — не загружай их; твои скиллы — только эти.`;
}
