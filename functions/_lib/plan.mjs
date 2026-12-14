// Контент-план: чтение и запись плана в KV сайта (ADMIN_KV, ключ PLAN_KEY) и сводка для команд content_plan и content_plan_set
// (commands.mjs). Правила плана — shared/plan.mjs; здесь только хранилище. Модуль не знает реестра команд (иначе круг импортов):
// его берут и реестр, и страница (plan-page.mjs).
import { PLAN_KEY, cleanPlan, sheetsOf, sheetView, PLAN_NOTE, BUDGET, SLOTS, ENERGY_MAX } from "../../shared/plan.mjs";
import { TZ } from "./html.mjs";
import { t } from "../../shared/phrases/admin.mjs";

export const NO_STORAGE = "У сайта нет привязки KV ADMIN_KV: контент-плану негде жить (docs/DEPLOY.md)";

/** План из хранилища. Нет записи — пустой план; сбой чтения — исключение: пустой план вместо настоящего вышел бы поверх него при следующей записи. */
export async function loadPlan(env) {
  return cleanPlan(await env.ADMIN_KV.get(PLAN_KEY, "json"));
}
/** Записать план целиком (правка уже проверена applyEdit: версия поднята). */
export async function savePlan(env, plan) {
  await env.ADMIN_KV.put(PLAN_KEY, JSON.stringify(plan));
}
/** Сегодня по Вене, «ГГГГ-ММ-ДД». */
export const viennaToday = (now = Date.now()) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** Подписчики сейчас — из единого источника истины сборки (truth в /admin/data.json, правило 2 репозитория); нет данных — null. */
export async function followersNow(ctx) {
  const truth = (await ctx.assets("/admin/data.json").catch(() => null))?.truth;
  const total = truth?.followers?.total;
  return Number.isFinite(total) ? { value: total, as_of: truth.as_of ?? null, stale: truth.stale === true } : null;
}

/** Ответ команды content_plan: весь план для агента (листы не в архиве, при archived — и архив; при sheet — один лист). */
export function planView(plan, { sheet = "", archived = false, followers = null } = {}) {
  const pick = sheet ? plan.sheets.filter((s) => s.id === sheet) : plan.sheets.filter((s) => archived || !s.archived);
  return {
    note: PLAN_NOTE,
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

/** Фраза-итог для MCP и сообщений админки. */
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
