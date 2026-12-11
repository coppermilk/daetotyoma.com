// Окно «Короткая ссылка» к инструменту link: куда ведёт, переходы людей, разные люди, роботы, первый и последний переход, переходы
// по дням (по Вене, 30 дней) и главные источники — приложения, страны, метки. Только суммы: отдельных переходов окно не показывает.
import { start } from "./bridge.mjs";
import { el, frame, kpi, bars, outLink, dataOf, date, errorBox, fmtStat } from "./ui.mjs";

const root = document.getElementById("app");
let args = {};
const top = (title, list) =>
  list?.length
    ? el(
        "section",
        { class: "top" },
        el("h2", {}, title),
        el(
          "ol",
          {},
          list.slice(0, 5).map((x) => el("li", {}, el("span", {}, x.key), el("b", {}, fmtStat(x.n)))),
        ),
      )
    : null;

function render(result) {
  const { data: d, error } = dataOf(result);
  const { body } = frame(root, {
    title: d?.slug ? `Ссылка ${d.slug}` : "Короткая ссылка",
    sub: d?.note || "",
    tool: "link",
    args: () => args,
    onFresh: render,
  });
  if (error || !d) {
    body.append(errorBox(error || "нет данных"));
    return;
  }
  body.append(
    el(
      "div",
      { class: "links" },
      d.short ? outLink(d.short, d.short.replace(/^https?:\/\//, "")) : null,
      d.url ? el("span", { class: "sub" }, `ведёт на ${d.url}`) : null,
    ),
  );
  body.append(
    el(
      "div",
      { class: "kpis" },
      kpi(fmtStat(d.clicks), "переходов людей", String(d.clicks ?? "")),
      kpi(fmtStat(d.uniques), "разных людей", String(d.uniques ?? "")),
      kpi(fmtStat(d.bots), "роботов", String(d.bots ?? "")),
    ),
  );
  const days = (d.by_day_vienna || []).slice(-30);
  const chart = bars(
    days.map((x) => x.n || 0),
    "переходы по дням за 30 дней",
  );
  if (chart)
    body.append(
      el(
        "figure",
        {},
        chart,
        el(
          "figcaption",
          { class: "sub" },
          `30 дней по Вене · первый переход ${date(d.first)}, последний ${date(d.last)}`,
        ),
      ),
    );
  body.append(
    el("div", { class: "tops" }, top("Откуда", d.by_app), top("Страны", d.by_country), top("Метки", d.by_campaign)),
  );
}

start({
  name: "link",
  onResult: render,
  onInput: (a) => {
    args = { ...a };
  },
}).catch(() => root.replaceChildren(errorBox("Окно открыто вне хоста MCP.")));
