// Registry commands — data actions: merging videos, the queue, links, syncs. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { cleanNames, changeDecision } from "../../../shared/sketch.mjs";
import { isFull } from "../../../shared/org.mjs";
import {
  ok,
  fromGo,
  fromSocial,
  text,
  MERGE_KEY,
  readMerge,
  clientHeaders,
  actorBody,
  agentVoter,
  linkCode,
} from "./core.mjs";
import { problem, workerFailedSaying } from "./errors.mjs";
import { spoken } from "../../../shared/phrases/refusals.mjs";
import { t } from "../../../shared/phrases/admin.mjs";
import { syncAllBriefs } from "../brief-drive.mjs";
import { seedSkills, editSkill, addSkill } from "../role-skills.mjs";
import { seedTexts, editText } from "../team-texts.mjs";
import { TEAM_TEXT_KEYS } from "../../../shared/team-texts.mjs";
import { isSkillName } from "../../../shared/skill-files.mjs";
import { SKILLS } from "./resources.mjs";

/**
 * `refresh platform=skills` (task 845): the snapshot's role skills that the «Skills» folder on Google Drive does not hold go there
 * as the build has them — the first move, and the way back for a file the folder lost; a skill on Drive is left alone, so a repeat
 * changes nothing. Tyoma and ceo.
 */
async function moveSkills(ctx) {
  if (!isFull(ctx.role)) return problem("skills_move_owner_only");
  const moved = await seedSkills(ctx);
  if (!moved) return problem("skills_move_no_build");
  if (!Array.isArray(moved)) return workerFailedSaying("social", moved.failed.answer);
  const names = (status) => moved.filter((s) => s.status === status).map((s) => s.name);
  const failed = moved.filter((s) => s.status === "failed" || s.status === "skipped");
  const differ = moved.filter((s) => s.status === "kept" && s.same === false);
  return ok({
    skills: moved,
    message: t("registry.refresh.skills", {
      n: moved.length,
      written: names("written").length,
      kept: names("kept").length,
      differ: differ.length ? t("registry.refresh.textsDiffer", { list: differ.map((s) => s.name).join(", ") }) : "",
      failed: failed.length
        ? t("registry.refresh.skillsFailed", { list: failed.map((s) => `${s.name} (${s.reason})`).join(", ") })
        : "",
    }),
  });
}

/**
 * `refresh platform=texts` (Tyoma's decision of 30.12.2026): the rules and the «where things are» reference that the texts' folder
 * on Google Drive does not hold yet go there from the build's snapshot; a text already on Drive is left alone, so a repeat changes
 * nothing and only says whether the snapshot is still what Drive holds. Tyoma and ceo.
 */
async function moveTexts(ctx) {
  if (!isFull(ctx.role)) return problem("texts_move_owner_only");
  const moved = await seedTexts(ctx);
  if (!moved) return problem("texts_move_no_build");
  if (!Array.isArray(moved)) return workerFailedSaying("social", moved.failed.answer);
  const count = (status) => moved.filter((s) => s.status === status).length;
  const failed = moved.filter((s) => s.status === "failed" || s.status === "skipped");
  const differ = moved.filter((s) => s.status === "kept" && s.same === false);
  return ok({
    texts: moved,
    message: t("registry.refresh.texts", {
      n: moved.length,
      written: count("written"),
      kept: count("kept"),
      differ: differ.length ? t("registry.refresh.textsDiffer", { list: differ.map((s) => s.key).join(", ") }) : "",
      failed: failed.length
        ? t("registry.refresh.textsFailed", { list: failed.map((s) => `${s.key} (${s.reason})`).join(", ") })
        : "",
    }),
  });
}

/** Why editText did not edit → the problem the caller reads. */
const EDIT_PROBLEMS = {
  not_on_drive: "text_edit_not_on_drive",
  find_missing: "text_edit_find_missing",
  find_many: "text_edit_find_many",
  same: "text_edit_same",
  not_a_document: "text_edit_not_a_document",
  shadowed: "text_edit_shadowed",
  protected: "text_edit_protected",
};
/** The same for a role skill, where the words differ: the folder and what makes a file a skill are other ones. */
const SKILL_EDIT_PROBLEMS = {
  not_on_drive: "skill_edit_not_on_drive",
  not_a_document: "skill_edit_not_a_skill",
  shadowed: "skill_edit_shadowed",
};
/** How much of an edit's two sides the board note quotes. */
const QUOTE_MAX = 600;
const quote = (s) => ([...s].length > QUOTE_MAX ? `${[...s].slice(0, QUOTE_MAX).join("")}…` : s);

