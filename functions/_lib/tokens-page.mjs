// Team → Usage, the «Token usage by role» block (/admin/team/spend/#tokens): how many tokens Claude Code sessions spend by role,
// model and day — a view of the registry command tokens (commands.mjs; data — the hook scripts/usage-hook.mjs → go worker,
// workers/go/src/tokens.mjs). Styles and components are shared (admin.css, components.mjs, ui.mjs): the page has no rules of its own.
import { esc, page, fmtN } from "./html.mjs";
import { pageHead, alertBox, empty } from "./components.mjs";
import { href } from "./nav.mjs";
import { kpi, periods, bars, dm, periodList } from "./ui.mjs";
import { chip, look, ghostLook } from "./tchip.mjs";
import { roleHref } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";

export const TOKEN_DAYS = periodList([1, 7, 30, 90]);

/** Tokens in words: 27 610 050 → «27,6 млн», 134 224 → «134 тыс.». */
export const mln = (n) => {
  const v = Number(n) || 0;
  if (v >= 1e6) return t("tokens.millions", { x: (v / 1e6).toFixed(1).replace(".", ",") });
  if (v >= 1e3) return t("tokens.thousands", { x: fmtN(Math.round(v / 1e3)) });
  return String(v);
};
/** An estimate by the API price list; «+» — some model has no price, the sum is incomplete. */
export const usd = (n, partial = false) => `≈ $${(Number(n) || 0).toFixed(2).replace(".", ",")}${partial ? "+" : ""}`;

