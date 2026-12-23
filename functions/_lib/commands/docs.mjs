// Registry commands — team documents on Google Drive: put, read, list (each role works in its own folder «Team documents/<role id>»)
// and drive_search / drive_read (read-only reach over the Drive, task 754). Who may touch which folder is decided by the go worker from
// the reports_to tree and the live grants (shared/drive.mjs); the social worker only enforces the folder list it is handed. The store and the folder rules are the social worker
// (workers/social/src/docs.mjs: the Drive token, the folder `docs:folder`, the registered ids); here — input, the right, the id
// check at the edge and shaping the answer. Registry and rules — ../commands.mjs.
// The Drive token reads the whole Drive, so the edge does not trust a free id: it passes only a Drive id of the plain shape and
// accepts only the answer about that very file; whether the file is inside the team folder and registered is decided by the worker.
import * as z from "zod";
import { t } from "../../../shared/phrases/admin.mjs";
import { ok, fromSocial, actorBody } from "./core.mjs";
import { problem, workerError } from "./errors.mjs";
import { covers } from "../../../shared/drive.mjs";

/** A Drive file id: letters, digits, `_` and `-` only — no URL, path, query or `root`-style alias reaches the worker. */
export const DOC_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
export const DOC_LIST_MAX = 100;
/** The worker takes only POST with a JSON body (anything else is 405). */
const postJson = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
/** A role id used as a folder name: the plain shape only. */
const FOLDER_RE = /^[a-z][a-z0-9_-]{1,31}$/;
/** The Drive reach of the caller from the go worker (a database read on every call, so a revoked grant works at once): { ok, data } or a problem. */
async function reachOf(ctx) {
  const r = await ctx.callGo(`/api/grants?drive=${encodeURIComponent(ctx.role.id)}`);
  return r.ok && r.data?.ok ? ok(r.data) : workerError("go", r);
}
/** The folder asked for (default — the caller's own) when `list` covers it; otherwise a refusal. */
const folderIn = (ctx, input, list) => {
  const folder = input.folder == null || input.folder === "" ? ctx.role.id : String(input.folder);
  if (!FOLDER_RE.test(folder)) return { problem: problem("folder_invalid") };
  return covers(list, folder) ? { folder } : { problem: problem("folder_denied", { folder }) };
};
const docId = (v) => (typeof v === "string" && DOC_ID_RE.test(v) && v !== "root" ? v : null);

export const commands = [
  {
    name: "doc_put",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({
      name: z.string().describe(t("fields.doc_put.name")),
      text: z.string().describe(t("fields.doc_put.text")).optional(),
      content_base64: z.string().describe(t("fields.file_put.content_base64")).optional(),
      note_id: z.int().describe(t("fields.file_list.note_id")).optional(),
      doc_id: z.string().describe(t("fields.doc_put.doc_id")).optional(),
      folder: z.string().describe(t("fields.doc_folder")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      if (input.doc_id != null && !docId(input.doc_id)) return problem("doc_id_invalid");
      const reach = await reachOf(ctx);
      if (!reach.ok) return reach;
      const at = folderIn(ctx, input, reach.data.write);
      if (at.problem) return at.problem;
      const r = await ctx.callSocial(
        "/docs/put",
        postJson({
          name: input.name,
          text: input.text,
          content_base64: input.content_base64,
          note_id: input.note_id,
          doc_id: input.doc_id,
          folder: at.folder,
          ...actorBody(ctx),
        }),
      );
      return r.ok && r.data?.doc_id ? ok(r.data) : workerError("social", r);
    },
    summary: (d) => t("registry.doc_put.summary", { id: d.doc_id, name: d.name }),
  },
  {
    name: "doc_get",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({ doc_id: z.string().describe(t("fields.doc_id")) }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const id = docId(input.doc_id);
      if (!id) return problem("doc_id_invalid");
      const reach = await reachOf(ctx);
      if (!reach.ok) return reach;
      const r = await ctx.callSocial("/docs/get", postJson({ doc_id: id, allow: { roles: reach.data.read } }));
      if (!(r.ok && r.data?.doc_id)) return workerError("social", r);
      // an answer about another file is not an answer to this question
      return r.data.doc_id === id ? fromSocial(r) : problem("doc_mismatch", { id });
    },
    summary: (d) => t("registry.doc_get.summary", { id: d.doc_id, name: d.name }),
  },
  {
    name: "doc_list",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({
      limit: z.int().describe(t("fields.doc_list.limit")).default(50),
      folder: z.string().describe(t("fields.doc_folder")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const limit = Math.min(Math.max(Math.trunc(Number(input.limit)) || 50, 1), DOC_LIST_MAX);
      const reach = await reachOf(ctx);
      if (!reach.ok) return reach;
      const at = folderIn(ctx, input, reach.data.read);
      if (at.problem) return at.problem;
      const r = await ctx.callSocial("/docs/list", postJson({ limit, folder: at.folder }));
      return r.ok && Array.isArray(r.data?.files) ? ok(r.data) : workerError("social", r);
    },
    summary: (d) => t("registry.doc_list.summary", { n: d.files.length }),
  },
  {
    name: "drive_search",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({
      query: z.string().describe(t("fields.drive_search.query")),
      limit: z.int().describe(t("fields.doc_list.limit")).default(20),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const query = String(input.query ?? "").trim();
      if (!query) return problem("drive_query_required");
      const reach = await reachOf(ctx);
      if (!reach.ok) return reach;
      const limit = Math.min(Math.max(Math.trunc(Number(input.limit)) || 20, 1), DOC_LIST_MAX);
      const r = await ctx.callSocial(
        "/docs/drive_search",
        postJson({ query, limit, allow: { roles: reach.data.search } }),
      );
      return r.ok && Array.isArray(r.data?.files)
        ? ok({ ...r.data, notice: t("registry.drive.notice") })
        : workerError("social", r);
    },
    summary: (d) => t("registry.drive_search.summary", { n: d.files.length }),
  },
  {
    name: "drive_read",
    scope: "read",
    ui: { caller: "agent" },
    schema: z.object({ doc_id: z.string().describe(t("fields.drive_read.doc_id")) }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const id = docId(input.doc_id);
      if (!id) return problem("doc_id_invalid");
      const reach = await reachOf(ctx);
      if (!reach.ok) return reach;
      const r = await ctx.callSocial("/docs/drive_read", postJson({ doc_id: id, allow: { roles: reach.data.read } }));
      if (!(r.ok && r.data?.doc_id)) return workerError("social", r);
      return r.data.doc_id === id
        ? ok({ ...r.data, notice: t("registry.drive.notice") })
        : problem("doc_mismatch", { id });
    },
    summary: (d) => t("registry.drive_read.summary", { id: d.doc_id, name: d.name }),
  },
];
