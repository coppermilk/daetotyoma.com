// Карточка роли — страница /admin/team/staff/<id>/ (план рефакторинга, 6б). Раньше это была панель поверх «Штата» без своего
// адреса: один свиток на пять экранов, девять кнопок сохранения, настройки и опасные действия в конце. Теперь: адрес, который можно
// отправить в тред; сверху — что с ролью сейчас (статус одним словом и полоса цифр); четыре вкладки с состоянием в адресе (?tab=):
// «Сейчас» (очередь и запуски по дням), «Инструкции» (бриф, памятка роли, скиллы), «Запуск и доступ» (чек-лист подключения,
// расписание словами, токен), «Отдел и права»; одна панель сохранения на вкладку; «Пауза» и «Расстаться…» — в меню «⋯», второе с
// обязательной причиной. Слова cron, trig_ и WAKE_TOKENS — только в «Технических деталях». Данные — команды team, wake, catchup,
// runs, role_brief, oauth_grants, board (очередь роли) и снимок сборки /admin/skills.json; записи — прежние команды team_update,
// team_brief, team_skills, team_wake, team_state (маршруты — board-http.mjs).
import { esc, when, fmtN, ARROW } from "./html.mjs";
import { href, viewHref, roleHref, taskPage, navName } from "./nav.mjs";
import { pageHead, tabs, alertBox, empty, st, devNote } from "./components.mjs";
import { av, look, chip } from "./tchip.mjs";
import { fld, select, check, roleFields, idChip, oauthBlock } from "./org.mjs";
import { steps as wakeSteps } from "./wake.mjs";
import { titleOf } from "./kanban.mjs";
import { taskNo } from "./board.mjs";
import { mln, usd } from "./tokens-page.mjs";
import { rightsTab } from "./grants-page.mjs";
import { viennaMs, viennaDay } from "./publish.mjs";
import { buildTree, bossOptions, hired } from "../../shared/org.mjs";
import { MODE_NAMES, RIGHTS } from "./labels.mjs";
import { agentForRole, modelOptions } from "../../shared/agent-registry.mjs";

/** The words of the choice of a model: the default (the subscription) and a model outside the list. */
const MODEL_WORDS = {
  byDefault: () => t("role.modelDefault"),
  outside: (/** @type {string} */ model) => t("role.modelOutside", { model }),
};
import { eventName, routineFor, routinePage, envName, TOKENS_VAR } from "../../shared/wake.mjs";
import { t, adminLocale } from "../../shared/phrases/admin.mjs";

// «Права» и «Отдел и права» — одна вкладка (шаг 8 плана упрощения админки): прежний адрес ?tab=rights открывает её же
// [id, name]: the name is read in the language of the request each time it is asked for
const tabOf = (id, name) => Object.defineProperty([id], 1, { get: name, enumerable: true });
export const ROLE_TABS = [
  tabOf("now", () => t("role.tabNow")),
  tabOf("instructions", () => t("role.tabInstructions")),
  tabOf("launch", () => t("role.tabLaunch")),
  tabOf("org", () => t("role.tabOrg")),
];
const HM = { hour: "2-digit", minute: "2-digit" },
  DMHM = { day: "2-digit", month: "2-digit", year: "numeric", ...HM }; // один формат даты: html.mjs
const isHuman = (r) => r.kind === "human" || r.kind === "owner";
const isAgent = (r) => !isHuman(r) && r.kind !== "service";
const post = (action, inner, attrs = "") => `<form method="post" action="${esc(action)}"${attrs}>${inner}</form>`;
const saveBar = (label = t("role.save")) =>
  `<div class="savebar" hidden><span class="what" role="status">${t("role.unsaved")}</span><button type="reset" class="ghost">${t("role.cancel")}</button><button type="submit">${label}</button></div><noscript><button type="submit">${label}</button></noscript>`;

