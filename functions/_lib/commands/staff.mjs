// Registry commands — staff: hiring, departments, role state and card, competitors, skills, wake. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { isFull, isService } from "../../../shared/org.mjs";
import { wakeRows } from "../wake.mjs";
import { agentForRole, modelAllowed } from "../../../shared/agent-registry.mjs";
import { COMPETITORS_NOTE } from "../competitors.mjs";
import { ok, fromGo, text, viennaIso, lower, clientHeaders, actorBody, roleOk, linkCode, agentVoter } from "./core.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";
import { skillPool } from "../role-skills.mjs";
import { syncBrief, pushBrief, driveAnswer } from "../brief-drive.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

/** A brief edit is applied at once and the board note carries only a short diff, so the text limit is the worker's own
 *  (BRIEF_MAX in workers/go/src/team.mjs; tests/brief-propose.test.mjs keeps the two equal). The reason goes into the note. */
export const BRIEF_PROPOSE = { textMax: 12000, reasonMax: 400 };

/** A skill proposal: the draft SKILL.md lives in the note to ceo (up to 4000 characters per note) and in KV; name, text and reason share this budget. */
export const SKILL_PROPOSE = { textMax: 2800, reasonMax: 300, nameRe: /^[a-z0-9][a-z0-9-]{1,39}$/, ttl: 60 * 86_400 };

/** The nearest ceo above a role (up to 5 steps up the chain), or null. */
async function ceoAbove(ctx, role) {
  if (role.kind === "ceo") return role.id;
  let up = (await ctx.callGo(`/api/team/${encodeURIComponent(role.id)}`)).data?.role?.reports_to;
  for (let step = 0; step < 5 && up; step++) {
    const r = (await ctx.callGo(`/api/team/${encodeURIComponent(up)}`)).data?.role;
    if (!r || r.kind === "owner" || r.kind === "human") return null;
    if (r.kind === "ceo") return r.id;
    up = r.reports_to;
  }
  return null;
}

/** Whom to notify about a brief edit: the target's boss and the nearest ceo above it (no repeats; Tyoma reads the brief history himself). */
async function briefWatchers(ctx, role) {
  const found = [];
  let up = role.reports_to;
  for (let step = 0; step < 5 && up; step++) {
    const r = (await ctx.callGo(`/api/team/${encodeURIComponent(up)}`)).data?.role;
    if (!r || r.kind === "owner" || r.kind === "human") break;
    if (!found.includes(r.id) && (step === 0 || r.kind === "ceo")) found.push(r.id);
    if (r.kind === "ceo") break;
    up = r.reports_to;
  }
  return found;
}

/** A short brief diff: how many characters and which lines were removed and added (up to 6 of each, 160 characters each). */
export function briefDiff(before, after) {
  const lines = (s) =>
    s
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const cut = (l) => ([...l].length > 160 ? `${[...l].slice(0, 160).join("")}…` : l);
  const old = lines(before);
  const now = lines(after);
  const gone = old.filter((l) => !now.includes(l));
  const added = now.filter((l) => !old.includes(l));
  const part = (sign, rows) =>
    rows
      .slice(0, 6)
      .map((l) => `${sign} ${cut(l)}`)
      .concat(rows.length > 6 ? [`${sign} ${t("registry.brief_propose.diffMore", { n: rows.length - 6 })}`] : []);
  return [
    t("registry.brief_propose.diffHead", { from: [...before].length, to: [...after].length }),
    ...part("−", gone),
    ...part("+", added),
  ].join("\n");
}

