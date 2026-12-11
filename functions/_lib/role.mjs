// Карточка роли — страница /admin/team/staff/<id>/ (план рефакторинга, 6б). Раньше это была панель поверх «Штата» без своего
// адреса: один свиток на пять экранов, девять кнопок сохранения, настройки и опасные действия в конце. Теперь: адрес, который можно
// отправить в тред; сверху — что с ролью сейчас (статус одним словом и полоса цифр); четыре вкладки с состоянием в адресе (?tab=):
// «Сейчас» (очередь и запуски по дням), «Инструкции» (бриф, памятка роли, скиллы), «Запуск и доступ» (чек-лист подключения,
// расписание словами, токен), «Отдел и права»; одна панель сохранения на вкладку; «Пауза» и «Расстаться…» — в меню «⋯», второе с
// обязательной причиной. Слова cron, trig_ и WAKE_TOKENS — только в «Технических деталях». Данные — команды team, wake, catchup,
// runs, role_brief, oauth_grants, board (очередь роли) и снимок сборки /admin/skills.json; записи — прежние команды team_update,
// team_brief, team_skills, team_wake, team_state (маршруты — board-http.mjs).
import { esc, when, fmtN, ARROW } from "./html.mjs";
import { href, viewHref, roleHref, taskPage } from "./nav.mjs";
import { pageHead, tabs, alertBox, empty, st, devNote } from "./components.mjs";
import { av, look, chip } from "./tchip.mjs";
import { fld, select, check, roleFields, idChip, oauthBlock } from "./org.mjs";
import { steps as wakeSteps } from "./wake.mjs";
import { titleOf } from "./kanban.mjs";
import { taskNo } from "./board.mjs";
import { mln, usd } from "./tokens-page.mjs";
import { rightsTab } from "./grants-page.mjs";
import { viennaMs, viennaDay } from "./publish.mjs";
import { buildTree, bossOptions, hired, MODE_NAMES, RIGHTS } from "../../shared/org.mjs";
import { agentForRole, modelOptions } from "../../shared/agent-registry.mjs";
import { EVENT_NAMES, routineFor, routinePage, envName, TOKENS_VAR } from "../../shared/wake.mjs";

// «Права» и «Отдел и права» — одна вкладка (шаг 8 плана упрощения админки): прежний адрес ?tab=rights открывает её же
export const ROLE_TABS = [
  ["now", "Сейчас"],
  ["instructions", "Инструкции"],
  ["launch", "Запуск"],
  ["org", "Отдел и права"],
];
const plural = (k, one, few, many) => {
  const a = k % 10,
    b = k % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};
const HM = { hour: "2-digit", minute: "2-digit" },
  DMHM = { day: "2-digit", month: "2-digit", year: "numeric", ...HM }; // один формат даты: html.mjs
const isHuman = (r) => r.kind === "human" || r.kind === "owner";
const isAgent = (r) => !isHuman(r) && r.kind !== "service";
const post = (action, inner, attrs = "") => `<form method="post" action="${esc(action)}"${attrs}>${inner}</form>`;
const saveBar = (label = "Сохранить") =>
  `<div class="savebar" hidden><span class="what" role="status">Есть несохранённые изменения</span><button type="reset" class="ghost">Отменить</button><button type="submit">${label}</button></div><noscript><button type="submit">${label}</button></noscript>`;

// ---------- расписание словами ----------
const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
/** Список чисел поля cron: «9,15», «9-17», «*» → [числа] (в пределах min…max); не разобралось — null. */
function cronList(field, min, max) {
  if (field === "*") return Array.from({ length: max - min + 1 }, (_, i) => min + i);
  const out = new Set();
  for (const part of String(field).split(",")) {
    const m = part.match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
    if (!m) return null;
    const a = +m[1],
      b = m[2] != null ? +m[2] : a;
    if (a < min || b > max || a > b) return null;
    for (let x = a; x <= b; x++) out.add(x);
  }
  return [...out].sort((x, y) => x - y);
}
/** Разбор расписания роли «минута час * * дни» (так его принимает команда team_wake): { minute, hours, days } или null. */
export function parseCron(cron) {
  const p = String(cron ?? "")
    .trim()
    .split(/\s+/);
  if (p.length !== 5 || p[2] !== "*" || p[3] !== "*" || !/^\d{1,2}$/.test(p[0])) return null;
  const hours = cronList(p[1], 0, 23),
    days = cronList(p[4].replace(/7/g, "0"), 0, 6);
  return hours && days && +p[0] < 60 ? { minute: +p[0], hours, days } : null;
}
/** Дни недели словами: «пн–пт», «пн, ср, пт», «каждый день». */
function daysWords(days) {
  if (days.length === 7) return "каждый день";
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d));
  const idx = order.map((d) => [1, 2, 3, 4, 5, 6, 0].indexOf(d));
  const run = idx.length > 2 && idx.every((x, i) => i === 0 || x === idx[i - 1] + 1);
  return run ? `${WD[order[0]]}–${WD[order[order.length - 1]]}` : order.map((d) => WD[d]).join(", ");
}
/** «0 9,15 * * 1-5» → «пн–пт в 09:00 и 15:00 по Вене»; пусто — «только по событиям доски»; не разобралось — null. */
export function cronWords(cron) {
  if (!String(cron ?? "").trim()) return "только по событиям доски";
  const c = parseCron(cron);
  if (!c) return null;
  const pad = (n) => String(n).padStart(2, "0");
  const times =
    c.hours.length === 24 ? [`каждый час в :${pad(c.minute)}`] : c.hours.map((h) => `${pad(h)}:${pad(c.minute)}`);
  const list = times.length > 1 ? `${times.slice(0, -1).join(", ")} и ${times[times.length - 1]}` : times[0];
  return `${daysWords(c.days)} ${c.hours.length === 24 ? list : `в ${list}`} по Вене`;
}
/** Ближайшие n запусков по расписанию после now (ISO); расписания нет или оно не разобралось — []. */
export function nextRuns(cron, now = Date.now(), n = 3) {
  const c = parseCron(cron);
  if (!c) return [];
  const out = [],
    today = viennaDay(now);
  for (let i = 0; i < 15 && out.length < n; i++) {
    const d = new Date(Date.UTC(today.y, today.mo - 1, today.d + i));
    if (!c.days.includes(d.getUTCDay())) continue;
    for (const h of c.hours) {
      const t = viennaMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, c.minute);
      if (t > now && out.length < n) out.push(new Date(t).toISOString());
    }
  }
  return out;
}