// ---------- расписание словами ----------
/** Short names of the weekdays from Sunday, in the language of the request. */
const wd = () => [
  t("role.sun"),
  t("role.mon"),
  t("role.tue"),
  t("role.wed"),
  t("role.thu"),
  t("role.fri"),
  t("role.sat"),
];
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
  if (days.length === 7) return t("role.everyDay");
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d));
  const idx = order.map((d) => [1, 2, 3, 4, 5, 6, 0].indexOf(d));
  const run = idx.length > 2 && idx.every((x, i) => i === 0 || x === idx[i - 1] + 1);
  const WD = wd();
  return run ? `${WD[order[0]]}–${WD[order[order.length - 1]]}` : order.map((d) => WD[d]).join(", ");
}
/** «0 9,15 * * 1-5» → «пн–пт в 09:00 и 15:00 по Вене»; пусто — «только по событиям доски»; не разобралось — null. */
export function cronWords(cron) {
  if (!String(cron ?? "").trim()) return t("role.onlyEvents");
  const c = parseCron(cron);
  if (!c) return null;
  const pad = (n) => String(n).padStart(2, "0");
  const times =
    c.hours.length === 24
      ? [t("role.everyHour", { minute: pad(c.minute) })]
      : c.hours.map((h) => `${pad(h)}:${pad(c.minute)}`);
  const list =
    times.length > 1
      ? t("role.listAnd", { list: times.slice(0, -1).join(", "), last: times[times.length - 1] })
      : times[0];
  return c.hours.length === 24
    ? t("role.scheduleHourly", { days: daysWords(c.days), times: list })
    : t("role.schedule", { days: daysWords(c.days), times: list });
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
  const link = `<a href="${href("team.spend")}">${t("role.allRoles")}${ARROW}</a>`;
  if (usage === null)
    return `<section><h2>${t("role.usageTitle")}</h2><p class="muted">${t("role.usageFailed")} ${link}</p></section>`;
  const a = (usage.actors || []).find((x) => x.key === r.id);
  if (!a)
    return `<section><h2>${t("role.usageTitle")}</h2><p class="muted">${t("role.usageNone", { days: usage.days })} ${link}</p></section>`;
  const cell = (v, label) => `<div class="rp-cell"><b>${v}</b><span>${label}</span></div>`;
  return `<section><h2>${t("role.usageFor", { days: usage.days })}</h2><div class="rp-strip" role="group" aria-label="${t("role.usageAria")}">${cell(fmtN(a.sessions), t("tokens.sessions"))}${cell(fmtN(a.turns), t("tokens.modelTurns"))}${cell(mln(a.ctx_avg), t("tokens.ctxPerTurn"))}${cell(mln(a.ctx_max), t("role.longest"))}${cell(mln(a.output), t("tokens.output"))}${cell(usd(a.usd, a.partial), t("tokens.byPrice"))}</div><p class="muted">${link}</p></section>`;
}

