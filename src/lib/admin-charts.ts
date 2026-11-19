import { formatViews } from './format';
import { PLATFORM_NAMES, type Platform } from './shorts';
import type { SketchRow } from './admin';

/**
 * Графики дашборда /admin/ — SVG, собранный при сборке (на сайте нет внешних библиотек: CSP пускает только свои скрипты).
 * По принципу «показывай не данные, а смысл» (картинки Тёмы): разброс между сетями (гантель в таблице), отклонение
 * свежих роликов от медианы (цель), сезоны год к году и причины провалов (пометки на графике).
 * Цвета сетей проверены валидатором палитры (skills/dataviz): различимы при дальтонизме и контрастны на кремовом фоне.
 */
export const PLATFORM_COLORS: Record<Platform, string> = { tiktok: '#0A8F9C', youtube: '#C8202A', instagram: '#8E3B9E' };
const C = {
  good: '#2E7D4F', bad: '#C8202A',                   // выше / ниже цели (плюс подписи со знаком — не только цвет)
  base: '#EAE2D5', grid: '#E6DED2', surface: '#F6F1E9',
  text: '#2B2325', muted: '#5E524D',
  accent: '#C8202A', grey1: '#8C8077', grey2: '#C9BFB3', // акцент текущего года и серые прошлые
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (n: number) => new Intl.NumberFormat('ru-RU').format(Math.round(n));
const r1 = (n: number) => n.toFixed(1);
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const ddmmyyyy = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '');
export const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/** Шаг сетки: 1, 2 или 5 × 10^k, чтобы делений было 3–6. */
function niceStep(max: number): number {
  const raw = Math.max(max, 1) / 4;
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
  const h = 22, pad = 9;
  const pts = row.platforms.filter((p) => row.by[p]!.views > 0).map((p) => ({ p, v: row.by[p]!.views }));
  if (!pts.length) return '';
  const max = Math.max(...pts.map((d) => d.v));
  const xs = pts.map((d) => ({ ...d, x: pad + ((width - 2 * pad) * d.v) / max }));
  const title = xs.map((d) => `${PLATFORM_NAMES[d.p]} ${fmt(d.v)}`).join(' · ');
  const lo = Math.min(...xs.map((d) => d.x)), hi = Math.max(...xs.map((d) => d.x));
  return `<svg class="span" viewBox="0 0 ${width} ${h}" width="${width}" height="${h}" role="img" aria-label="${esc(title)}"><title>${esc(title)}</title>
<line x1="${pad}" y1="${h / 2}" x2="${width - pad}" y2="${h / 2}" stroke="${C.base}" stroke-width="1"/>
<line x1="${r1(lo)}" y1="${h / 2}" x2="${r1(hi)}" y2="${h / 2}" stroke="${C.grey2}" stroke-width="2" stroke-linecap="round"/>
${xs.map((d) => `<circle cx="${r1(d.x)}" cy="${h / 2}" r="5" fill="${PLATFORM_COLORS[d.p]}" stroke="${C.surface}" stroke-width="2"/>`).join('')}</svg>`;
}

/** Легенда сетей для гантелей. */
export function platformLegend(): string {
  return (Object.keys(PLATFORM_COLORS) as Platform[])
    .map((p) => `<span class="key"><i style="background:${PLATFORM_COLORS[p]}"></i>${PLATFORM_NAMES[p]}</span>`)
    .join('');
}

