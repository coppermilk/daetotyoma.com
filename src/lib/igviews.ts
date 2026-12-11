/**
 * Последние известные просмотры рилсов Instagram — подстраховка топа «Контента». Просмотры Instagram приходят только из insights,
 * и когда Meta их не отдаёт (23.11.2026: «(#10) Application does not have permission» — у токена пропало право
 * instagram_manage_insights), рилсы не выпадают из топа, а ранжируются по последнему известному числу из снимка
 * data/instagram-views.json. Снимок пишет сборка, когда фид пришёл с просмотрами (как data/truth.json), и коммитится вместе с ним.
 * Истина (src/lib/truth.ts) снимок не использует: числа на сайте остаются «либо полные, либо прошлые целиком».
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

/** Просмотры по id из роликов фида; null — ни у одного ролика просмотров нет (insights не ответили). */
export function viewsOf(items: Viewed[]): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const i of items) if (i.views != null) out[i.id] = i.views;
  return Object.keys(out).length ? out : null;
}

/**
 * Если ни у одного ролика нет просмотров, а снимок есть — подставить последние известные по id (ролик, которого в снимке нет, —
 * новый, без просмотров остаётся 0); иначе ролики как есть. carried — подставили ли, as_of — дата снимка.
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
/** Снимок пишется, только если просмотры изменились (ключи — по порядку, чтобы diff был читаемым). */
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
