// The growth-by-network window for the growth tool: followers and views in total and per network, 7-day growth, a followers sparkline.
// Numbers come from the tool result as is (one truth: computeTruth on the site), formatted by fmtStat; the exact number is in the tooltip.
import { start } from "./bridge.mjs";
import { el, frame, kpi, spark, dataOf, date, errorBox, fmtStat } from "./ui.mjs";

const root = document.getElementById("app");
let args = { days: 30 };
const plus = (n) => (n == null ? "—" : `${n >= 0 ? "+" : "−"}${fmtStat(Math.abs(n))}`);

function render(result) {
  const { data: d, error } = dataOf(result);
  const { body, status } = frame(root, {
    title: "Рост по сетям",
    sub: d ? `на ${date(d.totals?.as_of || d.truth_as_of)}${d.stale ? " · снимок прошлой сборки" : ""}` : "",
    tool: "growth",
    args: () => args,
    onFresh: render,
  });
  if (error || !d) {
    body.append(errorBox(error || "нет данных"));
    return;
  }
  const t = d.totals || {};
  const g7 = t.growth?.["7"]?.followers;
  body.append(
    el(
      "div",
      { class: "kpis" },
      kpi(fmtStat(t.followers), "подписчиков", String(t.followers ?? "")),
      kpi(fmtStat(t.views), "просмотров всего", String(t.views ?? "")),
      kpi(plus(g7), "подписчиков за 7 дней", g7 == null ? "" : String(g7)),
    ),
  );
  const rows = (d.networks || []).map((n) =>
    el(
      "li",
      { class: "row" },
      el("span", { class: "name" }, n.name || n.id),
      el("span", { class: "num", title: String(n.followers ?? "") }, fmtStat(n.followers)),
      el(
        "span",
        { class: `num ${n.growth?.["7"]?.followers > 0 ? "up" : ""}`.trim(), title: "за 7 дней" },
        plus(n.growth?.["7"]?.followers),
      ),
      spark(
        (n.history || []).map((p) => p.n),
        `${n.name}: подписчики по дням`,
      ) || el("span", { class: "spark none" }, "мало точек"),
    ),
  );
  body.append(el("ul", { class: "list" }, rows));
  status.textContent = `${status.textContent} · ${d.days} дн.`;
}

start({
  name: "growth",
  onResult: render,
  onInput: (a) => {
    args = { ...args, ...a };
  },
}).catch(() => root.replaceChildren(errorBox("Окно открыто вне хоста MCP.")));
