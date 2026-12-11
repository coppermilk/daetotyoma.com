// Команды реестра — подключения OAuth к MCP. Реестр и правила — ../commands.mjs.
import * as z from "zod";
import { workerProblem, GO_NAME } from "../html.mjs";
import { isFull } from "../../../shared/org.mjs";
import { ok, fail } from "./core.mjs";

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
      if (!isFull(ctx.role)) return fail("Подключения OAuth смотрит только Тёма");
      const who = String(input.principal || "")
        .trim()
        .toLowerCase();
      if (who && !/^[a-z][a-z0-9_-]{1,31}$/.test(who)) return fail("principal — admin или id роли");
      const r = await ctx.callGo(`/api/oauth/grants${who ? `?principal=${encodeURIComponent(who)}` : ""}`);
      return r.ok && Array.isArray(r.data?.grants)
        ? ok({ grants: r.data.grants, live: r.data.grants.filter((g) => g.live).length })
        : fail(
            r.status === 404
              ? "Воркер go ещё не знает /api/oauth: дождитесь деплоя воркера"
              : workerProblem(r, GO_NAME),
            r.data,
          );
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
      if (!isFull(ctx.role)) return fail("Отключает подключения только Тёма");
      const id = String(input.id || "").trim();
      if (!/^g_[A-Za-z0-9_-]{6,20}$/.test(id)) return fail("id подключения — из oauth_grants (g_…)");
      const r = await ctx.callGo(`/api/oauth/grants/${id}/revoke`, { method: "POST" });
      return r.ok && r.data?.ok ? ok(r.data) : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    confirm: (input) =>
      `Отключить приложение OAuth ${String(input.id || "").trim()}? Его токены перестанут действовать, войти можно будет только заново паролем.`,
    summary: (d) => `Подключение ${d.id} отключено`,
  },
];
