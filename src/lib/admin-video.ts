import { loadInstagram, loadPinterest } from "./feeds";
import { computeTruth } from "./truth";
import { sketchRows, type SketchRow } from "./admin";
import { pointChart, timelineChart, seasonsChart, byMonth } from "./admin-charts";
import { yearMedian } from "../../shared/metrics.mjs";
import { fromData } from "./admin-build";

/**
 * Данные страницы «Видео» админки (/admin/content/video/) — одни для самой страницы и для её частей (part/[part].astro).
 * Страница отдаёт первые STEP строк таблицы, остальное — частями по STEP: раньше она весила мегабайт HTML (188 скетчей, три
 * графика в двух версиях и таблица пинов разом), теперь ни страница, ни часть не тяжелее 200 КБ (план упрощения админки, шаг 3).
 */
export const STEP = 50;
/** Сколько частей у списка из total строк (первая — на самой странице). */
export const partsOf = (total: number) => Math.max(1, Math.ceil(total / STEP));
/** Строки части k (с единицы). */
export const partRows = <T>(rows: T[], k: number): T[] => rows.slice((k - 1) * STEP, k * STEP);

const dual = (wide: string, narrow: string) =>
  wide ? `<div class="chart-d">${wide}</div><div class="chart-m">${narrow}</div>` : "";

async function build() {
  const builtAt = Date.now();
  const rows: SketchRow[] = (await sketchRows()).slice().sort((a, b) => b.views - a.views);
  const truth = await computeTruth(); // итог просмотров — из единого источника истины, не своя сумма
  // Pinterest — отдельный блок, не в общей таблице: показы (impressions), сохранения, клики и переходы пинов — другая величина,
  // в просмотры не входят; их суммы — из истины (truth.pinterest, shared/metrics.mjs → pinterestStats). В просмотры скетча и
  // истины входят только видео-просмотры пинов (флаг PINTEREST_VIEWS, решение Тёмы 26.11.2026).
  const pin = loadPinterest();
  const pins = (pin?.boards ?? [])
    .flatMap((b) => b.pins.map((x) => ({ ...x, board: b.name })))
    .filter((x) => x.stats)
    .sort((a, b) => (b.stats!.impressions ?? 0) - (a.stats!.impressions ?? 0));
  // медиана за год — одно определение с «Сегодня» (shared/metrics.mjs): короткие ролики за 365 дней до момента сборки
  const year = yearMedian(rows, builtAt);
  // what the feeds wrote (titles, hashtags, series, pins and boards, Pinterest's errors) is content: marked in the pseudo build
  return fromData({ builtAt, rows, truth, pin, pins, yearMedian: year.median ?? 0, yearCount: year.count });
}
let memo: ReturnType<typeof build> | null = null;
export function videoData() {
  memo ??= build();
  return memo;
}

/** Три графика страницы, каждый в двух версиях: широкая для экрана и узкая для телефона; какую показать — решает CSS (.chart-d / .chart-m). */
export async function videoCharts() {
  const { rows, yearMedian: med } = await videoData();
  const ig = loadInstagram(); // для пометки на графике: с какой даты у Instagram есть просмотры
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
