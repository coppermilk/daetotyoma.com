// Команды реестра — подключения OAuth к MCP. Реестр и правила — ../commands.mjs.
import * as z from "zod";
import { isFull } from "../../../shared/org.mjs";
import { ok } from "./core.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";

/** Who stands behind an OAuth connection of the owner: the worker answers with the key (principal_name = "admin"), the site
 *  names him here. */
const OWNER = "admin";
const OWNER_NAME = "Тёма (владелец)";
/** @param {{ principal?: string, principal_name?: string }} g */
const named = (g) => (g?.principal === OWNER ? { ...g, principal_name: OWNER_NAME } : g);

export const commands = [
  {
    name: "oauth_grants",
    title: "Подключения OAuth",
    scope: "admin",
    ui: { page: "team.staff" },
    brief:
      "Только Тёма: приложения, вошедшие в MCP через OAuth, — кто, когда, до какого числа; отключить — oauth_revoke.",
    description:
      "Только Тёма. Приложения, вошедшие в MCP через OAuth (claude.ai, Claude Desktop, Claude Code и др.): id подключения, имя приложения (со слов приложения), хост, куда вернулся вход (redirect_host), от чьего имени (principal: admin — Тёма-владелец, иначе id роли; principal_name), когда подключено, последний вход, до какого числа живёт refresh (refresh_expires), revoked_at и live. Живые сверху; отозванные видны 30 дней. Отключить — oauth_revoke. Без principal — все подключения.",
    schema: z.object({
      principal: z.string().describe("admin — подключения владельца, иначе id роли; пусто — все").optional(),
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
    summary: (d) => `подключений OAuth: ${d.live} живых из ${d.grants.length}`,
  },
  {
    name: "oauth_revoke",
    title: "Отключить приложение OAuth",
    scope: "admin",
    ui: { page: "team.staff", danger: true },
    brief: "Только Тёма: отключить подключение OAuth по id — его токены сразу перестают действовать.",
    description:
      "Только Тёма: отключить подключение OAuth по id (из oauth_grants) — его access- и refresh-токены сразу перестают действовать (MCP узнаёт об этом в течение минуты), приложению придётся войти заново паролем админки. Токены ролей не трогает.",
    schema: z.object({ id: z.string().describe("id подключения из oauth_grants") }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("oauth_revoke_owner_only");
      const id = String(input.id || "").trim();
      if (!/^g_[A-Za-z0-9_-]{6,20}$/.test(id)) return problem("grant_id_invalid");
      const r = await ctx.callGo(`/api/oauth/grants/${id}/revoke`, { method: "POST" });
      return r.ok && r.data?.ok ? ok(r.data) : workerError("go", r);
    },
    confirm: (input) =>
      `Отключить приложение OAuth ${String(input.id || "").trim()}? Его токены перестанут действовать, войти можно будет только заново паролем.`,
    summary: (d) => `Подключение ${d.id} отключено`,
  },
];
