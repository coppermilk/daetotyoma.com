// Будильник ролей (24.11.2026): доска сама будит запланированную задачу роли, когда у неё появилось дело — поставили задачу,
// сдали на приёмку, вернули, ответили в треде её задачи, обратились тегом «для-<id>» или позвали в тексте «@<id>», просрочили срок.
// Ответ в треде, где роль лишь автор или приёмщик, решения не требует: он ложится в копилку (state = 'held') и приходит строкой
// в следующем сигнале роли, сам не будит (вопрос Тёмы 26.11.2026, №148: «будит слишком часто и дважды»). Агенты друг друга не зовут:
// роль ставит задачу или меняет статус на доске, а доска будит того, кому теперь ходить. Так сервер держит порядок (кого, когда,
// сколько раз), а не промпты. Решение Тёмы: «агенты должны будить друг друга».
//
// Как будит: POST на адрес запуска запланированной задачи (Claude Code routines, API-триггер) с токеном именно этой задачи —
// токен открывает одну задачу и больше ничего. Адрес задачи — не секрет: он в базе у роли (team_roles.routine, его вписывают в карточке роли
// в «Штате»), а пока там пусто — стартовый из репозитория (shared/wake.mjs → ROUTINES; routineMap). Токены — один JSON-файл
// {"id роли": "токен"} в секрете воркера WAKE_TOKENS (образец wake-tokens.example.json, разбор — parseTokens): добавить роль = одна
// строка в файле и адрес в карточке. Роль без адреса или без токена не будится.
// В тексте запуска — только указатель: событие, номер заметки, ссылка на тред, id роли-автора. Текст заметок в него не попадает:
// заметки — чужой текст, а не инструкции (регламент team://rules).
//
// Защита от петель и расходов (запуск — это деньги, у платформы свой потолок: 30 запусков в час на задачу и 100 на аккаунт):
// пауза между запусками одной роли (по виду роли: ceo и руководителей реже), потолки в час и в сутки на роль и в час на всех, тихие часы по Вене (ночью будят только
// срочное), роль, которая прямо сейчас ходит по токену, не будится вторично. Что не отправлено сразу, записывается как
// «отложено» и дожимается обходом каждые 15 минут (sweep): событие не теряется, потому что очередь на доске — источник правды, а
// будильник лишь ускоряет. Повторов запроса нет: идемпотентного ключа у платформы нет, второй запрос — вторая сессия. Поэтому
// запуск сначала бронируется одной записью в журнале (claim: вставка, только если у роли нет запуска в окне паузы), а потом
// уходит запрос: два события подряд (ответ и смена статуса за секунду) раньше оба проходили проверку паузы, пока первый запрос
// ещё летел, и роль получала две сессии.
import { listRoles } from "./team.mjs";
import { ROLE_ID_RE, FIRE_RE, FIRE_TOKEN_PREFIX, TOKENS_VAR, fireUrl, parseTokens, routineMap, EVENT_NAMES, rank, wakeText, mentionsOf } from "../../../shared/wake.mjs";
// Текст сигнала (wakeText) и имена событий живут в shared/wake.mjs: их же показывает «Команда» → «Регламент» (зеркало того, что получает агент)
export { EVENT_NAMES, wakeText };

