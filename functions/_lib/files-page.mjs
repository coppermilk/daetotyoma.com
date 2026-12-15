// The admin «Files» block: the list of correspondence files, «Attach file» and soft delete. Data only through the registry commands
// file_list, file_get, file_put, file_delete (functions/_lib/commands/files.mjs); the block is on the board and in a note thread
// (board-http.mjs). public/admin/files.js uploads, deleting and opening are plain forms and links.
import { esc, fmtN, when } from "./html.mjs";
import { block, empty } from "./components.mjs";
import { FILE_MIMES, MAX_FILE_BYTES } from "../../shared/filemeta.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** How many files the block shows; the list is requested one row longer to know there are more. */
export const FILES_SHOWN = 50;
/** After how many days the bytes of a deleted file are gone for good (workers/go/src/files.mjs, RETENTION_DAYS). */
const RETENTION_DAYS = 90;
/** Extensions the file picker accepts (jpeg is the second name of jpg). */
const EXTENSIONS = [...Object.values(FILE_MIMES), "jpeg"];
const TYPES = Object.values(FILE_MIMES).join(", ");
const MB = MAX_FILE_BYTES / 1024 / 1024;

const sizeText = (n) =>
  n >= 1024 * 1024
    ? t("files.sizeMb", { n: (Math.round((n / 1024 / 1024) * 10) / 10).toString().replace(".", ",") })
    : n >= 1024
      ? t("files.sizeKb", { n: fmtN(n / 1024) })
      : t("files.sizeB", { n: fmtN(n) });

const authorName = (roles, id) => (id === "admin" ? t("files.me") : roles.find((r) => r.id === id)?.name || id);

function row(f, { base, roles, back }) {
  const noteLink = f.note_id
    ? `<a href="${base}/${Number(f.note_id)}">${t("files.noteLink", { id: Number(f.note_id) })}</a>`
    : "—";
  const del = `<details class="file-del"><summary class="btn ghost">${t("files.delete")}</summary><form method="post" action="${base}/files/${esc(f.id)}/delete"><p>${esc(t("files.deleteAsk", { name: f.name }))} <span class="muted">${t("files.deleteNote", { days: RETENTION_DAYS })}</span></p><input type="hidden" name="back" value="${esc(back)}"><button type="submit" class="danger">${t("files.deleteConfirm")}</button></form></details>`;
  return `<tr><td class="file-name"><b>${esc(f.name)}</b></td><td class="m-hide">${esc(f.mime)}</td><td>${sizeText(f.size)}</td><td class="m-hide">${esc(authorName(roles, f.author_role))}</td><td class="m-hide">${when(f.created_at)}</td><td>${noteLink}</td><td class="file-act"><a class="btn ghost" href="${base}/files/${esc(f.id)}/open" target="_blank" rel="noopener">${t("files.open")}</a>${del}</td></tr>`;
}

/**
 * The «Files» block: { html, dev }. files — the file_list answer (null — not received, error — why), noteId — the note the file is
 * attached to (in a thread), otherwise the note number field is free; base — the board address; back — where to return after deleting.
 */
export function filesBlock({ files, error = "", noteId = 0, base, roles = [], back }) {
  const list = (files || []).slice(0, FILES_SHOWN);
  const table = list.length
    ? `<div class="scroll"><table class="files"><thead><tr><th>${t("files.colName")}</th><th class="m-hide">${t("files.colType")}</th><th>${t("files.colSize")}</th><th class="m-hide">${t("files.colAuthor")}</th><th class="m-hide">${t("files.colDate")}</th><th>${t("files.colNote")}</th><th></th></tr></thead><tbody>${list.map((f) => row(f, { base, roles, back })).join("")}</tbody></table></div>${(files || []).length > FILES_SHOWN ? `<p class="muted">${t("files.shown", { n: FILES_SHOWN })}</p>` : ""}`
    : empty(t("files.emptyTitle"), t("files.emptyText"));
  const noteField = noteId
    ? `<input type="hidden" name="note_id" value="${Number(noteId)}"><p class="muted">${t("files.noteHere")}</p>`
    : `<label>${t("files.noteNo")}<input name="note_id" inputmode="numeric" autocomplete="off"></label>`;
  const form = `<form class="file-form" id="file-form" hidden data-action="${base}/files" data-max="${MAX_FILE_BYTES}" data-types="${esc(EXTENSIONS.join(","))}" data-list="${esc(TYPES)}" data-mb="${MB}"><p class="muted">${esc(t("files.limits", { types: TYPES, mb: MB }))}</p><label>${t("files.pick")}<input type="file" name="file" accept="${esc(EXTENSIONS.map((e) => `.${e}`).join(","))}"></label>${noteField}<div class="act"><button type="submit">${t("files.send")}</button><span class="muted" id="file-status" role="status" aria-live="polite"></span></div></form><p><button type="button" class="btn" id="file-attach" hidden>${t("files.attach")}</button></p>`;
  const body = `<p class="muted blk-lead">${t("files.lead")}</p>${error ? `<p class="msg">${esc(t("files.failed", { error }))}</p>` : ""}${form}${table}`;
  return block("files", t("files.title"), body, {
    note: files ? String(Math.min(files.length, FILES_SHOWN)) + ((files || []).length > FILES_SHOWN ? "+" : "") : "",
  });
}
