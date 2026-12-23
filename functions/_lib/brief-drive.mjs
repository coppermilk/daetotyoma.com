// A role brief on Google Drive and its mirror on the site (task 753): the edge between the two workers. The go worker keeps the
// mirror and what it remembers about the file (workers/go/src/team.mjs: /api/team/<id>/brief-drive) but has no Drive sign-in; the
// social worker reads and writes the file (workers/social/src/docs.mjs: /docs/brief_get, /docs/brief_put) but knows nothing of the
// team. Here they meet: `syncBrief` at a role's start and for `refresh platform=briefs`, `pushBrief` after team_brief and
// brief_propose saved the mirror. What to do with a changed file is decided by shared/brief-sync.mjs.
//
// Nothing here fails a command: Drive is down — the role works by the mirror, the reason goes to the role's card (go:
// brief_drive_note, shown by role_brief) and to the log. Who may edit a brief is not decided here (shared/brief-rights.mjs, the go worker).
import { BRIEF_CHARS_MAX, decideSync, writeFailed } from "../../shared/brief-sync.mjs";
import { hasBrief } from "../../shared/brief-rights.mjs";
import { isService } from "../../shared/org.mjs";
import { spoken } from "../../shared/phrases/refusals.mjs";

const postJson = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const statePath = (id) => `/api/team/${encodeURIComponent(id)}/brief-drive`;
const chars = (s) => [...String(s ?? "")].length;
const log = (id, what, detail = "") => console.warn(`brief sync: ${id}: ${what}${detail ? ` (${detail})` : ""}`);

/** A call to the social worker's brief routes: { data } — an answer about this very role, { failed: { status, code } } — anything else. */
async function drive(ctx, tail, body) {
  if (typeof ctx.callSocial !== "function") return { failed: { status: 0 } };
  const r = await ctx.callSocial(`/docs/${tail}`, postJson(body)).catch(() => null);
  if (r?.ok && r.data && !r.data.error && r.data.role === body.role) return { data: r.data };
  return { failed: { status: r?.status || 0, code: r?.data?.code ?? null } };
}

/** Tell the go worker what happened with the file: its answer ({ brief, drive, unchanged }) or null when it did not take it. */
async function report(ctx, id, body) {
  const r = await ctx.callGo(statePath(id), postJson(body)).catch(() => null);
  return r?.ok && r.data?.drive ? r.data : null;
}

/**
 * Write the mirror text to the role's file on Drive and tell the go worker. A failed write leaves the mirror ahead (the next
 * sync pushes it) with the reason in the card.
 * @returns {Promise<{ ok: true, doc_id: string, modified: string, created: boolean } | { ok: false, status: number }>}
 */
export async function pushBrief(ctx, id, text, note = null) {
  const w = await drive(ctx, "brief_put", { role: id, text: String(text ?? "") });
  if (w.failed || !w.data.doc_id || !w.data.modifiedTime) {
    const status = w.failed?.status || 0;
    log(
      id,
      "the file was not written, the mirror stays ahead",
      `status ${status}${w.failed?.code ? `, ${w.failed.code}` : ""}`,
    );
    await report(ctx, id, { op: "pending", note: writeFailed(status) });
    return { ok: false, status };
  }
  await report(ctx, id, {
    op: "pushed",
    doc_id: w.data.doc_id,
    modified: w.data.modifiedTime,
    ...(note ? { note } : {}),
  });
  return { ok: true, doc_id: w.data.doc_id, modified: w.data.modifiedTime, created: !!w.data.created };
}

/** What a command adds to its answer after pushBrief: where the file is, or the coded warning that it was not written. */
export const driveAnswer = (pushed) =>
  pushed.ok
    ? { drive: { doc_id: pushed.doc_id, modified: pushed.modified } }
    : { drive: null, ...spoken({ warning: writeFailed(pushed.status) }) };

/**
 * Bring the mirror and the file together (shared/brief-sync.mjs: decideSync). `writing` — a command is about to write a new
 * text: only an edit of the owner on Drive is taken first (so it lands in the brief history), nothing is written to Drive.
 * Never throws. `status`: ok · pushed · recreated · pulled · restored · kept · pending · none (no brief, no file) · skipped (the go
 * worker did not say how the mirror stands) · failed.
 * @returns {Promise<{ role: string, status: string, before: number, after: number, note?: string, brief?: { text: string, by: string|null, at: string|null }|null }>}
 */
export async function syncBrief(ctx, id, { writing = false } = {}) {
  const out = (status, before, after = before, note = null) => ({
    role: id,
    status,
    before,
    after,
    ...(note ? { note: note.error } : {}),
  });
  try {
    const g = await ctx.callGo(statePath(id));
    if (!(g?.ok && g.data?.drive)) return out("skipped", 0);
    const mirror = g.data.brief?.text ?? "";
    const state = g.data.drive;
    const before = chars(mirror);
    if (!state.id && !state.pending && !mirror) return out("none", 0);
    const got = await drive(ctx, "brief_get", { role: id, ...(state.at ? { since: state.at } : {}) });
    const file = got.failed ? { failed: got.failed } : got.data;
    const d = decideSync({ mirror, state, file, max: BRIEF_CHARS_MAX, writing });
    if (d.op === "none") return out("ok", before);
    if (d.op === "pull") {
      const r = await report(ctx, id, { op: "pulled", doc_id: file.doc_id, modified: file.modifiedTime, text: d.text });
      if (!r) {
        log(id, "the go worker did not take the file's text, the mirror stays");
        return out("kept", before);
      }
      if (!r.unchanged) log(id, "the owner's edit on Drive is taken into the mirror");
      // `brief` — the mirror as it is now, for the start that is being answered
      return { ...out(r.unchanged ? "ok" : "pulled", before, chars(r.brief?.text)), brief: r.brief ?? null };
    }
    // a command that is about to write overwrites the file itself: no push, no restore and no note before it
    if (writing) return out("ok", before);
    if (d.op === "push" || d.op === "restore") {
      if (d.note) log(id, d.note.error);
      const p = await pushBrief(ctx, id, mirror, d.note ?? null);
      return out(
        p.ok ? (d.op === "restore" ? "restored" : d.note ? "recreated" : "pushed") : "pending",
        before,
        before,
        d.note,
      );
    }
    log(
      id,
      d.note.error,
      got.failed ? `status ${got.failed.status}${got.failed.code ? `, ${got.failed.code}` : ""}` : "",
    );
    await report(ctx, id, { op: "kept", note: d.note });
    return out("kept", before, before, d.note);
  } catch (err) {
    log(id, "sync failed", String(err?.message || err));
    return out("failed", 0);
  }
}

/**
 * `refresh platform=briefs`: every role that can have a brief is synced with its file — the first run exports the briefs to
 * Drive (the migration), a repeat changes nothing. Per role: status and the brief's length before and after.
 */
export async function syncAllBriefs(ctx) {
  const team = await ctx.callGo("/api/team");
  const roles = Array.isArray(team?.data?.roles) ? team.data.roles : null;
  if (!roles) return null;
  const briefs = [];
  for (const role of roles.filter((r) => hasBrief(r, isService))) {
    const { brief: _text, ...row } = await syncBrief(ctx, role.id);
    if (row.status !== "none") briefs.push(row);
  }
  return briefs;
}