export const WAKE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS board_wakes (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, event TEXT NOT NULL, note_id INTEGER,
    at INTEGER NOT NULL, state TEXT NOT NULL, http INTEGER, detail TEXT NOT NULL DEFAULT '')`,
  "CREATE INDEX IF NOT EXISTS board_wakes_role_at ON board_wakes (role, at)",
  // Окна по времени без роли — по индексу, а не проходом по всему журналу (tests/setup/d1-guard.mjs): потолок на всех, табель
  // и «отложенное» — по состоянию и времени, уборка старого — по времени
  "CREATE INDEX IF NOT EXISTS board_wakes_state_at ON board_wakes (state, at)",
  "CREATE INDEX IF NOT EXISTS board_wakes_at ON board_wakes (at)",
];

const TZ = "Europe/Vienna";
const HOUR = 3_600_000, DAY = 86_400_000;
export const POLICY = {
  cooldownMin: { ceo: 60, lead: 30, worker: 10, controller: 10 }, // пауза между запусками одной роли по виду, минуты (№160)
  runningMs: 5 * 60_000,     // роль ходила по токену недавно — сессия, видимо, ещё идёт
  perRoleHour: 6, perRoleDay: 40, globalHour: 60, // потолок платформы — 30 и 100: запас на ручные запуски
  waitingReviewMs: DAY,      // сдано и не принято дольше суток
  stuckMs: 7 * DAY,          // в работе без движения дольше недели (то же, что «застряла» в «Команде»)
  repeatMs: 20 * HOUR,       // обход напоминает об одном и том же не чаще раза в сутки
  keepMs: 14 * DAY,          // журнал хранится две недели
  timeoutMs: 8000,
};
const ADDR_RE = /^для-([a-z][a-z0-9_-]{1,31})$/; // тег-обращение: «для-analyst»
const BETA = "experimental-cc-routine-2026-04-01";
const WAKEABLE_KINDS = new Set(["ceo", "lead", "worker", "controller"]);
const WAKEABLE_STATES = new Set(["active"]);
/** Пауза между запусками роли этого вида, мс; вид без своей строки — как у работника. */
export const cooldownOf = (kind) => (POLICY.cooldownMin[kind] ?? POLICY.cooldownMin.worker) * 60_000;
const ACTIVE_TASK = new Set(["open", "doing", "rejected"]);
const json = (data, status = 200) => new Response(JSON.stringify(data, null, 1), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

// ---------- чистые правила ----------

/** Как запускать роли → Map(id роли → { url, token }): токен из файла токенов (секрет WAKE_TOKENS, shared/wake.mjs → parseTokens) + адрес
 *  задачи роли (routineMap: из карточки в базе, иначе стартовый из репозитория; roles — строки базы с полем routine). Пробелы вокруг токена
 *  отрезаются, пустой и короткий токен, роль без адреса и битый файл не принимаются молча: что именно не принято, видно в блоке
 *  «Подключение» карточки роли в «Штате» (GET /api/wake → tokens, file). */
export function wakeConfig(env, roles = []) {
  const out = new Map();
  const { tokens } = parseTokens(env?.WAKE_TOKENS);
  for (const [role, trig] of routineMap(roles)) {
    const url = fireUrl(trig), token = tokens.get(role) ?? "";
    if (ROLE_ID_RE.test(role) && FIRE_RE.test(url) && token.length >= 16) out.set(role, { url, token });
  }
  return out;
}
/** Что с файлом токенов, без самих токенов: задан ли, разобрался ли (error), у каких ролей есть токен, какие из них без адреса рутины
 *  (unknown; addrs — routineMap) и какие ключи или значения не того вида (bad). Читает блок «Подключение» карточки роли. */
export function tokensFile(env, addrs = routineMap()) {
  const p = parseTokens(env?.WAKE_TOKENS), roles = [...p.tokens.keys()];
  return { present: p.present, error: p.error, roles, unknown: roles.filter((r) => !addrs.has(r)), bad: p.bad };
}
export const isDry = (env) => /^(1|true|yes|on)$/i.test(String(env?.WAKE_DRY_RUN ?? ""));
/** Включён ли будильник вообще (дёшево, без базы): сухой режим или в файле токенов есть хоть один токен; адреса проверит dispatch. */
export const wakeEnabled = (env) => isDry(env) || [...parseTokens(env?.WAKE_TOKENS).tokens.values()].some((t) => t.length >= 16);

/** Роль можно разбудить: агент (не Тёма и не человек), нанят и не на паузе. «В плане», пауза и увольнение — нет. */
export function canWake(role) {
  return !!role && WAKEABLE_KINDS.has(role.kind) && WAKEABLE_STATES.has(role.state) && role.mode !== "human";
}

/** Кто принимает сданную задачу — того и будить на «сдано». Те же правила, что у mayTransition (team.mjs): задачи ceo принимает Тёма,
 *  задачи руководителя — ceo (нет ceo — Тёма), остальные — руководитель: начальник по графу, если он руководитель, иначе тот, кто
 *  поставил. Нет руководителя — Тёма (его не будят: он видит задачу в «Команде»). */
export function acceptorOf(byId, task) {
  const a = byId.get(task?.assignee);
  if (!a) return null;
  if (a.kind === "ceo") return "admin";
  if (a.kind === "lead") {
    const poster = byId.get(task.role); // задачу тимлиду поставил руководитель другого отдела — принимает он (решение Тёмы 24.11.2026)
    if (poster?.kind === "lead" && poster.id !== a.id && canWake(poster)) return poster.id;
    const ceo = [...byId.values()].find((r) => r.kind === "ceo" && canWake(r));
    return ceo ? ceo.id : "admin";
  }
  const boss = byId.get(a.reports_to);
  if (boss?.kind === "lead") return boss.id;
  const poster = byId.get(task.role);
  if (poster?.kind === "lead") return poster.id;
  // Работник без руководителя, задачу поставил ceo: сервер отдаёт приёмку только руководителю или Тёме (mayTransition), ceo принять не может.
  // Будим ceo, чтобы он передал сданное Тёме задачей, а не оставил висеть: иначе сданное никто не увидит до просрочки.
  if (poster?.kind === "ceo" && canWake(poster)) return poster.id;
  return "admin";
}

/** Событие доски → кого будить. ev: { action: create | status | plan, note (после записи), root (корень треда для ответа), actor (id роли),
 *  prev (прежний статус) }. Автора действия не будят. Возвращает [{ role, event, note, from, urgent, hold? }], без повторов;
 *  hold — в копилку: событие не будит, а приходит строкой в следующем сигнале роли. */
export function eventsFor(ev, byId) {
  const { action, note: n, root = null, actor = null } = ev;
  if (!n) return [];
  const out = [], seen = new Set();
  const add = (role, event, about = n, hold = false) => {
    if (!role || role === actor || !canWake(byId.get(role))) return;
    const key = `${role}|${event}|${about.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ role, event, note: about.id, ...(about.task_no ? { no: about.task_no } : {}), from: actor, urgent: about.level === "urgent", ...(hold ? { hold } : {}) });
  };
  const isTask = (x) => x?.kind === "task";
  if (action === "create") {
    // Задача будит исполнителя всегда, и когда её поставили ответом в треде: тимлид раскладывает задачу ceo на работника прямо в треде
    // (#110 → #111, 25.11.2026), а раньше будился только корень — сигнал уходил поставившим корень, а работник спал до просрочки.
    if (isTask(n)) add(n.assignee, "task_assigned");
    // Ответ будит только исполнителя задачи, пока она у него в работе: это уточнение к его делу. Поставивший, приёмщик и автор
    // обычного треда решения по ответу не принимают (сдачу принесёт task_done) — им в копилку.
    if (n.parent_id && root) {
      if (isTask(root)) {
        if (actor !== root.assignee) add(root.assignee, "reply", root, !ACTIVE_TASK.has(root.status ?? "open"));
        add(root.role, "reply", root, true); add(acceptorOf(byId, root), "reply", root, true);
      } else add(root.role, "reply", root, true);
    }
    for (const t of n.tags || []) { const m = String(t).match(ADDR_RE); if (m) add(m[1], "request", n.parent_id && root ? root : n); }
    // @id в тексте зовёт роль (как тег «для-<id>»); сигнал — на тред, если это ответ; не больше MENTION_MAX ролей с одной заметки
    for (const id of mentionsOf(n.text)) add(id, "mention", n.parent_id && root ? root : n);
  } else if (action === "status" && isTask(n)) {
    if (n.status === "done") add(acceptorOf(byId, n), "task_done");
    else if (n.status === "rejected") add(n.assignee, "task_rejected");
    else if (n.status === "approved") add(n.role, "task_approved");
    else if (n.status === "open" || (n.status === "doing" && ev.prev === "done")) add(n.assignee, "task_reopened");
  } else if (action === "plan" && ev.assigneeGiven && isTask(n)) add(n.assignee, "task_assigned");
  return out;
}

