// Registry commands — granting and revoking a role's rights along the ladder, and reading who holds what. Rules — shared/grants.mjs (ladderCheck); the write,
// the log and the note to the boss — the go worker (workers/go/src/grants.mjs). Registry and rules — ../commands.mjs.
import * as z from "zod";
import { t } from "../../../shared/phrases/admin.mjs";
import { GIVE_DAYS } from "../../../shared/grants.mjs";
import { ok, text, actorBody } from "./core.mjs";
import { problem, workerError } from "./errors.mjs";

const post = (ctx, body) =>
  ctx.callGo("/api/grants", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, ...actorBody(ctx) }),
  });

export const commands = [
  {
    name: "grant_list",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({ role_id: z.string().describe(t("fields.grant_list.roleId")).optional() }),
    run: async (ctx, input = {}) => {
      const id = text(input.role_id).toLowerCase();
      const r = await ctx.callGo(`/api/grants?map=1${id ? `&role=${encodeURIComponent(id)}` : ""}`);
      return r.ok && Array.isArray(r.data?.roles)
        ? ok({ roles: r.data.roles, rows: r.data.rows, blocked: r.data.blocked })
        : workerError("go", r);
    },
    summary: (d) => t("registry.grant_list.summary", { roles: d.roles.length, rows: d.rows, blocked: d.blocked }),
  },
  {
    name: "grant_give",
    scope: "write",
    fill: { description: { days: GIVE_DAYS.default, max: GIVE_DAYS.max } },
    ui: { caller: "agent" },
    schema: z.object({
      role_id: z.string().describe(t("fields.roleId")),
      action: z.string(),
      scope: z.enum(["own", "dept", "all"]).optional(),
      days: z.int().min(1).max(GIVE_DAYS.max).optional(),
      reason: z.string(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await post(ctx, {
        op: "give",
        role_id: text(input.role_id).toLowerCase(),
        action: text(input.action),
        scope: input.scope,
        days: input.days ?? null,
        reason: input.reason == null ? "" : String(input.reason),
      });
      return r.data?.ok ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.grant_give.summary", { until: d.until, n: d.grants.length }),
  },
  {
    name: "grant_revoke",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({
      grant: z.int().describe(t("fields.grant_revoke.grant")).optional(),
      role_id: z.string().describe(t("fields.roleId")).optional(),
      action: z.string().optional(),
      reason: z.string(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      if (!input.grant && !(input.role_id && input.action)) return problem("grant_revoke_target");
      const r = await post(ctx, {
        op: "take",
        grant: input.grant,
        role_id: text(input.role_id).toLowerCase(),
        action: text(input.action),
        reason: input.reason == null ? "" : String(input.reason),
      });
      return r.data?.ok ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.grant_revoke.summary", { n: d.revoked.length }),
  },
];
