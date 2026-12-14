// Общее для окон MCP Apps: элементы только через textContent (заметки доски и данные — чужой текст, в HTML не вклеиваются), числа —
// fmtStat из shared/metrics.mjs (один формат на сайт, документы и окна), стрелка «наружу» — ARROW админки, мини-графики — SVG.
import { fmtStat } from "../../shared/metrics.mjs";
import { TIME_ZONE, dateFormat } from "../../shared/i18n.mjs";
import { ARROW } from "../../functions/_lib/arrow.mjs";
import { callTool, openLink } from "./bridge.mjs";

export { fmtStat };

/** Элемент: el("div", { class: "x" }, "текст", child). Текст — только textContent. */
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "onclick") n.addEventListener("click", v);
    else n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const k of kids.flat())
    if (k != null && k !== false) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
}

const svgNs = "http://www.w3.org/2000/svg";
const svg = (tag, attrs) => {
  const n = document.createElementNS(svgNs, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

/** Мини-график ряда чисел (линия): пусто или одна точка — ничего. */
export function spark(values, label) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length < 2) return null;
  const min = Math.min(...v),
    max = Math.max(...v),
    W = 120,
    H = 28,
    span = max - min || 1;
  const pts = v
    .map((x, i) => `${((i / (v.length - 1)) * W).toFixed(1)},${(H - 2 - ((x - min) / span) * (H - 4)).toFixed(1)}`)
    .join(" ");
  const s = svg("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "spark",
    role: "img",
    "aria-label": label,
    preserveAspectRatio: "none",
  });
  s.append(
    svg("polyline", {
      points: pts,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 2,
      "vector-effect": "non-scaling-stroke",
    }),
  );
  return s;
}

/** Столбики по дням: высота — доля от максимума. */
export function bars(values, label) {
  if (!values.length) return null;
  const max = Math.max(...values, 1),
    W = 300,
    H = 48,
    w = W / values.length;
  const s = svg("svg", {
    viewBox: `0 0 ${W} ${H}`,
    class: "bars",
    role: "img",
    "aria-label": label,
    preserveAspectRatio: "none",
  });
  s.append(svg("rect", { x: 0, y: H - 1, width: W, height: 1, class: "base" })); // базовая линия: дни без переходов тоже видны
  values.forEach((x, i) => {
    const h = Math.max(x ? 2 : 0, (x / max) * (H - 2));
    s.append(
      svg("rect", {
        x: (i * w + 1).toFixed(1),
        y: (H - h).toFixed(1),
        width: Math.max(w - 2, 1).toFixed(1),
        height: h.toFixed(1),
        rx: 1,
      }),
    );
  });
  return s;
}

export const kpi = (value, label, title) =>
  el("div", { class: "kpi", title }, el("b", {}, value), el("span", {}, label));
export const chip = (text, tone = "") => el("span", { class: `chip ${tone}`.trim() }, text);

/** Кнопка-ссылка наружу: переход через хост, стрелка — ARROW админки (не символ ↗). */
export function outLink(url, text) {
  const a = el("button", { type: "button", class: "out", onclick: () => openLink(url) }, text, " ");
  a.insertAdjacentHTML("beforeend", ARROW); // ARROW — константа SVG из кода админки, не данные
  return a;
}

/** Каркас окна: заголовок, подпись, кнопка «обновить» (тот же инструмент с теми же аргументами), тело. */
export function frame(root, { title, sub, tool, args, onFresh }) {
  const status = el("span", { class: "sub" }, sub || "");
  const refresh = el(
    "button",
    {
      type: "button",
      class: "btn",
      onclick: async () => {
        refresh.disabled = true;
        refresh.textContent = "обновляю…";
        try {
          onFresh(await callTool(tool, args()));
        } catch {
          status.textContent = "не обновилось — хост не дал вызвать инструмент";
        }
        refresh.disabled = false;
        refresh.textContent = "обновить";
      },
    },
    "обновить",
  );
  const body = el("div", { class: "body" });
  root.replaceChildren(el("header", {}, el("div", {}, el("h1", {}, title), status), refresh), body);
  return { body, status };
}

/** Итог инструмента → данные окна: structuredContent или ошибка команды текстом. */
export function dataOf(result) {
  if (!result) return { error: "нет данных" };
  if (result.isError) return { error: result.content?.[0]?.text || "команда не выполнилась" };
  return { data: result.structuredContent ?? null };
}

export const date = (iso) =>
  iso ? dateFormat({ day: "numeric", month: "short", timeZone: TIME_ZONE }).format(new Date(iso)) : "—";
export const errorBox = (text) => el("p", { class: "err" }, text);