/** «Покажи точку»: свежие ролики против медианы просмотров за год — серое до цели, зелёное сверх, красное — недобор. */
export function pointChart(rows: SketchRow[], median: number): string {
  if (!rows.length || !median) return '';
  const W = 760, labelW = 286, left = labelW + 10, right = 80, rowH = 30, top = 46, bottom = 30;
  const plotW = W - left - right;
  const H = top + rows.length * rowH + bottom;
  const max = Math.max(median, ...rows.map((r) => r.views)) * 1.04;
  const x = (v: number) => left + (plotW * v) / max;
  const step = niceStep(max);
  let grid = '';
  for (let v = 0; v <= max; v += step) {
    grid += `<line x1="${r1(x(v))}" y1="${top - 6}" x2="${r1(x(v))}" y2="${H - bottom}" stroke="${C.grid}"/><text x="${r1(x(v))}" y="${H - bottom + 16}" text-anchor="middle" class="tick">${v === 0 ? '0' : esc(formatViews(v))}</text>`;
  }
  const bars = rows
    .map((r, i) => {
      const y = top + i * rowH + 7, h = 16;
      const above = r.views >= median;
      const delta = Math.abs(r.views - median);
      const baseW = x(Math.min(r.views, median)) - left;
      const base = baseW > 0 ? `<rect x="${left}" y="${y}" width="${r1(baseW)}" height="${h}" fill="${C.base}"/>` : '';
      const segX = above ? x(median) + 2 : x(r.views) + 2;
      const segW = (above ? x(r.views) - x(median) : x(median) - x(r.views)) - 2;
      const seg = segW > 0.5 ? `<path d="${barPath(segX, y, segW, h)}" fill="${above ? C.good : C.bad}"${above ? '' : ' fill-opacity="0.85"'}/>` : '';
      const lx = Math.max(x(r.views), x(median)) + 8;
      const label = `<text x="${r1(lx)}" y="${y + 12}" class="val">${above ? '+' : '−'}${esc(formatViews(delta))}</text>`;
      const name = `<text x="${labelW}" y="${y + 7}" text-anchor="end" class="name">${esc(trunc(r.title, 38))}</text><text x="${labelW}" y="${y + 19}" text-anchor="end" class="sub">${esc(ddmmyyyy(r.published))}</text>`;
      const tip = `${r.title}: ${fmt(r.views)} просмотров во всех сетях, медиана ${fmt(median)}`;
      return `<g class="hit"><title>${esc(tip)}</title><rect x="0" y="${y - 7}" width="${W}" height="${rowH}" fill="transparent"/>${name}${base}${seg}${label}</g>`;
    })
    .join('');
  const target = `<line x1="${r1(x(median))}" y1="${top - 10}" x2="${r1(x(median))}" y2="${H - bottom}" stroke="${C.text}" stroke-width="1.5"/><text x="${r1(x(median))}" y="${top - 16}" text-anchor="middle" class="tick strong">медиана за год: ${esc(formatViews(median))}</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Свежие ролики против медианы просмотров за год">${grid}${bars}${target}</svg>`;
}

export interface MonthPoint { ym: string; year: number; month: number; views: number; count: number; top: SketchRow | null }

