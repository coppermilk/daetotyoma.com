// Registry commands — site pages and the content plan. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { isFull } from "../../../shared/org.mjs";
import { PAGES, HIDEABLE, HIDDEN_KEY, cleanHidden, pagePath } from "../../../shared/pages.mjs";
import {
  applyEdit,
  sheetView,
  PlanError,
  WEEKS,
  SLOTS,
  ENERGY_MAX,
  LIMITS as PLAN_LIMITS,
} from "../../../shared/plan.mjs";
import { loadPlan, savePlan, followersNow, planView, planSummary } from "../plan.mjs";
import { viennaDay } from "../../../shared/days.mjs";
import { ok, text } from "./core.mjs";
import { problem, ruleRefused } from "./errors.mjs";
import { t, asContent } from "../../../shared/phrases/admin.mjs";

export const commands = [
  {
    name: "site_pages",
    scope: "read",
    ui: { page: "settings.site-pages" },
    schema: z.object({}),
    run: async (ctx) => {
      const kv = ctx.env?.ADMIN_KV;
      const hidden = kv ? cleanHidden(await kv.get(HIDDEN_KEY, "json")) : [];
      return ok({
        storage: !!kv,
        hidden,
        pages: PAGES.map((p) => ({
          path: p.href,
          label: asContent(p.label), // the site's own name of the page, not a word of the admin
          hideable: HIDEABLE.includes(p.href),
          hidden: hidden.includes(p.href),
        })),
      });
    },
    summary: (d) =>
      d.storage
        ? t("registry.site_pages.summary", {
            n: d.pages.length,
            hidden: d.hidden.length ? d.hidden.join(", ") : t("registry.site_pages.none"),
          })
        : t("registry.site_pages.noStorage"),
  },
  {
    name: "site_page",
    scope: "admin",
    ui: { page: "settings.site-pages" },
    schema: z.object({
      path: z.string().describe(t("fields.site_page.path")),
      show: z.boolean().describe(t("fields.site_page.show")),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("pages_owner_only");
      const kv = ctx.env?.ADMIN_KV;
      if (!kv) return problem("pages_no_storage");
      const path = pagePath(input.path);
      if (!HIDEABLE.includes(path)) return problem("page_not_hideable", { pages: HIDEABLE.join(", ") });
      const show = input.show === true || input.show === "true" || input.show === "1";
      const now = cleanHidden(await kv.get(HIDDEN_KEY, "json"));
      const next = show ? now.filter((h) => h !== path) : cleanHidden([...now, path]);
      await kv.put(HIDDEN_KEY, JSON.stringify(next));
      return ok({ path, shown: show, hidden: next });
    },
    summary: (d) =>
      d.shown ? t("registry.site_page.shown", { path: d.path }) : t("registry.site_page.hidden", { path: d.path }),
  },
  {
    name: "content_plan",
    scope: "read",
    ui: { page: "content.plan" },
    schema: z.object({
      sheet: z.string().describe(t("fields.content_plan.sheet")).optional(),
      archived: z.boolean().describe(t("fields.content_plan.archived")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.env?.ADMIN_KV) return problem("no_storage");
      let plan;
      try {
        plan = await loadPlan(ctx.env);
      } catch (e) {
        return problem("plan_unreadable", { message: e.message });
      }
      const sheet = text(input.sheet);
      if (sheet && !plan.sheets.some((s) => s.id === sheet))
        return plan.sheets.length
          ? problem("plan_sheet_missing", {
              sheet: sheet.slice(0, 20),
              sheets: plan.sheets.map((s) => s.id).join(", "),
            })
          : problem("plan_sheet_missing_none", { sheet: sheet.slice(0, 20) });
      return ok(
        planView(plan, {
          sheet,
          archived: input.archived === true || input.archived === "true" || input.archived === "1",
          followers: await followersNow(ctx),
        }),
      );
    },
    summary: planSummary,
  },
  {
    name: "content_plan_set",
    scope: "admin",
    ui: { page: "content.plan" },
    fill: { description: { titleMax: PLAN_LIMITS.title, weeks: WEEKS, slots: SLOTS, textMax: PLAN_LIMITS.text } },
    schema: z.object({
      sheet: z.string().describe(t("fields.content_plan_set.sheet")).optional(),
      title: z
        .string()
        .describe(t("fields.content_plan_set.title", { titleMax: PLAN_LIMITS.title }))
        .optional(),
      goal: z.int().min(0).describe(t("fields.content_plan_set.goal")).optional(),
      start: z.string().describe(t("fields.content_plan_set.start")).optional(),
      archived: z.boolean().describe(t("fields.content_plan_set.archived")).optional(),
      weeks: z
        .array(
          z.object({
            date: z.string().optional(),
            slots: z
              .array(z.object({ text: z.string().optional(), energy: z.int().min(0).max(ENERGY_MAX).optional() }))
              .optional(),
          }),
        )
        .describe(t("fields.content_plan_set.weeks", { weeks: WEEKS, quot: '"' }))
        .optional(),
      pile: z
        .array(z.object({ id: z.string().optional(), text: z.string().optional() }))
        .describe(t("fields.content_plan_set.pile"))
        .optional(),
      pile_add: z.array(z.string()).describe(t("fields.content_plan_set.pile_add")).optional(),
      stick: z
        .array(
          z.object({
            note: z.string().describe(t("fields.content_plan_set.stick.note")),
            week: z.int().min(1).max(WEEKS),
            slot: z.int().min(1).max(SLOTS),
          }),
        )
        .describe(t("fields.content_plan_set.stick"))
        .optional(),
      rev: z.int().describe(t("fields.content_plan_set.rev")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("plan_owner_only");
      if (!ctx.env?.ADMIN_KV) return problem("no_storage");
      let current;
      try {
        current = await loadPlan(ctx.env);
      } catch (e) {
        return problem("plan_unreadable_unsaved", { message: e.message });
      }
      const followers = input.sheet === "new" ? await followersNow(ctx) : null;
      let done;
      try {
        done = applyEdit(current, input, {
          today: viennaDay(Date.now()),
          snapshot: followers
            ? { value: followers.value, at: String(followers.as_of || "").slice(0, 10) || viennaDay(Date.now()) }
            : null,
        });
      } catch (e) {
        if (e instanceof PlanError) return ruleRefused(e.refusal, { code: e.code });
        throw e;
      }
      if (done.changed) {
        try {
          await savePlan(ctx.env, done.plan);
        } catch (e) {
          return problem("plan_unsaved", { message: e.message });
        }
      }
      return ok({
        changed: done.changed,
        made: done.made,
        rev: done.plan.rev,
        sheet: done.sheet ? sheetView(done.sheet) : null,
        pile: done.plan.pile.map(({ id, text }) => ({ id, text })),
      });
    },
    summary: (d) =>
      d.made
        ? t("registry.content_plan_set.made", {
            id: d.sheet.id,
            title: d.sheet.title,
            span: d.sheet.span || t("registry.content_plan_set.noDates"),
          })
        : d.changed
          ? d.sheet
            ? t("registry.content_plan_set.savedSheet", {
                id: d.sheet.id,
                filled: d.sheet.filled,
                of: d.sheet.of,
                energy: d.sheet.energy,
                pile: d.pile.length,
              })
            : t("registry.content_plan_set.saved", { pile: d.pile.length })
          : t("registry.content_plan_set.same"),
  },
];
