// Role skills on Google Drive (task 845, Tyoma's decision of 24.12.2026): the one description of what a skill file is — the same
// for the social worker that reads the «Skills» folder (workers/social/src/docs.mjs: /docs/skills_list, /docs/skill_put) and for
// the site's registry that serves the texts to roles (functions/_lib/role-skills.mjs). No imports: both sides bundle it.

/** A skill's name: lower-case latin letters, digits and single hyphens — the Agent Skills shape, also the file's name on Drive. */
export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
/**
 * The most one SKILL.md may weigh. The task named 3 KB, but the doctrines already in skills/ weigh 4–64 KB (29.12.2026), so that
 * figure would refuse every one of them; the limit is twice the largest and still keeps the whole folder within one KV value.
 */
export const SKILL_FILE_BYTES = 128 * 1024;
/** How many skills the folder may hold: every one costs a Drive read each time the cache is rebuilt. */
export const SKILLS_MAX = 40;
/** How long the worker serves the folder from its cache before it reads Drive again. */
export const SKILLS_CACHE_MS = 5 * 60_000;
/** The file a skill's own subfolder holds: «<name>/SKILL.md». */
export const SKILL_FILE = "SKILL.md";

/** Whether a string can name a skill. */
export const isSkillName = (v) => typeof v === "string" && v.length <= SKILL_NAME_MAX && SKILL_NAME_RE.test(v);

/** The skill a Drive entry stands for by its name alone: «<name>.md», a Google document or a folder called «<name>»; anything else — null. */
export function skillNameOf(fileName) {
  const name = String(fileName ?? "")
    .trim()
    .replace(/\.md$/i, "");
  return isSkillName(name) ? name : null;
}

/** A skill's text as it is served: no byte-order mark (a Google document's export starts with one) and Unix line ends. */
export const skillText = (raw) =>
  String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");

/** Bytes of a text in UTF-8. */
export const bytesOf = (text) => new TextEncoder().encode(String(text ?? "")).length;
