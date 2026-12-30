// Registry commands — the team: structure, role launch, memo, usage, runs, counters. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { workerProblem, GO_NAME } from "../html.mjs";
import { bucketize, forOwner } from "../team.mjs";
import { isFull } from "../../../shared/org.mjs";
import { RIGHTS } from "../labels.mjs";
import { timeModel, timeSummary, ranges, TIME_DAYS } from "../timesheet.mjs";
import { PAGES } from "../../../shared/pages.mjs";
import { TOOL_TAG, toolRequests, LACKS } from "../tools.mjs";
import { mcpUsage, siteUsage, commandsUsage, CALL_DAYS, SITE_DAYS, EVER_DAYS } from "../usage.mjs";
import { readUsage, readElements, readCommands } from "../admin-usage.mjs";
import { LINK_DOMAIN } from "../../../shared/site.mjs";
import { ok, fromGo, text, actorBody, roleOk, catchupRun, startRun, COMMANDS } from "./core.mjs";
import { skillPool, skillsOnDrive } from "../role-skills.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";
import { toolDocUri } from "./brief.mjs";
import { rulesView, logView } from "../triggers.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

// "waiting for you live" in the summaries of catchup and start: the questions other roles asked this one
const waitingLine = (list) =>
  t("registry.start.waiting", {
    lt: "<",
    gt: ">",
    list: list.map((a) => t("registry.start.waitingItem", { id: a.id, from: a.from })).join(", "),
  });