// ---------- запуски по дням ----------
/** Запуски роли, собранные по дням Вены: [{ day, runs, empty, doubles, actions, items }] — новые дни сверху. */
export function runsByDay(runs = []) {
  const days = new Map();
  for (const x of runs) {
    const day = viennaDay(Date.parse(x.at)).day;
    if (!days.has(day)) days.set(day, { day, runs: 0, empty: 0, doubles: 0, actions: 0, items: [] });
    const d = days.get(day);
    d.runs++;
    d.actions += x.actions || 0;
    if (!x.actions) d.empty++;
    if (x.double) d.doubles++;
    d.items.push(x);
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}
const evRef = (e, base) =>
  e.no
    ? `<a class="chip" href="${taskPage(e.no)}">№${e.no}</a>`
    : e.id
      ? `<a class="chip" href="${base}/${e.id}">#${e.id}</a>`
      : "";

// ---------- вкладки ----------

/** Расход токенов роли за период: строка этой роли из команды tokens (actors). usage: undefined — не показывать, null — не получен. */
function usageSection(r, usage) {
  if (usage === undefined) return "";
  const link = `<a href="${href("team.spend")}">Все роли${ARROW}</a>`;
  if (usage === null)
    return `<section><h2>Расход токенов</h2><p class="muted">Расход не получен: сервис не ответил. ${link}</p></section>`;
  const a = (usage.actors || []).find((x) => x.key === r.id);
  if (!a)
    return `<section><h2>Расход токенов</h2><p class="muted">За ${usage.days} дн. сессий нет данных: хук токенов от этой роли ничего не прислал. ${link}</p></section>`;
  const cell = (v, label) => `<div class="rp-cell"><b>${v}</b><span>${label}</span></div>`;
  return `<section><h2>Расход токенов за ${usage.days} дн.</h2><div class="rp-strip" role="group" aria-label="Расход токенов роли">${cell(fmtN(a.sessions), "сессий")}${cell(fmtN(a.turns), "ходов модели")}${cell(mln(a.ctx_avg), "контекст на ход")}${cell(mln(a.ctx_max), "самый длинный")}${cell(mln(a.output), "выход")}${cell(usd(a.usd, a.partial), "оценка по прайсу API")}</div><p class="muted">${link}</p></section>`;
}

function nowTab({ r, work, tasks, base, roles, now, usage }) {
  const mine = (tasks || []).filter((n) => n.kind === "task" && !n.archived);
  const group = (title, list, note) =>
    list.length
      ? `<h3>${title} <span class="muted">${list.length}</span></h3><ul class="rp-list">${list
          .slice(0, 12)
          .map((n) => {
            const no = taskNo(n);
            return `<li><a class="mono" href="${no ? `${taskPage(no)}` : `${base}/${n.id}`}">${no ? `№${no}` : `#${n.id}`}</a> ${esc(titleOf(n.text, 110))}${n.due ? ` <span class="muted">· срок ${esc(n.due.slice(8, 10))}.${esc(n.due.slice(5, 7))}</span>` : ""}</li>`;
          })
          .join(
            "",
          )}</ul>${list.length > 12 ? `<p class="muted">и ещё ${list.length - 12} — <a href="${viewHref("board", { who: r.id })}">на доске</a></p>` : ""}${note || ""}`
      : "";
  const doing = mine.filter((n) => n.status === "doing"),
    open = mine.filter((n) => n.status === "open" || n.status === "rejected"),
    review = mine.filter((n) => n.status === "done");
  const queue =
    tasks == null
      ? alertBox("warn", "Очередь роли не получена", `<a href="${roleHref(r.id)}">Повторить</a>`)
      : doing.length + open.length + review.length
        ? `${group("В процессе", doing)}${group("В бэклоге", open)}${group("На ревью", review)}`
        : empty("У роли нет открытых задач", "Задачу ей ставят на доске.", [
            `${viewHref("board")}?new=1#new`,
            "Поставить задачу",
          ]);
  const rn = work?.runs,
    cu = work?.catchup;
  const days = rn ? runsByDay(rn.runs) : [];
  const runs = !rn
    ? '<p class="muted">Запуски не получены.</p>'
    : days.length
      ? days
          .map(
            (d, i) =>
              `<details class="rp-day"${i === 0 ? " open" : ""}><summary><b class="mono">${d.day.split("-").reverse().join(".")}</b>: ${d.runs} ${plural(d.runs, "запуск", "запуска", "запусков")}${d.empty ? `, <span class="warn">${d.empty} ${plural(d.empty, "пустой", "пустых", "пустых")}</span>` : ""}${d.doubles ? `, <span class="down">${d.doubles} ${plural(d.doubles, "двойной", "двойных", "двойных")}</span>` : ""} <span class="muted">· ${d.actions} ${plural(d.actions, "действие", "действия", "действий")}</span></summary><ul class="rp-runs">${d.items.map((x) => `<li class="${x.actions ? "" : "empty"}"><span class="mono">${esc(when(x.at, HM))}</span> ${x.actions ? `${x.actions} ${plural(x.actions, "действие", "действия", "действий")}` : "пустой запуск"}${x.double ? ` ${st("двойной", "bad")}` : ""} <span class="muted">${(x.events || []).map((e) => `${esc(EVENT_NAMES[e.event] || e.event || "—")} ${evRef(e, base)}`).join(" · ")}</span></li>`).join("")}</ul></details>`,
          )
          .join("") + (rn.more ? `<p class="muted">и ещё ${rn.more} за ${rn.days} дн.</p>` : "")
      : `<p class="muted">За ${rn.days} дн. будильник роль не запускал.</p>`;
  const kb = (o) => `${(new TextEncoder().encode(JSON.stringify(o)).length / 1024).toFixed(1).replace(".", ",")} КБ`;
  const next = cu
    ? `<details class="rp-next"><summary class="btn ghost">Показать</summary><p class="muted">Ответ, который роль получит в начале запуска: ${kb(cu)} · очередь ${cu.counts?.queue ?? 0}, на приёмку ${cu.counts?.review ?? 0}, ответов ${cu.counts?.replies ?? 0}, событий ${cu.counts?.events ?? 0}${cu.since ? ` · с ${esc(when(cu.since, DMHM))}` : ""}</p><pre class="og-json">${esc(JSON.stringify(cu, null, 1))}</pre></details>`
    : '<p class="muted">Не получено.</p>';
  const h = rn?.hire,
    hirer = h ? roles.find((x) => x.id === h.by) : null;
  const hire = h?.by_agent
    ? `<h3>Найм агентом</h3><p>Наняла роль ${esc(hirer?.name || h.by)} ${esc(when(h.at, DMHM))}${h.note ? ` · обоснование <a href="${base}/${h.note}">#${h.note}</a>` : ""} · проверка метрики ${esc(when(h.check_at, { day: "2-digit", month: "2-digit", year: "numeric" }))}${Date.parse(h.check_at) < now ? " (срок прошёл)" : ""}</p>`
    : "";
  const errors = (work?.errors || []).filter(Boolean);
  return `${errors.length ? alertBox("warn", "Часть данных не получена", errors.map(esc).join(" · ")) : ""}<div class="rp-cols"><section><h2 class="first">Очередь</h2>${queue}</section><section><h2 class="first">Запуски по дням</h2>${runs}</section></div>
${usageSection(r, usage)}<section><h2>Что роль увидит в следующем запуске</h2>${next}</section>${hire}`;
}

function instructionsTab({ r, work, base, skills, pool }) {
  const data = work ? (work.brief ?? null) : null,
    cur = data?.brief || null,
    hist = data?.history || [];
  const chars = cur?.text ? [...String(cur.text)].length : 0;
  const brief =
    data === null
      ? alertBox("warn", "Бриф не получен", `<a href="${roleHref(r.id, { tab: "instructions" })}">Повторить</a>`)
      : `<label class="fld"><span>Бриф роли <small>· правит только Тёма · ${cur?.at ? `${fmtN(chars)} знаков · ${esc(cur.by || "—")}, ${esc(when(cur.at))}` : "брифа пока нет"}</small></span><textarea name="text" rows="14" maxlength="12000" spellcheck="true" data-label="бриф" placeholder="ЗОНА — делаешь сам: …&#10;МЕТРИКА: …&#10;РАСПИСАНИЕ: …">${esc(cur?.text || "")}</textarea><small>Зона, метрика, расписание и особые правила — то, чем роль отличается от других. Роль получает бриф в начале каждого запуска; общие правила — в «Правилах».</small></label>
${hist.length ? `<details class="og-bh"><summary>Прежние версии (${hist.length})</summary><ol class="og-oal">${hist.map((x) => `<li class="og-oa"><b>${esc(when(x.at))}</b> · ${esc(x.by || "—")} · ${x.chars} знаков<pre class="og-bt">${esc(x.text)}</pre></li>`).join("")}</ol></details>` : ""}`;
  const mine = Array.isArray(r.skills) ? r.skills : [];
  const about = (name) => {
    const d = String(skills?.[name]?.text || "").match(/^description:\s*"?([^"\n]+)/m)?.[1] || "";
    const first = d.split(/(?<=[.:;])\s/)[0] || "";
    return first.length > 150 ? `${first.slice(0, 149).trimEnd()}…` : first;
  };
  const skillRows = pool.length
    ? `<ul class="rp-skills">${pool.map((name) => `<li><label><input type="checkbox" name="skill_${esc(name)}" value="1"${mine.includes(name) ? " checked" : ""} data-label="скиллы"> <b>${esc(name)}</b>${about(name) ? `<small>${esc(about(name))}</small>` : ""}</label></li>`).join("")}</ul>${r.skills_at ? `<p class="muted">Назначил: ${esc(r.skills_by || "—")}, ${esc(when(r.skills_at))}.</p>` : ""}`
    : '<p class="muted">Скиллов ролей в сборке нет.</p>';
  const memo = work?.catchup?.memo || null,
    lastRun = work?.runs?.last_run_at || null;
  const stale = memo && lastRun && Date.parse(memo.updated_at) < Date.parse(lastRun);
  const lines = memo ? String(memo.text).split("\n") : [];
  const memoHtml = !work?.catchup
    ? '<p class="muted">Памятка не получена.</p>'
    : memo
      ? `<p class="muted">Пишет сама роль в конце запуска · обновлена ${esc(when(memo.updated_at, DMHM))}${stale ? ` · ${st(`не обновлена после запуска ${when(lastRun, DMHM)}`, "bad")}` : ""}</p><div class="og-memo">${esc(lines.slice(-10).join("\n"))}</div>${lines.length > 10 ? `<details class="rp-next"><summary>весь журнал · ${lines.length} ${plural(lines.length, "строка", "строки", "строк")}</summary><div class="og-memo">${esc(memo.text)}</div></details>` : ""}`
      : `<p class="muted">Памятки нет${lastRun ? ` · ${st(`не обновлена: последний запуск ${when(lastRun, DMHM)}`, "bad")}` : ""}. Роль пишет её сама в конце запуска.</p>`;
  return `${post(`${base}/team/${esc(r.id)}/save/instructions`, `<section><h2 class="first">Бриф</h2>${brief}</section><section><h2>Скиллы</h2><p class="muted">Доктрины, которые роль читает в начале запуска: видит только отмеченные. Текст скилла меняется только через PR.</p>${skillRows}</section>${saveBar()}`, ' data-guard class="rp-form"')}
<section><h2>Памятка роли</h2>${memoHtml}</section>`;
}