function nowTab({ r, work, tasks, base, roles, now, usage }) {
  const mine = (tasks || []).filter((n) => n.kind === "task" && !n.archived);
  const group = (title, list, note) =>
    list.length
      ? `<h3>${title} <span class="muted">${list.length}</span></h3><ul class="rp-list">${list
          .slice(0, 12)
          .map((n) => {
            const no = taskNo(n);
            return `<li><a class="mono" href="${no ? `${taskPage(no)}` : `${base}/${n.id}`}">${no ? `№${no}` : `#${n.id}`}</a> ${esc(titleOf(n.text, 110))}${n.due ? ` <span class="muted">· ${t("role.due", { date: `${esc(n.due.slice(8, 10))}.${esc(n.due.slice(5, 7))}` })}</span>` : ""}</li>`;
          })
          .join(
            "",
          )}</ul>${list.length > 12 ? `<p class="muted">${t("role.moreOnBoard", { count: list.length - 12, link: `<a href="${viewHref("board", { who: r.id })}">${t("role.onBoard")}</a>` })}</p>` : ""}${note || ""}`
      : "";
  const doing = mine.filter((n) => n.status === "doing"),
    open = mine.filter((n) => n.status === "open" || n.status === "rejected"),
    review = mine.filter((n) => n.status === "done");
  const queue =
    tasks == null
      ? alertBox("warn", t("role.queueFailed"), `<a href="${roleHref(r.id)}">${t("role.retry")}</a>`)
      : doing.length + open.length + review.length
        ? `${group(t("role.groupDoing"), doing)}${group(t("role.groupOpen"), open)}${group(t("role.groupReview"), review)}`
        : empty(t("role.noTasks"), t("role.noTasksText"), [`${viewHref("board")}?new=1#new`, t("role.newTask")]);
  const rn = work?.runs,
    cu = work?.catchup;
  const days = rn ? runsByDay(rn.runs) : [];
  const runs = !rn
    ? `<p class="muted">${t("role.runsFailed")}</p>`
    : days.length
      ? days
          .map(
            (d, i) =>
              `<details class="rp-day"${i === 0 ? " open" : ""}><summary><b class="mono">${d.day.split("-").reverse().join(".")}</b>: ${t("role.runs", { n: d.runs, count: d.runs })}${d.empty ? `, <span class="warn">${t("role.emptyRuns", { n: d.empty, count: d.empty })}</span>` : ""}${d.doubles ? `, <span class="down">${t("role.doubleRuns", { n: d.doubles, count: d.doubles })}</span>` : ""} <span class="muted">· ${t("role.actions", { n: d.actions, count: d.actions })}</span></summary><ul class="rp-runs">${d.items.map((x) => `<li class="${x.actions ? "" : "empty"}"><span class="mono">${esc(when(x.at, HM))}</span> ${x.actions ? t("role.actions", { n: x.actions, count: x.actions }) : t("role.emptyRun")}${x.double ? ` ${st(t("role.double"), "bad")}` : ""} <span class="muted">${(x.events || []).map((e) => `${esc(e.event ? eventName(e.event, adminLocale()) : "—")} ${evRef(e, base)}`).join(" · ")}</span></li>`).join("")}</ul></details>`,
          )
          .join("") + (rn.more ? `<p class="muted">${t("role.moreRuns", { count: rn.more, days: rn.days })}</p>` : "")
      : `<p class="muted">${t("role.noRuns", { days: rn.days })}</p>`;
  const kb = (o) =>
    t("role.kb", { size: (new TextEncoder().encode(JSON.stringify(o)).length / 1024).toFixed(1).replace(".", ",") });
  const next = cu
    ? `<details class="rp-next"><summary class="btn ghost">${t("role.show")}</summary><p class="muted">${t("role.nextAnswer", { size: kb(cu), queue: cu.counts?.queue ?? 0, review: cu.counts?.review ?? 0, replies: cu.counts?.replies ?? 0, events: cu.counts?.events ?? 0 })}${cu.since ? ` · ${t("role.since", { at: esc(when(cu.since, DMHM)) })}` : ""}</p><pre class="og-json">${esc(JSON.stringify(cu, null, 1))}</pre></details>`
    : `<p class="muted">${t("role.notReceived")}</p>`;
  const h = rn?.hire,
    hirer = h ? roles.find((x) => x.id === h.by) : null;
  const hire = h?.by_agent
    ? `<h3>${t("role.hireByAgent")}</h3><p>${t("role.hiredBy", { name: esc(hirer?.name || h.by), at: esc(when(h.at, DMHM)) })}${h.note ? ` · ${t("role.hireReason", { link: `<a href="${base}/${h.note}">#${h.note}</a>` })}` : ""} · ${t("role.metricCheck", { date: esc(when(h.check_at, { day: "2-digit", month: "2-digit", year: "numeric" })) })}${Date.parse(h.check_at) < now ? ` ${t("role.checkPast")}` : ""}</p>`
    : "";
  const errors = (work?.errors || []).filter(Boolean);
  return `${errors.length ? alertBox("warn", t("role.partFailed"), errors.map(esc).join(" · ")) : ""}<div class="rp-cols"><section><h2 class="first">${t("role.queue")}</h2>${queue}</section><section><h2 class="first">${t("role.runsByDay")}</h2>${runs}</section></div>
${usageSection(r, usage)}<section><h2>${t("role.nextRun")}</h2>${next}</section>${hire}`;
}