/** Просмотры по месяцу выхода: сумма просмотров во всех сетях у роликов, вышедших в этом месяце; месяцы без роликов — нули. */
export function byMonth(rows: SketchRow[]): MonthPoint[] {
  const dated = rows.filter((r) => r.published);
  if (!dated.length) return [];
  const keys = dated.map((r) => r.published!.slice(0, 7)).sort();
  const [y0, m0] = keys[0].split('-').map(Number);
  const [y1, m1] = keys[keys.length - 1].split('-').map(Number);
  const out: MonthPoint[] = [];
  for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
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

function yAxis(max: number, top: number, plotH: number, left: number, W: number, right: number): { grid: string; y: (v: number) => number } {
  const y = (v: number) => top + plotH - (plotH * v) / max;
  const step = niceStep(max);
  let grid = '';
  for (let v = 0; v <= max; v += step) {
    grid += `<line x1="${left}" y1="${r1(y(v))}" x2="${W - right}" y2="${r1(y(v))}" stroke="${C.grid}"/><text x="${left - 8}" y="${r1(y(v) + 4)}" text-anchor="end" class="tick">${v === 0 ? '0' : esc(formatViews(v))}</text>`;
  }
  return { grid, y };
}

/** «Покажи причину»: линия по месяцам с пометками — где у Instagram нет данных о просмотрах и какой ролик дал пик. */
export function timelineChart(points: MonthPoint[], igSince: string | null): string {
  if (points.length < 2) return '';
  const W = 760, H = 320, left = 70, right = 24, top = 44, bottom = 44;
  const plotW = W - left - right, plotH = H - top - bottom;
  const max = Math.max(...points.map((p) => p.views), 1) * 1.15;
  const x = (i: number) => left + (plotW * i) / (points.length - 1);
  const { grid, y } = yAxis(max, top, plotH, left, W, right);
  let xl = '';
  points.forEach((p, i) => {
    if (p.month === 0 || i === 0) xl += `<text x="${r1(x(i))}" y="${H - bottom + 18}" text-anchor="middle" class="tick strong">${p.year}</text>`;
    else if (p.month % 3 === 0) xl += `<text x="${r1(x(i))}" y="${H - bottom + 18}" text-anchor="middle" class="tick">${MONTHS[p.month]}</text>`;
  });
  // Причина 1: у Instagram просмотры есть только у свежих рилсов — до этой даты сумма занижена
  let shade = '';
  if (igSince) {
    const idx = points.findIndex((p) => p.ym >= igSince.slice(0, 7));
    if (idx > 0) {
      shade = `<rect x="${left}" y="${top - 8}" width="${r1(x(idx) - left)}" height="${plotH + 8}" fill="${C.bad}" fill-opacity="0.07"/><text x="${left + 6}" y="${top + 6}" class="note">Instagram: нет данных о просмотрах</text>`;
    }
  }
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${r1(x(i))} ${r1(y(p.views))}`).join('');
  const area = `${line}L${r1(x(points.length - 1))} ${r1(y(0))}L${r1(x(0))} ${r1(y(0))}Z`;
  const dots = points
    .map((p, i) => {
      const tip = `${MONTHS[p.month]} ${p.year}: ${p.count} ${p.count === 1 ? 'ролик' : p.count >= 2 && p.count <= 4 ? 'ролика' : 'роликов'}, ${fmt(p.views)} просмотров${p.top ? `; самый популярный — «${p.top.title}», ${fmt(p.top.views)}` : ''}`;
      const dot = p.count
        ? `<circle cx="${r1(x(i))}" cy="${r1(y(p.views))}" r="4" fill="${C.accent}" stroke="${C.surface}" stroke-width="2"/>`
        : `<circle cx="${r1(x(i))}" cy="${r1(y(0))}" r="4" fill="${C.surface}" stroke="${C.accent}" stroke-width="2"/>`;
      return `<g class="hit"><title>${esc(tip)}</title><rect x="${r1(x(i) - plotW / (points.length - 1) / 2)}" y="${top - 8}" width="${r1(plotW / (points.length - 1))}" height="${plotH + 8}" fill="transparent"/>${dot}</g>`;
    })
    .join('');
  // Причина 2: пик — какой ролик его сделал
  const peakI = points.reduce((best, p, i) => (p.views > points[best].views ? i : best), 0);
  const peak = points[peakI];
  let peakLabel = '';
  if (peak.top) {
    const px = x(peakI), py = y(peak.views);
    const leftSide = peakI > points.length / 2;
    const tx = leftSide ? px - 14 : px + 14;
    peakLabel = `<line x1="${r1(px)}" y1="${r1(py)}" x2="${r1(tx)}" y2="${r1(py - 14)}" stroke="${C.muted}"/><text x="${r1(tx)}" y="${r1(py - 18)}" text-anchor="${leftSide ? 'end' : 'start'}" class="note strong">«${esc(trunc(peak.top.title, 30))}» — ${esc(formatViews(peak.top.views))}</text>`;
  }
  // Причина 3: месяцы без роликов
  const empty = points.filter((p) => !p.count);
  const emptyNote = empty.length ? `<text x="${W - right}" y="${H - 6}" text-anchor="end" class="note">○ — месяцы без новых роликов (${empty.map((p) => `${MONTHS[p.month]} ${p.year}`).join(', ')})</text>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Просмотры по месяцу выхода роликов">${grid}${shade}<path d="${area}" fill="${C.accent}" fill-opacity="0.08"/><path d="${line}" fill="none" stroke="${C.accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}${peakLabel}${xl}${emptyNote}</svg>`;
}

/** «Покажи сезоны»: те же месяцы, но год к году — текущий год красным, прошлые серым. */
export function seasonsChart(points: MonthPoint[]): string {
  const years = [...new Set(points.map((p) => p.year))].sort();
  if (years.length < 2) return '';
  const W = 760, H = 320, left = 70, right = 70, top = 44, bottom = 40;
  const plotW = W - left - right, plotH = H - top - bottom;
  const max = Math.max(...points.map((p) => p.views), 1) * 1.15;
  const x = (m: number) => left + (plotW * m) / 11;
  const { grid, y } = yAxis(max, top, plotH, left, W, right);
  const xl = MONTHS.map((m, i) => `<text x="${r1(x(i))}" y="${H - bottom + 18}" text-anchor="middle" class="tick">${m}</text>`).join('');
  const current = years[years.length - 1];
  const color = (yr: number) => (yr === current ? C.accent : yr === years[years.length - 2] ? C.grey1 : C.grey2);
  let lines = '';
  let legend = '';
  years.forEach((yr, k) => {
    const pts = points.filter((p) => p.year === yr);
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${r1(x(p.month))} ${r1(y(p.views))}`).join('');
    const last = pts[pts.length - 1];
    const dots = yr === current ? pts.map((p) => `<circle cx="${r1(x(p.month))}" cy="${r1(y(p.views))}" r="4" fill="${C.accent}" stroke="${C.surface}" stroke-width="2"><title>${esc(`${MONTHS[p.month]} ${p.year}: ${fmt(p.views)} просмотров, роликов ${p.count}`)}</title></circle>`).join('') : '';
    lines += `<path d="${d}" fill="none" stroke="${color(yr)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><title>${yr}</title></path>${dots}<text x="${r1(x(last.month) + 8)}" y="${r1(y(last.views) + 4)}" class="tick strong">${yr}</text>`;
    legend += `<line x1="${left + k * 70}" y1="${top - 26}" x2="${left + k * 70 + 18}" y2="${top - 26}" stroke="${color(yr)}" stroke-width="2"/><text x="${left + k * 70 + 24}" y="${top - 22}" class="tick">${yr}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="chart" role="img" aria-label="Просмотры по месяцам, год к году">${grid}${legend}${lines}${xl}</svg>`;
}
