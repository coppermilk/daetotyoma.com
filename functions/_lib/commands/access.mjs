// Registry commands — OAuth connections to MCP. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { isFull } from "../../../shared/org.mjs";
import { ok } from "./core.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

/** Who stands behind an OAuth connection of the owner: the worker answers with the key (principal_name = "admin"), the site
 *  names him here. */
const OWNER = "admin";
/** @param {{ principal?: string, principal_name?: string }} g */
const named = (g) => (g?.principal === OWNER ? { ...g, principal_name: t("registry.oauth_grants.owner") } : g);

export const commands = [
  {
    name: "oauth_grants",
    scope: "admin",
    ui: { page: "team.staff" },
    schema: z.object({
      principal: z.string().describe(t("fields.oauth_grants.principal")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("oauth_owner_only");
      const who = String(input.principal || "")
        .trim()
        .toLowerCase();
      if (who && !/^[a-z][a-z0-9_-]{1,31}$/.test(who)) return problem("principal_invalid");
      const r = await ctx.callGo(`/api/oauth/grants${who ? `?principal=${encodeURIComponent(who)}` : ""}`);
      return r.ok && Array.isArray(r.data?.grants)
        ? ok({ grants: r.data.grants.map(named), live: r.data.grants.filter((g) => g.live).length })
        : r.status === 404
          ? problem("route_unknown", { path: "/api/oauth" }, r.data)
          : workerFailed("go", r);
    },
    summary: (d) => t("registry.oauth_grants.summary", { live: d.live, total: d.grants.length }),
  },
  {
    name: "oauth_revoke",
    scope: "admin",
    ui: { page: "team.staff", danger: true },
    schema: z.object({ id: z.string().describe(t("fields.oauth_revoke.id")) }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("oauth_revoke_owner_only");
      const id = String(input.id || "").trim();
      if (!/^g_[A-Za-z0-9_-]{6,20}$/.test(id)) return problem("grant_id_invalid");
      const r = await ctx.callGo(`/api/oauth/grants/${id}/revoke`, { method: "POST" });
      return r.ok && r.data?.ok ? ok(r.data) : workerError("go", r);
    },
    confirm: (input) => t("registry.oauth_revoke.confirm", { id: String(input.id || "").trim() }),
    summary: (d) => t("registry.oauth_revoke.summary", { id: d.id }),
  },
];
