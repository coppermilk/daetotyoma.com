import { loadInstagram, loadPinterest } from "./feeds";
import { computeTruth } from "./truth";
import { sketchRows, type SketchRow } from "./admin";
import { pointChart, timelineChart, seasonsChart, byMonth } from "./admin-charts";
import { yearMedian } from "../../shared/metrics.mjs";
import { fromData } from "./admin-build";

/**
 * Data of the admin «Видео» page (/admin/content/video/) — the same for the page itself and its parts (part/[part].astro).
 * The page serves the first STEP rows of the table and the rest in parts of STEP: all at once it weighed a megabyte of HTML
 * (188 sketches, three charts in two versions and the pin table); now neither the page nor a part exceeds 200 KB.
 */
export const STEP = 50;
/** How many parts a list of `total` rows has (the first is on the page itself). */
export const partsOf = (total: number) => Math.max(1, Math.ceil(total / STEP));
/** Rows of part k (1-based). */
export const partRows = <T>(rows: T[], k: number): T[] => rows.slice((k - 1) * STEP, k * STEP);

const dual = (wide: string, narrow: string) =>
  wide ? `<div class="chart-d">${wide}</div><div class="chart-m">${narrow}</div>` : "";

async function build() {
  const builtAt = Date.now();
  const rows: SketchRow[] = (await sketchRows()).slice().sort((a, b) => b.views - a.views);
  const truth = await computeTruth(); // total views come from the single source of truth, not a sum of our own
  // Pinterest is a separate block, not in the common table: pin impressions, saves, clicks and outbound clicks are a different
  // quantity and are not views; their totals come from the truth (truth.pinterest, shared/metrics.mjs → pinterestStats). Only
  // video views of pins count toward sketch and truth views (the PINTEREST_VIEWS flag).
  const pin = loadPinterest();
  const pins = (pin?.boards ?? [])
    .flatMap((b) => b.pins.map((x) => ({ ...x, board: b.name })))
    .filter((x) => x.stats)
    .sort((a, b) => (b.stats!.impressions ?? 0) - (a.stats!.impressions ?? 0));
  // yearly median — the same definition as «Сегодня» (shared/metrics.mjs): short videos over the 365 days before the build
  const year = yearMedian(rows, builtAt);
  // what the feeds wrote (titles, hashtags, series, pins and boards, Pinterest's errors) is content: marked in the pseudo build
  return fromData({ builtAt, rows, truth, pin, pins, yearMedian: year.median ?? 0, yearCount: year.count });
}
let memo: ReturnType<typeof build> | null = null;
export function videoData() {
  memo ??= build();
  return memo;
}

/** The page's three charts, each in two versions: wide for desktop and narrow for phone; CSS decides which shows (.chart-d / .chart-m). */
export async function videoCharts() {
  const { rows, yearMedian: med } = await videoData();
  const ig = loadInstagram(); // for the chart marker: the date from which Instagram has views
  const shortsRows = rows.filter((r) => r.kind === "short");
  const recent = shortsRows
    .filter((r) => r.published)
    .sort((a, b) => b.published!.localeCompare(a.published!))
    .slice(0, 16);
  const months = byMonth(rows);
  const igSince =
    ig?.items
      .filter((i) => i.views != null && i.timestamp)
      .map((i) => i.timestamp!)
      .sort()[0] ?? null;
  return {
    point: dual(pointChart(recent, med), pointChart(recent, med, true)),
    timeline: dual(timelineChart(months, igSince), timelineChart(months, igSince, true)),
    seasons: dual(seasonsChart(months), seasonsChart(months, true)),
  };
}