function instructionsTab({ r, work, base, skills, pool }) {
  const data = work ? (work.brief ?? null) : null,
    cur = data?.brief || null,
    hist = data?.history || [];
  const chars = cur?.text ? [...String(cur.text)].length : 0;
  const brief =
    data === null
      ? alertBox(
          "warn",
          t("role.briefFailed"),
          `<a href="${roleHref(r.id, { tab: "instructions" })}">${t("role.retry")}</a>`,
        )
      : `<label class="fld"><span>${t("role.brief")} <small>· ${t("role.briefEditor")} · ${cur?.at ? t("role.briefChars", { chars: fmtN(chars), by: esc(cur.by || "—"), at: esc(when(cur.at)) }) : t("role.noBrief")}</small></span><textarea name="text" rows="14" maxlength="12000" spellcheck="true" data-label="${t("role.briefLabel")}" placeholder="${t("role.briefPlaceholderHtml")}">${esc(cur?.text || "")}</textarea><small>${t("role.briefHelp")}</small></label>
${hist.length ? `<details class="og-bh"><summary>${t("role.history", { count: hist.length })}</summary><ol class="og-oal">${hist.map((x) => `<li class="og-oa"><b>${esc(when(x.at))}</b> · ${esc(x.by || "—")} · ${t("role.chars", { count: x.chars })}<pre class="og-bt">${esc(x.text)}</pre></li>`).join("")}</ol></details>` : ""}`;
  const mine = Array.isArray(r.skills) ? r.skills : [];
  const about = (name) => {
    const d = String(skills?.[name]?.text || "").match(/^description:\s*"?([^"\n]+)/m)?.[1] || "";
    const first = d.split(/(?<=[.:;])\s/)[0] || "";
    return first.length > 150 ? `${first.slice(0, 149).trimEnd()}…` : first;
  };
  const skillRows = pool.length
    ? `<ul class="rp-skills">${pool.map((name) => `<li><label><input type="checkbox" name="skill_${esc(name)}" value="1"${mine.includes(name) ? " checked" : ""} data-label="${t("role.skillsLabel")}"> <b>${esc(name)}</b>${about(name) ? `<small>${esc(about(name))}</small>` : ""}</label></li>`).join("")}</ul>${r.skills_at ? `<p class="muted">${t("role.skillsBy", { by: esc(r.skills_by || "—"), at: esc(when(r.skills_at)) })}</p>` : ""}`
    : `<p class="muted">${t("role.noSkills")}</p>`;
  const memo = work?.catchup?.memo || null,
    lastRun = work?.runs?.last_run_at || null;
  const stale = memo && lastRun && Date.parse(memo.updated_at) < Date.parse(lastRun);
  const lines = memo ? String(memo.text).split("\n") : [];
  const memoHtml = !work?.catchup
    ? `<p class="muted">${t("role.memoFailed")}</p>`
    : memo
      ? `<p class="muted">${t("role.memoUpdated", { at: esc(when(memo.updated_at, DMHM)) })}${stale ? ` · ${st(t("role.memoStale", { at: when(lastRun, DMHM) }), "bad")}` : ""}</p><div class="og-memo">${esc(lines.slice(-10).join("\n"))}</div>${lines.length > 10 ? `<details class="rp-next"><summary>${t("role.memoAll", { lines: t("role.lines", { n: lines.length, count: lines.length }) })}</summary><div class="og-memo">${esc(memo.text)}</div></details>` : ""}`
      : `<p class="muted">${t("role.noMemo", { stale: lastRun ? ` · ${st(t("role.memoLastRun", { at: when(lastRun, DMHM) }), "bad")}` : "" })}</p>`;
  return `${post(`${base}/team/${esc(r.id)}/save/instructions`, `<section><h2 class="first">${t("role.briefTitle")}</h2>${brief}</section><section><h2>${t("role.skills")}</h2><p class="muted">${t("role.skillsLead")}</p>${skillRows}</section>${saveBar()}`, ' data-guard class="rp-form"')}
<section><h2>${t("role.memo")}</h2>${memoHtml}</section>`;
}