const viennaHour = (ms) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: TZ }).format(ms));
export const viennaDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(ms);
/** Тихие часы по Вене из WAKE_QUIET («23-7» по умолчанию, off — выключено): несрочное не будит, откладывается до утра. */
export function quietNow(env, now) {
  const spec = String(env?.WAKE_QUIET ?? "23-7").trim().toLowerCase();
  const m = spec.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]), h = viennaHour(now);
  return a === b ? false : a < b ? h >= a && h < b : h >= a || h < b;
}

// ---------- журнал: D1 в воркере, память в тестах ----------

export function d1Store(env) {
  const db = env.DB;
  const one = async (sql, ...args) => (await db.prepare(sql).bind(...args).first()) || {};
  return {
    sentSince: async (role, since) => (await one("SELECT COUNT(*) AS n FROM board_wakes WHERE role = ? AND state IN ('sent','dry') AND at >= ?", role, since)).n || 0,
    globalSince: async (since) => (await one("SELECT COUNT(*) AS n FROM board_wakes WHERE state IN ('sent','dry') AND at >= ?", since)).n || 0,
    lastSent: async (role) => (await one("SELECT MAX(at) AS t FROM board_wakes WHERE role = ? AND state IN ('sent','dry')", role)).t || 0,
    sentFor: async (role, event, note, since) => !!(await db.prepare("SELECT 1 AS x FROM board_wakes WHERE role = ? AND event = ? AND note_id IS ? AND state IN ('sent','dry') AND at >= ? LIMIT 1").bind(role, event, note ?? null, since).first()),
    record: async (r) => { await db.prepare("INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)").bind(r.role, r.event, r.note_id ?? null, r.at, r.state, r.http ?? null, r.detail || "").run(); },
    // Одна инструкция — D1 выполняет её целиком, второй параллельный claim той же роли в том же окне строку не вставит
    claim: async (r, since) => (await db.prepare(`INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) SELECT ?1, ?2, ?3, ?4, ?5, NULL, ?6
      WHERE NOT EXISTS (SELECT 1 FROM board_wakes WHERE role = ?1 AND state IN ('sent','dry') AND at >= ?7) RETURNING id`).bind(r.role, r.event, r.note_id ?? null, r.at, r.state, r.detail || "", since).first())?.id ?? null,
    settle: async (id, r) => { await db.prepare("UPDATE board_wakes SET state = ?, http = ?, detail = ? WHERE id = ?").bind(r.state, r.http ?? null, r.detail || "", id).run(); },
    heldSince: async (role, since) => (await db.prepare("SELECT event, note_id FROM board_wakes WHERE role = ? AND state = 'held' AND at > ? ORDER BY at LIMIT 50").bind(role, since).all()).results,
    pendingSince: async (since) => new Map((await db.prepare("SELECT role, MAX(at) AS t FROM board_wakes WHERE state = 'deferred' AND at >= ? GROUP BY role").bind(since).all()).results.map((x) => [x.role, x.t])),
    lastSentAll: async (since) => new Map((await db.prepare("SELECT role, MAX(at) AS t FROM board_wakes WHERE state IN ('sent','dry') AND at >= ? GROUP BY role").bind(since).all()).results.map((x) => [x.role, x.t])),
    recent: async (n = 50) => (await db.prepare("SELECT role, event, note_id, at, state, http, detail FROM board_wakes /* scan: с конца по id, LIMIT читает n строк */ ORDER BY id DESC LIMIT ?").bind(n).all()).results,
    prune: async (before) => { await db.prepare("DELETE FROM board_wakes WHERE at < ?").bind(before).run(); },
  };
}
export function memoryStore() {
  const rows = [];
  let seq = 0;
  const sent = (r) => r.state === "sent" || r.state === "dry";
  const latest = (list) => list.reduce((m, r) => Math.max(m, r.at), 0);
  const byRole = (since, pred) => { const m = new Map(); for (const r of rows) if (pred(r) && r.at >= since) m.set(r.role, Math.max(m.get(r.role) || 0, r.at)); return m; };
  return {
    rows,
    sentSince: async (role, since) => rows.filter((r) => r.role === role && sent(r) && r.at >= since).length,
    globalSince: async (since) => rows.filter((r) => sent(r) && r.at >= since).length,
    lastSent: async (role) => latest(rows.filter((r) => r.role === role && sent(r))),
    sentFor: async (role, event, note, since) => rows.some((r) => r.role === role && r.event === event && (r.note_id ?? null) === (note ?? null) && sent(r) && r.at >= since),
    record: async (r) => { rows.push({ ...r, note_id: r.note_id ?? null }); },
    // без await внутри: как одна инструкция D1, проверка и вставка неделимы
    claim: async (r, since) => {
      if (rows.some((x) => x.role === r.role && sent(x) && x.at >= since)) return null;
      rows.push({ ...r, id: ++seq, note_id: r.note_id ?? null, http: null });
      return seq;
    },
    settle: async (id, r) => { Object.assign(rows.find((x) => x.id === id), r); },
    heldSince: async (role, since) => rows.filter((r) => r.role === role && r.state === "held" && r.at > since),
    pendingSince: async (since) => byRole(since, (r) => r.state === "deferred"),
    lastSentAll: async (since) => byRole(since, sent),
    recent: async (n = 50) => rows.slice(-n).reverse(),
    prune: async (before) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].at < before) rows.splice(i, 1); },
  };
}