const group = (rows, label, nameOf = (k) => `<code>${esc(k)}</code>`, extra = "") =>
  `<div class="scroll wide" tabindex="0"><table class="share"><thead><tr><th scope="col">${esc(label)}</th><th scope="col" class="num m-hide">${t("tokens.sessions")}</th><th scope="col" class="num">${t("tokens.turns")}</th><th scope="col" class="num">${t("tokens.ctxPerTurn")}</th><th scope="col" class="num m-hide">${t("tokens.output")}</th><th scope="col" class="num">${t("tokens.estimate")}</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${nameOf(r.key)}</td><td class="num m-hide">${fmtN(r.sessions)}</td><td class="num">${fmtN(r.turns)}</td><td class="num">${mln(r.ctx_avg)}</td><td class="num m-hide">${mln(r.output)}</td><td class="num">${usd(r.usd, r.partial)}</td></tr>`).join("")}${extra}</tbody></table></div>`;

/** «no data» rows for working roles that sent no session: we do not make up numbers for them. */
const noData = (d) => (Array.isArray(d.no_data) ? d.no_data.map((r) => ({ key: r.id, name: r.name })) : []);
const noDataRows = (rows, who = (k) => `<code>${esc(k)}</code>`) =>
  rows
    .map(
      (r) =>
        `<tr><td>${who(r.key)}</td><td class="num m-hide">—</td><td class="num muted" colspan="4">${t("tokens.noData")}</td></tr>`,
    )
    .join("");

/** A role as a chip linking to its card, as on the board and in staff (a bare Latin key like repo-agent read as another entity);
 *  a key not in staff (a session outside the team) stays code. */
const whoOf = (roles) => (key) => {
  const r = roles.find((x) => x.id === key);
  return r
    ? chip(look(r), r.name, { tag: "a", attrs: ` href="${roleHref(r.id)}"` })
    : key
      ? `<code>${esc(key)}</code>`
      : chip(ghostLook(), t("tokens.noRole"));
};

export function tokensPage({ d, days = 7, error = "", wrap = page, roles = [], nav: withNav = true }) {
  const who = whoOf(roles);
  const current = href("team.spend");
  const head = pageHead({
    title: t("tokens.title"),
    lead: t("tokens.lead"),
    dev: t("tokens.devHtml"),
  });
  if (!d)
    return wrap(
      t("tokens.pageTitle"),
      `${head}${alertBox("bad", t("tokens.failed"), esc(error || t("tokens.noAnswer")), `<a class="btn ghost" href="${href("team.spend")}?days=${days}">${t("tokens.retry")}</a>`)}`,
      { current },
    );
  const nav = withNav ? periods(href("team.spend"), d.days, "", TOKEN_DAYS) : "";
  if (!d.total.sessions) {
    const none = noData(d);
    const list = none.length
      ? `<section class="card" aria-label="${t("tokens.noDataTitle")}"><h2>${t("tokens.noDataTitle")}</h2><div class="scroll wide" tabindex="0"><table class="share"><thead><tr><th scope="col">${t("tokens.role")}</th><th scope="col" class="num">${t("tokens.tokens")}</th></tr></thead><tbody>${none.map((r) => `<tr><td>${who(r.key)}</td><td class="num muted">${t("tokens.noData")}</td></tr>`).join("")}</tbody></table></div></section>`
      : "";
    return wrap(
      t("tokens.pageTitle"),
      `${head}${nav}${empty(t("tokens.noSessions"), t("tokens.noSessionsText"))}${list}`,
      { current },
    );
  }
  const total = d.total;
  const kpis = `<div class="grid">${kpi(fmtN(total.sessions), d.days === 1 ? t("tokens.sessionsToday") : t("tokens.sessionsDays", { days: d.days }))}${kpi(fmtN(total.turns), t("tokens.modelTurns"))}${kpi(usd(total.usd, total.partial), t("tokens.byPrice"))}${kpi(mln(total.ctx_avg), t("tokens.ctxAvg"), t("tokens.longest", { x: mln(total.ctx_max) }))}</div>`;
  const sessions = d.top_sessions.length
    ? `<div class="scroll wide" tabindex="0"><table class="share"><thead><tr><th scope="col">${t("tokens.role")}</th><th scope="col" class="m-hide">${t("tokens.day")}</th><th scope="col" class="num">${t("tokens.turns")}</th><th scope="col" class="num m-hide">effort</th><th scope="col" class="num">${t("tokens.ctx")}</th><th scope="col" class="num">${t("tokens.estimate")}</th></tr></thead><tbody>${d.top_sessions.map((s) => `<tr><td>${who(s.actor)}<br><small class="muted">${esc(s.models.join(", "))}</small></td><td class="m-hide">${esc(dm(s.day))}</td><td class="num">${fmtN(s.turns)}</td><td class="num m-hide">${esc(s.effort || "—")}</td><td class="num">${mln(s.ctx_max)}</td><td class="num">${usd(s.usd, s.partial)}</td></tr>`).join("")}</tbody></table></div>`
    : "";
  const daily =
    d.daily.length > 1
      ? `<section class="card" aria-label="${t("tokens.daily")}"><h2>${t("tokens.daily")}</h2>${bars(
          d.daily.map((r) => ({ ...r, n: r.turns })),
          (r) => dm(r.key),
          760,
          31,
          (r) => t("tokens.dayTurns", { day: dm(r.key), turns: fmtN(r.turns), usd: usd(r.usd, r.partial) }),
          t("tokens.dailyAria"),
        )}</section>`
      : "";
  const note = d.truncated ? alertBox("warn", t("tokens.truncated"), t("tokens.truncatedText")) : "";
  return wrap(
    t("tokens.pageTitle"),
    `${head}${nav}${note}${kpis}
<section class="card" aria-label="${t("tokens.byRoles")}"><h2>${t("tokens.byRoles")}</h2>${group(d.actors, t("tokens.role"), who, noDataRows(noData(d), who))}</section>
<section class="card" aria-label="${t("tokens.byModels")}"><h2>${t("tokens.byModels")}</h2>${group(d.models, t("tokens.model"))}</section>${daily}
<section class="card" aria-label="${t("tokens.top")}"><h2>${t("tokens.top")}</h2><p class="muted">${t("tokens.topNote")}</p>${sessions}</section>`,
    { current },
  );
}