export const commands = [
  {
    name: "team",
    scope: "read",
    ui: { page: "team.staff" },
    schema: z.object({ days: z.int().min(1).max(365).default(30) }),
    run: async (ctx, input = {}) => {
      const days = Math.min(Math.max(Math.round(Number(input.days) || 30), 1), 365);
      const [t, open, done] = await Promise.all([
        ctx.callGo(`/api/team?days=${days}`),
        ctx.callGo("/api/board?board=admin&kind=task&limit=500"),
        ctx.callGo(
          `/api/board?board=admin&kind=task&limit=200&sort=active&since=${encodeURIComponent(new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10))}`,
        ),
      ]);
      if (!t.ok)
        return t.status === 404 ? problem("route_unknown", { path: "/api/team" }, t.data) : workerFailed("go", t);
      const seen = new Set(),
        tasks = [];
      for (const n of [...(open.data?.notes || []), ...(done.data?.notes || [])])
        if (!seen.has(n.id)) {
          seen.add(n.id);
          tasks.push(n);
        }
      const me = ctx.role ? (t.data.roles || []).find((r) => r.id === ctx.role.id) || null : null;
      const roles = t.data.roles || [];
      // departments only from the worker database (created and edited in staff, no list in code)
      const departments = t.data.departments || [];
      // rights — what each role kind may do, in words (functions/_lib/labels.mjs; the worker checks rights by role kind — shared/org.mjs): agents take structure and rights from here, the team rules do not list them
      // skill_pool — role skills by name, from the «Skills» folder on Drive and its snapshot in the repository's skills/ (role-skills.mjs): Tyoma and ceo assign them to roles (team_skills), a role has them in roles[].skills
      return ok({
        days,
        generated_at: new Date().toISOString(),
        departments,
        grants_week: t.data.grants_week ?? 0,
        roles,
        rights: { ...RIGHTS }, // read now, in the language of the request
        skill_pool: await skillPool(ctx),
        // the ones Drive serves now (null — Drive was not read): what `npm run texts` takes into the repository's snapshot
        skill_drive: await skillsOnDrive(ctx),
        timeline: bucketize(tasks),
        owner: forOwner(tasks),
        me,
      });
    },
    summary: (d) =>
      t("registry.team.summary", {
        roles: d.roles.length,
        now: d.timeline.counts.now,
        overdue: d.timeline.counts.overdue,
        urgent: d.owner.counts.urgent,
      }),
  },
  {
    name: "catchup",
    scope: "read",
    ui: { page: "team.staff" },
    schema: z.object({
      role: z.string().describe(t("fields.catchup.role")).optional(),
      prompt_version: z.string().describe(t("fields.catchup.prompt_version")).optional(),
      rules_hash: z.string().describe(t("fields.catchup.rules_hash")).optional(),
    }),
    run: (ctx, input = {}) => catchupRun(ctx, input),
    summary: (d) =>
      `${d.waiting_on_me?.length ? `${waitingLine(d.waiting_on_me)}; ` : ""}${d.prompt_outdated ? `${d.prompt_outdated}; ` : ""}${d.transport === "curl" ? `${t("registry.catchup.curl")}; ` : ""}${d.rules_changed ? `${t("registry.start.rules", { hash: d.rules_hash })}; ` : ""}${t("registry.catchup.counts", { since: d.since, queue: d.counts.queue, overdue: d.counts.overdue, review: d.counts.review, replies: d.counts.replies, events: d.counts.events })}${d.memo ? "" : `; ${t("registry.start.noMemo")}`}${d.brief === null ? `; ${t("registry.start.noBrief")}` : ""}`,
  },
  {
    name: "start",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({
      prompt_version: z.string().describe(t("fields.start.prompt_version")).optional(),
      rules_hash: z.string().describe(t("fields.start.rules_hash")).optional(),
      brief_hash: z.string().describe(t("fields.start.brief_hash")).optional(),
      map_hash: z.string().describe(t("fields.start.map_hash")).optional(),
    }),
    run: (ctx, input = {}) => startRun(ctx, input),
    summary: (d) =>
      `${d.waiting_on_me?.length ? `${waitingLine(d.waiting_on_me)}; ` : ""}${d.prompt_outdated ? `${d.prompt_outdated}; ` : ""}${d.transport === "curl" ? `${t("registry.start.curl")}; ` : ""}${d.rules_changed ? `${t("registry.start.rules", { hash: d.rules_hash })}; ` : ""}${d.map_changed ? `${t("registry.start.map", { hash: d.map_hash })}; ` : ""}${d.brief_changed === false ? "" : d.brief === null ? `${t("registry.start.noBrief")}; ` : `${t("registry.start.newBrief")}; `}${t("registry.start.threads", { threads: d.threads.length })}${d.drafts ? `; ${d.drafts.line}` : ""}${d.memo ? "" : `; ${t("registry.start.noMemo")}`}`,
  },
  {
    name: "memo",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({ text: z.string().describe(t("fields.memo.text")) }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const r = await ctx.callGo("/api/board/memo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: input.text, role: input.role, ...actorBody(ctx) }),
      });
      return r.data?.memo ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.memo.summary", { chars: [...String(d.memo.text)].length, at: d.memo.updated_at }),
  },
  {
    name: "tokens_report",
    scope: "write",
    ui: { caller: "machine" },
    schema: z.object({
      session_id: z.string().describe(t("fields.tokens_report.session_id")),
      models: z.record(z.string(), z.any()).describe(t("fields.tokens_report.models")),
      turns: z.int().describe(t("fields.tokens_report.turns")),
      effort: z
        .enum(["", "low", "medium", "high", "xhigh", "max"])
        .describe(t("fields.tokens_report.effort"))
        .optional(),
      ctx_max: z.int().describe(t("fields.tokens_report.ctx_max")).optional(),
      started_at: z.string().describe(t("fields.tokens_report.started_at")).optional(),
      ended_at: z.string().describe(t("fields.tokens_report.ended_at")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const r = await ctx.callGo("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, actor: ctx.role.id }),
      });
      if (r.status === 404 && r.data?.error === "not found") return problem("route_unknown", { path: "/api/tokens" });
      return r.ok && r.data?.ok ? ok(r.data) : workerError("go", r);
    },
    summary: () => t("registry.tokens_report.summary"),
  },
  {
    name: "session_fail",
    scope: "write",
    ui: { caller: "machine" },
    schema: z.object({
      error: z.enum(["rate_limit"]).describe(t("fields.session_fail.error")),
      message: z.string().describe(t("fields.session_fail.message")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const r = await ctx.callGo("/api/limit/hit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: input.error, message: text(input.message).slice(0, 300), by: ctx.role.id }),
      });
      if (r.status === 404 && r.data?.error === "not found")
        return problem("route_unknown", { path: "/api/limit/hit" });
      return r.ok && r.data?.ok ? ok({ ok: true }) : workerError("go", r);
    },
    summary: () => t("registry.session_fail.summary"),
  },
  {
    name: "tokens",
    scope: "admin",
    ui: { page: "team.spend" },
    schema: z.object({ days: z.literal([1, 7, 30, 90]).describe(t("fields.tokens.days")).default(7) }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("tokens_owner_only");
      const days = [1, 7, 30, 90].includes(Number(input.days)) ? Number(input.days) : 7;
      const [r, t] = await Promise.all([ctx.callGo(`/api/tokens?days=${days}`), ctx.callGo("/api/team?days=1")]);
      if (r.status === 404 && r.data?.error === "not found") return problem("route_unknown", { path: "/api/tokens" });
      const res = fromGo(r);
      if (!res.ok) return res;
      // no_data — working agents that sent no session during the period: the hook did not fire or the routine has no token. We do not make up numbers for them.
      const sent = new Set((res.data.actors || []).map((a) => a.key));
      const no_data =
        t.ok && Array.isArray(t.data?.roles)
          ? t.data.roles
              .filter(
                (x) =>
                  x.state === "active" &&
                  x.has_token &&
                  x.mode !== "human" &&
                  !["owner", "human", "service"].includes(x.kind) &&
                  !sent.has(x.id),
              )
              .map((x) => ({ id: x.id, name: x.name }))
          : null;
      return ok({ ...res.data, no_data });
    },
    summary: (d) =>
      t("registry.tokens.summary", {
        days: d.days,
        sessions: d.total.sessions,
        turns: d.total.turns,
        usd: d.total.usd,
        top: d.actors[0] ? `${d.actors[0].key} ($${d.actors[0].usd})` : t("registry.tokens.noData"),
      }),
  },
  {
    name: "triggers",
    scope: "read",
    ui: { page: "team.staff" },
    schema: z.object({}),
    run: async (ctx) => {
      const r = await ctx.callGo("/api/signals");
      const missing = r.status === 405 || (r.status === 404 && r.data?.error === "not found");
      const log = r.ok && Array.isArray(r.data?.log) ? logView(r.data.log) : [];
      return ok({
        generated_at: new Date().toISOString(),
        rules: rulesView(),
        log,
        ...(r.ok && !missing
          ? {}
          : {
              log_error: missing ? t("registry.triggers.noRoute") : workerProblem(r, GO_NAME),
            }),
      });
    },
    summary: (d) =>
      t("registry.triggers.summary", {
        rules: d.rules.length,
        log: d.log.length,
        failed: d.log_error ? ` (${t("registry.triggers.noLog")})` : "",
      }),
  },
  {
    name: "runs",
    scope: "read",
    ui: { page: "team.staff" },
    schema: z.object({ role: z.string().describe(t("fields.runs.role")).optional() }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const want = text(input.role).toLowerCase() || ctx.role.id;
      if (want !== ctx.role.id && !isFull(ctx.role)) return problem("runs_owner_only");
      const r = await ctx.callGo(`/api/wake/runs?role=${encodeURIComponent(want)}`);
      if (r.status === 405 || (r.status === 404 && r.data?.error === "not found"))
        return problem("route_unknown", { path: "/api/wake/runs" });
      return fromGo(r);
    },
    summary: (d) =>
      t("registry.runs.summary", {
        role: d.role,
        days: d.days,
        runs: d.week.runs,
        actions: d.week.actions,
        perRun:
          d.week.per_run != null
            ? ` (${t("registry.runs.perRun", { value: String(d.week.per_run).replace(".", ",") })})`
            : "",
        doubles: d.week.doubles,
        empty: d.week.empty,
      }),
  },
  {
    name: "team_time",
    scope: "read",
    ui: { page: "team.spend" },
    schema: z.object({ days: z.literal(TIME_DAYS).default(7) }),
    run: async (ctx, input = {}) => {
      const days = TIME_DAYS.includes(Number(input.days)) ? Number(input.days) : 7;
      const r = await ctx.callGo(`/api/team/time?days=${days}`);
      if (!r.ok || !Array.isArray(r.data?.roles))
        return r.status === 404 || r.status === 405
          ? problem("route_unknown", { path: "/api/team/time" }, r.data)
          : workerFailed("go", r);
      const m = timeModel(r.data);
      const hours = (list) => list.map(([a, b]) => ({ from: a, to: b }));
      return ok({
        days: m.days,
        tz: r.data.tz,
        since: r.data.since,
        generated_at: r.data.generated_at,
        now_hour: m.now_hour,
        coverage: m.coverage,
        covered_hours: m.covered,
        gaps: hours(m.gaps),
        peak: m.peak == null ? null : { hour: m.peak, roles: m.peak_n },
        total_actions: m.total,
        wakes: m.woken,
        live: m.live.map((x) => x.id),
        roles: m.rows.map((x) => ({
          id: x.id,
          name: x.name,
          kind: x.kind,
          dept: x.dept,
          state: x.state,
          mode: x.mode,
          has_token: x.has_token,
          live: x.live,
          last_seen_at: x.last_seen_at,
          total: x.total,
          woken: x.woken,
          active_hours: x.active_hours,
          active_days: x.active_days,
          worked: hours(ranges((h) => x.actions[h] > 0)),
          actions: x.actions,
          notes: x.notes,
          votes: x.votes,
          wakes: x.wakes,
        })),
        summary: timeSummary(m),
      });
    },
    summary: (d) => d.summary,
  },
  {
    name: "tool_requests",
    scope: "read",
    ui: { page: "team.board" },
    fill: { description: { tag: TOOL_TAG, lacks: LACKS.map(([id]) => id).join(", ") } },
    schema: z.object({
      archived: z.enum(["none", "all"]).describe(t("fields.tool_requests.archived")).default("all"),
    }),
    run: async (ctx, input = {}) => {
      const q = new URLSearchParams({
        board: "admin",
        tag: TOOL_TAG,
        limit: "200",
        all: "1",
        archived: input.archived === "none" ? "0" : "all",
      });
      const r = await ctx.callGo(`/api/board?${q}`);
      if (!(r.ok && Array.isArray(r.data?.notes))) return fromGo(r).ok ? problem("board_list_missing") : fromGo(r);
      return ok({ generated_at: new Date().toISOString(), ...toolRequests(r.data.notes) });
    },
    summary: (d) =>
      t("registry.tool_requests.summary", {
        total: d.total,
        waiting: d.waiting,
        answered: d.answered,
        closed: d.closed,
      }),
  },
  {
    name: "usage",
    scope: "read",
    ui: { page: "team.commands" },
    fill: { description: { callDays: CALL_DAYS.join(", "), siteDays: SITE_DAYS } },
    schema: z.object({
      days: z.literal(CALL_DAYS).describe(t("fields.usage.days")).default(7),
      part: z.enum(["all", "mcp"]).describe(t("fields.usage.part")).default("all"),
    }),
    run: async (ctx, input = {}) => {
      const days = CALL_DAYS.includes(Number(input.days)) ? Number(input.days) : 7;
      if (input.part === "mcp") {
        const only = await ctx.callGo(`/api/mcp-calls?days=${days}`).then(fromGo);
        return only.ok
          ? ok({
              generated_at: new Date().toISOString(),
              mcp: mcpUsage(
                only.data,
                COMMANDS.map((c) => c.name),
              ),
            })
          : { ...only, data: null };
      }
      const [calls, recent, ever, code, admin, surfaces] = await Promise.all([
        ctx.callGo(`/api/mcp-calls?days=${days}`).then(fromGo),
        ctx.callGo(`/api/behavior?days=${SITE_DAYS}`).then(fromGo),
        ctx.callGo(`/api/behavior?days=${EVER_DAYS}`).then(fromGo),
        ctx.assets("/admin/deadcode.json"),
        readUsage(ctx.env, days)
          .then(async (a) => (a ? { ...a, elements: await readElements(ctx.env, days).catch(() => null) } : a))
          .catch(() => null),
        readCommands(ctx.env, days).catch(() => null),
      ]);
      if (!calls.ok)
        return calls.error === "not found"
          ? problem("route_unknown", { path: "/api/mcp-calls" })
          : { ...calls, data: null };
      const siteOk = recent.ok && ever.ok;
      const mcp = mcpUsage(
        calls.data,
        COMMANDS.map((c) => c.name),
      );
      return ok({
        generated_at: new Date().toISOString(),
        mcp,
        commands: commandsUsage(
          mcp,
          surfaces,
          COMMANDS.map((c) => ({ name: c.name, scope: c.scope })),
        ),
        site: siteOk ? siteUsage(recent.data, ever.data, { menu: PAGES.map((p) => p.href), host: LINK_DOMAIN }) : null,
        site_error: siteOk ? null : (recent.ok ? ever : recent).error,
        code: code
          ? { generated_at: code.generated_at, files: code.files, exports: code.exports, candidates: code.candidates }
          : null,
        code_error: code ? null : t("registry.usage.noDeadcode"),
        admin, // admin usage log (functions/_lib/admin-usage.mjs): pages, phone or computer, minutes per day; elements — buttons and links
      });
    },
    summary: (d) =>
      t("registry.usage.summary", {
        days: d.mcp.days,
        called: d.mcp.called,
        tools: d.mcp.tools.length,
        total: d.mcp.total,
        siteDays: SITE_DAYS,
        site: d.site
          ? t("registry.usage.site", { pages: d.site.pages.length, buttons: d.site.buttons.length })
          : t("registry.usage.noData"),
        code: d.code ? d.code.candidates.length : t("registry.usage.noData"),
      }),
  },
  {
    name: "tool_help",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({ name: z.string().describe(t("fields.tool_help.name")) }),
    run: async (_ctx, input = {}) => {
      const name = text(input.name);
      const c = COMMANDS.find((x) => x.name === name);
      if (!c) return problem("unknown_command", { name: name || t("registry.tool_help.noName") });
      return ok({
        name: c.name,
        title: c.title,
        scope: c.scope,
        description: c.description,
        input_schema: c.input,
        resource: toolDocUri(c.name),
      });
    },
    summary: (d) => `${d.name} — ${d.title}`,
  },
];