// ---------- отправка ----------

async function wakeRole(env, role, evs, o) {
  const { store, fetchFn, now, byId, cfg, dry, manual } = o;
  const top = [...evs].sort((a, b) => rank(a.event) - rank(b.event))[0];
  const summary = evs.map((e) => `${e.event}${e.note ? ` #${e.note}` : ""}`).join(", ").slice(0, 160);
  const line = (detail) => `${detail}: ${summary}`.slice(0, 220);
  const rec = (state, http, detail) => store.record({ role, event: top.event, note_id: top.note ?? null, at: now, state, http, detail: line(detail) });
  const entry = cfg.get(role);
  if (!entry && !dry) return { role, state: "skipped", detail: `для роли нет токена запуска (строка \"${role}\" в секрете ${TOKENS_VAR}) или адреса рутины (поле «Адрес рутины» в карточке роли)` };
  const r = byId.get(role);
  if (!canWake(r)) return { role, state: "skipped", detail: "роль не нанята, на паузе или не агент" };
  // «Отложено» пишется один раз, пока роль не получила сигнал: обход каждые 15 минут не плодит одинаковых строк, а дожимает один раз
  const defer = async (why) => {
    const p = (await store.pendingSince(now - 2 * DAY)).get(role);
    if (!(p && p > (await store.lastSent(role)))) await rec("deferred", null, why);
    return { role, state: "deferred", detail: why };
  };
  const last = await store.lastSent(role), cooldown = cooldownOf(r.kind);
  if (!manual) {
    if (!evs.some((e) => e.urgent) && quietNow(env, now)) return defer("тихие часы");
    if (last && now - last < cooldown) return defer("пауза между запусками");
    if (r.last_seen_at && now - Date.parse(r.last_seen_at) < POLICY.runningMs) return defer("роль сейчас на связи");
    if ((await store.sentSince(role, now - HOUR)) >= POLICY.perRoleHour) return defer("потолок роли в час");
    if ((await store.sentSince(role, now - DAY)) >= POLICY.perRoleDay) return defer("потолок роли в сутки");
    if ((await store.globalSince(now - HOUR)) >= POLICY.globalHour) return defer("общий потолок в час");
  }
  // Бронь запуска. Параллельный dispatch той же роли (второе событие, пока летит первый запрос) брони не получит: роль будят прямо
  // сейчас, и её события — в копилку, а не в «отложено», иначе обход через 15 минут разбудил бы её второй раз ради того же
  const held = await store.heldSince(role, last);
  const id = await store.claim({ role, event: top.event, note_id: top.note ?? null, at: now, state: dry ? "dry" : "sent", detail: line(dry ? "сухой режим" : "отправляется") }, manual ? Number.MAX_SAFE_INTEGER : now - cooldown);
  if (id == null) { await hold(store, role, evs, now); return { role, state: "held" }; }
  if (dry) return { role, state: "dry", detail: summary };
  const settle = (state, http, detail) => store.settle(id, { state, http, detail: line(detail) });
  try {
    const res = await fetchFn(entry.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "anthropic-beta": BETA, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({ text: wakeText([...evs, ...collapseHeld(held, evs)]) }),
      signal: AbortSignal.timeout(POLICY.timeoutMs),
    });
    if (res.ok) { await settle("sent", res.status, "разбужена"); return { role, state: "sent", http: res.status }; }
    // 429 и 5xx — временное: «отложено», дожмёт обход. Остальное (токен отозван, адрес не тот) повторять бессмысленно: видно в журнале.
    const transient = res.status === 429 || res.status >= 500;
    await settle(transient ? "deferred" : "failed", res.status, `ответ ${res.status}`);
    return { role, state: transient ? "deferred" : "failed", http: res.status };
  } catch (err) {
    await settle("deferred", 0, `сеть: ${err?.name || "ошибка"}`);
    return { role, state: "deferred", detail: "сеть" };
  }
}

