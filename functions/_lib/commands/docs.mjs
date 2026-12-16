// Registry commands — team documents on Google Drive: put, read, list. The store and the folder rules are the social worker
// (workers/social/src/docs.mjs: the Drive token, the folder `docs:folder`, the registered ids); here — input, the right, the id
// check at the edge and shaping the answer. Registry and rules — ../commands.mjs.
// The Drive token reads the whole Drive, so the edge does not trust a free id: it passes only a Drive id of the plain shape and
// accepts only the answer about that very file; whether the file is inside the team folder and registered is decided by the worker.
import * as z from "zod";
import { t } from "../../../shared/phrases/admin.mjs";
import { ok, fromSocial, actorBody } from "./core.mjs";
import { problem, workerError } from "./errors.mjs";

/** A Drive file id: letters, digits, `_` and `-` only — no URL, path, query or `root`-style alias reaches the worker. */
export const DOC_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
export const DOC_LIST_MAX = 100;
/** The worker takes only POST with a JSON body (anything else is 405). */
const postJson = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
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
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      if (input.doc_id != null && !docId(input.doc_id)) return problem("doc_id_invalid");
      const r = await ctx.callSocial(
        "/docs/put",
        postJson({
          name: input.name,
          text: input.text,
          content_base64: input.content_base64,
          note_id: input.note_id,
          doc_id: input.doc_id,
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
      const id = docId(input.doc_id);
      if (!id) return problem("doc_id_invalid");
      const r = await ctx.callSocial("/docs/get", postJson({ doc_id: id }));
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
    schema: z.object({ limit: z.int().describe(t("fields.doc_list.limit")).default(50) }),
    run: async (ctx, input = {}) => {
      const limit = Math.min(Math.max(Math.trunc(Number(input.limit)) || 50, 1), DOC_LIST_MAX);
      const r = await ctx.callSocial("/docs/list", postJson({ limit }));
      return r.ok && Array.isArray(r.data?.files) ? ok(r.data) : workerError("social", r);
    },
    summary: (d) => t("registry.doc_list.summary", { n: d.files.length }),
  },
];