const LAMPS = [
  ["address", "Адрес рутины задан"],
  ["token", "Токен запуска на месте"],
  ["fire", "Пуск проходит"],
  ["mcp", "Роль входит на сайт"],
];
const ACTIONS_LAMPS = {
  address: "Запуск через workflow agent",
  token: "Токен GitHub на месте (GITHUB_TOKEN воркера go)",
  fire: "Пуск проходит",
  mcp: "Агент входит на сайт",
};
function launchTab({ r, wake, oauth, base, now }) {
  const row = wake?.row || null;
  const trig = routineFor({ id: r.id, routine: r.routine || null }).trig,
    routineUrl = row?.routine_url || (trig ? routinePage(trig) : null);
  const openRoutine = routineUrl
    ? `<a class="btn ghost" href="${esc(routineUrl)}" target="_blank" rel="noopener noreferrer">Открыть рутину ${ARROW}</a>`
    : "";
  const lampNote = (k) =>
    k === "fire" && row.fire?.at
      ? ` · ${when(row.fire.at, DMHM)}${row.lamps.fire === "bad" ? ` · отказ HTTP ${row.fire?.http ?? "—"}` : ""}`
      : k === "mcp" && row.seen_at
        ? ` · ${when(row.seen_at, DMHM)}`
        : "";
  const check4 = row
    ? `<div class="rp-status">${row.ready ? st("Запуск настроен", "ok") : st("Запуск не настроен", r.state === "paused" ? "warn" : "bad")}<span>${esc(row.ready ? "Запуск проходит, роль входит на сайт." : row.next.replace(/секрет \S+ воркера go/g, "файл токенов").replace(/\(секрет [^)]+\)/g, ""))}</span></div><ul class="rp-check">${LAMPS.map(
        ([k, label0]) => {
          const label = row.via === "actions" ? ACTIONS_LAMPS[k] : label0;
          const v = row.lamps[k];
          return `<li class="${v === "ok" ? "ok" : v === "unknown" ? "unk" : "no"}"><span aria-hidden="true">${v === "ok" ? "✓" : v === "unknown" ? "?" : "✗"}</span> ${label}<span class="muted">${v === "ok" ? "" : v === "unknown" ? " · неизвестно: сервис не ответил" : v === "odd" ? " · токен не похож на токен платформы" : v === "broken" ? " · файл токенов: ошибка" : " · нет"}${lampNote(k)}</span></li>`;
        },
      ).join("")}</ul>`
    : alertBox(
        "warn",
        "Состояние подключения не получено",
        "Сервис будильника не ответил: признаки подключения неизвестны.",
      );
  const canTest =
    row && row.hired && row.lamps.address === "ok" && row.lamps.token !== "none" && row.lamps.token !== "unknown";
  const test = canTest
    ? `<details class="rp-confirm"><summary class="btn ghost">Проверить пуск</summary><p>Создаст одну настоящую сессию роли — это расход. Тихие часы и паузы между запусками не действуют.</p>${post(`${base}/wake/${esc(r.id)}/test`, '<button type="submit">Да, запустить роль</button>')}</details>`
    : "";
  const cron = r.wake_cron || row?.wake_cron || "",
    words = cronWords(cron),
    next = nextRuns(cron, now);
  const model = r.model || row?.model || "";
  // Агент в GitHub Actions: модель выбирается в списке и применяется сразу (раннер читает её из карточки); роль рутины Claude Code — прежний текст
  const agent = agentForRole(r.id);
  const why = r.model_reason
    ? `<p class="muted">Последняя смена: ${esc(r.model_by || "—")}${r.model_at ? `, ${when(r.model_at, DMHM)}` : ""} · ${esc(r.model_reason)}</p>`
    : "";
  const modelSection = agent
    ? `<section><h2>Модель</h2>${fld("Модель агента", select("model", modelOptions(agent, model), model), "default — работа по подписке Anthropic (рутина Claude Code), токены отдельно не оплачиваются. Остальное — подключённая модель из списка этого агента: роль запускается в GitHub Actions на этой модели, оплата за токены через шлюз Cloudflare. Применяется со следующего запуска, список меняется PR")}${why}</section>`
    : `<section><h2>Модель</h2><p>${model ? `Записана: <b>${esc(model)}</b>. ` : ""}Задаётся в рутине: сайт её выставить не может.</p>${why}</section>`;
  const waits =
    !agent && row?.model_waits
      ? `${alertBox("warn", `Ждёт тебя: выставить в рутине модель «${model}»`, "Сайт модель поменять не может: это один щелчок в рутине.", `${openRoutine}${post(`${base}/wake/${esc(r.id)}/plan`, '<input type="hidden" name="model_ok" value="1"><button type="submit">Модель выставлена</button>')}`)}`
      : "";
  const token = r.has_token
    ? "Выдан: в базе только его хэш, показать снова нельзя."
    : "Ключа нет — роль не сможет войти на сайт.";
  const rotate = `<details class="rp-confirm"><summary class="btn ghost">${r.has_token ? "Выпустить новый" : "Выдать ключ"}</summary>${r.has_token ? "<p>Старый ключ перестанет работать сразу: новый придётся вставить в окружение рутины роли.</p>" : ""}${post(`${base}/team/${esc(r.id)}/rotate`, `<button type="submit"${r.has_token ? ' class="danger"' : ""}>${r.has_token ? "Выпустить новый ключ" : "Выдать ключ"}</button>`)}</details>`;
  const tech = `<details class="rp-tech"><summary>Технические детали</summary>
<label class="fld"><span>Адрес рутины <small>· ${row?.routine_source === "card" ? "задан в этой карточке" : row?.routine_source === "start" ? "стартовый, из репозитория" : "не задан"}</small></span><input name="routine" value="${esc(r.routine || "")}" placeholder="${esc(trig || "trig_… или ссылка на рутину")}" maxlength="200" autocomplete="off" spellcheck="false" data-label="адрес рутины"><small>Ссылка на страницу рутины или её id <code>trig_…</code>; пустое поле — стартовый адрес из репозитория.</small></label>
<label class="fld"><span>Расписание в виде cron <small>· по Вене</small></span><input name="cron" value="${esc(cron)}" placeholder="0 9,15 * * 1-5" maxlength="80" autocomplete="off" spellcheck="false" data-label="расписание"><small>«минута час * * дни»: минута 0, 15, 30 или 45, не чаще раза в час; пусто — роль будят только события доски. Schedule-триггер у рутины тогда убрать, иначе запуск двойной.</small></label>
${agent ? "" : `<input type="hidden" name="model" value="${esc(model)}">`}
<p class="muted">окружение <code>${esc(envName(r.id))}</code> · файл токенов <code>${esc(TOKENS_VAR)}</code> · строка <code>${esc(r.id)}</code>${trig ? ` · рутина <code>${esc(trig)}</code>` : ""}${wake?.dry ? " · сервис в сухом режиме: запуски пишутся в журнал, но не отправляются" : ""}</p>
${row ? `<details class="wk-steps"><summary>Как подключить, по шагам</summary>${wakeSteps(row)}</details>` : ""}</details>`;
  return `<section><h2 class="first">Запуск</h2>${check4}<div class="rp-acts">${openRoutine}${test}</div></section>${waits}
${post(
  `${base}/team/${esc(r.id)}/save/launch`,
  `<section><h2>Расписание</h2><p class="rp-big">${words ? esc(words) : `<span class="down">расписание записано с ошибкой: ${esc(cron)}</span>`}</p>${next.length ? `<p class="muted">Ближайшие запуски: ${next.map((t) => `<span class="mono">${esc(when(t, { weekday: "short", ...DMHM }))}</span>`).join(" · ")}</p>` : ""}<p class="muted">Плановый запуск идёт через те же паузы и потолки, что и сигналы доски. Изменить — в «Технических деталях».</p></section>
${modelSection}${tech}${saveBar()}`,
  ' data-guard class="rp-form"',
)}
<section><h2>Ключ роли</h2><p>${token}</p><div class="rp-acts">${rotate}</div></section>
${oauth === undefined ? "" : `<section class="rp-oauth">${oauthBlock({ grants: oauth, id: r.id, base })}</section>`}`;
}

