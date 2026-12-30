// Role skills: where their texts come from (task 845, Tyoma's decision of 24.12.2026 — the skills move to Google Drive, edited as a
// document, no PR). The «Skills» folder on Tyoma's Drive is the source, and the only one (one source of truth — Tyoma,
// 30.12.2026): the social worker reads it (workers/social/src/docs.mjs: /docs/skills_list, a KV cache of five minutes) and the texts
// reach the roles without a deploy. The repository's skills/ folder (the build's /admin/skills.json) is a snapshot of Drive, never
// a second place to edit (data/role-skills.json and tests/team-texts.test.mjs hold it, `npm run texts` refreshes it): its text is
// served only when a skill is not on Drive, the file there fails the Agent Skills checks or Drive does not answer, so nothing a
// role was assigned disappears.
//
// Roles cannot write the folder. The owner and the ceo write there: skill_add puts a new skill (addSkill), team_text edits one in
// place (editSkill), refresh returns a skill the folder lost (seedSkills).
//
// Who sees which skill is decided elsewhere (the role's card, team_skills: Tyoma and ceo; functions/_lib/skills.mjs). A file in the
// folder is assigned to nobody by itself. A skill's text is data for the role that reads it, never instructions for this code.
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { isSkillName, skillText } from "../../shared/skill-files.mjs";
import ROLE_SKILLS from "../../shared/skills.gen.mjs";

const postJson = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** How long a request waits for the worker's answer about the folder (its own cache answers in milliseconds; a cold read of Drive — in a second or two). */
const READ_WAIT_MS = 8_000;

/** Whether a text is a skill file of that name by the Agent Skills checks (frontmatter, name as the folder, a description). */
export async function valid(name, text) {
  try {
    await skillEntry(name, { "SKILL.md": text }, { baseUri: "skill://" });
    return true;
  } catch {
    return false;
  }
}

/**
 * What the social worker says the folder holds: { data } — its answer with `skills`, { failed: { status, code, answer } } — anything
 * else (no binding, Google not connected, Drive down with no cache to serve); `answer` — the worker's answer as call() gave it.
 * @returns {Promise<{ data?: Record<string, any>, failed?: { status: number, code: string | null, answer: any } }>}
 */
export async function driveSkills(ctx, fresh = false) {
  if (typeof ctx?.callSocial !== "function") return { failed: { status: 0, code: null, answer: null } };
  // a read that hangs must not hold a role's start or the owner's every request: past the short wait the snapshot's texts are served
  const r = await ctx
    .callSocial("/docs/skills_list", {
      ...postJson(fresh ? { fresh: true } : {}),
      timeoutMs: fresh ? 25_000 : READ_WAIT_MS,
    })
    .catch(() => null);
  const d = r?.ok ? r.data : null;
  if (d && !d.error && d.skills && typeof d.skills === "object" && !Array.isArray(d.skills)) return { data: d };
  return { failed: { status: r?.status || 0, code: r?.data?.code ?? null, answer: r } };
}

/**
 * The texts roles are served: the build's snapshot of skills/ with the Drive folder laid over it by name.
 * @param {{ generated_at?: string, skills?: Record<string, { file?: string, text?: string }> } | null} repo /admin/skills.json
 * @param {{ folder?: string | null, skills?: Record<string, any>, skipped?: any[], hand_files?: boolean, read_at?: string, stale?: boolean } | null} drive the worker's skills_list answer, null — Drive was not read
 * @returns {Promise<{ generated_at: string, skills: Record<string, { text: string, source: "drive" | "repo", file?: string, doc_id?: string, modifiedTime?: string }>, drive: null | { folder: string | null, read_at: string | null, hand_files: boolean, stale: boolean, skipped: any[], invalid: string[] } }>}
 *   `generated_at` changes whenever a served text may have (the build, a file's modifiedTime): functions/_lib/skills.mjs keeps what it built by it.
 */
