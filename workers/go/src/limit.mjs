// Стоп по лимиту плана Claude (№345; слова Тёмы 01.12.2026: «если мы уже истратили 75% лимита неважно какого … то всё стоп баста,
// остальное спокойно все тратим», «чтобы агент не думал об этих лимитах … было сделано в коде»).
// Процент сервер сам прочитать не может: официально он есть только внутри сессии Claude Code (rate_limits строки состояния), серверного
// API нет (разбор — №340, docs/ADMIN.md «Стоп запусков»). Поэтому его вводит Тёма в админке: процент 5-часового и недельного окна с
// временем сброса, или «отключить всех». Решает код: при ≥ LIMIT.stopPct хотя бы одного окна (или «отключить всех») будильник никого
// не будит (wake.mjs → dispatch), catchup отвечает роли коротким отказом (board.mjs), Тёме — одна задача со временем сброса.
// Окно, чьё время сброса прошло, не считается (как в Claude Code): работа продолжается сама, без второго ввода.
// Агентам ничего из этого не видно: команда реестра — scope admin, в ответах ролей процента нет, в отказе — ни слова о лимите.
import { createNote } from "./board.mjs";

export const LIMIT = {
  stopPct: 75,
  windows: { five_hour: { name: "5 часов", maxMs: 5 * 3_600_000 }, seven_day: { name: "неделя", maxMs: 7 * 86_400_000 } },
  key: "team_limit",
};
/** Что получает роль, которая пришла во время стопа: без процента и без слова «лимит» — ей не о чем думать, только закончить. */
export const STOP_REPLY = "Сейчас запуски команды приостановлены сервером. Заверши сессию без действий: памятку не пиши, на доску не пиши. Будильник позовёт, когда работа продолжится.";

const pctOf = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 10) / 10 : NaN;
};
const msOf = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Date.parse(String(v));
  return Number.isFinite(n) ? n : NaN;
};

/** Сохранённое состояние → { five_hour: {pct, resets_at}|null, seven_day: …, stop_all, updated_at, by }. Битое — как пустое. */
export function parseLimit(raw) {
  let s = {};
  try { s = typeof raw === "string" ? JSON.parse(raw) : raw || {}; } catch { s = {}; }
  const win = (w) => (w && Number.isFinite(w.pct) && Number.isFinite(w.resets_at) ? { pct: w.pct, resets_at: w.resets_at } : null);
  return { five_hour: win(s.five_hour), seven_day: win(s.seven_day), stop_all: s.stop_all === true, updated_at: s.updated_at || null, by: s.by || null };
}

/** Стоят ли запуски сейчас: null — работают; иначе { reason: five_hour | seven_day | all, resets_at (мс или null — до снятия руками) }.
 *  Окна с прошедшим сбросом не считаются; два окна за порогом — стоим до позднего сброса. */
export function limitStop(state, now = Date.now()) {
  const s = parseLimit(state);
  if (s.stop_all) return { reason: "all", resets_at: null };
  let out = null;
  for (const id of Object.keys(LIMIT.windows)) {
    const w = s[id];
    if (w && w.resets_at > now && w.pct >= LIMIT.stopPct && (!out || w.resets_at > out.resets_at)) out = { reason: id, resets_at: w.resets_at };
  }
  return out;
}

/** Ввод Тёмы → новое состояние или { error }. Не переданное поле остаётся прежним; пустой процент — окно убрано. */
export function applyLimit(prev, input = {}, now = Date.now(), by = null) {
  const s = parseLimit(prev), out = { five_hour: s.five_hour, seven_day: s.seven_day, stop_all: s.stop_all };
  for (const [id, w] of Object.entries(LIMIT.windows)) {
    if (!(id in input) && !(`${id}_resets` in input)) continue;
    const pct = pctOf(input[id]), at = msOf(input[`${id}_resets`]);
    if (Number.isNaN(pct)) return { error: `${w.name}: процент — число от 0 до 100` };
    if (pct === null) { out[id] = null; continue; }
    if (at === null || Number.isNaN(at)) return { error: `${w.name}: нужно время сброса окна (как в Claude Code: /usage)` };
    if (at <= now) return { error: `${w.name}: время сброса уже прошло` };
    if (at - now > w.maxMs + 60_000) return { error: `${w.name}: сброс дальше, чем длится окно` };
    out[id] = { pct, resets_at: at };
  }
  if ("stop_all" in input) out.stop_all = input.stop_all === true || input.stop_all === "1" || input.stop_all === "on";
  return { state: { ...out, updated_at: new Date(now).toISOString(), by } };
}

export async function readLimit(env) {
  if (!env?.DB) return parseLimit(null);
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?").bind(LIMIT.key).first().catch(() => null);
  return parseLimit(row?.v ?? null);
}
/** Стоп сейчас по базе (null — работают). Ошибка чтения — работают: стоп не должен ронять доску. */
export async function stopNow(env, now = Date.now()) {
  return limitStop(await readLimit(env).catch(() => null), now);
}

const viennaTime = (ms) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Vienna", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(ms);
/** Задача Тёме о стопе: одна на окно и время сброса (ref — повтор не плодит дубли). */
export function ownerStopTask(stop) {
  const what = stop.reason === "all" ? "«отключить всех»" : `${LIMIT.stopPct} % лимита плана Claude, окно «${LIMIT.windows[stop.reason].name}»`;
  const when = stop.resets_at ? `сброс ${viennaTime(stop.resets_at)} по Вене — запуски продолжатся сами` : "до снятия в админке";
  return {
    board: "admin", kind: "task", assignee: "admin", level: "week", actor_id: "admin", author: "Стоп запусков", estimate: "1 мин",
    ref: `limit-stop:${stop.reason}:${stop.resets_at ?? "manual"}`,
    text: `Стоп запусков агентов: ${what}; ${when}. Будильник никого не будит, роли, пришедшие по расписанию, получают отказ. Снять раньше — «Команда» → «Стоп запусков» (/admin/team/limit/).`,
    expect: "Стоп увиден: ждём сброса или стоп снят в админке",
  };
}
export async function postStopTask(env, stop) {
  if (!stop || !env?.DB) return null;
  const r = await createNote(env, ownerStopTask(stop), { ip: "", ua: "", country: null, voter: "system:limit" }).catch(() => null);
  return r?.body?.note ?? null;
}

/** HTTP: GET /api/limit — состояние и стоп; POST /api/limit — ввод Тёмы (Pages пускает сюда только владельца, команда team_limit). */
export async function handleLimit(request, env, json) {
  const now = Date.now();
  if (request.method === "GET") { const s = await readLimit(env); return json({ ...s, stop: limitStop(s, now), stop_pct: LIMIT.stopPct }); }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) || {};
  const prev = await readLimit(env);
  const r = applyLimit(prev, body, now, String(body.by || "admin").slice(0, 60));
  if (r.error) return json({ error: r.error }, 400);
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2").bind(LIMIT.key, JSON.stringify(r.state)).run();
  const stop = limitStop(r.state, now);
  const task = await postStopTask(env, stop);
  return json({ ...r.state, stop, stop_pct: LIMIT.stopPct, owner_task: task });
}
