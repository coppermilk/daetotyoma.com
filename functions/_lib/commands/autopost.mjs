// Registry commands — autopost and the irreversible deletion of a link. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { isFull } from "../../../shared/org.mjs";
import { NAME_RE, ok, fromGo, lower } from "./core.mjs";
import { problem, workerError } from "./errors.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

export const commands = [
  {
    name: "autopost_add",
    scope: "admin",
    ui: { page: "content.queue" },
    schema: z.object({
      file_id: z.string().describe(t("fields.autopost_add.file_id")),
      access_token: z.string().describe(t("fields.autopost_add.access_token")),
      networks: z.array(z.string()).describe(t("fields.networks")),
      at: z.string().describe(t("fields.autopost_add.at")),
      caption: z.string().describe(t("fields.autopost_add.caption")).optional(),
      captions: z.record(z.string(), z.string()).describe(t("fields.autopost_add.captions")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("autopost_add_owner_only");
      const r = await ctx.callSocial("/autopost/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_id: input.file_id,
          access_token: input.access_token,
          networks: input.networks,
          at: input.at,
          caption: input.caption,
          captions: input.captions,
        }),
        timeoutMs: 120_000,
      });
      return r.ok && r.data?.item ? ok(r.data) : workerError("social", r);
    },
    summary: (d) =>
      t("registry.autopost_add.summary", {
        name: d.item?.name || t("registry.autopost_add.video"),
        networks: d.item?.networks?.join(", "),
      }),
  },
  {
    name: "autopost_cancel",
    scope: "admin",
    ui: { page: "content.queue" },
    schema: z.object({ id: z.string().describe(t("fields.autopost_cancel.id")) }),
    run: async (ctx, { id } = /** @type {any} */ ({})) => {
      if (!isFull(ctx.role)) return problem("autopost_cancel_owner_only");
      if (!/^[a-z0-9-]{1,40}$/.test(String(id ?? ""))) return problem("autopost_id_required");
      const r = await ctx.callSocial("/autopost/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      return r.ok && r.data?.item ? ok(r.data) : workerError("social", r);
    },
    summary: (d) => t("registry.autopost_cancel.summary", { name: d.item?.name || d.item?.id }),
  },
  {
    name: "autopost_check",
    scope: "admin",
    ui: { page: "content.queue" },
    schema: z.object({}),
    run: async (ctx) => {
      if (!isFull(ctx.role)) return problem("autopost_check_owner_only");
      const r = await ctx.callSocial("/autopost/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        timeoutMs: 120_000,
      });
      return r.ok && r.data?.check ? ok(r.data) : workerError("social", r);
    },
    summary: (d) =>
      d.check?.added?.length
        ? t("registry.autopost_check.added", { list: d.check.added.join(", ") })
        : t("registry.autopost_check.none"),
  },
  {
    name: "autopost_settings",
    scope: "admin",
    ui: { page: "content.queue" },
    schema: z.object({
      folder: z.string().describe(t("fields.autopost_settings.folder")).optional(),
      days: z.array(z.int()).describe(t("fields.autopost_settings.days")),
      from: z.string().describe(t("fields.autopost_settings.from")),
      to: z.string().describe(t("fields.autopost_settings.to")),
      networks: z.array(z.string()).describe(t("fields.networks")),
      publish: z.boolean().describe(t("fields.autopost_settings.publish")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!isFull(ctx.role)) return problem("autopost_settings_owner_only");
      const r = await ctx.callSocial("/autopost/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          folder: input.folder,
          days: input.days,
          from: input.from,
          to: input.to,
          networks: input.networks,
          publish: typeof input.publish === "boolean" ? input.publish : undefined,
        }),
      });
      return r.ok && r.data?.schedule ? ok(r.data) : workerError("social", r);
    },
    summary: (d) =>
      d.drive?.folder_id
        ? t("registry.autopost_settings.folder", {
            days: d.schedule.days.join(", "),
            from: d.schedule.from,
            to: d.schedule.to,
          })
        : t("registry.autopost_settings.noFolder", {
            days: d.schedule.days.join(", "),
            from: d.schedule.from,
            to: d.schedule.to,
          }),
  },
  {
    name: "delete_link",
    scope: "admin",
    ui: { page: "analytics.links", danger: true },
    schema: z.object({ name: z.string() }),
    run: (ctx, { name } = /** @type {any} */ ({})) =>
      NAME_RE.test(lower(name))
        ? ctx.callGo(`/api/links/${lower(name)}`, { method: "DELETE" }).then(fromGo)
        : Promise.resolve(problem("link_name_invalid")),
    confirm: (input) => t("registry.delete_link.confirm", { name: lower(input.name) }),
    summary: (d, ctx) => t("registry.delete_link.summary", { name: d.deleted }),
  },
];