// the signs of a connection and the keys of their names: the name is read when the tab is drawn
const LAMPS = [
  ["address", "role.lampAddress"],
  ["token", "role.lampToken"],
  ["fire", "role.lampFire"],
  ["mcp", "role.lampMcp"],
];
const ACTIONS_LAMPS = {
  address: "role.actionsLampAddress",
  token: "role.actionsLampToken",
  fire: "role.lampFire",
  mcp: "role.actionsLampMcp",
};
function launchTab({ r, wake, oauth, base, now }) {
  const row = wake?.row || null;
  const trig = routineFor({ id: r.id, routine: r.routine || null }).trig,
    routineUrl = row?.routine_url || (trig ? routinePage(trig) : null);
  const openRoutine = routineUrl
    ? `<a class="btn ghost" href="${esc(routineUrl)}" target="_blank" rel="noopener noreferrer">${t("role.openRoutine")} ${ARROW}</a>`
    : "";
  const lampNote = (k) =>
    k === "fire" && row.fire?.at
      ? ` · ${when(row.fire.at, DMHM)}${row.lamps.fire === "bad" ? ` · ${t("role.refusedHttp", { http: row.fire?.http ?? "—" })}` : ""}`
      : k === "mcp" && row.seen_at
        ? ` · ${when(row.seen_at, DMHM)}`
        : "";
  const check4 = row
    ? `<div class="rp-status">${row.ready ? st(t("role.launchReady"), "ok") : st(t("role.launchNotReady"), r.state === "paused" ? "warn" : "bad")}<span>${esc(row.ready ? t("role.launchOk") : row.next.replace(/секрет \S+ воркера go/g, t("role.tokensFile")).replace(/\(секрет [^)]+\)/g, ""))}</span></div><ul class="rp-check">${LAMPS.map(
        ([k, key]) => {
          const label = t(row.via === "actions" ? ACTIONS_LAMPS[k] : key);
          const v = row.lamps[k];
          const note =
            v === "ok"
              ? ""
              : ` · ${v === "unknown" ? t("role.lampUnknown") : v === "odd" ? t("role.lampOdd") : v === "broken" ? t("role.lampBroken") : t("role.lampNo")}`;
          return `<li class="${v === "ok" ? "ok" : v === "unknown" ? "unk" : "no"}"><span aria-hidden="true">${v === "ok" ? "✓" : v === "unknown" ? "?" : "✗"}</span> ${label}<span class="muted">${note}${lampNote(k)}</span></li>`;
        },
      ).join("")}</ul>`
    : alertBox("warn", t("role.wakeFailed"), t("role.wakeFailedText"));
  const canTest =
    row && row.hired && row.lamps.address === "ok" && row.lamps.token !== "none" && row.lamps.token !== "unknown";
  const test = canTest
    ? `<details class="rp-confirm"><summary class="btn ghost">${t("role.testLaunch")}</summary><p>${t("role.testLaunchText")}</p>${post(`${base}/wake/${esc(r.id)}/test`, `<button type="submit">${t("role.testLaunchGo")}</button>`)}</details>`
    : "";
  const cron = r.wake_cron || row?.wake_cron || "",
    words = cronWords(cron),
    next = nextRuns(cron, now);
  const model = r.model || row?.model || "";
  // Агент в GitHub Actions: модель выбирается в списке и применяется сразу (раннер читает её из карточки); роль рутины Claude Code — прежний текст
  const agent = agentForRole(r.id);
  const why = r.model_reason
    ? `<p class="muted">${t("role.modelLastChange", { by: esc(r.model_by || "—"), at: r.model_at ? `, ${when(r.model_at, DMHM)}` : "", reason: esc(r.model_reason) })}</p>`
    : "";
  const modelSection = agent
    ? `<section><h2>${t("role.model")}</h2>${fld(t("role.agentModel"), select("model", modelOptions(agent, model, MODEL_WORDS), model), t("role.agentModelNote"))}${why}</section>`
    : `<section><h2>${t("role.model")}</h2><p>${model ? `${t("role.modelSetHtml", { model: esc(model) })} ` : ""}${t("role.modelInRoutine")}</p>${why}</section>`;
  const waits =
    !agent && row?.model_waits
      ? `${alertBox("warn", t("role.waitsModel", { model }), t("role.waitsModelText"), `${openRoutine}${post(`${base}/wake/${esc(r.id)}/plan`, `<input type="hidden" name="model_ok" value="1"><button type="submit">${t("role.modelDone")}</button>`)}`)}`
      : "";
  const token = r.has_token ? t("role.keyIssued") : t("role.keyNone");
  const rotate = `<details class="rp-confirm"><summary class="btn ghost">${r.has_token ? t("role.rotate") : t("role.issueKey")}</summary>${r.has_token ? `<p>${t("role.rotateWarn")}</p>` : ""}${post(`${base}/team/${esc(r.id)}/rotate`, `<button type="submit"${r.has_token ? ' class="danger"' : ""}>${r.has_token ? t("role.rotateKey") : t("role.issueKey")}</button>`)}</details>`;
  const tech = `<details class="rp-tech"><summary>${t("role.tech")}</summary>
<label class="fld"><span>${t("role.routineAddress")} <small>· ${row?.routine_source === "card" ? t("role.routineFromCard") : row?.routine_source === "start" ? t("role.routineFromRepo") : t("role.routineNone")}</small></span><input name="routine" value="${esc(r.routine || "")}" placeholder="${esc(trig || t("role.routinePlaceholder"))}" maxlength="200" autocomplete="off" spellcheck="false" data-label="${t("role.routineLabel")}"><small>${t("role.routineHelp", { code: "<code>trig_…</code>" })}</small></label>
<label class="fld"><span>${t("role.cron")} <small>· ${t("role.cronVienna")}</small></span><input name="cron" value="${esc(cron)}" placeholder="0 9,15 * * 1-5" maxlength="80" autocomplete="off" spellcheck="false" data-label="${t("role.cronLabel")}"><small>${t("role.cronHelp")}</small></label>
${agent ? "" : `<input type="hidden" name="model" value="${esc(model)}">`}
<p class="muted">${t("role.techEnv", { code: `<code>${esc(envName(r.id))}</code>` })} · ${t("role.techFile", { code: `<code>${esc(TOKENS_VAR)}</code>` })} · ${t("role.techLine", { code: `<code>${esc(r.id)}</code>` })}${trig ? ` · ${t("role.techRoutine", { code: `<code>${esc(trig)}</code>` })}` : ""}${wake?.dry ? ` · ${t("role.techDry")}` : ""}</p>
${row ? `<details class="wk-steps"><summary>${t("role.steps")}</summary>${wakeSteps(row)}</details>` : ""}</details>`;
  return `<section><h2 class="first">${t("role.launch")}</h2>${check4}<div class="rp-acts">${openRoutine}${test}</div></section>${waits}
${post(
  `${base}/team/${esc(r.id)}/save/launch`,
  `<section><h2>${t("role.scheduleTitle")}</h2><p class="rp-big">${words ? esc(words) : `<span class="down">${t("role.cronBad", { cron: esc(cron) })}</span>`}</p>${next.length ? `<p class="muted">${t("role.nextRuns", { list: next.map((x) => `<span class="mono">${esc(when(x, { weekday: "short", ...DMHM }))}</span>`).join(" · ") })}</p>` : ""}<p class="muted">${t("role.scheduleNote")}</p></section>
${modelSection}${tech}${saveBar()}`,
  ' data-guard class="rp-form"',
)}
<section><h2>${t("role.key")}</h2><p>${token}</p><div class="rp-acts">${rotate}</div></section>
${oauth === undefined ? "" : `<section class="rp-oauth">${oauthBlock({ grants: oauth, id: r.id, base })}</section>`}`;
}

