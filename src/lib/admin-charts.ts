import { formatViews } from "./format";
import { PLATFORM_NAMES, type Platform } from "./shorts";
import type { SketchRow } from "./admin";
import { trendOf } from "../../shared/trend.mjs";
import { fmtNumber } from "../../shared/i18n.mjs";

/**
 * Графики админки — SVG, собранный при сборке (на сайте нет внешних библиотек: CSP пускает только свои скрипты).
 * По принципу «показывай не данные, а смысл» (картинки Тёмы): разброс между сетями (гантель в таблице), отклонение
 * свежих роликов от медианы (цель), сезоны год к году и причины провалов (пометки на графике).
 * Цвета сетей проверены валидатором палитры (skills/dataviz): различимы при дальтонизме и контрастны на тёмном фоне админки («ночной неон»: docs/ADMIN.md, «Дизайн-система»; значения C — те же токены, что в admin.css).
 */
// Только сети с просмотрами: Pinterest в графиках «Роликов» не участвует (в склейку не идёт, src/lib/shorts.ts)
export const PLATFORM_COLORS: Partial<Record<Platform, string>> = {
  tiktok: "#39c5cf",
  youtube: "#ff7b72",
  instagram: "#d2a8ff",
};
const C = {
  good: "#39ff88",
  bad: "#ff4d4d", // выше / ниже цели (плюс подписи со знаком — не только цвет)
  base: "#6b72b0",
  grid: "#23264a",
  track: "#343868",
  surface: "#0f1022",
  text: "#eceeff",
  muted: "#9096c4",
  accent: "#ff3d9a",
  grey1: "#9096c4",
  grey2: "#6b72b0", // акцент текущего года и приглушённые прошлые
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (n: number) => fmtNumber(Math.round(n));
const r1 = (n: number) => n.toFixed(1);
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const ddmmyyyy = (iso: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join(".") : "");
export const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/** Шаг сетки: 1, 2 или 5 × 10^k, чтобы делений было около parts (3–6 при parts = 4). */
function niceStep(max: number, parts = 4): number {
  const raw = Math.max(max, 1) / parts;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

/** Полоса со скруглённым концом справа (4px), прямым у основания. */
function barPath(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  return `M${r1(x)} ${r1(y)}H${r1(x + w - rr)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + rr)}V${r1(y + h - rr)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w - rr)} ${r1(y + h)}H${r1(x)}Z`;
}

/** Гантель разброса по сетям для строки таблицы: позиция маркера = просмотры / максимум по строке. */
export function spanSvg(row: SketchRow, width = 150): string {
  const h = 22,
    pad = 9;
  const pts = row.platforms.filter((p) => row.by[p]!.views > 0).map((p) => ({ p, v: row.by[p]!.views }));
  if (!pts.length) return "";
  const max = Math.max(...pts.map((d) => d.v));
  const xs = pts.map((d) => ({ ...d, x: pad + ((width - 2 * pad) * d.v) / max }));
  const title = xs.map((d) => `${PLATFORM_NAMES[d.p]} ${fmt(d.v)}`).join(" · ");
  const lo = Math.min(...xs.map((d) => d.x)),
    hi = Math.max(...xs.map((d) => d.x));
  return `<svg class="span" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title>
<line x1="${pad}" y1="${h / 2}" x2="${width - pad}" y2="${h / 2}" stroke="${C.track}" stroke-width="1"/>
<line x1="${r1(lo)}" y1="${h / 2}" x2="${r1(hi)}" y2="${h / 2}" stroke="${C.grey2}" stroke-width="2" stroke-linecap="round"/>
${xs.map((d) => `<circle cx="${r1(d.x)}" cy="${h / 2}" r="5" fill="${PLATFORM_COLORS[d.p]}" stroke="${C.surface}" stroke-width="2"/>`).join("")}</svg>`;
}

/** Легенда сетей для гантелей. */
export function platformLegend(): string {
  return (Object.keys(PLATFORM_COLORS) as Platform[])
    .map((p) => `<span class="key"><i style="background:${PLATFORM_COLORS[p]}"></i>${PLATFORM_NAMES[p]}</span>`)
    .join("");
}

/** «Покажи точку»: свежие ролики против медианы просмотров за год — серое до цели, зелёное сверх, красное — недобор.
 *  narrow — версия для телефона (360px): название над полосой, а не слева от неё. */
export function pointChart(rows: SketchRow[], median: number, narrow = false): string {
  if (!rows.length || !median) return "";
  const W = narrow ? 360 : 760,
    labelW = narrow ? 0 : 286,
    left = narrow ? 0 : labelW + 10,
    right = narrow ? 66 : 80;
  const rowH = narrow ? 50 : 30,
    top = narrow ? 40 : 46,
    bottom = 30,
    barY = narrow ? 27 : 7,
    barH = narrow ? 12 : 16;
  const plotW = W - left - right;
  const H = top + rows.length * rowH + bottom;
  const max = Math.max(median, ...rows.map((r) => r.views)) * 1.04;
  const x = (v: number) => left + (plotW * v) / max;
  const step = niceStep(max, narrow ? 2 : 4); // на телефоне делений меньше, иначе подписи налезают
  let grid = "";
  for (let v = 0; v <= max; v += step) {
    grid += `<line x1="${r1(x(v))}" y1="${top - 6}" x2="${r1(x(v))}" y2="${H - bottom}" stroke="${C.grid}"/><text x="${r1(x(v))}" y="${H - bottom + 16}" text-anchor="middle" class="tick">${v === 0 ? "0" : esc(formatViews(v))}</text>`;
  }
  const bars = rows
    .map((r, i) => {
      const rowTop = top + i * rowH,
        y = rowTop + barY,
        h = barH;
      const above = r.views >= median;
      const delta = Math.abs(r.views - median);
      const baseW = x(Math.min(r.views, median)) - left;
      const base = baseW > 0 ? `<rect x="${left}" y="${y}" width="${r1(baseW)}" height="${h}" fill="${C.base}"/>` : "";
      const segX = above ? x(median) + 2 : x(r.views) + 2;
      const segW = (above ? x(r.views) - x(median) : x(median) - x(r.views)) - 2;
      const seg =
        segW > 0.5
          ? `<path d="${barPath(segX, y, segW, h)}" fill="${above ? C.good : C.bad}"${above ? "" : ' fill-opacity="0.85"'}/>`
          : "";
      const lx = Math.max(x(r.views), x(median)) + 8;
      const label = `<text x="${r1(lx)}" y="${y + (narrow ? 10 : 12)}" class="val">${above ? "+" : "−"}${esc(formatViews(delta))}</text>`;
      const name = narrow
        ? `<text x="0" y="${rowTop + 11}" class="name">${esc(trunc(r.title, 42))}</text><text x="0" y="${rowTop + 22}" class="sub">${esc(ddmmyyyy(r.published))}</text>`
        : `<text x="${labelW}" y="${y + 7}" text-anchor="end" class="name">${esc(trunc(r.title, 38))}</text><text x="${labelW}" y="${y + 19}" text-anchor="end" class="sub">${esc(ddmmyyyy(r.published))}</text>`;
      const tip = `${r.title}: ${fmt(r.views)} просмотров во всех сетях, медиана ${fmt(median)}`;
      return `<g class="hit"><title>${esc(tip)}</title><rect x="0" y="${rowTop}" width="${W}" height="${rowH}" fill="transparent"/>${name}${base}${seg}${label}</g>`;
    })
    .join("");
  const tx = x(median);
  const anchor = narrow ? (tx > W / 2 ? "end" : "start") : "middle";
  const target = `<line x1="${r1(tx)}" y1="${top - 10}" x2="${r1(tx)}" y2="${H - bottom}" stroke="${C.text}" stroke-width="1.5" stroke-dasharray="5 4"/><text x="${r1(tx + (narrow ? (tx > W / 2 ? -4 : 4) : 0))}" y="${top - 16}" text-anchor="${anchor}" class="tick strong">медиана за год: ${esc(formatViews(median))}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Свежие ролики против медианы просмотров за год">${grid}${bars}${target}</svg>`;
}

export interface MonthPoint {
  ym: string;
  year: number;
  month: number;
  views: number;
  count: number;
  top: SketchRow | null;
}

/** Просмотры по месяцу выхода: сумма просмотров во всех сетях у роликов, вышедших в этом месяце; месяцы без роликов — нули. */
export function byMonth(rows: SketchRow[]): MonthPoint[] {
  const dated = rows.filter((r) => r.published);
  if (!dated.length) return [];
  const keys = dated.map((r) => r.published!.slice(0, 7)).sort();
  const [y0, m0] = keys[0].split("-").map(Number);
  const [y1, m1] = keys[keys.length - 1].split("-").map(Number);
  const out: MonthPoint[] = [];
  for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    const list = dated.filter((r) => r.published!.startsWith(ym));
    const views = list.reduce((s, r) => s + r.views, 0);
    const top = list.sort((a, b) => b.views - a.views)[0] ?? null;
    out.push({ ym, year: y, month: m - 1, views, count: list.length, top });
  }
  return out;
}

/** Медиана. */
export const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

function yAxis(
  max: number,
  top: number,
  plotH: number,
  left: number,
  W: number,
  right: number,
): { grid: string; y: (v: number) => number } {
  const y = (v: number) => top + plotH - (plotH * v) / max;
  const step = niceStep(max);
  let grid = "";
  for (let v = 0; v <= max; v += step) {
    grid += `<line x1="${left}" y1="${r1(y(v))}" x2="${W - right}" y2="${r1(y(v))}" stroke="${C.grid}"/><text x="${left - 8}" y="${r1(y(v) + 4)}" text-anchor="end" class="tick">${v === 0 ? "0" : esc(formatViews(v))}</text>`;
  }
  return { grid, y };
}

/** Подписи оси X по месяцам без наползания: годы всегда, кварталы — если до соседней подписи есть место. */
function monthLabels(points: MonthPoint[], x: (i: number) => number, y: number, minGap: number): string {
  const cands = points
    .map((p, i) => ({
      x: x(i),
      text: p.month === 0 || i === 0 ? String(p.year) : p.month % 3 === 0 ? MONTHS[p.month] : null,
      strong: p.month === 0 || i === 0,
    }))
    .filter((c) => c.text);
  const kept: typeof cands = [];
  for (const c of cands) {
    const prev = kept[kept.length - 1];
    if (prev && c.x - prev.x < minGap) {
      if (c.strong && !prev.strong) kept.pop();
      else continue;
    }
    kept.push(c);
  }
  return kept
    .map(
      (c) =>
        `<text x="${r1(c.x)}" y="${y}" text-anchor="middle" class="tick${c.strong ? " strong" : ""}">${c.text}</text>`,
    )
    .join("");
}

/** «Покажи причину»: линия по месяцам с пометками — где у Instagram нет данных о просмотрах и какой ролик дал пик.
 *  narrow — версия для телефона (360px): поля уже, подписи короче. */
export function timelineChart(points: MonthPoint[], igSince: string | null, narrow = false): string {
  if (points.length < 2) return "";
  const W = narrow ? 360 : 760,
    H = narrow ? 300 : 320,
    left = narrow ? 64 : 70,
    right = narrow ? 14 : 24,
    top = 44,
    bottom = 44;
  const plotW = W - left - right,
    plotH = H - top - bottom;
  const max = Math.max(...points.map((p) => p.views), 1) * 1.15;
  const x = (i: number) => left + (plotW * i) / (points.length - 1);
  const { grid, y } = yAxis(max, top, plotH, left, W, right);
  const xl = monthLabels(points, x, H - bottom + 18, narrow ? 34 : 44);
  // Причина 1: у Instagram просмотры есть только у свежих рилсов — до этой даты сумма занижена
  let shade = "";
  if (igSince) {
    const idx = points.findIndex((p) => p.ym >= igSince.slice(0, 7));
    if (idx > 0) {
      // на телефоне пометка внизу зоны, чтобы не столкнуться с подписью пика наверху
      shade = `<rect x="${left}" y="${top - 8}" width="${r1(x(idx) - left)}" height="${plotH + 8}" fill="${C.bad}" fill-opacity="0.07"/><text x="${left + 6}" y="${narrow ? top + plotH - 8 : top + 6}" class="note">Instagram: нет данных о просмотрах</text>`;
    }
  }
  const tone = { up: C.good, down: C.bad, flat: C.accent }[
    trendOf(points.map((p) => p.views)) as "up" | "down" | "flat"
  ]; // цвет по итогу: конец выше начала — зелёный, ниже — красный (shared/trend.mjs)
  const line = points.map((p, i) => `${i ? "L" : "M"}${r1(x(i))} ${r1(y(p.views))}`).join("");
  const area = `${line}L${r1(x(points.length - 1))} ${r1(y(0))}L${r1(x(0))} ${r1(y(0))}Z`;
  const dots = points
    .map((p, i) => {
      const tip = `${MONTHS[p.month]} ${p.year}: ${p.count} ${p.count === 1 ? "ролик" : p.count >= 2 && p.count <= 4 ? "ролика" : "роликов"}, ${fmt(p.views)} просмотров${p.top ? `; самый популярный — «${p.top.title}», ${fmt(p.top.views)}` : ""}`;
      const dot = p.count
        ? `<circle cx="${r1(x(i))}" cy="${r1(y(p.views))}" r="4" fill="${tone}" stroke="${C.surface}" stroke-width="2"/>`
        : `<circle cx="${r1(x(i))}" cy="${r1(y(0))}" r="4" fill="${C.surface}" stroke="${tone}" stroke-width="2"/>`;
      return `<g class="hit"><title>${esc(tip)}</title><rect x="${r1(x(i) - plotW / (points.length - 1) / 2)}" y="${top - 8}" width="${r1(plotW / (points.length - 1))}" height="${plotH + 8}" fill="transparent"/>${dot}</g>`;
    })
    .join("");
  // Причина 2: пик — какой ролик его сделал
  const peakI = points.reduce((best, p, i) => (p.views > points[best].views ? i : best), 0);
  const peak = points[peakI];
  let peakLabel = "";
  if (peak.top) {
    const px = x(peakI),
      py = y(peak.views);
    const leftSide = peakI > points.length / 2;
    const tx = leftSide ? px - 14 : px + 14;
    peakLabel = `<line x1="${r1(px)}" y1="${r1(py)}" x2="${r1(tx)}" y2="${r1(py - 14)}" stroke="${C.muted}"/><text x="${r1(tx)}" y="${r1(py - 18)}" text-anchor="${leftSide ? "end" : "start"}" class="note strong">«${esc(trunc(peak.top.title, narrow ? 16 : 30))}» — ${esc(formatViews(peak.top.views))}</text>`;
  }
  // Причина 3: месяцы без роликов
  const empty = points.filter((p) => !p.count);
  const emptyNote = empty.length
    ? `<text x="${W - right}" y="${H - 6}" text-anchor="end" class="note">○ — месяцы без новых роликов${narrow ? "" : ` (${empty.map((p) => `${MONTHS[p.month]} ${p.year}`).join(", ")})`}</text>`
    : "";
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Просмотры по месяцу выхода роликов">${grid}${shade}<path d="${area}" fill="${tone}" fill-opacity="0.08"/><path d="${line}" fill="none" stroke="${tone}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}${peakLabel}${xl}${emptyNote}</svg>`;
}

/** «Покажи сезоны»: те же месяцы, но год к году — текущий год красным, прошлые серым. narrow — версия для телефона (360px). */
export function seasonsChart(points: MonthPoint[], narrow = false): string {
  const years = [...new Set(points.map((p) => p.year))].sort();
  if (years.length < 2) return "";
  const W = narrow ? 360 : 760,
    H = narrow ? 280 : 320,
    left = narrow ? 64 : 70,
    right = narrow ? 44 : 70,
    top = 44,
    bottom = 40;
  const plotW = W - left - right,
    plotH = H - top - bottom;
  const max = Math.max(...points.map((p) => p.views), 1) * 1.15;
  const x = (m: number) => left + (plotW * m) / 11;
  const { grid, y } = yAxis(max, top, plotH, left, W, right);
  const xl = MONTHS.map((m, i) =>
    narrow && i % 2 ? "" : `<text x="${r1(x(i))}" y="${H - bottom + 18}" text-anchor="middle" class="tick">${m}</text>`,
  ).join("");
  const current = years[years.length - 1];
  const color = (yr: number) => (yr === current ? C.accent : yr === years[years.length - 2] ? C.grey1 : C.grey2);
  const legendStep = narrow ? 64 : 70;
  let lines = "";
  let legend = "";
  years.forEach((yr, k) => {
    const pts = points.filter((p) => p.year === yr);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${r1(x(p.month))} ${r1(y(p.views))}`).join("");
    const last = pts[pts.length - 1];
    const dots =
      yr === current
        ? pts
            .map(
              (p) =>
                `<circle cx="${r1(x(p.month))}" cy="${r1(y(p.views))}" r="4" fill="${C.accent}" stroke="${C.surface}" stroke-width="2"><title>${esc(`${MONTHS[p.month]} ${p.year}: ${fmt(p.views)} просмотров, роликов ${p.count}`)}</title></circle>`,
            )
            .join("")
        : "";
    lines += `<path d="${d}" fill="none" stroke="${color(yr)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><title>${yr}</title></path>${dots}<text x="${r1(x(last.month) + 8)}" y="${r1(y(last.views) + 4)}" class="tick strong">${yr}</text>`;
    legend += `<line x1="${left + k * legendStep}" y1="${top - 26}" x2="${left + k * legendStep + 18}" y2="${top - 26}" stroke="${color(yr)}" stroke-width="2"/><text x="${left + k * legendStep + 24}" y="${top - 22}" class="tick">${yr}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Просмотры по месяцам, год к году">${grid}${legend}${lines}${xl}</svg>`;
}
