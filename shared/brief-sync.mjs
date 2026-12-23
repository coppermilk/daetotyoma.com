// A role brief lives on Google Drive, the site keeps a mirror (task 753): the rules of the sync, no network here.
//
// The source is the file «Team documents/_briefs/<role id>.md». The site's commands (team_brief, brief_propose) write the file
// and the mirror together; at a role's start and by `refresh platform=briefs` the edge (functions/_lib/brief-drive.mjs)
// asks the social worker for the file (workers/social/src/docs.mjs: brief_get, brief_put) and this module says what to do
// with it. The go worker keeps the mirror and, per role, the file id, the file's modifiedTime at the last sync and the flag
// «the mirror is ahead of Drive» (workers/go/src/team.mjs, columns brief_drive_*).
//
// Who edits whose brief is not decided here: that is BRIEF_RIGHTS (shared/brief-rights.mjs), checked by the go worker on a
// command. Here — only whose hand on Drive counts: the site writes with the owner's own Google sign-in, so a file whose last
// modifier is the signed-in user was written either by the site or by the owner himself; anyone else's edit is not taken.
import { refuse } from "./refusal.mjs";

/** The folder of the briefs inside the team documents folder: not a role id (a role folder starts with a letter), so no doc_put reaches it. */
export const BRIEF_FOLDER = "_briefs";
/** The file of a role's brief in BRIEF_FOLDER. */
export const briefFileName = (role) => `${role}.md`;
/** The brief limit in characters — the go worker's own (BRIEF_MAX in workers/go/src/team.mjs; tests/brief-drive.test.mjs keeps the two equal). */
export const BRIEF_CHARS_MAX = 12000;
/** A brief file is plain text of at most 12 000 characters: more bytes than this cannot be a brief, the file is not downloaded. */
export const BRIEF_FILE_BYTES = 64 * 1024;

/** What a sync may leave in the role's card as its last incident (go: brief_drive_note) — codes, the phrase is put together at the edge. */
export const BRIEF_SYNC_NOTES = [
  "team.brief_drive_down",
  "team.brief_drive_foreign",
  "team.brief_drive_too_long",
  "team.brief_drive_empty",
  "team.brief_drive_conflict",
  "team.brief_drive_recreated",
  "team.brief_drive_write_failed",
];
/** The same incident is written to the card once in this time: a Drive that is down for a day is one line, not one per start. */
export const BRIEF_NOTE_REPEAT_MS = 6 * 3_600_000;

const chars = (s) => [...String(s ?? "")].length;

/** A command saved the mirror but the file on Drive was not written (`status` — what the social worker answered, 0 — nothing). */
export const writeFailed = (status) => refuse("team.brief_drive_write_failed", { status: Number(status) || 0 });

/**
 * What to do with the mirror and the file.
 *   none    — nothing: the file is as the site left it (or the role has no brief and no file);
 *   push    — write the mirror text to the file (first export, a write that failed earlier, a file that is gone);
 *   pull    — take the file's text into the mirror (the previous mirror text goes to the brief history);
 *   keep    — leave both as they are and note why;
 *   restore — somebody else's edit: write the mirror text back over it and note it.
 * @param {object} o
 * @param {string} o.mirror - the brief text on the site ("" — none)
 * @param {{ id?: string|null, at?: string|null, pending?: boolean }} o.state - what the go worker remembers about the file
 * @param {{ failed?: { status?: number }, missing?: boolean, unchanged?: boolean, mine?: boolean, too_big?: boolean, text?: string }} o.file - the social worker's answer
 * @param {number} o.max - the brief limit in characters
 * @param {boolean} [o.writing] - a command is about to write a new text: an edit of the owner on Drive is taken first, so it lands in the history
 * @returns {{ op: "none"|"push"|"pull"|"keep"|"restore", note?: { error: string, params: object }, text?: string }}
 */
export function decideSync({ mirror, state, file, max, writing = false }) {
  const has = !!String(mirror ?? "").trim();
  if (!file || file.failed)
    return { op: "keep", note: refuse("team.brief_drive_down", { status: Number(file?.failed?.status) || 0 }) };
  if (file.missing) {
    if (!has) return { op: "none" };
    // a file the site knew and that is gone (deleted, moved out of the folder) is made again from the mirror
    return state?.id ? { op: "push", note: refuse("team.brief_drive_recreated") } : { op: "push" };
  }
  if (file.unchanged) return state?.pending ? { op: "push" } : { op: "none" };
  // the file changed since the last sync
  if (file.mine !== true) return { op: has ? "restore" : "keep", note: refuse("team.brief_drive_foreign") };
  if (file.too_big || chars(file.text) > max) return { op: "keep", note: refuse("team.brief_drive_too_long", { max }) };
  const text = String(file.text ?? "");
  if (!text.trim()) {
    // an empty file is not «remove the brief»: the mirror stays; a mirror that is ahead (or empty too) just goes to the file
    if (state?.pending) return { op: "push" };
    return has ? { op: "keep", note: refuse("team.brief_drive_empty") } : { op: "none" };
  }
  // both sides changed: the owner's text on Drive is never overwritten by a sync, the mirror is not dropped either
  if (state?.pending && !writing && text.trim() !== String(mirror ?? "").trim())
    return { op: "keep", note: refuse("team.brief_drive_conflict") };
  return { op: "pull", text };
}
