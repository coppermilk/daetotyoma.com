// Shared pieces of admin pages: periods, KPIs, SVG bars and lines (wide and narrow versions — CSS .chart-d / .chart-m decides which
// to show), share tables, heat map, name dictionaries. One implementation for all sections.
// The words are phrases of shared/phrases/<language>/admin/ui.mjs, read when a piece is rendered; the dictionaries below
// read theirs each time a name is asked for (phraseNames), so they speak the language of the page that asks.
import { esc, fmtN, fmtDur } from "./html.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { NET_NAMES } from "./commands.mjs";
import { trendOf } from "../../shared/trend.mjs";
import { PERIOD_NAMES, periodList } from "./periods.mjs";
import { phraseNames } from "./labels.mjs";
export { PERIOD_NAMES, periodList };

export { NET_NAMES };
export const PERIODS = periodList([7, 30, 90, 365, 3660]);
export const APP_NAMES = {
  tiktok: "TikTok",
  instagram: "Instagram",
  facebook: "Facebook",
  telegram: "Telegram",
  youtube: "YouTube",
  pinterest: "Pinterest",
  x: "X (Twitter)",
  vk: "VK",
  get ai() {
    return t("ui.appAi");
  },
  get web() {
    return t("ui.appWeb");
  },
  get direct() {
    return t("ui.appDirect");
  },
};
export { DEVICE_NAMES } from "./labels.mjs";
export const PLATFORM_NAMES = {
  ...NET_NAMES,
  get other() {
    return t("ui.platformOther");
  },
};
/** Days of the week from Monday, as the heat map writes them. @type {string[]} */
export const WEEKDAYS = phraseNames(["ui.mon", "ui.tue", "ui.wed", "ui.thu", "ui.fri", "ui.sat", "ui.sun"], []);

