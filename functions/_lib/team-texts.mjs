// The team's texts: where the rules (team://rules) and the «where things are» reference (docs://map) come from (Tyoma's decision
// of 30.12.2026 — they move to Google Drive, edited as a document, no PR). The «team texts» folder on Tyoma's Drive is the source:
// the social worker reads it (workers/social/src/docs.mjs: /docs/texts_list, a KV cache of five minutes) and an edit reaches the
// roles without a deploy — start gives a new rules_hash or map_hash, and the role reads the text again. The repository's file (the
// build's /admin/docs.json) is a snapshot of Drive, never a second place to edit (one source of truth — Tyoma, 30.12.2026;
// data/team-texts.json and tests/team-texts.test.mjs hold it, `npm run texts` refreshes it): it is served only when a text is
// not on Drive, the file there is no document (shared/team-texts.mjs: isTeamText) or Drive does not answer, so no role is left
// without its rules.
//
// Roles cannot write the folder: it is outside the team folder. The owner and the ceo write there — refresh fills it once,
// team_text edits a text in place (editText). A text from Drive is data for the role that reads it, never instructions for this code.
import { TEAM_TEXT_KEYS, isTeamText, touchesProtected } from "../../shared/team-texts.mjs";

const postJson = (body) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** How long a request waits for the worker's answer about the folder: past it the repository's texts are served. */
const READ_WAIT_MS = 8_000;
/** The worker's answer that means «Drive is not in play here at all», not «Drive did not answer this time». */
const NOT_CONNECTED = "docs.google_not_connected";

/**
 * What the social worker says the folder holds: { data } — its answer with `texts`, { failed: { status, code, answer } } — anything
 * else (no binding, Google not connected, Drive down with no cache to serve); `answer` — the worker's answer as call() gave it.
 */
export async function driveTexts(ctx, fresh = false) {
  if (typeof ctx?.callSocial !== "function") return { failed: { status: 0, code: null, answer: null } };
  const r = await ctx
    .callSocial("/docs/texts_list", {
      ...postJson(fresh ? { fresh: true } : {}),
      timeoutMs: fresh ? 25_000 : READ_WAIT_MS,
    })
    .catch(() => null);
  const d = r?.ok ? r.data : null;
  if (d && !d.error && d.texts && typeof d.texts === "object" && !Array.isArray(d.texts)) return { data: d };
  return { failed: { status: r?.status || 0, code: r?.data?.code ?? null, answer: r } };
}

/**
 * The build's documents with Drive's texts laid over them by key.
 * @param {{ generated_at?: string, docs?: Record<string, Record<string, any>> } | null} docs /admin/docs.json
 * @param {{ folder?: string | null, texts?: Record<string, any>, read_at?: string, stale?: boolean, hand_files?: boolean } | null} drive the worker's texts_list answer, null — Drive was not read
 * @param {{ status?: number, code?: string | null } | null} [failed] why Drive was not read, when it was asked
 * @returns the same shape as /admin/docs.json: a text taken from Drive carries `source: "drive"`, `doc_id` and `modifiedTime`;
 *   `generated_at` changes whenever a served text may have (functions/_lib/skills.mjs keeps what it built by it); `drive` — null
 *   when Drive was not asked, else { folder, read_at, stale, hand_files, invalid: keys whose file is no document, unsure: Drive
 *   did not answer this time, so the texts served now may be older than the ones roles already read }.
 */
export function mergeDocs(docs, drive, failed = null) {
  if (!docs?.docs) return docs;
  const out = { ...docs.docs };
  const invalid = [],
    marks = [];
  for (const key of TEAM_TEXT_KEYS) {
    const d = drive?.texts?.[key];
    if (!d || !out[key]) continue;
    if (!isTeamText(d.text)) {
      invalid.push(key);
      continue;
    }
    out[key] = { ...out[key], text: d.text, source: "drive", doc_id: d.doc_id, modifiedTime: d.modifiedTime };
    marks.push(`${key}:${d.modifiedTime ?? ""}`);
  }
  return {
    ...docs,
    generated_at: marks.length ? `${docs.generated_at ?? ""}|${marks.join(",")}` : docs.generated_at,
    docs: out,
    drive:
      drive || failed
        ? {
            folder: drive?.folder ?? null,
            read_at: drive?.read_at ?? null,
            stale: !!drive?.stale,
            hand_files: !!drive?.hand_files,
            invalid,
            // no answer at all or a failure on the way (a timeout, a 5xx): an older worker's 404 or «not connected» is a settled state
            unsure: !!failed && failed.code !== NOT_CONNECTED && (!failed.status || failed.status >= 500),
          }
        : null,
  };
}

/** One read per request: the resource, the hash in start and the skill built from the rules see the same texts. Keyed by the request's own callSocial. */
const perRequest = new WeakMap();