function orgTab({ r, team, roles, base }) {
  const departments = team?.departments || [],
    tree = buildTree(roles);
  const opts = bossOptions(roles, r.id).map((x) => [x.id, x.name]);
  const cur = tree.parent.get(r.id) || "";
  if (cur && !opts.some(([v]) => v === cur)) {
    const b = roles.find((x) => x.id === cur);
    if (b) opts.unshift([b.id, t("role.asNow", { name: b.name })]);
  }
  const add =
    r.kind !== "human" && hired(r)
      ? `<p><a class="btn ghost" href="${viewHref("staff", { add: r.id })}#og-panel">${t("role.addUnder")}</a></p>`
      : "";
  return `${post(
    `${base}/team/${esc(r.id)}/update`,
    `${fld(t("role.name"), `<input name="name" required minlength="2" maxlength="60" value="${esc(r.name)}" data-label="${t("role.nameLabel")}">`)}
${fld(t("role.reportsToField"), select("reports_to", opts, cur), t("role.reportsToNote"))}
${roleFields(r, { editing: true, departments })}${saveBar()}`,
    ' data-guard class="rp-form"',
  )}
${RIGHTS[r.kind] ? `<section><h2>${t("role.rightsTitle")}</h2><p>${esc(RIGHTS[r.kind])}</p><p class="muted">${t("role.byCommands", { link: `<a href="${href("team.commands.access")}">${t("role.rightsMatrix")}</a>` })}</p></section>` : ""}${add}`;
}

// ---------- страница ----------

/** Одно слово о состоянии роли и тон чипа. */
export const roleStatus = (r) =>
  r.state === "planned"
    ? [t("role.statePlanned"), "off"]
    : r.state === "paused"
      ? [t("role.statePaused"), "warn"]
      : r.state === "fired"
        ? [t("role.stateFired"), "off"]
        : [t("role.stateActive"), "ok"];

/** Полоса цифр под шапкой: очередь, ждёт приёмки, запуски и пустые за 7 дней, последний пуск, вход на сайт. */
function strip({ r, work, tasks }) {
  const w = work?.runs?.week,
    review = tasks ? tasks.filter((n) => n.kind === "task" && !n.archived && n.status === "done").length : null;
  const cell = (value, label, tone = "") =>
    `<div class="rp-cell${tone ? ` ${tone}` : ""}"><b>${value}</b><span>${label}</span></div>`;
  const s = r.stats || {};
  return `<div class="rp-strip" role="group" aria-label="${t("role.stripAria")}">${cell(fmtN(s.queue ?? 0), t("role.inQueue"))}${cell(review == null ? "—" : fmtN(review), t("role.inReview"))}${cell(w ? fmtN(w.runs) : "—", t("role.runsWeek"))}${cell(w ? fmtN(w.empty) : "—", t("role.emptyWeek"), w?.empty ? "warn" : "")}${cell(work?.runs?.last_run_at ? esc(when(work.runs.last_run_at, DMHM)) : "—", t("role.lastRun"))}${cell(r.last_seen_at ? esc(when(r.last_seen_at, DMHM)) : "—", t("role.lastSeen"))}</div>`;
}
/** Итоги роли за окно — словами вместо «места X из N»: сдано, принято, возвраты, ждёт приёмки. Место — только там, где работу принимает не один Тёма. */
function results({ r, boss, days, tasks }) {
  const s = r.stats || {},
    review = tasks ? tasks.filter((n) => n.kind === "task" && !n.archived && n.status === "done").length : null;
  const byOwner = boss?.kind === "owner";
  const rank = !byOwner && r.rating ? ` · ${t("role.rank", { place: r.rating.place, of: r.rating.of })}` : "";
  const inReview =
    review == null
      ? ""
      : ` · ${byOwner ? t("role.reviewOwnerHtml", { count: fmtN(review) }) : t("role.reviewHtml", { count: fmtN(review) })}`;
  return `<p class="muted rp-res">${t("role.resultsHtml", { days, done: fmtN(s.done ?? 0), approved: fmtN(s.approved ?? 0), returned: fmtN(s.returned ?? 0) })}${inReview}${rank}${byOwner ? ` · ${t("role.ownerAccepts")}` : ""}</p>`;
}