function orgTab({ r, t, roles, base }) {
  const departments = t?.departments || [],
    tree = buildTree(roles);
  const opts = bossOptions(roles, r.id).map((x) => [x.id, x.name]);
  const cur = tree.parent.get(r.id) || "";
  if (cur && !opts.some(([v]) => v === cur)) {
    const b = roles.find((x) => x.id === cur);
    if (b) opts.unshift([b.id, `${b.name} (как сейчас)`]);
  }
  const add =
    r.kind !== "human" && hired(r)
      ? `<p><a class="btn ghost" href="${viewHref("staff", { add: r.id })}#og-panel">+ роль под этой</a></p>`
      : "";
  return `${post(
    `${base}/team/${esc(r.id)}/update`,
    `${fld("Название роли", `<input name="name" required minlength="2" maxlength="60" value="${esc(r.name)}" data-label="название">`)}
${fld("Подчиняется", select("reports_to", opts, cur), "круга не бывает; подчинённые роли идут вместе с ней")}
${roleFields(r, { editing: true, departments })}${saveBar()}`,
    ' data-guard class="rp-form"',
  )}
${RIGHTS[r.kind] ? `<section><h2>Что роль вправе делать</h2><p>${esc(RIGHTS[r.kind])}</p><p class="muted">По командам — <a href="${href("team.commands.access")}">матрица прав</a>.</p></section>` : ""}${add}`;
}