/** The note an edit or a new file on Drive leaves on the board: who, which text, what became what. Never fails the command. */
async function driveNote(ctx, { tag, ref, body }) {
  const voter = agentVoter(ctx);
  const note = await ctx
    .callGo("/api/board", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
      body: JSON.stringify({
        board: "admin",
        kind: "note",
        tags: [tag],
        ref,
        text: body,
        ...actorBody(ctx),
        ...(voter ? { voter } : {}),
      }),
    })
    .catch(() => null);
  return note?.data?.note?.id ?? null;
}

/**
 * `team_text` (one source of truth — Tyoma, 30.12.2026): the rules, the «where things are» reference and the role skills live in
 * their files on Drive and nowhere else, so an edit that used to be a PR to docs/ or skills/ is made there — `find` once,
 * `replace`. Tyoma and ceo; the edit leaves a note on the board (who, which text, what became what), the roles read the text
 * again at their next start. `key` — team, map or a role skill's name.
 */
async function editTeamText(ctx, input) {
  if (!isFull(ctx.role)) return problem("text_edit_owner_only");
  const key = text(input.key);
  const skill = !(/** @type {readonly string[]} */ (TEAM_TEXT_KEYS).includes(key));
  if (skill && !isSkillName(key)) return problem("text_edit_key_unknown", { key });
  const find = String(input.find ?? "");
  if (!find.trim()) return problem("text_edit_find_required");
  const replace = String(input.replace ?? "");
  const r = skill
    ? await editSkill(ctx, key, find, replace)
    : await editText(ctx, /** @type {"team" | "map"} */ (key), find, replace, { byOwner: ctx.role.kind === "owner" });
  if ("failed" in r) return workerFailedSaying("social", r.failed.answer);
  if ("problem" in r) {
    const code = EDIT_PROBLEMS[r.problem];
    return problem(skill ? (SKILL_EDIT_PROBLEMS[r.problem] ?? code) : code, { key, n: r.n ?? 0 });
  }
  const note = await driveNote(ctx, {
    tag: t(skill ? "registry.team_text.tagSkill" : "registry.team_text.tag"),
    ref: `team_text:${key}:${await linkCode(`${r.edited.modifiedTime}|${find}`)}`,
    body: t(skill ? "registry.team_text.noteSkill" : "registry.team_text.note", {
      from: ctx.role.name,
      key,
      find: quote(find),
      replace: quote(replace),
    }),
  });
  return ok({ ...r.edited, note });
}

/** Why addSkill did not write → the problem the caller reads. */
const ADD_PROBLEMS = {
  exists: "skill_add_exists",
  held: "skill_add_held",
  not_a_document: "skill_add_not_a_skill",
  shadowed: "skill_add_shadowed",
};

/**
 * `skill_add` (one source of truth — Tyoma, 30.12.2026): a new role skill is a file in the «Skills» folder on Drive, not a PR to
 * skills/ — the snapshot takes it later (`npm run texts`). Tyoma and ceo; the name is free, the text passes the Agent Skills
 * checks. Nothing is assigned here (team_skills does that); the board gets a note.
 */
async function addRoleSkill(ctx, input) {
  if (!isFull(ctx.role)) return problem("skill_add_owner_only");
  const name = text(input.name).toLowerCase();
  if (!isSkillName(name)) return problem("skill_add_name_invalid");
  // a file named as a shared skill would never be served: the shared one is built from the registry
  if (SKILLS.some((s) => s.name === name)) return problem("skill_add_exists", { name });
  const body = String(input.text ?? "");
  if (!body.trim()) return problem("skill_add_text_required");
  const r = await addSkill(ctx, name, body);
  if ("failed" in r) return workerFailedSaying("social", r.failed.answer);
  if ("problem" in r) return problem(ADD_PROBLEMS[r.problem], { name });
  const note = await driveNote(ctx, {
    tag: t("registry.team_text.tagSkill"),
    ref: `skill_add:${name}:${await linkCode(`${r.added.modifiedTime}|${name}`)}`,
    body: t("registry.skill_add.note", { from: ctx.role.name, name, bytes: r.added.bytes }),
  });
  return ok({ ...r.added, note });
}

