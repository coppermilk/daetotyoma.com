/**
 * Last known views of Instagram reels — a fallback for the «Контент» top. Instagram views come only from insights, and when
 * Meta does not return them (e.g. "(#10) Application does not have permission" — the token lost instagram_manage_insights),
 * reels do not drop out of the top but are ranked by the last known number from the data/instagram-views.json snapshot. The
 * build writes the snapshot when the feed came with views (like data/truth.json), and it is committed with it.
 * The truth (src/lib/truth.ts) does not use this snapshot: numbers on the site stay "either complete or entirely past".
 */
import fs from "node:fs";
import path from "node:path";
import { SNAPSHOT_WRITE } from "./snapshot.ts";

export interface IgViewsSnapshot {
  as_of: string | null;
  views: Record<string, number>;
}
type Viewed = { id: string; views: number | null };

const FILE = path.join(process.cwd(), "data", "instagram-views.json");

/** Views by id from the feed's videos; null — no video has views (insights did not answer). */
export function viewsOf(items: Viewed[]): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const i of items) if (i.views != null) out[i.id] = i.views;
  return Object.keys(out).length ? out : null;
}

/**
 * If no video has views and a snapshot exists — fill in the last known ones by id (a video missing from the snapshot is new and
 * stays at 0); otherwise the videos as they are. carried — whether they were filled in, as_of — the snapshot date.
 */
export function carryViews<T extends Viewed>(
  items: T[],
  snap: IgViewsSnapshot | null,
): { items: T[]; carried: boolean; as_of: string | null } {
  if (!snap || !Object.keys(snap.views).length || viewsOf(items)) return { items, carried: false, as_of: null };
  return {
    items: items.map((i) => (snap.views[i.id] != null ? { ...i, views: snap.views[i.id] } : i)),
    carried: true,
    as_of: snap.as_of,
  };
}

export function readIgViews(): IgViewsSnapshot | null {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8")) as IgViewsSnapshot;
  } catch {
    return null;
  }
}
/** The snapshot is written only if views changed (keys sorted so the diff stays readable). */
export function writeIgViews(snap: IgViewsSnapshot): void {
  if (!SNAPSHOT_WRITE) return;
  const ordered = Object.fromEntries(Object.entries(snap.views).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const next = JSON.stringify({ as_of: snap.as_of, views: ordered }, null, 1) + "\n";
  try {
    const prev = readIgViews();
    if (prev && JSON.stringify(prev.views) === JSON.stringify(ordered)) return;
    fs.writeFileSync(FILE, next);
  } catch (e) {
    console.warn(`[shorts] снимок просмотров Instagram не записан: ${(e as Error).message}`);
  }
}
