// Admin chart color by outcome: the end of the series above the start — "up" (the same green as a growth number), below —
// "down" (red), equal or too little data — "flat" (color unchanged). One helper for every series chart: the daily line
// (ui.mjs), the KPI sparkline, the monthly line of «Ролики» (src/lib/admin-charts.ts). Bars and year comparisons are not a
// start-to-end series; their color is different.
/** values — numbers in order (null/NaN are skipped); fewer than two numbers — "flat". */
export function trendOf(values) {
  const v = (values || []).filter((x) => x != null && x !== "" && Number.isFinite(+x)).map(Number);
  if (v.length < 2) return "flat";
  const d = v[v.length - 1] - v[0];
  return d > 0 ? "up" : d < 0 ? "down" : "flat";
}