/**
 * Тело страницы роли. tab — now · instructions · launch · rights · org; all — все вкладки подряд (печать и проверка одной страницей).
 * wake — { row, dry } команды wake; work — { catchup, runs, brief, errors }; oauth — подключения OAuth роли (undefined — не показывать,
 * null — не получены); tasks — задачи роли с доски (null — не получены); skills — тексты скиллов из сборки.
 */
export function roleBody({
  t: team,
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
  const back = [href("team.staff"), navName("team.staff")];
  if (!r)
    return `${pageHead({ title: t("role.noSuchRole"), back, lead: t("role.noSuchRoleLead", { id: esc(id) }) })}${empty(t("role.notFound"), t("role.notFoundText"), [href("team.staff"), t("role.openStaff")])}`;
  const departments = team?.departments || [],
    tree = buildTree(roles),
    boss = roles.find((x) => x.id === tree.parent.get(r.id)),
    kids = (tree.kids.get(r.id) || []).length;
  const [word, tone] = roleStatus(r);
  const dept = r.dept ? departments.find((d) => d.id === r.dept)?.name || r.dept_name || r.dept : "";
  const paused =
    r.state === "paused"
      ? ` ${t("role.pausedSince", { at: when(r.paused_at) })}${r.paused_by ? ` (${esc(r.paused_by)})` : ""}${r.pause_note ? `: ${esc(r.pause_note)}` : ""}`
      : "";
  const facts = [
    `${st(word, tone)}${paused}`,
    esc(dept),
    esc(MODE_NAMES[r.mode || (isHuman(r) ? "human" : "agent")] || ""),
    boss
      ? t("role.reportsTo", { chip: chip(look(boss), boss.name, { tag: "a", attrs: ` href="${roleHref(boss.id)}"` }) })
      : "",
    kids ? t("role.reports", { count: kids }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  // меню «⋯»: пауза и расставание — не рядом с обычными кнопками; расставание — с подтверждением и обязательной причиной
  const canPause = r.state === "active" && r.kind !== "human" && r.kind !== "owner";
  const menu =
    r.kind === "owner" || r.state === "fired"
      ? ""
      : `<details class="rp-menu"><summary class="btn ghost" aria-label="${t("role.menuAria")}">⋯</summary><div class="menu rp-menu-in">
${r.state === "paused" ? post(`${base}/team/${esc(r.id)}/resume`, `<button type="submit" class="ghost">${t("role.resume")}</button>`) : canPause ? `<details><summary>${t("role.pause")}</summary>${post(`${base}/team/${esc(r.id)}/pause`, `<label class="fld"><span>${t("role.reason")} <b>*</b></span><input name="note" maxlength="300" required placeholder="${t("role.pausePlaceholder")}"></label><button type="submit">${t("role.pauseGo")}</button>`)}</details>` : ""}
<details><summary>${r.state === "planned" ? t("role.unplanMenu") : t("role.fireMenu")}</summary><p>${r.state === "planned" ? t("role.unplanText") : t("role.fireText", { name: esc(r.name) })}${kids ? `, ${t("role.fireKids", { count: kids, boss: esc(boss?.name || t("role.toOwner")) })}` : ""}. ${t("role.fireHistory")}</p>${post(`${base}/team/${esc(r.id)}/fire`, `<label class="fld"><span>${t("role.reason")} <b>*</b></span><input name="note" maxlength="300" required placeholder="${t("role.firePlaceholder")}"></label><button type="submit" class="danger">${r.state === "planned" ? t("role.unplan") : t("role.fire", { name: esc(r.name) })}</button>`)}</details></div></details>`;
  const head = `<a class="back" href="${back[0]}">← ${back[1]}</a><div class="ph rp-head"><div><h1>${av(look(r), "lg")} ${esc(r.name)} ${idChip(r)}</h1><p class="lead">${facts}</p></div><div class="ph-act">${menu}</div></div>`;
  if (r.kind === "owner")
    return `${head}<p>${t("role.ownerText")}</p>${oauth === undefined ? "" : `<section class="rp-oauth">${oauthBlock({ grants: oauth, id: r.id, base })}</section>`}<p><a class="btn ghost" href="${viewHref("staff", { add: r.id })}#og-panel">${t("role.addUnder")}</a></p>`;
  if (r.state === "fired")
    return `${head}${r.pause_note ? `<p class="og-zone">${esc(r.pause_note)}</p>` : ""}<p class="muted">${t("role.firedText")}</p>
<details class="confirm"><summary class="btn ghost">${t("role.removeMenu")}</summary>${post(`${base}/team/${esc(r.id)}/remove`, `<p>${t("role.removeConfirm", { name: esc(r.name) })}</p><button type="submit" class="danger">${t("role.removeGo")}</button>`)}</details>`;
  const agent = isAgent(r) && r.state !== "planned";
  const hire =
    r.state === "planned"
      ? `<section class="card"><h2 class="first">${t("role.hire")}</h2>${post(`${base}/team/${esc(r.id)}/activate`, `<p class="muted">${r.kind === "human" ? t("role.hireHuman") : t("role.hireAgent")}</p><button type="submit">${r.kind === "human" ? t("role.hire") : t("role.hireWithKey")}</button>`)}</section>`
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
          t("role.tabsAria"),
        );
  const pool = team?.skill_pool || [];
  const part = (k) =>
    k === "now"
      ? nowTab({ r, work, tasks, base, roles, now, usage })
      : k === "instructions"
        ? instructionsTab({ r, work, base, skills, pool })
        : k === "launch"
          ? launchTab({ r, wake, oauth, base, now })
          : `${orgTab({ r, team, roles, base })}${agent ? rightsTab({ r, base, data: rights, now }) : ""}`;
  const body =
    active === "all"
      ? shownTabs
          .map(([k, name]) => `<section class="rp-all"><h2 class="rp-tabname">${name}</h2>${part(k)}</section>`)
          .join("")
      : `<div class="rp-tab">${part(active)}</div>`;
  const human = !agent && r.state !== "planned" ? `<p class="muted">${t("role.humanText")}</p>` : "";
  return `${head}${agent ? `${strip({ r, work, tasks })}${results({ r, boss, days: team?.days ?? 30, tasks })}` : ""}${hire}${human}${nav}${body}${active === "all" ? "" : `<p class="muted rp-foot"><a href="${roleHref(r.id, { tab: "all" })}">${t("role.allOnOne")}</a></p>`}${devNote(t("role.devHtml"))}`;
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
  if (!r) return { ok: false, text: team.ok ? t("role.noSuchRole") : team.error };
  if (tab === "instructions") {
    if (f.text !== undefined) {
      const b = await run("role_brief", ctx, { id });
      const was = b.ok ? String(b.data?.brief?.text || "") : null,
        next = String(f.text ?? "")
          .replace(/\r\n?/g, "\n")
          .trim();
      if (was === null) failed.push(`${t("role.stepBrief")}: ${b.error}`);
      else if (next !== was.trim()) await step(t("role.stepBrief"), "team_brief", { id, text: next });
    }
    const pool = team.data.skill_pool || [],
      want = pool.filter((n) => ["1", "on", "true", true].includes(f[`skill_${n}`])),
      have = Array.isArray(r.skills) ? r.skills : [];
    if (pool.length && (want.length !== have.length || want.some((n) => !have.includes(n))))
      await step(t("role.stepSkills"), "team_skills", { id, skills: want });
  } else if (tab === "launch") {
    const routine = String(f.routine ?? "").trim();
    if (f.routine !== undefined && routine !== String(r.routine || ""))
      await step(t("role.stepRoutine"), "team_update", { id, routine });
    const cron = String(f.cron ?? "").trim(),
      model = String(f.model ?? "").trim();
    if (f.cron !== undefined && (cron !== String(r.wake_cron || "") || model !== String(r.model || "")))
      await step(t("role.stepSchedule"), "team_wake", { id, cron, model });
  } else return { ok: false, text: t("role.noSuchTab") };
  if (failed.length)
    return {
      ok: false,
      text: `${done.length ? `${t("role.savedSome", { list: done.join(", ") })} ` : ""}${t("role.notSaved", { list: failed.join("; ") })}`,
    };
  return {
    ok: true,
    text: done.length ? t("role.savedFor", { name: r.name, list: done.join(", ") }) : t("role.noChanges"),
  };
}
