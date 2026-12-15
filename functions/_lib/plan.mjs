// Content plan: reading and writing the plan in the site KV (ADMIN_KV, key PLAN_KEY) and the summary for the commands content_plan and
// content_plan_set (commands.mjs). Plan rules — shared/plan.mjs; here only the store. The module does not know the command registry
// (otherwise an import cycle): both the registry and the page (plan-page.mjs) use it.
import { PLAN_KEY, cleanPlan, sheetsOf, sheetView, planNote, BUDGET, SLOTS, ENERGY_MAX } from "../../shared/plan.mjs";
import { TZ } from "./html.mjs";
import { t } from "../../shared/phrases/admin.mjs";

export const NO_STORAGE = "У сайта нет привязки KV ADMIN_KV: контент-плану негде жить (docs/DEPLOY.md)";

/** The plan from the store. No record — an empty plan; a read failure — an exception: an empty plan instead of the real one would be saved over it at the next write. */
export async function loadPlan(env) {
  return cleanPlan(await env.ADMIN_KV.get(PLAN_KEY, "json"));
}
/** Write the whole plan (the edit is already checked by applyEdit: version raised). */
export async function savePlan(env, plan) {
  await env.ADMIN_KV.put(PLAN_KEY, JSON.stringify(plan));
}
/** Today in Vienna, «YYYY-MM-DD». */
export const viennaToday = (now = Date.now()) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** Followers now — from the build's single source of truth (truth in /admin/data.json, repository rule 2); no data — null. */
export async function followersNow(ctx) {
  const truth = (await ctx.assets("/admin/data.json").catch(() => null))?.truth;
  const total = truth?.followers?.total;
  return Number.isFinite(total) ? { value: total, as_of: truth.as_of ?? null, stale: truth.stale === true } : null;
}

/** The content_plan answer: the whole plan for an agent (sheets not archived, with archived — the archive too; with sheet — one sheet). */
export function planView(plan, { sheet = "", archived = false, followers = null } = {}) {
  const pick = sheet ? plan.sheets.filter((s) => s.id === sheet) : plan.sheets.filter((s) => archived || !s.archived);
  return {
    note: planNote(),
    rev: plan.rev,
    updated_at: plan.updated_at,
    energy: {
      per_video: t("plan.perVideo"),
      budget_per_week: BUDGET,
      videos_per_week: SLOTS,
      max_per_video: ENERGY_MAX,
    },
    subscribers_now: followers,
    sheets: pick.map((s) => ({
      ...sheetView(s),
      to_goal: s.goal != null && followers ? Math.max(s.goal - followers.value, 0) : null,
    })),
    archived_sheets: sheetsOf(plan, true).length,
    pile: plan.pile.map(({ id, text, at }) => ({ id, text, at })),
  };
}

/** A summary phrase for MCP and admin messages. */
export function planSummary(d) {
  const first = d.sheets[0],
    extra = d.archived_sheets ? ` ${t("plan.archivedMore", { count: d.archived_sheets })}` : "";
  const title = first ? first.title || t("plan.untitled") : "";
  const head = first
    ? first.span
      ? t("plan.sheetSpan", { title, span: first.span, filled: first.filled, of: first.of, energy: first.energy })
      : t("plan.sheet", { title, filled: first.filled, of: first.of, energy: first.energy })
    : t("plan.noSheets");
  return t("plan.summary", { head, sheets: d.sheets.length, extra, pile: d.pile.length });
}