// ---------- страница ----------

/** Одно слово о состоянии роли и тон чипа. */
export const roleStatus = (r) =>
  r.state === "planned"
    ? ["в плане", "off"]
    : r.state === "paused"
      ? ["на паузе", "warn"]
      : r.state === "fired"
        ? ["расстались", "off"]
        : ["работает", "ok"];

/** Полоса цифр под шапкой: очередь, ждёт приёмки, запуски и пустые за 7 дней, последний пуск, вход на сайт. */
function strip({ r, work, tasks }) {
  const w = work?.runs?.week,
    review = tasks ? tasks.filter((n) => n.kind === "task" && !n.archived && n.status === "done").length : null;
  const cell = (value, label, tone = "") =>
    `<div class="rp-cell${tone ? ` ${tone}` : ""}"><b>${value}</b><span>${label}</span></div>`;
  const s = r.stats || {};
  return `<div class="rp-strip" role="group" aria-label="Цифры роли">${cell(fmtN(s.queue ?? 0), "в очереди")}${cell(review == null ? "—" : fmtN(review), "на ревью")}${cell(w ? fmtN(w.runs) : "—", "запусков за 7 дней")}${cell(w ? fmtN(w.empty) : "—", "пустых", w?.empty ? "warn" : "")}${cell(work?.runs?.last_run_at ? esc(when(work.runs.last_run_at, DMHM)) : "—", "последний пуск")}${cell(r.last_seen_at ? esc(when(r.last_seen_at, DMHM)) : "—", "вход на сайт")}</div>`;
}
/** Итоги роли за окно — словами вместо «места X из N»: сдано, принято, возвраты, ждёт приёмки. Место — только там, где работу принимает не один Тёма. */
function results({ r, boss, days, tasks }) {
  const s = r.stats || {},
    review = tasks ? tasks.filter((n) => n.kind === "task" && !n.archived && n.status === "done").length : null;
  const byOwner = boss?.kind === "owner";
  const rank = !byOwner && r.rating ? ` · место ${r.rating.place} из ${r.rating.of}` : "";
  return `<p class="muted rp-res">За ${days} дн.: сдано <b>${fmtN(s.done ?? 0)}</b> · принято <b>${fmtN(s.approved ?? 0)}</b> · возвраты <b>${fmtN(s.returned ?? 0)}</b>${review != null ? ` · на ревью${byOwner ? " Тёмы" : ""} <b>${fmtN(review)}</b>` : ""}${rank}${byOwner ? " · работу этой роли принимает только Тёма, место в рейтинге не считается" : ""}</p>`;
}