/** Положить события в копилку роли (state = 'held'): не будят, приходят строками в её следующем удачном сигнале (heldSince). */
async function hold(store, role, evs, now) {
  for (const e of evs) await store.record({ role, event: e.event, note_id: e.note ?? null, at: now, state: "held", http: null, detail: "в копилку: придёт со следующим сигналом" });
}

/** Копилка роли → строки сигнала: по одной на тред, без тех, что уже есть среди событий запуска. */
function collapseHeld(held, evs) {
  const seen = new Set(evs.map((e) => e.note)), out = [];
  for (const h of held) if (!seen.has(h.note_id)) { seen.add(h.note_id); out.push({ event: h.event, note: h.note_id, from: null }); }
  return out;
}

/** Разослать события: одна роль — один запуск (события склеиваются); роль, у которой одни события копилки (hold), не будится —
 *  они пишутся в журнал как held и придут в её следующем сигнале. Никогда не бросает: доска важнее будильника. */
export async function dispatch(env, events, o = {}) {
  try {
    const dry = o.dry ?? isDry(env);
    if (!events.length || (!o.cfg && !wakeEnabled(env))) return [];
    const now = o.now ?? Date.now(), store = o.store || d1Store(env);
    const roles = o.roles || (o.byId ? [...o.byId.values()] : await listRoles(env));
    const byId = o.byId || new Map(roles.map((r) => [r.id, r]));
    const cfg = o.cfg || wakeConfig(env, roles); // адрес — из карточки роли (база), токен — из файла токенов
    if (!cfg.size && !dry) return [];
    const groups = new Map();
    for (const e of events) groups.set(e.role, [...(groups.get(e.role) || []), e]);
    const out = [];
    for (const [role, evs] of groups) {
      if (evs.every((e) => e.hold)) { await hold(store, role, evs, now); out.push({ role, state: "held" }); }
      else out.push(await wakeRole(env, role, evs, { store, fetchFn: o.fetchFn || fetch, now, byId, cfg, dry, manual: !!o.manual }));
    }
    return out;
  } catch (err) { return [{ state: "error", detail: String(err?.message || err).slice(0, 120) }]; }
}

