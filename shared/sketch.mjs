// A sketch is one video across all networks (a row of /admin/videos.json; the merge is src/lib/cluster.ts). Here: its permanent
// admin address and merge overrides, shared by the site functions, the build and tests.
//
// A sketch page's address is /admin/content/video/<id>/, where id is the copy's id on the first network in the order below: it
// does not depend on the title and does not change on rebuild; if the merge is corrected, the address leads to the sketch the
// copy ended up in.
export const SKETCH_ID_ORDER = ["tiktok", "youtube", "instagram", "pinterest"];
/** The sketch's permanent id for the page address; null — the row has no copies. */
export function sketchId(row) {
  for (const p of SKETCH_ID_ORDER) if (row?.by?.[p]?.id) return String(row.by[p].id);
  return null;
}
/** A sketch by the id of any of its copies (exact match); none — null. */
export const findSketch = (videos, id) =>
  (videos || []).find((r) => Object.values(r.by || {}).some((b) => b && String(b.id) === String(id))) || null;

// ---------- merge overrides ----------
// Names are the short link codes of copies (n7su53s). merge — lists of names to treat as one sketch; split — lists of names never
// to merge with each other. Two stores with one meaning: the repository file data/merge_overrides.json (edited by hand) and
// decisions from the sketch page (site KV → /merge-overrides.json → build). The build combines both; overrides beat any heuristic.
const NAME = /^[a-z0-9]{6,12}$/;
/** A clean list of names: link codes without duplicates, sorted (equal decisions compare as strings). */
export const cleanNames = (names) =>
  [
    ...new Set(
      (Array.isArray(names) ? names : String(names ?? "").split(/[\s,]+/))
        .map((x) => String(x).trim().toLowerCase())
        .filter((x) => NAME.test(x)),
    ),
  ].sort();
const keyOf = (names) => cleanNames(names).join(",");
/** The site's decisions, cleaned: { merge: [{ names, at }], split: [{ names, at }] } — junk and duplicates dropped. */
export function cleanDecisions(raw) {
  const pick = (list) => {
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
      .map((d) => ({ names: cleanNames(d?.names ?? d), at: typeof d?.at === "string" ? d.at : null }))
      .filter((d) => d.names.length >= 2 && !seen.has(keyOf(d.names)) && seen.add(keyOf(d.names)));
  };
  return { merge: pick(raw?.merge), split: pick(raw?.split) };
}
/** Add or remove a decision: kind — merge | split, on — add (true) or remove. Returns the new decisions and whether anything changed. */
export function changeDecision(raw, kind, names, on, at = new Date().toISOString()) {
  const d = cleanDecisions(raw),
    list = cleanNames(names);
  if (!["merge", "split"].includes(kind) || list.length < 2) return { decisions: d, changed: false };
  const has = d[kind].some((x) => keyOf(x.names) === keyOf(list));
  if (on === has) return { decisions: d, changed: false };
  d[kind] = on ? [...d[kind], { names: list, at }] : d[kind].filter((x) => keyOf(x.names) !== keyOf(list));
  return { decisions: d, changed: true };
}
/** Combine the repository file's and the site's decisions into the form the merge reads: { merge: [[…]], split: [[…]] }, no duplicates. */
export function mergeOverrides(file = {}, site = {}) {
  const s = cleanDecisions(site);
  const join = (a, b) => {
    const seen = new Set();
    return [...(Array.isArray(a) ? a : []).map(cleanNames), ...b.map((x) => x.names)].filter(
      (n) => n.length >= 2 && !seen.has(keyOf(n)) && seen.add(keyOf(n)),
    );
  };
  return { merge: join(file.merge, s.merge), split: join(file.split, s.split) };
}
/** Decisions that concern the sketch with these copy codes: [{ kind, names, from: "file" | "site", at }]. */
export function decisionsFor(codes, file = {}, site = {}) {
  const mine = new Set(cleanNames(codes)),
    s = cleanDecisions(site),
    out = [];
  for (const kind of ["merge", "split"]) {
    for (const n of (Array.isArray(file[kind]) ? file[kind] : []).map(cleanNames))
      if (n.some((x) => mine.has(x))) out.push({ kind, names: n, from: "file", at: null });
    for (const d of s[kind])
      if (d.names.some((x) => mine.has(x))) out.push({ kind, names: d.names, from: "site", at: d.at });
  }
  return out;
}