/**
 * Тело страницы роли. tab — now · instructions · launch · rights · org; all — все вкладки подряд (печать и проверка одной страницей).
 * wake — { row, dry } команды wake; work — { catchup, runs, brief, errors }; oauth — подключения OAuth роли (undefined — не показывать,
 * null — не получены); tasks — задачи роли с доски (null — не получены); skills — тексты скиллов из сборки.
 */
export function roleBody({
  t,
  roles = [],
  base = "/admin/dashboard",
  id,
  tab = "all",
  wake = null,
  work = null,
  oauth = undefined,
  tasks = null,
  skills = null,
  usage = undefined,
  rights = null,
  now = Date.now(),
}) {
  const r = roles.find((x) => x.id === id);
  const back = [href("team.staff"), "Штат"];
  if (!r)
    return `${pageHead({ title: "Нет такой роли", back, lead: `«${esc(id)}» в штате не найдена.` })}${empty("Роль не нашлась", "Проверьте id роли или откройте её из графа штата.", [href("team.staff"), "Открыть штат"])}`;
  const departments = t?.departments || [],
    tree = buildTree(roles),
    boss = roles.find((x) => x.id === tree.parent.get(r.id)),
    kids = (tree.kids.get(r.id) || []).length;
  const [word, tone] = roleStatus(r);
  const dept = r.dept ? departments.find((d) => d.id === r.dept)?.name || r.dept_name || r.dept : "";
  const paused =
    r.state === "paused"
      ? ` с ${when(r.paused_at)}${r.paused_by ? ` (${esc(r.paused_by)})` : ""}${r.pause_note ? `: ${esc(r.pause_note)}` : ""}`
      : "";
  const facts = [
    `${st(word, tone)}${paused}`,
    esc(dept),
    esc(MODE_NAMES[r.mode || (isHuman(r) ? "human" : "agent")] || ""),
    boss ? `подчиняется: ${chip(look(boss), boss.name, { tag: "a", attrs: ` href="${roleHref(boss.id)}"` })}` : "",
    kids ? `подчинённых: ${kids}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  // меню «⋯»: пауза и расставание — не рядом с обычными кнопками; расставание — с подтверждением и обязательной причиной
  const canPause = r.state === "active" && r.kind !== "human" && r.kind !== "owner";
  const menu =
    r.kind === "owner" || r.state === "fired"
      ? ""
      : `<details class="rp-menu"><summary class="btn ghost" aria-label="Действия с ролью: пауза, расстаться">⋯</summary><div class="menu rp-menu-in">
${r.state === "paused" ? post(`${base}/team/${esc(r.id)}/resume`, '<button type="submit" class="ghost">Снять паузу</button>') : canPause ? `<details><summary>Пауза</summary>${post(`${base}/team/${esc(r.id)}/pause`, '<label class="fld"><span>Причина <b>*</b></span><input name="note" maxlength="300" required placeholder="числа и что должно измениться"></label><button type="submit">Поставить на паузу</button>')}</details>` : ""}
<details><summary>${r.state === "planned" ? "Убрать из плана…" : "Расстаться…"}</summary><p>${r.state === "planned" ? `Роль уйдёт в «расстались»` : `Ключ «${esc(r.name)}» погаснет сразу`}${kids ? `, подчинённые (${kids}) перейдут к «${esc(boss?.name || "Тёме")}»` : ""}. История задач и подписей останется; вернуть роль можно только новой.</p>${post(`${base}/team/${esc(r.id)}/fire`, `<label class="fld"><span>Причина <b>*</b></span><input name="note" maxlength="300" required placeholder="почему расстаёмся"></label><button type="submit" class="danger">${r.state === "planned" ? "Убрать из плана" : `Расстаться с «${esc(r.name)}»`}</button>`)}</details></div></details>`;
  const head = `<a class="back" href="${back[0]}">← ${back[1]}</a><div class="ph rp-head"><div><h1>${av(look(r), "lg")} ${esc(r.name)} ${idChip(r)}</h1><p class="lead">${facts}</p></div><div class="ph-act">${menu}</div></div>`;
  if (r.kind === "owner")
    return `${head}<p>Тёма — вершина штата: его не переносят, не ставят на паузу и не увольняют. Ключа роли нет — вход по паролю админки или через Google.</p>${oauth === undefined ? "" : `<section class="rp-oauth">${oauthBlock({ grants: oauth, id: r.id, base })}</section>`}<p><a class="btn ghost" href="${viewHref("staff", { add: r.id })}#og-panel">+ роль под этой</a></p>`;
  if (r.state === "fired")
    return `${head}${r.pause_note ? `<p class="og-zone">${esc(r.pause_note)}</p>` : ""}<p class="muted">С ролью расстались, ключ роли погашен. Чтобы вернуть человека или агента, добавьте роль заново с новым id.</p>
<details class="confirm"><summary class="btn ghost">Удалить роль…</summary>${post(`${base}/team/${esc(r.id)}/remove`, `<p>Удалить «${esc(r.name)}» из штата насовсем? Заметки и задачи с её подписью останутся, карточка и брифы — нет.</p><button type="submit" class="danger">Да, удалить</button>`)}</details>`;
  const agent = isAgent(r) && r.state !== "planned";
  const hire =
    r.state === "planned"
      ? `<section class="card"><h2 class="first">Нанять</h2>${post(`${base}/team/${esc(r.id)}/activate`, `${r.kind === "human" ? '<p class="muted">Человек без ключа: после найма ей можно ставить задачи, отвечает через Тёму.</p>' : '<p class="muted">Агенту выдаётся ключ — один раз, с готовым промптом для запланированной задачи.</p>'}<button type="submit">${r.kind === "human" ? "Нанять" : "Нанять и выдать ключ"}</button>`)}</section>`
      : "";
  const shownTabs = ROLE_TABS.filter(([k]) => k === "org" || agent);
  const asked = tab === "rights" ? "org" : tab;
  const active = asked === "all" ? "all" : shownTabs.some(([k]) => k === asked) ? asked : shownTabs[0][0];
  const nav =
    active === "all"
      ? ""
      : tabs(
          shownTabs.map(([k, name], i) => [i === 0 ? roleHref(r.id) : roleHref(r.id, { tab: k }), name]),
          active === shownTabs[0][0] ? roleHref(r.id) : roleHref(r.id, { tab: active }),
          "Вкладки карточки роли",
        );
  const pool = t?.skill_pool || [];
  const part = (k) =>
    k === "now"
      ? nowTab({ r, work, tasks, base, roles, now, usage })
      : k === "instructions"
        ? instructionsTab({ r, work, base, skills, pool })
        : k === "launch"
          ? launchTab({ r, wake, oauth, base, now })
          : `${orgTab({ r, t, roles, base })}${agent ? rightsTab({ r, base, data: rights, now }) : ""}`;
  const body =
    active === "all"
      ? shownTabs
          .map(([k, name]) => `<section class="rp-all"><h2 class="rp-tabname">${name}</h2>${part(k)}</section>`)
          .join("")
      : `<div class="rp-tab">${part(active)}</div>`;
  const human =
    !agent && r.state !== "planned"
      ? '<p class="muted">У людей ключа и рутины нет: задачи им ставят на доске, отвечают через Тёму.</p>'
      : "";
  return `${head}${agent ? `${strip({ r, work, tasks })}${results({ r, boss, days: t?.days ?? 30, tasks })}` : ""}${hire}${human}${nav}${body}${active === "all" ? "" : `<p class="muted rp-foot"><a href="${roleHref(r.id, { tab: "all" })}">Всё на одной странице</a></p>`}${devNote(`Команды <code>team</code>, <code>wake</code>, <code>catchup</code>, <code>runs</code>, <code>role_brief</code>, <code>oauth_grants</code>; записи — <code>team_update</code>, <code>team_brief</code>, <code>team_skills</code>, <code>team_wake</code>, <code>team_state</code>.`)}`;
}

/** Сохранение вкладки одной кнопкой: меняется только то, что изменилось. Возвращает фразу для сообщения. */
export async function saveRoleTab({ id, tab, f, ctx, run }) {
  const done = [],
    failed = [];
  const step = async (label, name, input) => {
    const r = await run(name, ctx, input);
    (r.ok ? done : failed).push(r.ok ? label : `${label}: ${r.error}`);
  };
  const team = await run("team", ctx, { days: 1 });
  const r = team.ok ? (team.data.roles || []).find((x) => x.id === id) : null;
  if (!r) return { ok: false, text: team.ok ? "Нет такой роли" : team.error };
  if (tab === "instructions") {
    if (f.text !== undefined) {
      const b = await run("role_brief", ctx, { id });
      const was = b.ok ? String(b.data?.brief?.text || "") : null,
        next = String(f.text ?? "")
          .replace(/\r\n?/g, "\n")
          .trim();
      if (was === null) failed.push(`бриф: ${b.error}`);
      else if (next !== was.trim()) await step("бриф", "team_brief", { id, text: next });
    }
    const pool = team.data.skill_pool || [],
      want = pool.filter((n) => ["1", "on", "true", true].includes(f[`skill_${n}`])),
      have = Array.isArray(r.skills) ? r.skills : [];
    if (pool.length && (want.length !== have.length || want.some((n) => !have.includes(n))))
      await step("скиллы", "team_skills", { id, skills: want });
  } else if (tab === "launch") {
    const routine = String(f.routine ?? "").trim();
    if (f.routine !== undefined && routine !== String(r.routine || ""))
      await step("адрес рутины", "team_update", { id, routine });
    const cron = String(f.cron ?? "").trim(),
      model = String(f.model ?? "").trim();
    if (f.cron !== undefined && (cron !== String(r.wake_cron || "") || model !== String(r.model || "")))
      await step("расписание", "team_wake", { id, cron, model });
  } else return { ok: false, text: "Нет такой вкладки" };
  if (failed.length)
    return {
      ok: false,
      text: `${done.length ? `Сохранено: ${done.join(", ")}. ` : ""}Не сохранилось — ${failed.join("; ")}`,
    };
  return { ok: true, text: done.length ? `${r.name}: сохранено — ${done.join(", ")}` : "Изменений нет" };
}