export const pct = (x) => (x == null || Number.isNaN(x) ? "—" : `${Math.round(x * 100)}%`);
export const per = (x) => (x == null ? "—" : (Math.round(x * 10) / 10).toString().replace(".", ","));
export const sec = (ms) => (ms == null ? "—" : fmtDur(Math.round(ms / 1000)));
export const dm = (d) => `${String(d).slice(8, 10)}.${String(d).slice(5, 7)}`;
export const bare = (u) =>
  String(u || "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, ""); // public view without the scheme
export const periodLabel = (days) =>
  days >= 3660 ? t("periods.allTime") : days === 365 ? t("periods.year") : t("ui.daysShort", { days });
export const fmtBytes = (b) => {
  if (!b) return "0";
  const u = [t("ui.bytes"), t("ui.kilobytes"), t("ui.megabytes"), t("ui.gigabytes"), t("ui.terabytes")];
  let i = 0,
    x = b;
  while (x >= 1024 && i < u.length - 1) {
    x /= 1024;
    i++;
  }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1).replace(".", ",")} ${u[i]}`;
};
/** Growth with a sign, an arrow and a colour: ▲ +12 in green, ▼ −3 in red (the shared style file draws the arrow for the delta
 *  class — colour is not the only sign; plain .up and .down are text colour only), «—» when the history is short. */
export const delta = (n, title = "") =>
  n == null
    ? '<span class="muted">—</span>'
    : `<span class="delta ${n >= 0 ? "up" : "down"}"${title ? ` title="${esc(title)}"` : ""}>${n > 0 ? "+" : ""}${fmtN(n)}</span>`;

export const periods = (base, days, extra = "", list = PERIODS) =>
  `<p class="periods">${list.map(([n, name]) => `<a href="${base}?days=${n}"${n === days ? ' class="cur"' : ""}>${name}</a>`).join("")}${extra}</p>`;
/** A KPI sparkline: points — numbers in order (history); fewer than three points — empty. Decoration: the numbers and growth are written next to it. */
export function spark(points) {
  const v = (points || [])
    .filter((x) => x != null && !Number.isNaN(+x))
    .map(Number)
    .slice(-60);
  if (v.length < 3) return "";
  const min = Math.min(...v),
    span = Math.max(...v) - min || 1,
    W = 120,
    H = 28;
  const pts = v
    .map((n, i) => `${((i / (v.length - 1)) * W).toFixed(1)},${(H - 3 - ((n - min) / span) * (H - 6)).toFixed(1)}`)
    .join(" ");
  return `<svg class="kspark ${trendOf(v)}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true" focusable="false"><polygon points="0,${H} ${pts} ${W},${H}" fill="url(#g-area-${trendOf(v)})"/><polyline points="${pts}"/></svg>`;
}
/** KPI: a large number, a label, a note (growth with arrows — delta()); opts.spark — the history for the sparkline. */
export const kpi = (value, label, note = "", { spark: history = null } = {}) =>
  `<div class="card kpi"><b>${value}</b><span>${esc(label)}</span>${note ? `<small>${note}</small>` : ""}${history ? spark(history) : ""}</div>`;

// ---------- charts ----------
function barsSvg(items, labelOf, width, maxBars, titleOf, ariaLabel) {
  const list = items.slice(-maxBars);
  if (!list.length) return "";
  const narrow = width < 500; // the phone version: narrower margins, fewer labels
  const max = Math.max(1, ...list.map((d) => d.n));
  const left = narrow ? 28 : 36,
    bottom = 24,
    top = 18,
    h = narrow ? 150 : 160,
    plotH = h - top - bottom,
    bw = (width - left) / list.length;
  const showVals = bw >= 22; // the number above a bar only when it fits
  const bar = (d, i) => {
    const bh = Math.round((plotH * d.n) / max);
    const x = left + i * bw + (bw > 6 ? 2 : 0.5),
      w = Math.max(1, bw - (bw > 6 ? 4 : 1)),
      y = top + plotH - bh;
    return `<rect class="bar${d.has === false ? " none" : ""}" fill="url(#g-bar) #ff3d9a" rx="${Math.min(3, w / 2).toFixed(1)}" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${bh}"><title>${esc(titleOf ? titleOf(d) : `${labelOf(d)}: ${d.has === false ? t("ui.noData") : fmtN(d.n)}`)}</title></rect>${d.n && showVals ? `<text class="val" x="${(x + w / 2).toFixed(1)}" y="${y - 4}" text-anchor="middle">${fmtN(d.n)}</text>` : ""}`;
  };
  const step = Math.max(1, Math.ceil(list.length / (narrow ? 6 : 10)));
  const ticks = list
    .map((d, i) =>
      i % step === 0 || i === list.length - 1
        ? `<text class="tick" x="${(left + i * bw + bw / 2).toFixed(1)}" y="${h - 6}" text-anchor="middle">${esc(d.tick ?? labelOf(d))}</text>`
        : "",
    )
    .join("");
  const note =
    list.length < items.length && narrow
      ? `<p class="muted">${t("ui.lastOf", { shown: list.length, total: items.length })}</p>`
      : "";
  // the median dashed line: what to compare a bar with; fewer than five values or a flat zero — no line
  const known = list
    .filter((d) => d.has !== false)
    .map((d) => d.n)
    .sort((a, b) => a - b);
  const med =
    known.length >= 5
      ? known.length % 2
        ? known[(known.length - 1) / 2]
        : (known[known.length / 2 - 1] + known[known.length / 2]) / 2
      : 0;
  const medY = top + plotH - Math.round((plotH * med) / max);
  const medLine = med > 0 ? `<line class="med" x1="${left}" y1="${medY}" x2="${width}" y2="${medY}"/>` : "";
  return `<svg class="chart" viewBox="0 0 ${width} ${h}" role="img" aria-label="${esc(ariaLabel)}${med > 0 ? `; ${t("ui.median", { median: fmtN(med) })}` : ""}"><line x1="${left}" y1="${top + plotH}" x2="${width}" y2="${top + plotH}" class="axis"/>${list.map(bar).join("")}${medLine}${ticks}</svg>${med > 0 ? `<p class="muted med-k"><i aria-hidden="true"></i>${t("ui.medianKey", { median: fmtN(med) })}</p>` : ""}${note}`;
}
/** Bars: items { n, tick?, has? }, labelOf(item) — the axis label; on a phone at most 31 bars. */
export function bars(items, labelOf, width = 760, maxBars = 31, titleOf = null, ariaLabel = t("ui.byDay")) {
  const wide = barsSvg(items, labelOf, width, maxBars, titleOf, ariaLabel);
  if (!wide) return `<p class="muted">${t("ui.noData")}</p>`;
  return `<div class="chart-d">${wide}</div><div class="chart-m">${barsSvg(items, labelOf, 360, Math.min(maxBars, 31), titleOf, ariaLabel)}</div>`;
}
/** Bars by archive day: days — [{ date, … }], pick(day) → a number or null (no data for the day — a grey bar). */
export const dayBars = (days, pick, label, width = 1100) => {
  const list = days.map((d) => ({ d: d.date, n: pick(d) ?? 0, has: pick(d) != null }));
  if (!list.length || !list.some((d) => d.has)) return `<p class="muted">${t("ui.noDataPeriod")}</p>`;
  return bars(list, (x) => dm(x.d), width, 365, null, label);
};