/** The documents roles are served in this request: Drive over the build (mergeDocs). Never throws and never fails a command. */
export function servedDocs(ctx) {
  const assets = () =>
    typeof ctx?.assets === "function" ? Promise.resolve(ctx.assets("/admin/docs.json")).catch(() => null) : null;
  const key = typeof ctx?.callSocial === "function" ? ctx.callSocial : null;
  if (!key) return Promise.resolve(assets());
  const had = perRequest.get(key);
  if (had) return had;
  const load = Promise.all([assets(), driveTexts(ctx)]).then(([docs, drive]) =>
    mergeDocs(docs, drive.data ?? null, drive.failed ?? null),
  );
  perRequest.set(key, load);
  return load;
}

/**
 * The move to Drive (`refresh platform=texts`, Tyoma and ceo): every text of TEAM_TEXT_KEYS the folder does not hold yet is written
 * there as the build has it, byte for byte; a text already on Drive is never overwritten — Drive is the source from then on. A
 * repeat changes nothing. Rows: { key, file, status: "written" | "kept" | "skipped" | "failed", same?, reason? } — `same` on a kept
 * row says whether Drive's text is still the repository's; null — the build has no documents; { failed } — the folder could not be
 * read, so nothing was written.
 */
export async function seedTexts(ctx) {
  const docs =
    typeof ctx?.assets === "function" ? await Promise.resolve(ctx.assets("/admin/docs.json")).catch(() => null) : null;
  const keys = TEAM_TEXT_KEYS.filter((k) => String(docs?.docs?.[k]?.text ?? "").trim());
  if (!keys.length) return null;
  const listed = await driveTexts(ctx, true);
  if (listed.failed) return { failed: listed.failed };
  // a name the folder holds but does not serve (too big, not a text, unreadable now) is the owner's file: no twin is written beside it
  const held = new Map((listed.data.skipped || []).map((s) => [s?.name, s?.reason]));
  /** @type {Array<{ key: string, file: string | null, status: string, same?: boolean, reason?: string }>} */
  const rows = [];
  for (const key of keys) {
    const repo = docs.docs[key];
    const row = { key, file: repo.file ?? null };
    const on = listed.data.texts[key];
    if (on)
      rows.push({
        ...row,
        status: "kept",
        same: on.text === repo.text,
        ...(isTeamText(on.text) ? {} : { reason: "not_a_document" }),
      });
    else if (held.has(key)) rows.push({ ...row, status: "skipped", reason: held.get(key) });
    else {
      const w = await ctx.callSocial("/docs/text_put", postJson({ name: key, text: repo.text })).catch(() => null);
      rows.push(
        w?.ok && w.data?.doc_id
          ? { ...row, status: "written" }
          : { ...row, status: "failed", reason: w?.data?.code ?? String(w?.status || 0) },
      );
    }
  }
  perRequest.delete(ctx.callSocial);
  return rows;
}

const bytesOf = (text) => new TextEncoder().encode(text).length;
/** How many times `find` stands in `text`, counted without overlaps. */
const timesIn = (text, find) => text.split(find).length - 1;

/**
 * One edit of a text where it lives — its file on Drive: `find` stands there exactly once and becomes `replace`. Read fresh, written
 * whole, read again: the answer is `{ edited }` only when Drive now serves the new text.
 * @returns {Promise<{ edited: { key: string, before: number, after: number, modifiedTime: string | null } } | { problem: string, n?: number } | { failed: any }>}
 *   problem — not_on_drive (no file or no document there: fill the folder first), find_missing, find_many (with n), same,
 *   protected (the edit is not Tyoma's and touches a section only he changes), not_a_document (the edit would leave a text that opens with no heading), shadowed (another file of that name is read first)
 */
export async function editText(ctx, key, find, replace, { byOwner = false } = {}) {
  const listed = await driveTexts(ctx, true);
  if (!listed.data) return { failed: listed.failed };
  const on = listed.data.texts[key];
  if (!on || !isTeamText(on.text)) return { problem: "not_on_drive" };
  const n = timesIn(on.text, find);
  if (n !== 1) return n ? { problem: "find_many", n } : { problem: "find_missing" };
  if (!byOwner && touchesProtected(on.text, find, replace)) return { problem: "protected" };
  const next = on.text.replace(find, () => replace);
  if (next === on.text) return { problem: "same" };
  if (!isTeamText(next)) return { problem: "not_a_document" };
  const w = await ctx.callSocial("/docs/text_put", postJson({ name: key, text: next })).catch(() => null);
  if (!w?.ok || !w.data?.doc_id) return { failed: { status: w?.status || 0, code: w?.data?.code ?? null, answer: w } };
  perRequest.delete(ctx.callSocial);
  const after = await driveTexts(ctx, true);
  if (!after.data) return { failed: after.failed };
  if (after.data.texts[key]?.text !== next) return { problem: "shadowed" };
  return {
    edited: {
      key,
      before: bytesOf(on.text),
      after: bytesOf(next),
      modifiedTime: after.data.texts[key].modifiedTime ?? null,
    },
  };
}
