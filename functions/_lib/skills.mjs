// MCP skills (extension io.modelcontextprotocol/skills, SEP-2640): the SKILLS list from the registry (functions/_lib/commands.mjs) →
// skill files from the same texts as prompts and resources. No new texts: SKILL.md is the frontmatter (name, description from the
// prompt or resource) and the text of the prompt or build document (/admin/docs.json); references/<key>.md are documents from
// RESOURCES as is. Each file has sha256 and a size in bytes: the client checks them when reading.
// Addresses are skill://<name>/SKILL.md and skill://<name>/references/<key>.md; served by the SDK skills extension with our own source
// (functions/_lib/mcp-server.mjs: skills/list, skills/get, resources/read). Role skills (file in SKILLS): SKILL.md from the repository's
// skills/ folder as is (the build puts them into /admin/skills.json); who sees which is not in code but in the role card in the
// database (field skills, assigned by Tyoma and ceo with the team_skills command). A role skill is visible to those it is assigned to
// and to Tyoma — to others the server answers as if the skill did not exist. Details — docs/MCP.md («Скиллы»). The skill record
// (hashes, sizes, frontmatter parsing and Agent Skills checks: name as the folder, description up to 1024) is made by the SDK's
// skillEntry; here only which files a skill has and who sees it.
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { SKILLS, RESOURCES, PROMPTS, roleSkillsOf } from "./commands.mjs";
import { t } from "../../shared/phrases/admin.mjs";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const SCHEME = "skill://";
/** The Agent Skills limit of a skill description: a description from a prompt or resource is cut to it. */
export const DESCRIPTION_MAX = 1024;

/** SKILL.md frontmatter: name without quotes (it is [a-z0-9-] anyway), description as a JSON double-quoted string (that is YAML too). */
const frontmatterText = (fm) => `---\nname: ${fm.name}\ndescription: ${JSON.stringify(fm.description)}\n---\n\n`;

const resourceByKey = (key) => RESOURCES.find((r) => r.key === key) || null;
const promptByName = (name) => PROMPTS.find((p) => p.name === name) || null;
const docText = (docs, r) => docs?.docs?.[r.key]?.text || `${t("mcp.notInBuild", { file: r.file })}\n`;

/** Skill text from a prompt: title, description, parameters, the prompt itself (required parameters — a placeholder from their description), references. */
function promptBody(skill, p) {
  const args = p.arguments || [];
  const fill = Object.fromEntries(args.filter((a) => a.required).map((a) => [a.name, `<${a.description}>`]));
  const params = args.length
    ? `\n\n${t("skills.params", { list: args.map((a) => `${a.name} — ${a.description}${a.required ? ` ${t("skills.required")}` : ""}`).join("; ") })}`
    : "";
  const refs = (skill.refs || []).map(resourceByKey).filter(Boolean);
  const refList = refs.length
    ? `\n\n## ${t("skills.references")}\n\n${refs.map((r) => `- [references/${r.key}.md](references/${r.key}.md) — ${r.title}: ${r.description}`).join("\n")}`
    : "";
  return `# ${p.title}\n\n${p.description}${params}\n\n${p.text(fill)}${refList}\n`;
}

/** A skill record from its files (path in the skill folder → text) — the SDK's skillEntry; a file fails the Agent Skills checks — no skill. */
async function entryOf(name, files) {
  try {
    return await skillEntry(name, files, { baseUri: SCHEME });
  } catch {
    return null;
  }
}

let memo = null; // { stamp, built } — built once per isolate until /admin/docs.json and /admin/skills.json change

/**
 * Skills and their files from the build documents: { entries, files } — entries for skills/list (uri, frontmatter, resources with
 * digest and size, byRole — a role skill, visible only to those it is assigned to; never sent out, see visibleSkills), files — a Map
 * address → { mimeType, text } for resources/read. roleSkills — /admin/skills.json: role skill texts from skills/ (missing from the
 * build or frontmatter not parsed — no skill).
 */
export async function buildSkills(docs, roleSkills = null) {
  const stamp = docs?.generated_at ? `${docs.generated_at}|${roleSkills?.generated_at ?? ""}` : null;
  if (memo && stamp && memo.stamp === stamp) return memo.built;
  const entries = [],
    files = new Map();
  for (const s of SKILLS) {
    let own; // skill files: path in the folder → text
    if (s.file)
      own = { "SKILL.md": roleSkills?.skills?.[s.name]?.text || "" }; // a role skill: SKILL.md as is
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

/** A role skill (from the repository's skills/): visible not to everyone but to those it is assigned to in the card. */
export const isRoleSkill = (s) => !!(s?.byRole ?? s?.file);
/** Whether the caller may see a skill: a shared one — everyone; a role skill — Tyoma (owner) and the role it is assigned to. entry — a buildSkills record or a SKILLS row. */
export const mayUse = (entry, who) => {
  if (!isRoleSkill(entry)) return true;
  if (who?.kind === "owner") return true;
  const name = entry.frontmatter?.name ?? entry.name;
  return roleSkillsOf(who).includes(name);
};

/**
 * What the caller sees: { entries, files } without others' role skills. Someone else's skill is as if nonexistent: it is not in
 * skills/list, and skills/get and resources/read answer «no such». The byRole field is never sent out.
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
 * A line for the server instructions: the skills the caller sees and how to get them even if the client does not know the extension
 * (resources/read). For roles also a soft rule: Claude account skills (anthropic-skills:…) are shared by all routines, a role does not load them.
 */
export function skillsHint(who) {
  const names = SKILLS.filter((s) => mayUse(s, who)).map((s) => s.name);
  const own = SKILLS.filter((s) => isRoleSkill(s) && mayUse(s, who) && who?.kind !== "owner").map((s) => s.name);
  const base = t("skills.serverHtml", { names: names.join(", ") });
  if (who?.kind === "owner") return base;
  // a role's own skills are assigned by Tyoma and ceo in the card (team_skills): the hint tells the role to read them, so a new assignment works without editing the role prompt
  const mine = own.join(", ");
  const yours = own.length
    ? ` ${own.length > 1 ? t("skills.ownManyHtml", { names: mine }) : t("skills.ownOneHtml", { names: mine })}`
    : "";
  return `${base}${yours} ${t("skills.accountSkills")}`;
}
