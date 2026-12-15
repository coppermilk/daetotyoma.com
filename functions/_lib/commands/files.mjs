// Команды реестра — файлы переписки (задача №647): положить, прочитать, перечислить, удалить. Хранилище и правила — воркер go
// (workers/go/src/files.mjs, R2 FILES + таблица files); здесь — вход, право и оформление ответа. Реестр и правила — ../commands.mjs.
import * as z from "zod";
import { t } from "../../../shared/phrases/admin.mjs";
import { FILE_MIMES, INLINE_TEXT_BYTES, MAX_FILE_BYTES } from "../../../shared/filemeta.mjs";
import { ok, fromGo, text, actorBody } from "./core.mjs";
import { problem, workerError } from "./errors.mjs";

const MIME_LIST = Object.values(FILE_MIMES).join(", ");
const MB = MAX_FILE_BYTES / 1024 / 1024;

export const commands = [
  {
    name: "file_put",
    scope: "write",
    fill: { description: { mimes: MIME_LIST, mb: MB } },
    ui: { caller: "agent" },
    schema: z.object({
      name: z.string().describe(t("fields.file_put.name")),
      text: z.string().describe(t("fields.file_put.text")).optional(),
      content_base64: z.string().describe(t("fields.file_put.content_base64")).optional(),
      mime: z.string().describe(t("fields.file_put.mime")).optional(),
      note_id: z.int().describe(t("fields.file_put.note_id")).optional(),
      prev_id: z.string().describe(t("fields.file_put.prev_id")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: input.name,
          text: input.text,
          content_base64: input.content_base64,
          mime: input.mime,
          note_id: input.note_id,
          prev_id: input.prev_id,
          ...actorBody(ctx),
        }),
      });
      return r.data?.file ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.file_put.summary", { id: d.file.id, name: d.file.name, size: d.file.size }) +
      (d.stripped ? t("registry.file_put.stripped") : ""),
  },
  {
    name: "file_get",
    scope: "read",
    fill: { description: { inlineKb: INLINE_TEXT_BYTES / 1024 } },
    ui: { caller: "agent" },
    schema: z.object({ id: z.string().describe(t("fields.fileId")) }),
    run: async (ctx, input = {}) => fromGo(await ctx.callGo(`/api/files/${encodeURIComponent(text(input.id))}`)),
    summary: (d) =>
      t("registry.file_get.summary", { id: d.file.id, name: d.file.name, mime: d.file.mime, size: d.file.size }) +
      (d.text != null ? t("registry.file_get.inText") : ""),
  },
  {
    name: "file_list",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({
      note_id: z.int().describe(t("fields.file_list.note_id")).optional(),
      role: z.string().describe(t("fields.file_list.role")).optional(),
      limit: z.int().describe(t("fields.file_list.limit")).default(50),
    }),
    run: async (ctx, input = {}) => {
      const q = new URLSearchParams();
      if (input.note_id != null) q.set("note", String(input.note_id));
      if (input.role) q.set("role", text(input.role));
      if (input.limit) q.set("limit", String(input.limit));
      return fromGo(await ctx.callGo(`/api/files?${q}`));
    },
    summary: (d) => t("registry.file_list.summary", { n: d.files.length }),
  },
  {
    name: "file_delete",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({ id: z.string().describe(t("fields.fileId")) }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo(`/api/files/${encodeURIComponent(text(input.id))}/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(actorBody(ctx)),
      });
      return r.data?.file ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.file_delete.summary", { id: d.file.id, date: d.purge_after.slice(0, 10) }),
  },
];