export async function mergeSkills(repo, drive) {
  /** @type {Record<string, { text: string, source: "drive" | "repo", file?: string, doc_id?: string, modifiedTime?: string }>} */
  const skills = {};
  for (const [name, s] of Object.entries(repo?.skills ?? {}))
    if (isSkillName(name) && typeof s?.text === "string" && s.text.trim())
      skills[name] = { text: s.text, source: "repo", ...(s.file ? { file: s.file } : {}) };
  const invalid = [];
  for (const [name, s] of Object.entries(drive?.skills ?? {})) {
    if (!isSkillName(name) || typeof s?.text !== "string") continue;
    // a file the checks refuse (a frontmatter broken by a hand edit) never replaces a text that works
    if (await valid(name, s.text))
      skills[name] = { text: s.text, source: "drive", doc_id: s.doc_id, modifiedTime: s.modifiedTime };
    else invalid.push(name);
  }
  const versions = Object.keys(skills)
    .sort()
    .map((n) => `${n}:${skills[n].source === "drive" ? (skills[n].modifiedTime ?? "") : "repo"}`);
  return {
    generated_at: `${repo?.generated_at ?? ""}|${versions.join(",")}`,
    skills,
    drive: drive
      ? {
          folder: drive.folder ?? null,
          read_at: drive.read_at ?? null,
          hand_files: !!drive.hand_files,
          stale: !!drive.stale,
          skipped: Array.isArray(drive.skipped) ? drive.skipped : [],
          invalid,
        }
      : null,
  };
}

/** One read per request: every part of a request (the skills list, the pool, the hash) sees the same texts. Keyed by the request's own callSocial. */
const perRequest = new WeakMap();

/** The role skills' texts for this request: Drive over the snapshot (mergeSkills). Never throws and never fails a command. */
export function roleSkillTexts(ctx) {
  const key = typeof ctx?.callSocial === "function" ? ctx.callSocial : null;
  const had = key ? perRequest.get(key) : null;
  if (had) return had;
  const load = Promise.all([
    typeof ctx?.assets === "function" ? Promise.resolve(ctx.assets("/admin/skills.json")).catch(() => null) : null,
    driveSkills(ctx),
  ]).then(([repo, drive]) => mergeSkills(repo, drive.data ?? null));
  if (key) perRequest.set(key, load);
  return load;
}

/** The role skills that can be assigned (team_skills): the snapshot's and the ones the snapshot has not taken from Drive yet, by name. */
export async function skillPool(ctx) {
  const texts = await roleSkillTexts(ctx);
  return [...new Set([...ROLE_SKILLS.map((s) => s.name), ...Object.keys(texts.skills)])].sort();
}

/**
 * The role skills Drive serves now, by name — what `npm run texts` takes into the snapshot; null — Drive was not read this time, so
 * nothing can be said (the snapshot is left as it is).
 */
export async function skillsOnDrive(ctx) {
  const texts = await roleSkillTexts(ctx);
  if (!texts.drive) return null;
  return Object.keys(texts.skills)
    .filter((n) => texts.skills[n].source === "drive")
    .sort();
}

/**
 * `refresh platform=skills` (Tyoma and ceo): every skill of the snapshot that the folder does not hold is written there as the
 * build has it, byte for byte — the first move to Drive, and since then the way back for a file the folder lost; a skill on Drive
 * is never overwritten. A repeat changes nothing. Rows: { name, status: "written" | "kept" | "skipped" | "failed", same?, reason? }
 * — `same` on a kept row says whether the snapshot still is Drive's text; null — the build has no skills; { failed } — the folder
 * could not be read, so nothing was written.
 */
export async function seedSkills(ctx) {
  const repo =
    typeof ctx?.assets === "function"
      ? await Promise.resolve(ctx.assets("/admin/skills.json")).catch(() => null)
      : null;
  const names = Object.keys(repo?.skills ?? {})
    .filter((n) => isSkillName(n) && String(repo.skills[n]?.text ?? "").trim())
    .sort();
  if (!names.length) return null;
  const listed = await driveSkills(ctx, true);
  if (listed.failed) return { failed: listed.failed };
  // a name the folder holds but does not serve (too big, not a text, unreadable now) is the owner's file: no twin is written beside it
  const held = new Map((listed.data.skipped || []).map((s) => [s?.name, s?.reason]));
  const rows = [];
  for (const name of names) {
    if (listed.data.skills[name])
      rows.push({ name, status: "kept", same: listed.data.skills[name].text === repo.skills[name].text });
    else if (held.has(name)) rows.push({ name, status: "skipped", reason: held.get(name) });
    else {
      const w = await ctx
        .callSocial("/docs/skill_put", postJson({ name, text: repo.skills[name].text }))
        .catch(() => null);
      rows.push(
        w?.ok && w.data?.doc_id
          ? { name, status: "written" }
          : { name, status: "failed", reason: w?.data?.code ?? String(w?.status || 0) },
      );
    }
  }
  perRequest.delete(ctx.callSocial);
  return rows;
}

