import type { Short } from "./shorts";

/**
 * Which copy of a sketch to show — one function for «Контент» (the merge in src/lib/shorts.ts → cluster) and «Коллаборации»
 * (data/videos.json → collabs, src/lib/truth.ts): the network with the most views, on a tie the most likes, then the newer
 * one. A copy without views (null or 0 — e.g. Instagram without insights) is chosen only if no copy has numbers. A pure
 * module without JSON or feeds — tests call it (tests/best.test.mjs).
 */
type Copy = Pick<Short, "views" | "likes" | "published">;
const time = (c: Copy) => (c.published ? Date.parse(c.published) || 0 : 0);

export function bestCopy<T extends Copy>(copies: T[]): T | undefined {
  const counted = copies.filter((c) => (c.views ?? 0) > 0);
  const pool = counted.length ? counted : copies;
  return [...pool].sort(
    (a, b) => (b.views ?? 0) - (a.views ?? 0) || (b.likes ?? 0) - (a.likes ?? 0) || time(b) - time(a),
  )[0];
}

/** Sketch key in data/videos.json → collabs: "title key|YYYY-MM-DD" (the key from the merge and the day of the earliest
 *  upload, UTC) — series repeat a title («если бы я учился в хогвартсе» — 28 sketches), the day tells the episodes apart. */
export const sketchRef = (s: Pick<Short, "key" | "published" | "copies">): string => {
  const days = [s, ...s.copies]
    .map((c) => c.published)
    .filter((d): d is string => !!d)
    .map((d) => new Date(d).toISOString().slice(0, 10))
    .sort();
  return `${s.key}|${days[0] ?? ""}`;
};

/** Sketch by "key|day": the one whose title key and earliest upload day match. None — undefined. */
export function findSketch<T extends Pick<Short, "key" | "published" | "copies" | "kind">>(
  sketches: T[],
  ref: string,
): T | undefined {
  return sketches.find((s) => s.kind === "short" && sketchRef(s) === ref);
}
