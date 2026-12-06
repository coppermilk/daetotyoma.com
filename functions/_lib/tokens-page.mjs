// «Система» → «Токены» (/admin/system/tokens/): сколько токенов тратят сессии Claude Code по ролям, моделям и дням — представление
// команды tokens реестра (commands.mjs; данные — хук scripts/usage-hook.mjs → воркер go, workers/go/src/tokens.mjs). Стили и
// компоненты — общие (admin.css, components.mjs, ui.mjs): своих правил у страницы нет.
import { esc, page, fmtN } from "./html.mjs";
import { pageHead, alertBox, empty } from "./components.mjs";
import { href } from "./nav.mjs";
import { kpi, periods, bars, dm } from "./ui.mjs";

export const TOKEN_DAYS = [[1, "сегодня"], [7, "7 дней"], [30, "30 дней"], [90, "90 дней"]];

/** Токены словами: 27 610 050 → «27,6 млн», 134 224 → «134 тыс.». */
export const mln = (n) => {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(".", ",")} млн`;
  if (v >= 1e3) return `${fmtN(Math.round(v / 1e3))} тыс.`;
  return String(v);
};
/** Оценка по прайсу API; «+» — у какой-то модели цены нет, сумма неполная. */
export const usd = (n, partial = false) => `≈ $${(Number(n) || 0).toFixed(2).replace(".", ",")}${partial ? "+" : ""}`;

const group = (rows, label, nameOf = (k) => `<code>${esc(k)}</code>`, extra = "") => `<div class="scroll wide" tabindex="0"><table class="share"><thead><tr><th scope="col">${esc(label)}</th><th scope="col" class="num m-hide">сессий</th><th scope="col" class="num">ходов</th><th scope="col" class="num">контекст на ход</th><th scope="col" class="num m-hide">выход</th><th scope="col" class="num">оценка</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${nameOf(r.key)}</td><td class="num m-hide">${fmtN(r.sessions)}</td><td class="num">${fmtN(r.turns)}</td><td class="num">${mln(r.ctx_avg)}</td><td class="num m-hide">${mln(r.output)}</td><td class="num">${usd(r.usd, r.partial)}</td></tr>`).join("")}${extra}</tbody></table></div>`;

/** Строки «нет данных» для работающих ролей, которые не прислали ни одной сессии: числа им не выдумываем. */
const noData = (d) => (Array.isArray(d.no_data) ? d.no_data.map((r) => ({ key: r.id, name: r.name })) : []);
const noDataRows = (rows) => rows.map((r) => `<tr><td><code>${esc(r.key)}</code></td><td class="num m-hide">—</td><td class="num muted" colspan="4">нет данных</td></tr>`).join("");

export function tokensPage({ d, days = 7, error = "" }) {
  const current = href("system.tokens");
  const head = pageHead({
    title: "Токены сессий",
    lead: "Сколько токенов тратят сессии Claude Code каждой роли и в какой модели. Деньги здесь — оценка по прайсу API: подписка токены в доллары не переводит, цифра нужна, чтобы сравнить роли и сессии.",
    dev: "Данные шлёт хук Stop (<code>scripts/usage-hook.mjs</code>, <code>.claude/settings.json</code>) из сессий репозитория после каждого хода; команда реестра <code>tokens</code> (только Тёма), воркер go — <code>workers/go/src/tokens.mjs</code>. Сессии вне репозитория и агенты на Actions сюда не попадают.",
  });
  if (!d) return page("Токены сессий", `${head}${alertBox("bad", "Токены не получены", esc(error || "нет ответа"), `<a class="btn ghost" href="${href("system.tokens")}?days=${days}">Повторить</a>`)}`, { current });
  const nav = periods(href("system.tokens"), d.days, "", TOKEN_DAYS);
  if (!d.total.sessions) {
    const none = noData(d);
    const list = none.length ? `<section class="card" aria-label="Нет данных"><h2>Нет данных</h2><div class="scroll wide" tabindex="0"><table class="share"><thead><tr><th scope="col">роль</th><th scope="col" class="num">токены</th></tr></thead><tbody>${none.map((r) => `<tr><td><code>${esc(r.key)}</code></td><td class="num muted">нет данных</td></tr>`).join("")}</tbody></table></div></section>` : "";
    return page("Токены сессий", `${head}${nav}${empty("За этот период сессий нет", "Данные приходят от хука Stop после первого хода роли. Если рутины уже работали, а таблица пуста, хук не запустился или сайт не узнал роль по токену: это видно по первой же сессии роли.")}${list}`, { current });
  }
  const t = d.total;
  const kpis = `<div class="grid">${kpi(fmtN(t.sessions), `сессий за ${d.days === 1 ? "сегодня" : `${d.days} дн.`}`)}${kpi(fmtN(t.turns), "ходов модели")}${kpi(usd(t.usd, t.partial), "оценка по прайсу API")}${kpi(mln(t.ctx_avg), "средний контекст на ход", `самый длинный — ${mln(t.ctx_max)}`)}</div>`;
  const sessions = d.top_sessions.length
    ? `<div class="scroll wide" tabindex="0"><table class="share"><thead><tr><th scope="col">роль</th><th scope="col" class="m-hide">день</th><th scope="col" class="num">ходов</th><th scope="col" class="num m-hide">effort</th><th scope="col" class="num">контекст</th><th scope="col" class="num">оценка</th></tr></thead><tbody>${d.top_sessions.map((s) => `<tr><td><code>${esc(s.actor)}</code><br><small class="muted">${esc(s.models.join(", "))}</small></td><td class="m-hide">${esc(dm(s.day))}</td><td class="num">${fmtN(s.turns)}</td><td class="num m-hide">${esc(s.effort || "—")}</td><td class="num">${mln(s.ctx_max)}</td><td class="num">${usd(s.usd, s.partial)}</td></tr>`).join("")}</tbody></table></div>`
    : "";
  const daily = d.daily.length > 1 ? `<section class="card" aria-label="Ходы по дням"><h2>Ходы по дням</h2>${bars(d.daily.map((r) => ({ ...r, n: r.turns })), (r) => dm(r.key), 760, 31, (r) => `${dm(r.key)}: ходов ${fmtN(r.turns)}, ${usd(r.usd, r.partial)}`, "ходов модели по дням")}</section>` : "";
  const note = d.truncated ? alertBox("warn", "Показана часть сессий", "Сессий за период больше предела выборки: сумма неполная, выберите период короче.") : "";
  return page("Токены сессий", `${head}${nav}${note}${kpis}
<section class="card" aria-label="По ролям"><h2>По ролям</h2>${group(d.actors, "роль", undefined, noDataRows(noData(d)))}</section>
<section class="card" aria-label="По моделям"><h2>По моделям</h2>${group(d.models, "модель")}</section>${daily}
<section class="card" aria-label="Самые дорогие сессии"><h2>Самые дорогие сессии</h2><p class="muted">Контекст — самый длинный ход сессии: вход плюс кэш. Чем он длиннее, тем дороже каждый следующий ход.</p>${sessions}</section>`, { current });
}
