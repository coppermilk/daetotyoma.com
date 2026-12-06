// Цвет графика админки по итогу: конец ряда выше начала — «up» (тот же зелёный, что у числа роста), ниже — «down» (красный),
// равно или данных мало — «flat» (цвет как был). Один помощник на все графики-ряды: линия по дням (ui.mjs), спарклайн KPI,
// месячная линия «Роликов» (src/lib/admin-charts.ts). Столбики и сравнение лет — не ряд «от начала к концу», их цвет иной.
/** values — числа по порядку (или null/NaN — пропускаются); меньше двух чисел — «flat». */
export function trendOf(values) {
  const v = (values || []).filter((x) => x != null && x !== "" && Number.isFinite(+x)).map(Number);
  if (v.length < 2) return "flat";
  const d = v[v.length - 1] - v[0];
  return d > 0 ? "up" : d < 0 ? "down" : "flat";
}