export const commands = [
  {
    name: "team_hire",
    scope: "admin",
    ui: { page: "team.staff" },
    schema: z.object({
      id: z.string(),
      name: z.string(),
      reports_to: z.string().default("admin"),
      dept: z.string().describe(t("fields.deptId")).optional(),
      phase: z.literal([1, 2, 3]).optional(),
      mode: z.enum(["agent", "human", "mixed"]).default("agent"),
      leads: z.boolean().default(false),
      controls: z.boolean().default(false),
      service: z.boolean().default(false),
      kind: z
        .enum(["worker", "lead", "ceo", "controller", "service", "human"])
        .describe(t("fields.team_hire.kind"))
        .optional(),
      planned: z.boolean().default(false),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("hire_owner_only");
      const r = await ctx.callGo("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, by: ctx.role.name }),
      });
      return r.data?.role ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.team_hire.summary", {
        state: d.role.state === "planned" ? t("registry.team_hire.planned") : t("registry.team_hire.hired"),
        name: d.role.name,
        id: d.role.id,
        token: d.token ? `, ${t("registry.team_state.token")}` : "",
      }),
  },
  {
    name: "team_dept",
    scope: "admin",
    ui: { page: "team.staff", danger: true },
    schema: z.object({
      action: z.enum(["add", "update", "remove"]),
      id: z.string().optional(),
      name: z.string().optional(),
      note: z.string().optional(),
      sort: z.int().optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("depts_owner_only");
      const id = String(input.id || "")
        .trim()
        .toLowerCase();
      if (input.action !== "add" && !/^[a-z][a-z0-9_-]{1,31}$/.test(id)) return problem("dept_id_latin");
      const r =
        input.action === "add"
          ? await ctx.callGo("/api/team/depts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id, name: input.name, note: input.note, sort: input.sort }),
            })
          : input.action === "remove"
            ? await ctx.callGo(`/api/team/depts/${id}`, { method: "DELETE" })
            : await ctx.callGo(`/api/team/depts/${id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: input.name, note: input.note, sort: input.sort }),
              });
      return r.ok && r.data && !r.data.error ? ok(r.data) : workerError("go", r);
    },
    confirm: (input) =>
      input.action === "remove"
        ? t("registry.team_dept.confirm", {
            id: String(input.id || "")
              .trim()
              .toLowerCase(),
          })
        : null,
    summary: (d) =>
      d.removed
        ? t("registry.team_dept.removed", { id: d.removed })
        : t("registry.team_dept.saved", { name: d.dept.name, id: d.dept.id }),
  },
  {
    name: "team_state",
    scope: "write",
    ui: { page: "team.staff", danger: true },
    schema: z.object({
      id: z.string().describe(t("fields.roleId")),
      action: z.enum(["activate", "pause", "resume", "fire", "rotate", "remove"]),
      note: z.string().describe(t("fields.team_state.note")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const id = String(input.id || "")
        .trim()
        .toLowerCase();
      if (!/^[a-z][a-z0-9_-]{1,31}$/.test(id)) return problem("role_id_latin");
      const r = await ctx.callGo(`/api/team/${id}/${input.action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: input.note, ...actorBody(ctx) }),
      });
      return r.data?.role ? ok(r.data) : workerError("go", r);
    },
    confirm: (input) => {
      const id = String(input.id || "")
        .trim()
        .toLowerCase();
      if (input.action === "fire") return t("registry.team_state.fire", { id });
      if (input.action === "remove") return t("registry.team_state.remove", { id });
      if (input.action === "rotate") return t("registry.team_state.rotate", { id });
      return null;
    },
    summary: (d) =>
      d.role.removed
        ? t("registry.team_state.removed", { name: d.role.name })
        : `${d.role.name}: ${d.role.state}${d.token ? `, ${t("registry.team_state.token")}` : ""}${d.owner_task ? `, ${t("registry.team_state.ownerTask", { no: d.owner_task.task_no })}` : ""}${d.owner_task_error ? `, ${t("registry.team_state.ownerTaskFailed", { error: d.owner_task_error.error })}` : ""}${d.moved?.length ? `, ${t("registry.team_state.moved", { count: d.moved.length, to: d.moved_to })}` : ""}`,
  },
  {
    name: "team_limit",
    scope: "admin",
    ui: { page: "team.spend" },
    schema: z.object({
      five_hour: z.union([z.number(), z.string()]).describe(t("fields.team_limit.five_hour")).optional(),
      five_hour_stop_pct: z
        .union([z.number(), z.string()])
        .describe(t("fields.team_limit.five_hour_stop_pct"))
        .optional(),
      five_hour_resets: z.string().describe(t("fields.team_limit.five_hour_resets")).optional(),
      seven_day: z.union([z.number(), z.string()]).describe(t("fields.team_limit.seven_day")).optional(),
      seven_day_stop_pct: z
        .union([z.number(), z.string()])
        .describe(t("fields.team_limit.seven_day_stop_pct"))
        .optional(),
      seven_day_weekday: z.int().min(0).max(6).describe(t("fields.team_limit.seven_day_weekday")).optional(),
      seven_day_time: z.string().describe(t("fields.team_limit.seven_day_time")).optional(),
      gateway_cap_usd: z.union([z.number(), z.string()]).describe(t("fields.team_limit.gateway_cap_usd")).optional(),
      gateway_stop_pct: z.union([z.number(), z.string()]).describe(t("fields.team_limit.gateway_stop_pct")).optional(),
      stop_all: z.boolean().describe(t("fields.team_limit.stop_all")).optional(),
      src: z.enum(["manual", "status"]).describe(t("fields.team_limit.src")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("limit_owner_only");
      const keys = [
        "five_hour",
        "five_hour_stop_pct",
        "five_hour_resets",
        "seven_day",
        "seven_day_stop_pct",
        "seven_day_weekday",
        "seven_day_time",
        "gateway_cap_usd",
        "gateway_stop_pct",
        "stop_all",
        "src",
      ];
      const body = Object.fromEntries(
        keys
          .filter((k) => input[k] !== undefined)
          .map((k) => [k, k === "five_hour_resets" ? viennaIso(input[k]) : input[k]]),
      );
      const r = Object.keys(body).length
        ? await ctx.callGo("/api/limit", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, by: ctx.role.name || "admin" }),
          })
        : await ctx.callGo("/api/limit");
      if (r.status === 404 && r.data?.error === "not found") return problem("route_unknown", { path: "/api/limit" });
      return fromGo(r);
    },
    summary: (d) =>
      d.stop
        ? t("registry.team_limit.stopped", {
            reason:
              d.stop.reason === "all"
                ? t("registry.team_limit.all")
                : d.stop.reason === "five_hour"
                  ? t("registry.team_limit.fiveHour")
                  : d.stop.reason === "gateway"
                    ? t("registry.team_limit.gateway")
                    : t("registry.team_limit.week"),
            until: d.stop.resets_at
              ? `, ${t("registry.team_limit.until", { at: new Date(d.stop.resets_at).toISOString() })}`
              : "",
          })
        : t("registry.team_limit.running", { pct: d.stop_pct }),
  },
  {
    name: "team_update",
    scope: "admin",
    ui: { page: "team.staff" },
    schema: z.object({
      id: z.string(),
      name: z.string().optional(),
      reports_to: z.string().optional(),
      dept: z.string().describe(t("fields.deptId")).optional(),
      phase: z.literal([1, 2, 3]).optional(),
      mode: z.enum(["agent", "human", "mixed"]).optional(),
      leads: z.boolean().optional(),
      controls: z.boolean().optional(),
      service: z.boolean().optional(),
      kind: z.enum(["worker", "lead", "ceo", "controller", "service", "human"]).optional(),
      routine: z.string().describe(t("fields.team_update.routine")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("role_card_owner_only");
      const id = String(input.id || "")
        .trim()
        .toLowerCase();
      const r = await ctx.callGo(`/api/team/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return r.data?.role ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.team_update.summary", { name: d.role.name }),
  },
  {
    name: "role_brief",
    scope: "read",
    ui: { page: "team.staff" },
    schema: z.object({ id: z.string().describe(t("fields.role_brief.id")).optional() }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const id = text(input.id).toLowerCase() || ctx.role.id;
      const r = await ctx.callGo(`/api/team/${encodeURIComponent(id)}/brief`);
      if (!r.ok) return workerError("go", r);
      const own = isFull(ctx.role) || id === ctx.role.id;
      // drive — the brief's source file on Google Drive: its id, the file's time at the last sync, whether the mirror is ahead of it
      // (pending) and the last incident of a sync (note, note_at)
      return ok({
        role: id,
        brief: r.data.brief,
        ...(own ? { history: r.data.history || [] } : {}),
        ...(own && r.data.drive ? { drive: r.data.drive } : {}),
      });
    },
    summary: (d) =>
      d.brief?.text
        ? t("registry.role_brief.summary", {
            role: d.role,
            chars: [...d.brief.text].length,
            by: d.brief.by || "—",
            at: d.brief.at || "—",
          })
        : t("registry.role_brief.none", { role: d.role }),
  },
  {
    name: "competitors",
    scope: "read",
    ui: { page: "team.docs.competitors" },
    schema: z.object({}),
    run: async (ctx) => {
      const no = roleOk(ctx);
      if (no) return no;
      const r = await ctx.callGo("/api/competitors");
      return r.ok && Array.isArray(r.data?.cards) ? ok({ ...r.data, note: COMPETITORS_NOTE }) : workerError("go", r);
    },
    summary: (d) =>
      d.cards.length
        ? t("registry.competitors.summary", { count: d.cards.length, names: d.cards.map((c) => c.name).join(", ") })
        : t("registry.competitors.none"),
  },
  {
    name: "competitor",
    scope: "read",
    ui: { page: "team.docs.competitors" },
    schema: z.object({ id: z.string().describe(t("fields.competitor.id")) }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const id = lower(input.id);
      if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) return problem("competitor_id_invalid");
      const r = await ctx.callGo(`/api/competitors/${id}`);
      return r.ok && r.data?.card ? ok({ ...r.data, note: COMPETITORS_NOTE }) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.competitor.summary", {
        name: d.card.name,
        count: d.card.strengths.length,
        author: d.card.author_name,
      }),
  },
  {
    name: "competitor_set",
    scope: "write",
    ui: { page: "team.docs.competitors" },
    schema: z.object({
      id: z.string().describe(t("fields.competitor_set.id")).optional(),
      name: z.string().optional(),
      tiktok: z.string().optional(),
      telegram: z.string().optional(),
      site: z.string().optional(),
      strengths: z.array(z.string()).describe(t("fields.competitor_set.strengths")).optional(),
      borrow: z.string().describe(t("fields.competitor_set.borrow")).optional(),
      example_url: z.string().describe(t("fields.competitor_set.example_url")).optional(),
      example_opened: z.string().describe(t("fields.competitor_set.example_opened")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      if (!text(input.id) && !text(input.name)) return problem("competitor_id_or_name");
      const r = await ctx.callGo("/api/competitors", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
        body: JSON.stringify({ ...input, ...actorBody(ctx) }),
      });
      return r.ok && r.data?.card
        ? ok({ ...r.data, code: r.status })
        : workerError("go", r, { ...(r.data || {}), code: r.status || 502 });
    },
    summary: (d) =>
      d.created
        ? t("registry.competitor_set.created", {
            name: d.card.name,
            id: d.card.id,
            count: d.card.strengths.length,
            author: d.card.author_name,
          })
        : t("registry.competitor_set.updated", {
            name: d.card.name,
            id: d.card.id,
            count: d.card.strengths.length,
            author: d.card.author_name,
          }),
  },
  {
    name: "team_brief",
    scope: "admin",
    ui: { page: "team.staff" },
    schema: z.object({
      id: z.string().describe(t("fields.roleId")),
      text: z.string().describe(t("fields.team_brief.text")),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("brief_owner_only");
      const id = text(input.id).toLowerCase();
      if (!id) return problem("brief_id_required");
      // the brief's source is its file on Drive (task 753): an edit of the owner there is taken into the mirror first, so it lands
      // in the history instead of being overwritten unseen; then the mirror is written, then the file
      await syncBrief(ctx, id, { writing: true });
      const r = await ctx.callGo(`/api/team/${encodeURIComponent(id)}/brief`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: String(input.text ?? ""), ...actorBody(ctx) }),
      });
      if (!r.data?.role) return workerError("go", r);
      // a file that could not be written does not undo the edit: the mirror is saved, the answer carries a warning, the next sync writes the file
      return ok({ ...r.data, ...driveAnswer(await pushBrief(ctx, id, r.data.brief?.text ?? "")) });
    },
    summary: (d) =>
      `${d.role.name}: ${d.unchanged ? t("registry.team_brief.same") : d.brief?.text ? t("registry.team_brief.written", { chars: [...d.brief.text].length }) : t("registry.team_brief.removed")}${d.warning ? ` — ${d.warning}` : ""}`,
  },
  {
    // A brief edit without waiting: a role writes its own brief and the brief of a direct subordinate itself (the go worker checks the
    // same rule — mayEditBrief), the previous version goes to history. The target's boss and ceo get a notification note (kind=note,
    // without the «заявка» tag): who, what changed, the reason. ceo edits its own brief through team_brief.
    name: "brief_propose",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({
      role_id: z.string().describe(t("fields.brief_propose.role_id")),
      text: z.string().describe(t("fields.brief_propose.text")),
      reason: z.string().describe(t("fields.brief_propose.reason")),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      if (isFull(ctx.role)) return problem("brief_propose_use_team_brief");
      const id = lower(input.role_id) || ctx.role.id;
      const body = text(input.text);
      const reason = text(input.reason);
      if (!body) return problem("brief_propose_text_required");
      if ([...body].length > BRIEF_PROPOSE.textMax)
        return problem("brief_propose_text_long", { max: BRIEF_PROPOSE.textMax, got: [...body].length });
      if (!reason) return problem("brief_propose_reason_required");
      if ([...reason].length > BRIEF_PROPOSE.reasonMax)
        return problem("brief_propose_reason_long", { max: BRIEF_PROPOSE.reasonMax, got: [...reason].length });
      const target = await ctx.callGo(`/api/team/${encodeURIComponent(id)}`);
      if (!target.data?.role) return workerError("go", target);
      const role = target.data.role;
      if (["owner", "human"].includes(role.kind) || isService(role) || role.state === "fired")
        return problem("brief_propose_no_brief", { role: role.name });
      if (role.kind === "ceo") return problem("brief_propose_ceo", { role: role.name });
      if (role.id !== ctx.role.id && role.reports_to !== ctx.role.id)
        return problem("brief_propose_not_yours", { role: role.name });
      await syncBrief(ctx, id, { writing: true }); // the owner's edit of the file on Drive first (see team_brief)
      const cur = await ctx.callGo(`/api/team/${encodeURIComponent(id)}/brief`);
      if (!cur.ok) return workerError("go", cur);
      const before = cur.data?.brief?.text ?? "";
      if (before === body) return problem("brief_propose_same", { role: role.name });
      const saved = await ctx.callGo(`/api/team/${encodeURIComponent(id)}/brief`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: body, ...actorBody(ctx) }),
      });
      if (!saved.data?.role || !saved.data?.brief) return workerError("go", saved);
      const pushed = await pushBrief(ctx, id, saved.data.brief.text);
      const notified = [];
      for (const to of await briefWatchers(ctx, role)) {
        if (to === ctx.role.id) continue;
        const note = await ctx.callGo("/api/board", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
          body: JSON.stringify({
            board: "admin",
            kind: "note",
            tags: [t("registry.brief_propose.tagBrief"), t("registry.brief_propose.tagFor", { id: to })],
            ref: `brief_applied:${id}:${to}:${await linkCode(body)}`,
            text: t("registry.brief_propose.applied", {
              to,
              from: ctx.role.name,
              role: role.id,
              reason,
              diff: briefDiff(before, body),
            }),
            ...actorBody(ctx),
            ...(agentVoter(ctx) ? { voter: agentVoter(ctx) } : {}),
          }),
        });
        if (note.data?.note) notified.push(to);
      }
      return ok({ role: role.id, brief: saved.data.brief, notified, code: 200, ...driveAnswer(pushed) });
    },
    summary: (d) =>
      `${t("registry.brief_propose.summary", {
        role: d.role,
        chars: [...d.brief.text].length,
        notified: d.notified.length ? d.notified.join(", ") : "—",
      })}${d.warning ? ` — ${d.warning}` : ""}`,
  },
  {
    // A skill proposal: a role cannot assign skills to itself (team_skills — Tyoma and ceo), so it hands ceo a ready draft: a request
    // note (a question with the request tag) with the path skills/<name>/SKILL.md and the draft text, plus the draft in KV (skill:draft:<role>:<name>).
    // The draft is data, not instructions: nothing is written to skills/ and nothing is assigned here — a worker opens the PR from the note.
    name: "skill_propose",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({
      name: z.string().describe(t("fields.skill_propose.name")),
      text: z.string().describe(t("fields.skill_propose.text")),
      reason: z.string().describe(t("fields.skill_propose.reason")),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const name = lower(input.name);
      const body = String(input.text ?? "").trim();
      const reason = text(input.reason);
      if (!SKILL_PROPOSE.nameRe.test(name)) return problem("skill_propose_name_invalid");
      if ((await skillPool(ctx)).includes(name)) return problem("skill_propose_exists", { name });
      if (!body) return problem("skill_propose_text_required");
      if ([...body].length > SKILL_PROPOSE.textMax)
        return problem("skill_propose_text_long", { max: SKILL_PROPOSE.textMax, got: [...body].length });
      if (!reason) return problem("skill_propose_reason_required");
      if ([...reason].length > SKILL_PROPOSE.reasonMax)
        return problem("skill_propose_reason_long", { max: SKILL_PROPOSE.reasonMax, got: [...reason].length });
      const kv = ctx.env?.ADMIN_KV;
      if (!kv) return problem("skill_propose_no_storage");
      const ceo = await ceoAbove(ctx, ctx.role);
      if (!ceo) return problem("skill_propose_no_ceo");
      const key = `skill:draft:${ctx.role.id}:${name}`;
      await kv.put(key, JSON.stringify({ name, text: body, reason, by: ctx.role.id, at: new Date().toISOString() }), {
        expirationTtl: SKILL_PROPOSE.ttl,
      });
      const note = await ctx.callGo("/api/board", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
        body: JSON.stringify({
          board: "admin",
          kind: "question",
          tags: [t("registry.skill_propose.tagRequest"), t("registry.skill_propose.tagFor", { id: ceo })],
          ref: `skill_propose:${ctx.role.id}:${name}:${await linkCode(body)}`,
          text: t("registry.skill_propose.note", {
            ceo,
            from: ctx.role.name,
            role: ctx.role.id,
            name,
            reason,
            text: body,
          }),
          ...actorBody(ctx),
          ...(agentVoter(ctx) ? { voter: agentVoter(ctx) } : {}),
        }),
      });
      if (!note.data?.note) {
        await kv.delete(key);
        return workerError("go", note);
      }
      return ok({ name, path: `skills/${name}/SKILL.md`, ceo, key, note_id: note.data.note.id, code: 200 });
    },
    summary: (d) => t("registry.skill_propose.summary", { name: d.name, ceo: d.ceo, path: d.path }),
  },
  {
    name: "team_skills",
    scope: "write",
    ui: { page: "team.staff" },
    schema: z.object({
      id: z.string().describe(t("fields.roleId")),
      skills: z.array(z.string()).describe(t("fields.team_skills.skills")),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const id = text(input.id).toLowerCase();
      if (!id) return problem("skills_id_required");
      const names = [
        ...new Set(
          (Array.isArray(input.skills) ? input.skills : String(input.skills ?? "").split(","))
            .map((x) => text(x).toLowerCase())
            .filter(Boolean),
        ),
      ];
      const pool = await skillPool(ctx),
        unknown = names.filter((n) => !pool.includes(n));
      if (unknown.length) return problem("skills_unknown", { unknown: unknown.join(", "), pool: pool.join(", ") });
      const r = await ctx.callGo(`/api/team/${encodeURIComponent(id)}/skills`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skills: names, ...actorBody(ctx) }),
      });
      return r.data?.role ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.team_skills.summary", {
        name: d.role.name,
        skills: d.role.skills.length ? d.role.skills.join(", ") : t("registry.team_skills.none"),
      }),
  },
  {
    name: "team_wake",
    scope: "write",
    ui: { page: "team.staff" },
    schema: z.object({
      id: z.string().describe(t("fields.roleId")),
      cron: z.string().describe(t("fields.team_wake.cron")).optional(),
      model: z.string().describe(t("fields.team_wake.model")).optional(),
      model_ok: z.boolean().describe(t("fields.team_wake.model_ok")).optional(),
      reason: z.string().describe(t("fields.team_wake.reason")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const id = text(input.id).toLowerCase();
      if (!id) return problem("wake_id_required");
      /** @type {Record<string, any>} */
      const body = { ...actorBody(ctx) };
      for (const k of ["cron", "model", "reason"])
        if (input[k] !== undefined && input[k] !== null) body[k] = String(input[k]);
      if (input.model_ok === true || input.model_ok === "true" || input.model_ok === "1") body.model_ok = true;
      if (body.cron === undefined && body.model === undefined && !body.model_ok)
        return problem("wake_nothing_to_change");
      // An agent in GitHub Actions: the runner reads the model from the card itself, no click in a routine is needed. Only the agent's
      // models list (.github/agents.json, edited by PR) or «default» (empty) can be chosen. The server sets the flag by the list, not the caller.
      const agent = agentForRole(id);
      if (agent && body.model !== undefined) {
        if (!modelAllowed(agent, body.model.trim()))
          return agent.models.length
            ? problem("model_not_allowed", { model: body.model, models: agent.models.join(", ") })
            : problem("model_not_allowed_empty", { model: body.model });
        body.applied = true;
      }
      const r = await ctx.callGo(`/api/team/${encodeURIComponent(id)}/wake`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return r.data?.role ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      `${t("registry.team_wake.summary", { name: d.role.name, cron: d.role.wake_cron || t("registry.team_wake.noCron"), model: d.role.model || t("registry.team_wake.noModel") })}${d.role.model_waits ? ` (${t("registry.team_wake.waits")})` : ""}${d.owner_task ? `, ${t("registry.team_state.ownerTask", { no: d.owner_task.task_no })}` : ""}${d.owner_task_error ? `, ${t("registry.team_state.ownerTaskFailed", { error: d.owner_task_error.error })}` : ""}${d.model_note_error ? `, ${t("registry.team_wake.noteFailed", { error: d.model_note_error.error })}` : ""}`,
  },
  {
    name: "wake",
    scope: "admin",
    ui: { page: "team.staff" },
    schema: z.object({
      id: z.string().describe(t("fields.wake.id")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const only = String(input.id || "")
        .trim()
        .toLowerCase();
      const [t, w] = await Promise.all([ctx.callGo("/api/team?days=30"), ctx.callGo("/api/wake")]);
      if (!t.ok)
        return t.status === 404 ? problem("route_unknown", { path: "/api/team" }, t.data) : workerFailed("go", t);
      const wake = w.ok && w.data && !w.data.error ? w.data : null; // no answer — token signs are «unknown», the rest is visible
      const rows = wakeRows({ roles: t.data.roles || [], wake });
      const hired = rows.filter((r) => r.hired).length;
      return ok({
        generated_at: new Date().toISOString(),
        worker_known: !!wake,
        dry: !!wake?.dry,
        quiet: wake?.quiet ?? null,
        hired,
        ready: rows.filter((r) => r.ready).length,
        rows: only ? rows.filter((r) => r.id === only) : rows,
      });
    },
    summary: (d) => t("registry.wake.summary", { ready: d.ready, hired: d.hired }),
  },
  {
    name: "wake_test",
    scope: "admin",
    ui: { page: "team.staff", danger: true },
    schema: z.object({ id: z.string().describe(t("fields.roleId")) }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("wake_test_owner_only");
      const id = String(input.id || "")
        .trim()
        .toLowerCase();
      if (!/^[a-z][a-z0-9_-]{1,31}$/.test(id)) return problem("role_id_latin");
      const r = await ctx.callGo(`/api/wake/${id}`, { method: "POST", timeoutMs: 15_000 });
      return r.data?.result ? ok(r.data.result) : workerError("go", r);
    },
    confirm: (input) =>
      t("registry.wake_test.confirm", {
        id: String(input.id || "")
          .trim()
          .toLowerCase(),
      }),
    summary: (d) =>
      d.state === "sent"
        ? t("registry.wake_test.sent", { role: d.role, http: d.http ?? 200 })
        : d.state === "failed"
          ? t("registry.wake_test.failed", { role: d.role, http: d.http ?? "—" })
          : t("registry.wake_test.notStarted", {
              role: d.role,
              state: d.state,
              detail: d.detail ? ` — ${d.detail}` : "",
            }),
  },
];