// ---------- вход из доски ----------

/** После успешной записи на доске: найти события и разбудить. Ответ доски не ждёт ни секунды (ctx.waitUntil). */
export function wakeAfter(ctx, env, info) {
  if (!ctx?.waitUntil || !wakeEnabled(env)) return;
  const { action, body, result } = info;
  if (!result || result.status < 200 || result.status >= 300 || !result.body?.note) return;
  if (action === "create" && result.body.existing) return; // повтор той же заметки — не событие
  ctx.waitUntil((async () => {
    const note = result.body.note;
    const roles = await listRoles(env), byId = new Map(roles.map((r) => [r.id, r]));
    const actor = action === "create" ? note.role : String(body?.actor_id ?? "").trim().toLowerCase() || null;
    let root = null;
    if (action === "create" && note.parent_id) root = (await env.DB.prepare("SELECT id, kind, status, role, assignee, level, task_no FROM board_notes WHERE id = ?").bind(note.parent_id).first()) || null;
    const events = eventsFor({ action, note, root, actor, prev: result.body.from, assigneeGiven: !!body?.assignee }, byId);
    await dispatch(env, events, { roles, byId });
  })().catch(() => {}));
}

// ---------- почасовой обход ----------

/** Раз в 15 минут (cron воркера): просроченное, сданное без приёмки, застрявшее — и дожим отложенного. Об одном и том же — раз в сутки. */
export async function sweep(env, o = {}) {
  try {
    if (!wakeEnabled(env) && !o.force) return [];
    const now = o.now ?? Date.now(), store = o.store || d1Store(env);
    const roles = o.roles || (await listRoles(env)), byId = new Map(roles.map((r) => [r.id, r]));
    const tasks = o.tasks || (await env.DB.prepare("SELECT id, role, assignee, status, due, level, updated_at, task_no FROM board_notes WHERE board = 'admin' AND kind = 'task' AND hidden = 0 AND archived_at IS NULL AND status IN ('open','doing','rejected','done')").all()).results;
    const today = viennaDate(now), found = [];
    for (const t of tasks) {
      const idle = now - Date.parse(t.updated_at), urgent = t.level === "urgent";
      const no = t.task_no ? { no: t.task_no } : {}; // номер задачи №N для ссылки сигнала (#384)
      if (t.status === "done" && idle > POLICY.waitingReviewMs) found.push({ role: acceptorOf(byId, t), event: "waiting_review", note: t.id, ...no, urgent });
      if (t.status === "doing" && idle > POLICY.stuckMs) { found.push({ role: t.assignee, event: "stuck", note: t.id, ...no, urgent }); found.push({ role: acceptorOf(byId, t), event: "stuck", note: t.id, ...no, urgent }); }
      if (t.status !== "done" && t.due && t.due < today) found.push({ role: t.assignee, event: "overdue", note: t.id, ...no, urgent });
    }
    const events = [];
    for (const e of found) {
      if (!canWake(byId.get(e.role)) || (await store.sentFor(e.role, e.event, e.note, now - POLICY.repeatMs))) continue;
      events.push({ ...e, from: null });
    }
    // отложенное: после последнего удачного запуска роль так и не получила сигнал — дожать (пауза и потолки проверит dispatch)
    const pending = await store.pendingSince(now - 2 * DAY), sent = await store.lastSentAll(now - 2 * DAY);
    for (const [role, t] of pending) if (!(sent.get(role) > t) && !events.some((e) => e.role === role)) events.push({ role, event: "deferred", note: null, from: null, urgent: false });
    await store.prune(now - POLICY.keepMs);
    return await dispatch(env, events, { ...o, store, roles, byId, now });
  } catch (err) { return [{ state: "error", detail: String(err?.message || err).slice(0, 120) }]; }
}