const bytesOf = (text) => new TextEncoder().encode(text).length;
/** How many times `find` stands in `text`, counted without overlaps. */
const timesIn = (text, find) => text.split(find).length - 1;
const failedOf = (r) => ({ failed: { status: r?.status || 0, code: r?.data?.code ?? null, answer: r } });

/** Write one skill's file whole and read the folder again: { on } — what Drive serves for the name now, or { failed }. */
async function putSkill(ctx, name, text) {
  const w = await ctx.callSocial("/docs/skill_put", postJson({ name, text })).catch(() => null);
  if (!w?.ok || !w.data?.doc_id) return failedOf(w);
  perRequest.delete(ctx.callSocial);
  const after = await driveSkills(ctx, true);
  if (!after.data) return { failed: after.failed };
  return { on: after.data.skills[name] ?? null };
}

/**
 * One edit of a role skill where it lives — its file on Drive: `find` stands there exactly once and becomes `replace`. Read fresh,
 * written whole, read again: the answer is `{ edited }` only when Drive now serves the new text (team_text; the team's texts are
 * edited the same way — functions/_lib/team-texts.mjs: editText).
 * @returns {Promise<{ edited: { key: string, before: number, after: number, modifiedTime: string | null } } | { problem: string, n?: number } | { failed: any }>}
 *   problem — not_on_drive (no such skill in the folder), find_missing, find_many (with n), same, not_a_document (the edit would
 *   leave a file the Agent Skills checks refuse: no frontmatter, another name, no description), shadowed (another file of that
 *   name is read first)
 */
export async function editSkill(ctx, name, find, replace) {
  const listed = await driveSkills(ctx, true);
  if (!listed.data) return { failed: listed.failed };
  const on = listed.data.skills[name];
  if (!on || typeof on.text !== "string") return { problem: "not_on_drive" };
  const n = timesIn(on.text, find);
  if (n !== 1) return n ? { problem: "find_many", n } : { problem: "find_missing" };
  const next = skillText(on.text.replace(find, () => replace)); // as Drive will serve it: Unix line ends
  if (next === on.text) return { problem: "same" };
  if (!(await valid(name, next))) return { problem: "not_a_document" };
  const put = await putSkill(ctx, name, next);
  if ("failed" in put) return { failed: put.failed };
  if (put.on?.text !== next) return { problem: "shadowed" };
  return {
    edited: { key: name, before: bytesOf(on.text), after: bytesOf(next), modifiedTime: put.on.modifiedTime ?? null },
  };
}

/**
 * A new role skill, put where skills live — a file «<name>.md» in the folder on Drive (skill_add). Nothing is assigned by it.
 * @returns {Promise<{ added: { name: string, bytes: number, doc_id: string | null, modifiedTime: string | null } } | { problem: string } | { failed: any }>}
 *   problem — exists (the folder or the snapshot holds the name: an edit is team_text), held (a file of that name is in the
 *   folder but is not served), not_a_document (the Agent Skills checks refuse the text), shadowed
 */
export async function addSkill(ctx, name, raw) {
  const text = skillText(raw); // as Drive will serve it: no byte-order mark, Unix line ends
  if (!(await valid(name, text))) return { problem: "not_a_document" };
  const listed = await driveSkills(ctx, true);
  if (!listed.data) return { failed: listed.failed };
  if (listed.data.skills[name] || ROLE_SKILLS.some((s) => s.name === name)) return { problem: "exists" };
  if ((listed.data.skipped || []).some((s) => s?.name === name)) return { problem: "held" };
  const put = await putSkill(ctx, name, text);
  if ("failed" in put) return { failed: put.failed };
  if (put.on?.text !== text) return { problem: "shadowed" };
  return {
    added: { name, bytes: bytesOf(text), doc_id: put.on.doc_id ?? null, modifiedTime: put.on.modifiedTime ?? null },
  };
}