export const commands = [
  {
    name: "team_text",
    scope: "admin",
    ui: { caller: "agent" },
    schema: z.object({
      key: z.string().describe(t("fields.team_text.key")),
      find: z.string().describe(t("fields.team_text.find")),
      replace: z.string().describe(t("fields.team_text.replace")),
    }),
    run: (ctx, input = {}) => editTeamText(ctx, input),
    summary: (d) => t("registry.team_text.summary", { key: d.key, before: d.before, after: d.after }),
  },
  {
    name: "skill_add",
    scope: "admin",
    ui: { caller: "agent" },
    schema: z.object({
      name: z.string().describe(t("fields.skill_add.name")),
      text: z.string().describe(t("fields.skill_add.text")),
    }),
    run: (ctx, input = {}) => addRoleSkill(ctx, input),
    summary: (d) => t("registry.skill_add.summary", { name: d.name, bytes: d.bytes }),
  },
  {
    name: "video_merge",
    scope: "admin",
    ui: { page: "content.video" },
    schema: z.object({
      action: z.enum(["merge", "split", "remove"]),
      kind: z.enum(["merge", "split"]).describe(t("fields.video_merge.kind")).optional(),
      names: z.array(z.string()).describe(t("fields.video_merge.names")),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("merge_owner_only");
      const kv = ctx.env?.ADMIN_KV;
      if (!kv) return problem("merge_no_storage");
      const names = cleanNames(input.names);
      if (names.length < 2) return problem("merge_names_required");
      const on = input.action !== "remove",
        kind = on ? input.action : input.kind;
      if (!["merge", "split"].includes(kind)) return problem("merge_action_invalid");
      const { decisions, changed } = changeDecision(await readMerge(ctx.env), kind, names, on);
      if (changed) await kv.put(MERGE_KEY, JSON.stringify(decisions));
      return ok({ action: input.action, kind, names, changed, merge: decisions.merge, split: decisions.split });
    },
    summary: (d) =>
      d.changed
        ? d.action === "remove"
          ? t("registry.video_merge.removed", { names: d.names.join(", ") })
          : d.kind === "merge"
            ? t("registry.video_merge.merged", { names: d.names.join(", ") })
            : t("registry.video_merge.split", { names: d.names.join(", ") })
        : d.action === "remove"
          ? t("registry.video_merge.noSuch")
          : t("registry.video_merge.already"),
  },
  // ---------- autopost: the queue and the file are at the social worker (workers/social/src/autopost.mjs) ----------
  {
    name: "autopost_queue",
    scope: "read",
    ui: { page: "content.queue" },
    schema: z.object({}),
    run: async (ctx) => fromSocial(await ctx.callSocial("/autopost/queue.json")),
    summary: (d) =>
      t("registry.autopost_queue.summary", {
        ready: d.counts?.ready ?? 0,
        copying: d.counts?.copying ?? 0,
        error: d.counts?.error ?? 0,
      }),
  },
  // ---------- writing ----------
  {
    name: "create_link",
    scope: "write",
    ui: { page: "analytics.links" },
    schema: z.object({
      url: z.string().describe(t("fields.create_link.url")),
      slug: z.string().describe(t("fields.create_link.slug")).optional(),
      note: z.string().describe(t("fields.create_link.note")).optional(),
    }),
    run: (ctx, input = {}) =>
      ctx
        .callGo("/api/links", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: text(input.url),
            slug: text(input.slug) || undefined,
            note: text(input.note) || undefined,
          }),
        })
        .then(fromGo),
    summary: (d, ctx) => {
      const shown = d.short
        ? d.short.replace(/^https?:\/\//, "").replace(/\/$/, "")
        : t("registry.create_link.noAddress", { slug: d.slug });
      if (d.existing) return t("registry.create_link.existing", { link: shown });
      const canonical = d.canonical ? ` (${t("registry.create_link.canonical", { name: d.canonical })})` : "";
      return d.updated
        ? t("registry.create_link.updated", { link: shown, canonical })
        : t("registry.create_link.created", { link: shown, canonical });
    },
  },
  {
    name: "sync_links",
    scope: "write",
    ui: { page: "analytics.links" },
    schema: z.object({}),
    task: { call: () => ({ worker: "go", method: "POST", path: "/api/sync" }), finish: fromGo },
    summary: (d) => {
      const dead = Object.entries(d.feeds || {})
        .filter(([, okk]) => !okk)
        .map(([p]) => p);
      return t("registry.sync_links.summary", {
        videos: d.videos,
        created: d.created,
        updated: d.updated,
        renamed: d.renamed ? `, ${t("registry.sync_links.renamed", { n: d.renamed })}` : "",
        removed: d.removed ? `, ${t("registry.sync_links.removed", { n: d.removed })}` : "",
        dead: dead.length ? `; ${t("registry.sync_links.noFeed", { list: dead.join(", ") })}` : "",
        check: d.check?.line ? `. ${d.check.line}` : "",
      });
    },
  },
  {
    name: "refresh",
    scope: "write",
    ui: { page: "settings.connections.sources" },
    schema: z.object({
      platform: z
        .enum(["all", "tiktok", "youtube", "instagram", "pinterest", "briefs", "skills", "texts"])
        .default("all"),
    }),
    task: {
      // `briefs`, `skills` and `texts` are not feeds and no worker does them alone: the edge syncs every role's brief with its
      // file on Drive, or moves the repository's role skills or the team's texts into their folders there (local)
      call: (input) =>
        ["briefs", "skills", "texts"].includes(text(input.platform))
          ? null
          : {
              worker: "social",
              method: "POST",
              path: "/refresh",
              body: new URLSearchParams({ platform: text(input.platform) || "all" }).toString(),
              contentType: "application/x-www-form-urlencoded",
              timeoutMs: 90_000,
            },
      // Briefs ↔ Drive (task 753): Tyoma and ceo; the first run exports every brief to «_briefs/<role id>.md» (the migration), a
      // repeat changes nothing. briefs — per role: status and the brief's length before and after
      local: async (ctx, input = {}) => {
        if (text(input.platform) === "skills") return moveSkills(ctx);
        if (text(input.platform) === "texts") return moveTexts(ctx);
        if (!isFull(ctx.role)) return problem("briefs_sync_owner_only");
        const briefs = await syncAllBriefs(ctx);
        if (!briefs) return problem("briefs_sync_no_team");
        const count = (...statuses) => briefs.filter((b) => statuses.includes(b.status)).length;
        return ok({
          briefs,
          message: t("registry.refresh.briefs", {
            n: briefs.length,
            written: count("pushed", "recreated", "restored"),
            taken: count("pulled"),
            kept: count("kept", "pending", "skipped", "failed"),
          }),
        });
      },
      finish: (r) => {
        // a task of MCP brings the raw answer of the worker (its message may be coded words): the phrase, as call() gives it
        if (r.ok) return ok(spoken(r.data) || { message: t("registry.refresh.done") });
        // The worker does the work under waitUntil: even if the answer was not awaited, the result will be in the log («Feeds → Log», command feeds_log)
        if (!r.status)
          return r.error ? problem("refresh_timeout", { message: r.error }) : problem("refresh_timeout_offline");
        return workerFailedSaying("social", r);
      },
    },
    summary: (d) => d?.message || t("registry.refresh.done"),
  },
  {
    name: "traffic_sync",
    scope: "write",
    ui: { page: "settings.connections.sources" },
    schema: z.object({
      backfill: z.boolean().describe(t("fields.traffic_sync.backfill")).default(false),
    }),
    task: {
      call: (input) => ({
        worker: "go",
        method: "POST",
        path: `/api/traffic/sync${input.backfill ? "?backfill=1" : ""}`,
      }),
      finish: (r) => (r.data?.at ? ok(r.data) : fromGo(r)), // the collection passed (possibly with an error of one source — that is a result too)
    },
    summary: (d) =>
      `${
        d.ok
          ? d.backfill
            ? t("registry.traffic_sync.doneAll", { zone: d.zone ?? 0, rum: d.rum ?? 0, days: d.days })
            : t("registry.traffic_sync.done", { zone: d.zone ?? 0, rum: d.rum ?? 0, days: d.days })
          : t("registry.traffic_sync.failed", { error: d.error || t("registry.traffic_sync.unknown"), days: d.days })
      }${d.warning ? ` — ${t("registry.traffic_sync.warning", { warning: d.warning?.error ?? d.warning })}` : ""}`,
  },
];