// ---------- HTTP: GET /api/wake (состояние и журнал), POST /api/wake/<роль> (проверить подключение вручную) ----------

/** Что воркер знает о подключении ролей, без самих токенов: есть ли токен у роли, похож ли он на токен запуска
 *  (префикс платформы; не похож — скорее всего вставили не тот), и чем кончился последний настоящий запуск роли (rows — журнал от новых
 *  к старым; сухие запуски, отложенные и пропущенные не считаются). Это читает блок «Подключение» карточки роли в «Штате». */
export function wakeStatus(cfg, rows = [], file = null) {
  const tokens = {}, last_fire = {};
  for (const [role, e] of cfg) tokens[role] = { shape: e.token.startsWith(FIRE_TOKEN_PREFIX) ? "ok" : "odd" };
  for (const r of rows) if ((r.state === "sent" || r.state === "failed") && !last_fire[r.role]) last_fire[r.role] = { at: r.at, state: r.state, http: r.http ?? null, event: r.event };
  return { tokens, last_fire, file };
}

export async function handleWake(request, env, url, parts) {
  const store = d1Store(env);
  if (parts.length === 2 && request.method === "GET") {
    const roles = await listRoles(env), rows = await store.recent(300);
    return json({ dry: isDry(env), quiet: String(env.WAKE_QUIET ?? "23-7"), policy: POLICY, ...wakeStatus(wakeConfig(env, roles), rows, tokensFile(env, routineMap(roles))), recent: rows.slice(0, 50) });
  }
  if (parts.length === 3 && request.method === "POST") {
    const role = String(parts[2]).toLowerCase();
    if (!ROLE_ID_RE.test(role)) return json({ error: "id роли: латиница, цифры, дефис" }, 400);
    const res = await dispatch(env, [{ role, event: "manual", note: null, from: "admin", urgent: true }], { manual: true });
    return json({ result: res[0] || { role, state: "skipped", detail: `будильник не настроен: нет ни одного токена запуска (файл токенов — секрет ${TOKENS_VAR}) и нет сухого режима` } });
  }
  return json({ error: parts.length > 3 ? "not found" : "method" }, parts.length > 3 ? 404 : 405);
}