function lineSvg(points, width, height, label) {
  const vals = points.map((p) => p.v);
  const trend = trendOf(vals); // up | down | flat: the line colour by the result (shared/trend.mjs)
  const min = Math.min(...vals),
    max = Math.max(...vals),
    span = max - min || 1;
  const left = 6,
    right = 6,
    top = 16,
    bottom = 18,
    w = width - left - right,
    h = height - top - bottom;
  const x = (i) => left + (points.length === 1 ? w / 2 : (i / (points.length - 1)) * w);
  const y = (v) => top + h - ((v - min) / span) * h;
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const first = points[0],
    last = points[points.length - 1];
  const area = `${left},${top + h} ${points.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")} ${left + w},${top + h}`;
  return `<svg class="chart line ${trend}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}"><polygon points="${area}" fill="url(#g-area-${trend})"/><path d="${d}"><title>${esc(label)}</title></path><circle cx="${x(points.length - 1).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="3"/><text class="val" x="${left}" y="${top - 4}">${fmtN(first.v)}</text><text class="val" x="${width - right}" y="${top - 4}" text-anchor="end">${fmtN(last.v)}</text><text class="tick" x="${left}" y="${height - 4}">${esc(dm(first.d))}</text><text class="tick" x="${width - right}" y="${height - 4}" text-anchor="end">${esc(dm(last.d))}</text></svg>`;
}
/** A line by day (followers, views): points — [{ d, v }]; fewer than two points — an honest «no data yet». */
export function line(points, label, { width = 760, height = 120 } = {}) {
  const pts = (points || []).filter((p) => p && p.v != null);
  if (pts.length < 2)
    return `<p class="muted">${pts.length ? t("ui.onePoint", { date: esc(dm(pts[0].d)) }) : t("ui.noHistory")}</p>`;
  return `<div class="chart-d">${lineSvg(pts, width, height, label)}</div><div class="chart-m">${lineSvg(pts, 360, 110, label)}</div>`;
}

// ---------- tables ----------
const keyOf = (r) => (r.key !== undefined ? r.key : r.k);
/** A share table: rows { key | k, n, u? } (u — distinct people), total — the share denominator, limit rows; the bar is relative to the largest row (any row order). */
export const topTable = (rows, nameOf, total, label, limit = 12, unit = t("ui.clicks")) =>
  rows?.length
    ? ((max) =>
        `<table class="share"><tr><th>${esc(label)}</th><th class="num">${esc(unit)}</th>${rows[0].u != null ? `<th class="num">${t("ui.people")}</th>` : ""}<th class="fill"></th></tr>${rows
          .slice(0, limit)
          .map(
            (r) =>
              `<tr><td>${esc(nameOf(keyOf(r)))}</td><td class="num">${fmtN(r.n)} <span class="muted">${total ? Math.round((100 * r.n) / total) : 0}%</span></td>${r.u != null ? `<td class="num muted">${fmtN(r.u)}</td>` : ""}<td class="fill"><span style="width:${Math.max(2, Math.round((100 * r.n) / max))}%"></span></td></tr>`,
          )
          .join("")}</table>`)(Math.max(...rows.map((r) => r.n || 0)) || 1)
    : `<p class="muted">${t("ui.noData")}</p>`;
/** A share table where the denominator is the sum of the rows (Cloudflare archive and audience slices). */
export const shareTable = (rows, label, unit, nameOf = (k) => k, limit = 15) =>
  topTable(
    rows,
    nameOf,
    (rows || []).reduce((s, r) => s + (r.n || 0), 0),
    label,
    limit,
    unit,
  );
export const listTable = (rows, label, unit = t("ui.visits")) =>
  rows?.length
    ? `<table class="share"><tr><th>${esc(label)}</th><th class="num">${esc(unit)}</th></tr>${rows.map((r) => `<tr><td class="wrap">${esc(keyOf(r))}</td><td class="num">${fmtN(r.n)}</td></tr>`).join("")}</table>`
    : `<p class="muted">${t("ui.noData")}</p>`;
/** Heat map «weekday × hour» (Vienna): the darker, the more. */
export function heat(grid) {
  if (!grid?.length) return `<p class="muted">${t("ui.noData")}</p>`;
  const max = Math.max(1, ...grid.flat());
  const head = `<tr><th></th>${Array.from({ length: 24 }, (_, h) => `<th>${h % 3 === 0 ? h : ""}</th>`).join("")}</tr>`;
  const rows = grid
    .map(
      (row, d) =>
        `<tr><th>${WEEKDAYS[d]}</th>${row.map((n, h) => `<td style="background:rgba(255,61,154,${n ? (0.12 + (0.88 * n) / max).toFixed(2) : 0})"><span class="sr-only">${WEEKDAYS[d]} ${h}:00 — ${n}</span></td>`).join("")}</tr>`,
    )
    .join("");
  return `<table class="heat" title="${t("ui.heatTitle")}">${head}${rows}</table>`;
}
/** Words for HTTP status codes (the Cloudflare archive's «Response code»). @type {Record<number, string>} */
export const STATUS = phraseNames({
  200: "ui.statusOk",
  204: "ui.statusEmpty",
  301: "ui.statusMoved",
  302: "ui.statusRedirect",
  304: "ui.statusNotModified",
  307: "ui.statusRedirect",
  308: "ui.statusRedirect",
  400: "ui.statusBadRequest",
  401: "ui.statusAuth",
  403: "ui.statusForbidden",
  404: "ui.statusNotFound",
  405: "ui.statusMethod",
  410: "ui.statusGone",
  429: "ui.statusTooMany",
  500: "ui.statusError",
  502: "ui.statusBadGateway",
  503: "ui.statusUnavailable",
  520: "ui.statusOriginError",
  522: "ui.statusTimeout",
  524: "ui.statusTimeout",
});
