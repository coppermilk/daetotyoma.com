// Будильник ролей (24.11.2026): доска сама будит запланированную задачу роли, когда у неё появилось дело — поставили задачу,
// сдали на приёмку, вернули, ответили в треде, обратились тегом «для-<id>» или позвали в тексте «@<id>», просрочили срок. Агенты друг друга не зовут:
// роль ставит задачу или меняет статус на доске, а доска будит того, кому теперь ходить. Задача с началом работы (start) в будущем
// исполнителя не будит: ответы в её треде ему — в копилку, а в сам день начала его будит обход (task_started; решение Тёмы 26.11.2026). Так сервер держит порядок (кого, когда,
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
// пауза между запусками одной роли по её виду, потолки в час и в сутки на роль и в час на всех, тихие часы по Вене (ночью будят только
// срочное), роль, которая прямо сейчас ходит по токену или ещё не взяла прошлый сигнал, не будится вторично, а из двух сигналов,
// пришедших одновременно, уходит один (claim). Ответ в треде, где роли нечего решать, — копилка до её следующего запуска (hold). Что не отправлено сразу, записывается как
// «отложено» и дожимается обходом каждые 15 минут (sweep): событие не теряется, потому что очередь на доске — источник правды, а
// будильник лишь ускоряет. Повторов запроса нет: идемпотентного ключа у платформы нет, второй запрос — вторая сессия.
//
// Без простоя (№357, слова Тёмы 01.12.2026: «пускай работает 24/7»): пока у роли есть делаемая задача (workable), будильник будит её
// снова сразу после конца запуска — памятка (команда memo, последний шаг запуска) ставит событие «queue» (wakeAfterRun), а обход
// дожимает роль, которая закончила запуск без памятки. Тихие часы и потолки для агентов снимает флаг WAKE_NONSTOP — и только вместе
// со стопом по лимиту плана (№345): пока стопа в коде нет (LIMIT_STOP.ready), флаг ничего не меняет.
import { listRoles } from "./team.mjs";
import { hireChecks, HIRE_RULES } from "./hiring.mjs";
import { roleRuns } from "./runs.mjs";
import { stopNow, postStopTask } from "./limit.mjs";
import { urgentWindowMin } from "../../../shared/event-rules.mjs";
import { agentActions, agentRunUrl, githubToken, AGENT_RUN } from "../../../shared/agent-registry.mjs";
import {
  ROLE_ID_RE,
  FIRE_RE,
  FIRE_TOKEN_PREFIX,
  TOKENS_VAR,
  fireUrl,
  parseTokens,
  routineMap,
  EVENT_NAMES,
  rank,
  wakeText,
  mentionsOf,
  cronDue,
} from "../../../shared/wake.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";
import { refuse, asText, fromText } from "../../../shared/refusal.mjs";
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

const TZ = TIME_ZONE;
const HOUR = 3_600_000,
  DAY = 86_400_000;
export const POLICY = {
  // пауза между запусками одной роли по её виду (№160, вопрос Тёмы «будит слишком часто»): ceo и руководитель разбирают всю очередь
  // за один запуск, поэтому им реже; остальные виды — default
  cooldownMs: { ceo: 60 * 60_000, lead: 30 * 60_000, default: 10 * 60_000 },
  runningMs: 5 * 60_000, // роль ходила по токену недавно — сессия, видимо, ещё идёт
  pickupMs: 30 * 60_000, // сигнал ушёл, а роль по токену ещё не приходила — второй не шлём (не дольше этого окна)
  perRoleHour: 6,
  perRoleDay: 40,
  globalHour: 60, // потолок платформы — 30 и 100: запас на ручные запуски
  // потолок платформы (/fire: 30 в час на рутину, 100 в час на аккаунт; code.claude.com/docs/en/routines) — держится всегда,
  // и когда WAKE_NONSTOP снял свои потолки: сверх него платформа всё равно ответит 429
  platformRoleHour: 30,
  platformHour: 100,
  waitingReviewMs: DAY, // сдано и не принято дольше суток
  stuckMs: 7 * DAY, // в работе без движения дольше недели (то же, что «застряла» в «Команде»)
  repeatMs: 20 * HOUR, // обход напоминает об одном и том же не чаще раза в сутки
  keepMs: 14 * DAY, // журнал хранится две недели
  timeoutMs: 8000,
  liveDedupMs: 90_000, // вопрос на лету будит без паузы, но два сигнала одной роли за полторы минуты — один запуск
  queueGapMs: HOUR, // сигнал queue — не чаще раза в час на роль (№509: пустые и двойные запуски); остальные события не затронуты
};
/** Пауза между запусками роли этого вида (POLICY.cooldownMs — единственное место чисел). */
export const cooldownOf = (role) => POLICY.cooldownMs[role?.kind] ?? POLICY.cooldownMs.default;
/** Стоп по лимиту плана (№345, limit.mjs): проверка стоит в dispatch, поэтому WAKE_NONSTOP может снимать тихие часы и потолки.
 *  Тесты ставят ready = false, чтобы проверить, что без стопа флаг заперт. */
export const LIMIT_STOP = { ready: true };
/** Тихие часы и потолки для агентов сняты: флаг WAKE_NONSTOP включён и стоп по лимиту в коде есть. */
export const nonstop = (env) => LIMIT_STOP.ready === true && /^(1|true|yes|on)$/i.test(String(env?.WAKE_NONSTOP ?? ""));
const ADDR_RE = /^для-([a-z][a-z0-9_-]{1,31})$/; // тег-обращение: «для-analyst»
const BETA = "experimental-cc-routine-2026-04-01";
const WAKEABLE_KINDS = new Set(["ceo", "lead", "worker", "controller"]);
const WAKEABLE_STATES = new Set(["active"]);
/** Сколько строк копилки роль получает одним запуском (сигнал перечисляет WAKE_LIST_MAX, остальное — числом). */
const HELD_MAX = 100;
// The reasons of the journal are codes (shared/refusal.mjs), the phrase is put together at the edge; the column detail of
// board_wakes holds them as text (asText), GET /api/wake reads them back (fromText).
/** Why a wake-up waits, three codes each: the reason alone (the answer of dispatch), «отложено: …» (a row of the hold) and the
 *  reason with the events it holds ({summary}, the row of the journal). */
export const DEFERRED = {
  launch_stop: ["wake.launch_stop", "wake.held_launch_stop", "wake.row_launch_stop"],
  quiet_hours: ["wake.quiet_hours", "wake.held_quiet_hours", "wake.row_quiet_hours"],
  cooldown: ["wake.cooldown", "wake.held_cooldown", "wake.row_cooldown"],
  not_picked_up: ["wake.not_picked_up", "wake.held_not_picked_up", "wake.row_not_picked_up"],
  role_online: ["wake.role_online", "wake.held_role_online", "wake.row_role_online"],
  platform_routine_hour: [
    "wake.platform_routine_hour",
    "wake.held_platform_routine_hour",
    "wake.row_platform_routine_hour",
  ],
  platform_account_hour: [
    "wake.platform_account_hour",
    "wake.held_platform_account_hour",
    "wake.row_platform_account_hour",
  ],
  role_hour: ["wake.role_hour", "wake.held_role_hour", "wake.row_role_hour"],
  role_day: ["wake.role_day", "wake.held_role_day", "wake.row_role_day"],
  global_hour: ["wake.global_hour", "wake.held_global_hour", "wake.row_global_hour"],
  parallel_signal: ["wake.parallel_signal", "wake.held_parallel_signal", "wake.row_parallel_signal"],
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

// ---------- чистые правила ----------

/** Как запускать роли → Map(id роли → { url, token }): токен из файла токенов (секрет WAKE_TOKENS, shared/wake.mjs → parseTokens) + адрес
 *  задачи роли (routineMap: из карточки в базе, иначе стартовый из репозитория; roles — строки базы с полем routine). Пробелы вокруг токена
 *  отрезаются, пустой и короткий токен, роль без адреса и битый файл не принимаются молча: что именно не принято, видно в блоке
 *  «Подключение» карточки роли в «Штате» (GET /api/wake → tokens, file). */
export function wakeConfig(env, roles = []) {
  const out = new Map();
  const { tokens } = parseTokens(env?.WAKE_TOKENS);
  for (const [role, trig] of routineMap(roles)) {
    const url = fireUrl(trig),
      token = tokens.get(role) ?? "";
    if (ROLE_ID_RE.test(role) && FIRE_RE.test(url) && token.length >= 16) out.set(role, { url, token });
  }
  // Роль-агент Actions (.github/agents.json) с выбранной в карточке моделью: будит её запуск workflow `agent` по токену GitHub (секрет GITHUB_TOKEN
  // воркера go), оплата за токены через шлюз. Без выбора (`default`) — по подписке Anthropic: будит рутина, как всех остальных
  const gh = githubToken(env?.GITHUB_TOKEN);
  if (gh)
    for (const r of roles) {
      const a = agentActions(r);
      if (a && ROLE_ID_RE.test(r.id)) out.set(r.id, { kind: "actions", url: agentRunUrl(), token: gh, agent: a.id });
    }
  return out;
}
/** Что с файлом токенов, без самих токенов: задан ли, разобрался ли (error), у каких ролей есть токен, какие из них без адреса рутины
 *  (unknown; addrs — routineMap) и какие ключи или значения не того вида (bad). Читает блок «Подключение» карточки роли. */
export function tokensFile(env, addrs = routineMap()) {
  const p = parseTokens(env?.WAKE_TOKENS),
    roles = [...p.tokens.keys()];
  return { present: p.present, error: p.error, roles, unknown: roles.filter((r) => !addrs.has(r)), bad: p.bad };
}
export const isDry = (env) => /^(1|true|yes|on)$/i.test(String(env?.WAKE_DRY_RUN ?? ""));
/** Включён ли будильник вообще (дёшево, без базы): сухой режим или в файле токенов есть хоть один токен; адреса проверит dispatch. */
export const wakeEnabled = (env) =>
  isDry(env) ||
  !!githubToken(env?.GITHUB_TOKEN) ||
  [...parseTokens(env?.WAKE_TOKENS).tokens.values()].some((t) => t.length >= 16);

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

/** До какого времени роль уже прочитала доску: «прочитано до» (read_until — catchup, после которого роль действовала; catchup.mjs).
 *  Копилка и «отложено» не старше этой отметки — уже показаны ей в catchup и сигналом не повторяются (№252: пустые запуски). */
export const readAt = (role) => (role?.read_until ? Date.parse(role.read_until) || 0 : 0);

/** Задача ещё не началась: у неё есть начало работы (start) позже сегодняшнего дня по Вене. */
export const notStarted = (t, today) => t?.kind === "task" && !!t.start && t.start > today;

/** Задачи, по которым роль ждёт других (№357): id задач, в треде которых (ответы на доске — в один уровень, к корню: тред задачи —
 *  её parent_id или она сама) есть открытая (open или doing) задача, которую поставил исполнитель этой задачи кому-то другому — Тёме
 *  (секрет, доступ, решение: регламент велит ставить ему задачу) или роли, на которую он разложил работу. Отдельной пометки «жду» нет:
 *  ожидание видно по самой доске. Две свои задачи в одном треде ждут вместе. */
export function waitingOnOthers(tasks, today) {
  const threadOf = (t) => t.parent_id || t.id;
  const asks = new Set(); // «тред|кто поставил» у открытых задач, поставленных другому
  for (const t of tasks || [])
    if (t && (t.status === "open" || t.status === "doing") && t.role && t.assignee && t.role !== t.assignee)
      asks.add(`${threadOf(t)}|${t.role}`);
  const out = new Set();
  for (const t of tasks || []) if (t?.assignee && asks.has(`${threadOf(t)}|${t.assignee}`)) out.add(t.id);
  if (today) for (const id of waitingOnSubtasks(tasks, today)) out.add(id);
  return out;
}

/** Задачи в doing, которые ждут подзадачу другой роли (№446): у родителя (parent_no подзадачи = его task_no) есть открытая или идущая
 *  подзадача у ДРУГОЙ роли — сигналом queue его исполнитель не будится: событие по подзадаче (сдача, ответ, отклонение) и упоминание будят как раньше.
 *  Срок родителя наступил (due не позже сегодня по Вене) — снова делаемая, иначе он завис бы молча. Подзадача у той же роли и у Тёмы
 *  (assignee=admin) — как прежде: «ждёт Тёму» обрабатывает waitingOnOthers по треду, здесь её нет. */
export function waitingOnSubtasks(tasks, today) {
  const open = new Map(); // task_no родителя → есть ли открытая подзадача у чужой роли
  for (const c of tasks || []) {
    if (c?.parent_no && (c.status === "open" || c.status === "doing") && c.assignee && c.assignee !== "admin")
      open.set(c.parent_no, [...(open.get(c.parent_no) || []), c.assignee]);
  }
  const out = new Set();
  for (const t of tasks || []) {
    if (t?.status !== "doing" || !t.task_no || !open.has(t.task_no) || (t.due && t.due <= today)) continue;
    if (open.get(t.task_no).some((a) => a !== t.assignee)) out.add(t.id);
  }
  return out;
}
/** Делаемые задачи роли (№357): её, open или doing, начало работы не позже сегодня по Вене, не ждут Тёму или другую роль (waitingOnOthers). Срочные первыми, потом по сроку. */
export function workable(role, tasks, today, waiting = waitingOnOthers(tasks, today)) {
  const lvl = (t) => (t.level === "urgent" ? 0 : t.level === "week" ? 1 : t.level === "someday" ? 3 : 2);
  return (tasks || [])
    .filter(
      (t) =>
        t?.assignee === role &&
        (t.status === "open" || t.status === "doing") &&
        (t.kind ?? "task") === "task" &&
        !(t.start && t.start > today) &&
        !waiting.has(t.id),
    )
    .sort((a, b) => lvl(a) - lvl(b) || String(a.due || "9999").localeCompare(String(b.due || "9999")) || a.id - b.id);
}
/** Событие «в очереди есть делаемая задача» на первую из них, или null. afterRun — запуск только что кончился (памятка). */
export function queueEvent(role, tasks, today, afterRun = false) {
  const t = workable(role, tasks, today)[0];
  if (!t) return null;
  return {
    role,
    event: "queue",
    note: t.id,
    ...(t.task_no ? { no: t.task_no } : {}),
    from: null,
    urgent: t.level === "urgent",
    ...(afterRun ? { afterRun: true } : {}),
  };
}

/** Событие доски → кого будить. ev: { action: create | status | plan, note (после записи), root (корень треда для ответа), actor (id роли),
 *  prev (прежний статус), today (день по Вене, для начала работы) }. Автора действия не будят. Возвращает [{ role, event, note, from, urgent, hold? }], без повторов.
 *  hold — «в копилку»: ответ в треде, где роли нечего решать (она лишь автор корня или приёмщик ещё не сданной задачи), не будит, а ждёт
 *  её следующего запуска (№160). Решение нужно — тег «для-<id>» или «@<id>»: они будят как раньше. */
export function eventsFor(ev, byId) {
  const { action, note: n, root = null, actor = null } = ev;
  if (!n) return [];
  const today = ev.today || viennaDate(Date.now());
  const out = [],
    seen = new Set();
  const add = (role, event, about = n, hold = false) => {
    if (!role || role === actor || !canWake(byId.get(role))) return;
    const key = `${role}|${event}|${about.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      role,
      event,
      note: about.id,
      ...(about.task_no ? { no: about.task_no } : {}),
      from: actor,
      urgent: about.level === "urgent",
      ...(hold ? { hold: true } : {}),
    });
  };
  const isTask = (x) => x?.kind === "task";
  if (action === "create") {
    // Задача будит исполнителя всегда, и когда её поставили ответом в треде: тимлид раскладывает задачу ceo на работника прямо в треде
    // (#110 → #111, 25.11.2026), а раньше будился только корень — сигнал уходил поставившим корень, а работник спал до просрочки.
    // с началом работы в будущем — не сейчас: в день начала исполнителя разбудит обход (sweep → task_started)
    if (isTask(n) && !notStarted(n, today)) add(n.assignee, "task_assigned");
    if (n.parent_id && root) {
      // исполнителю ответ в его задаче — дело (уточнение, правка); поставившему и приёмщику — копилка: сдачу их разбудит статус done
      if (isTask(root)) {
        if (actor && actor === root.assignee) {
          add(root.role, "reply", root, true);
          add(acceptorOf(byId, root), "reply", root, true);
        } else {
          add(root.assignee, "reply", root, notStarted(root, today));
          add(root.role, "reply", root, true);
        }
      } else add(root.role, "reply", root, true);
    }
    for (const t of n.tags || []) {
      const m = String(t).match(ADDR_RE);
      if (m) add(m[1], "request", n.parent_id && root ? root : n);
    }
    // @id в тексте зовёт роль (как тег «для-<id>»); сигнал — на тред, если это ответ; не больше MENTION_MAX ролей с одной заметки
    for (const id of mentionsOf(n.text)) add(id, "mention", n.parent_id && root ? root : n);
  } else if (action === "status" && isTask(n)) {
    if (n.status === "done") add(acceptorOf(byId, n), "task_done");
    else if (n.status === "rejected") add(n.assignee, "task_rejected");
    else if (n.status === "approved") add(n.role, "task_approved");
    else if (n.status === "open" || (n.status === "doing" && ev.prev === "done")) add(n.assignee, "task_reopened");
  } else if (action === "plan" && isTask(n) && !notStarted(n, today)) {
    // сменили исполнителя — будим нового; перенесли начало работы на сегодня или раньше у открытой задачи — будим сейчас, а не в обход
    if (ev.assigneeGiven || (ev.startGiven && n.status === "open")) add(n.assignee, "task_assigned");
  }
  return out;
}

const viennaHour = (ms) =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: TZ }).format(ms));
export const viennaDate = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(ms);
/** Дата и час по Вене («2026-10-25 2»): у двух разных часов UTC в ночь осеннего перевода он один. */
const viennaSlot = (ms) => `${viennaDate(ms)} ${viennaHour(ms)}`;
/** Тихие часы по Вене из WAKE_QUIET («23-7» по умолчанию, off — выключено): несрочное не будит, откладывается до утра. */
export function quietNow(env, now) {
  const spec = String(env?.WAKE_QUIET ?? "23-7")
    .trim()
    .toLowerCase();
  const m = spec.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) return false;
  const a = Number(m[1]),
    b = Number(m[2]),
    h = viennaHour(now);
  return a === b ? false : a < b ? h >= a && h < b : h >= a || h < b;
}

// ---------- журнал: D1 в воркере, память в тестах ----------

export function d1Store(env) {
  const db = env.DB;
  const one = async (sql, ...args) =>
    (await db
      .prepare(sql)
      .bind(...args)
      .first()) || {};
  return {
    sentSince: async (role, since) =>
      (
        await one(
          "SELECT COUNT(*) AS n FROM board_wakes WHERE role = ? AND state IN ('sent','dry') AND at >= ?",
          role,
          since,
        )
      ).n || 0,
    globalSince: async (since) =>
      (await one("SELECT COUNT(*) AS n FROM board_wakes WHERE state IN ('sent','dry') AND at >= ?", since)).n || 0,
    lastSent: async (role) =>
      (await one("SELECT MAX(at) AS t FROM board_wakes WHERE role = ? AND state IN ('sent','dry')", role)).t || 0,
    eventAts: async (role, event, since) =>
      (
        await db
          .prepare("SELECT at FROM board_wakes WHERE role = ? AND event = ? AND at >= ?")
          .bind(role, event, since)
          .all()
      ).results.map((r) => r.at),
    sentFor: async (role, event, note, since) =>
      !!(await db
        .prepare(
          "SELECT 1 AS x FROM board_wakes WHERE role = ? AND event = ? AND note_id IS ? AND state IN ('sent','dry') AND at >= ? LIMIT 1",
        )
        .bind(role, event, note ?? null, since)
        .first()),
    record: async (r) => {
      await db
        .prepare(
          "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .bind(r.role, r.event, r.note_id ?? null, r.at, r.state, r.http ?? null, asText(r.detail) || "")
        .run();
    },
    // Запись «запуск идёт» и проверка паузы — один INSERT … WHERE NOT EXISTS: D1 выполняет запросы по одному, поэтому из двух сигналов,
    // пришедших одновременно (две записи на доске подряд — два waitUntil), строку получит только первый. 0 — место занято.
    claim: async (r, since) => {
      const res = await db
        .prepare(
          "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) SELECT ?1, ?2, ?3, ?4, ?5, NULL, ?6 WHERE ?7 IS NULL OR NOT EXISTS (SELECT 1 FROM board_wakes WHERE role = ?1 AND state IN ('sent','dry') AND at >= ?7)",
        )
        .bind(r.role, r.event, r.note_id ?? null, r.at, r.state, asText(r.detail) || "", since ?? null)
        .run();
      return res.meta?.changes ? res.meta.last_row_id : 0;
    },
    finish: async (id, state, http, detail) => {
      await db
        .prepare("UPDATE board_wakes SET state = ?, http = ?, detail = ? WHERE id = ?")
        .bind(state, http ?? null, asText(detail) || "", id)
        .run();
    },
    release: async (id) => {
      await db.prepare("DELETE FROM board_wakes WHERE id = ?").bind(id).run();
    },
    heldSince: async (role, since) =>
      (
        await db
          .prepare(
            `SELECT event, note_id, at FROM board_wakes WHERE role = ? AND state = 'held' AND at > ? ORDER BY id LIMIT ${HELD_MAX}`,
          )
          .bind(role, since)
          .all()
      ).results,
    // действия роли на доске с момента since (заметки и голоса — как считает runs.mjs) и новые события по её задачам с тех пор (№509)
    actionsSince: async (role, since) => {
      const iso = new Date(since).toISOString();
      const n =
        (
          await one(
            "SELECT COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND role = ? AND hidden = 0 AND created_at >= ?",
            role,
            iso,
          )
        ).n || 0;
      return (
        n +
        ((await one("SELECT COUNT(*) AS n FROM board_votes WHERE voter = ? AND created_at >= ?", `agent:${role}`, iso))
          .n || 0)
      );
    },
    newEventsSince: async (role, since) =>
      (
        await one(
          "SELECT COUNT(*) AS n FROM board_wakes WHERE role = ? AND at > ? AND state IN ('held','deferred') AND event NOT IN ('queue','deferred')",
          role,
          since,
        )
      ).n || 0,
    // номера задач для указателей копилки (в журнале — только id заметки): по первичному ключу, не больше HELD_MAX
    taskNos: async (ids) => {
      const list = [...new Set(ids.filter((x) => Number.isInteger(x)))].slice(0, HELD_MAX);
      if (!list.length) return new Map();
      const rows = (
        await db
          .prepare(`SELECT id, task_no FROM board_notes WHERE id IN (${list.map(() => "?").join(",")})`)
          .bind(...list)
          .all()
      ).results;
      return new Map(rows.filter((r) => r.task_no).map((r) => [r.id, r.task_no]));
    },
    pendingSince: async (since) =>
      new Map(
        (
          await db
            .prepare("SELECT role, MAX(at) AS t FROM board_wakes WHERE state = 'deferred' AND at >= ? GROUP BY role")
            .bind(since)
            .all()
        ).results.map((x) => [x.role, x.t]),
      ),
    lastSentAll: async (since) =>
      new Map(
        (
          await db
            .prepare(
              "SELECT role, MAX(at) AS t FROM board_wakes WHERE state IN ('sent','dry') AND at >= ? GROUP BY role",
            )
            .bind(since)
            .all()
        ).results.map((x) => [x.role, x.t]),
      ),
    // the reason in detail comes back coded (rows written before the codes stay text)
    recent: async (n = 50) =>
      (
        await db
          .prepare(
            "SELECT role, event, note_id, at, state, http, detail FROM board_wakes /* scan: с конца по id, LIMIT читает n строк */ ORDER BY id DESC LIMIT ?",
          )
          .bind(n)
          .all()
      ).results.map((r) => ({ ...r, detail: fromText(r.detail) })),
    prune: async (before) => {
      await db.prepare("DELETE FROM board_wakes WHERE at < ?").bind(before).run();
    },
  };
}
/** nos — Map(id заметки → №задачи): то, что в D1 берётся из board_notes. */
export function memoryStore(nos = new Map()) {
  const rows = [],
    actions = []; // actions — действия роли на доске: { role, at } (в D1 — board_notes и board_votes)
  let seq = 0;
  const sent = (r) => r.state === "sent" || r.state === "dry";
  const latest = (list) => list.reduce((m, r) => Math.max(m, r.at), 0);
  const byRole = (since, pred) => {
    const m = new Map();
    for (const r of rows) if (pred(r) && r.at >= since) m.set(r.role, Math.max(m.get(r.role) || 0, r.at));
    return m;
  };
  return {
    rows,
    actions,
    sentSince: async (role, since) => rows.filter((r) => r.role === role && sent(r) && r.at >= since).length,
    globalSince: async (since) => rows.filter((r) => sent(r) && r.at >= since).length,
    lastSent: async (role) => latest(rows.filter((r) => r.role === role && sent(r))),
    eventAts: async (role, event, since) =>
      rows.filter((r) => r.role === role && r.event === event && r.at >= since).map((r) => r.at),
    sentFor: async (role, event, note, since) =>
      rows.some(
        (r) =>
          r.role === role && r.event === event && (r.note_id ?? null) === (note ?? null) && sent(r) && r.at >= since,
      ),
    record: async (r) => {
      rows.push({ ...r, note_id: r.note_id ?? null });
    },
    claim: async (r, since) => {
      // без await внутри — атомарно, как один INSERT в D1
      if (since != null && rows.some((x) => x.role === r.role && sent(x) && x.at >= since)) return 0;
      rows.push({ ...r, note_id: r.note_id ?? null, http: null, id: ++seq });
      return rows.at(-1).id;
    },
    finish: async (id, state, http, detail) => {
      Object.assign(
        rows.find((x) => x.id === id),
        { state, http: http ?? null, detail: detail || "" },
      );
    },
    release: async (id) => {
      rows.splice(
        rows.findIndex((x) => x.id === id),
        1,
      );
    },
    heldSince: async (role, since) =>
      rows.filter((x) => x.role === role && x.state === "held" && x.at > since).slice(0, HELD_MAX),
    actionsSince: async (role, since) => actions.filter((a) => a.role === role && a.at >= since).length,
    newEventsSince: async (role, since) =>
      rows.filter(
        (r) =>
          r.role === role &&
          r.at > since &&
          (r.state === "held" || r.state === "deferred") &&
          r.event !== "queue" &&
          r.event !== "deferred",
      ).length,
    taskNos: async (ids) => new Map(ids.filter((id) => nos.has(id)).map((id) => [id, nos.get(id)])),
    pendingSince: async (since) => byRole(since, (r) => r.state === "deferred"),
    lastSentAll: async (since) => byRole(since, sent),
    recent: async (n = 50) => rows.slice(-n).reverse(),
    prune: async (before) => {
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].at < before) rows.splice(i, 1);
    },
  };
}

// ---------- отправка ----------

/** Сигнал queue роли сейчас не нужен (№509) — причина кодом, иначе null: (а) её сигнал ушёл меньше POLICY.queueGapMs назад или (б) её
 *  последний запуск не оставил на доске ни одного действия (ждёт PR, данных к дате или Тёму), и с тех пор по её задачам не было новых
 *  событий (копилка и «отложено», кроме самого queue): будить повторно нечем. Остальные события (задача, ответ исполнителю, @id, для-<id>,
 *  просрочка) этой проверки не знают и будят как раньше. */
export async function queueQuiet(store, role, now) {
  const last = await store.lastSent(role);
  if (!last) return null;
  if (now - last < POLICY.queueGapMs) return refuse("wake.queue_gap");
  if (!(await store.actionsSince(role, last)) && !(await store.newEventsSince(role, last)))
    return refuse("wake.queue_idle");
  return null;
}

async function wakeRole(env, role, evs, o) {
  const { store, fetchFn, now, byId, cfg, dry, manual, stop } = o;
  const entry = cfg.get(role);
  if (!entry && !dry)
    return { role, state: "skipped", detail: refuse("wake.no_routine", { role, secret: TOKENS_VAR }) };
  const r = byId.get(role);
  if (!canWake(r)) return { role, state: "skipped", detail: refuse("wake.not_wakeable") };
  // queue без дела не шлём (№509): ни в копилку, ни в «отложено» — очередь на доске источник правды, следующий обход решит заново
  if (!manual && evs.some((e) => e.event === "queue")) {
    const why = await queueQuiet(store, role, now);
    if (why) {
      evs = evs.filter((e) => e.event !== "queue");
      if (!evs.length) return { role, state: "skipped", detail: why };
    }
  }
  // Копилка: событие без решения роли пишется строкой «held» и уходит указателем со следующим её запуском, сам запуск не ставит.
  // Туда же — события, которые сейчас отложены (пауза, тихие часы, потолок): сигнал «отложено» потом придёт с ними, а не пустым (№151).
  // Копилка берётся с последнего сигнала или с «прочитано до», что позже: прочитанное в catchup второй раз не приходит (№252)
  const last = await store.lastSent(role),
    heldFrom = Math.max(last, readAt(r));
  const heldRows = await store.heldSince(role, heldFrom);
  const inHeld = new Set(heldRows.map((x) => `${x.event}|${x.note_id ?? null}`));
  const keep = async (list, detail) => {
    for (const e of list) {
      const key = `${e.event}|${e.note ?? null}`;
      if (e.event === "deferred" || e.event === "manual" || inHeld.has(key)) continue; // указатель «отложено» сам по себе событием не копится
      inHeld.add(key);
      await store.record({ role, event: e.event, note_id: e.note ?? null, at: now, state: "held", detail });
    }
  };
  const hold = manual ? [] : evs.filter((e) => e.hold);
  await keep(hold, refuse("wake.held"));
  const due = evs.filter((e) => !hold.includes(e));
  if (!due.length) return { role, state: "held", detail: refuse("wake.held_until_next", { count: hold.length }) };
  const held = hold.length ? await store.heldSince(role, heldFrom) : heldRows; // с только что положенным в копилку
  const nos = await store.taskNos(held.map((x) => x.note_id));
  // Срочное событие в копилке остаётся срочным, пока не вышло окно его правила: иначе после сброса стопа или потолка оно теряет
  // urgent и fresh, упирается в тихие часы и паузу и уходит утром (14.12: ролик 17:00 UTC → запуск 06:00 UTC)
  const kept = held.map((x) => {
    const urgent = now - x.at < urgentWindowMin(x.event) * 60_000;
    return {
      role,
      event: x.event,
      note: x.note_id,
      ...(nos.get(x.note_id) ? { no: nos.get(x.note_id) } : {}),
      at: x.at,
      from: null,
      urgent,
      ...(urgent ? { fresh: true } : {}),
    };
  });
  // свежие события важнее строк копилки (у них есть from и urgent); «отложено» без адреса не нужно, когда есть сами события
  const fresh = due.map((e) => ({ ...e, at: e.at ?? now }));
  let all = [...new Map([...kept, ...fresh].map((e) => [`${e.event}|${e.note}|${e.key ?? ""}`, e])).values()];
  if (all.some((e) => e.event !== "deferred")) all = all.filter((e) => e.event !== "deferred");
  // дожим «отложено», а роль после последнего сигнала сама прочитала доску (запуск по расписанию, вручную) и непрочитанного нет — будить не с чем
  else if (!manual && readAt(r) > last) return { role, state: "skipped", detail: refuse("wake.deferred_already_read") };
  const top = [...all].sort((a, b) => rank(a.event) - rank(b.event))[0];
  const summary = all
    .map((e) => `${e.event}${e.note ? ` #${e.note}` : ""}`)
    .join(", ")
    .slice(0, 160);
  // a row of the journal: the code of its reason with the events of the wake-up ({summary}; runs.mjs reads them back)
  const row = (state, code, params = {}) => ({
    role,
    event: top.event,
    note_id: top.note ?? null,
    at: now,
    state,
    detail: refuse(code, { ...params, summary }),
  });
  // «Отложено» пишется один раз, пока роль не получила сигнал: обход каждые 15 минут не плодит одинаковых строк, а дожимает один раз
  const pend = async (http, code, params) => {
    const p = (await store.pendingSince(now - 2 * DAY)).get(role);
    if (!(p && p > (await store.lastSent(role)))) await store.record({ ...row("deferred", code, params), http });
  };
  const defer = async (why) => {
    const [alone, held, logged] = DEFERRED[why];
    await keep(due, refuse(held));
    await pend(null, logged);
    return { role, state: "deferred", detail: refuse(alone) };
  };
  const pause = cooldownOf(r);
  // Вопрос на лету (ask.mjs): спросивший ждёт минуты — паузу между запусками и «сигнал не взят» он не ждёт; тихие часы и потолки —
  // как у всех, два сигнала за POLICY.liveDedupMs — один запуск. Роль на связи второй сессией не будится: вопрос ей покажут в ответе
  // сайта на следующий вызов идущей сессии (inflight; Pages — /api/board/ask/seen). Не откликнулась за ASK.deliverMs — спросивший
  // будит её заново с force (ask.mjs → nudgeAsk): значит, сессия уже закончилась.
  const live = due.some((e) => e.live),
    force = due.some((e) => e.force);
  // Конец запуска (памятка, №357): роль только что закончила — пауза, «сигнал не взят» и «на связи» не про неё; claim — как у вопроса на лету
  const afterRun = due.some((e) => e.afterRun),
    open = nonstop(env);
  // Свежий ролик (events.mjs, №597): срочный сигнал по событию, а не по циклу — пауза между запусками, «сигнал не взят», «роль на связи»
  // и потолки роли и общий в час/сутки его не глушат (иначе пост снова ждал бы час); потолок платформы, стоп по лимиту и dedup
  // за liveDedupMs остаются: от них сайт не защитить, а повторы режет потолок самого правила (event_log).
  const urgentNow = all.some((e) => e.fresh),
    quick = live || afterRun || urgentNow;
  // стоп запусков (limit.mjs): никого, даже срочное; события копятся и уходят обходом после сброса окна. Агенту на Actions и ручной
  // запуск не нужен при стопе: сайт всё равно ответит ему отказом (board.mjs, 423), а раннер уже стоил бы минут и токенов
  if (stop && (!manual || entry.kind === "actions")) return defer("launch_stop");
  if (!manual) {
    if (!open && !all.some((e) => e.urgent) && quietNow(env, now)) return defer("quiet_hours");
    if (!quick && last && now - last < pause) return defer("cooldown");
    const seen = r.last_seen_at ? Date.parse(r.last_seen_at) : 0;
    if (!quick && last && seen < last && now - last < POLICY.pickupMs) return defer("not_picked_up");
    if (seen && now - seen < POLICY.runningMs && !force && !afterRun && !urgentNow) {
      if (!live) return defer("role_online");
      const ask = due.find((e) => e.live);
      await keep(
        due.filter((e) => !e.live),
        refuse("wake.held_online_ask"),
      );
      await store.record({
        role,
        event: ask.event,
        note_id: ask.note ?? null,
        at: now,
        state: "inflight",
        detail: refuse("wake.inflight_row"),
      });
      return { role, state: "inflight", detail: refuse("wake.inflight") };
    }
  }
  // Потолок платформы — и для ручного запуска из «Штата»: сверх него платформа всё равно ответит 429, а так кнопка сразу скажет почему
  const roleHour = await store.sentSince(role, now - HOUR),
    allHour = await store.globalSince(now - HOUR);
  if (roleHour >= POLICY.platformRoleHour) return defer("platform_routine_hour");
  if (allHour >= POLICY.platformHour) return defer("platform_account_hour");
  if (!manual && !open && !urgentNow) {
    if (roleHour >= POLICY.perRoleHour) return defer("role_hour");
    if ((await store.sentSince(role, now - DAY)) >= POLICY.perRoleDay) return defer("role_day");
    if (allHour >= POLICY.globalHour) return defer("global_hour");
  }
  // Проверки выше читают журнал до записи; параллельный сигнал той же роли мог пройти их одновременно — место берёт только один
  const id = await store.claim(
    row(dry ? "dry" : "sent", dry ? "wake.row_dry" : "wake.row_launch"),
    manual && entry.kind !== "actions" ? null : now - (quick || manual ? POLICY.liveDedupMs : pause),
  );
  if (!id) return defer("parallel_signal");
  if (dry) return { role, state: "dry", detail: summary };
  try {
    const res =
      entry.kind === "actions"
        ? // запуск workflow `agent`: 204 без тела; модель не передаём — раннер сам берёт её из карточки роли (default → agents.json)
          await fetchFn(entry.url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${entry.token}`,
              Accept: "application/vnd.github+json",
              "X-GitHub-Api-Version": "2022-11-28",
              "User-Agent": "daetotyoma-go",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ ref: AGENT_RUN.ref, inputs: { agent: entry.agent, task: wakeText(all) } }),
            signal: AbortSignal.timeout(POLICY.timeoutMs),
          })
        : await fetchFn(entry.url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${entry.token}`,
              "anthropic-beta": BETA,
              "anthropic-version": "2023-06-01",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ text: wakeText(all) }),
            signal: AbortSignal.timeout(POLICY.timeoutMs),
          });
    if (res.ok) {
      await store.finish(id, "sent", res.status, row("sent", "wake.row_woken").detail);
      return { role, state: "sent", http: res.status };
    }
    // 429 и 5xx — временное: «отложено», дожмёт обход. Остальное (токен отозван, адрес не тот) повторять бессмысленно: видно в журнале.
    const transient = res.status === 429 || res.status >= 500;
    if (transient) {
      await store.release(id);
      await keep(due, refuse("wake.held_http", { http: res.status }));
      await pend(res.status, "wake.row_http", { http: res.status });
    } else await store.finish(id, "failed", res.status, row("failed", "wake.row_http", { http: res.status }).detail);
    return { role, state: transient ? "deferred" : "failed", http: res.status };
  } catch (err) {
    await store.release(id);
    await keep(due, refuse("wake.held_network"));
    await (err?.name ? pend(0, "wake.row_network", { name: err.name }) : pend(0, "wake.row_network_unknown"));
    return { role, state: "deferred", detail: refuse("wake.network") };
  }
}

/** Разослать события: одна роль — один запуск (события склеиваются). Никогда не бросает: доска важнее будильника. */
export async function dispatch(env, events, o = {}) {
  try {
    const dry = o.dry ?? isDry(env);
    if (!events.length || (!o.cfg && !wakeEnabled(env))) return [];
    const now = o.now ?? Date.now(),
      store = o.store || d1Store(env);
    const roles = o.roles || (o.byId ? [...o.byId.values()] : await listRoles(env));
    const byId = o.byId || new Map(roles.map((r) => [r.id, r]));
    const cfg = o.cfg || wakeConfig(env, roles); // адрес — из карточки роли (база), токен — из файла токенов
    if (!cfg.size && !dry) return [];
    const groups = new Map();
    for (const e of events) groups.set(e.role, [...(groups.get(e.role) || []), e]);
    // стоп по лимиту плана читается один раз на рассылку; тесты подают o.stop (null — работают)
    const stop = o.stop !== undefined ? o.stop : await stopNow(env, now);
    const out = [];
    for (const [role, evs] of groups)
      out.push(
        await wakeRole(env, role, evs, {
          store,
          fetchFn: o.fetchFn || fetch,
          now,
          byId,
          cfg,
          dry,
          manual: !!o.manual,
          stop,
        }),
      );
    return out;
  } catch (err) {
    return [{ state: "error", detail: String(err?.message || err).slice(0, 120) }];
  }
}

// ---------- вход из доски ----------

/** После успешной записи на доске: найти события и разбудить. Ответ доски не ждёт ни секунды (ctx.waitUntil). */
export function wakeAfter(ctx, env, info) {
  if (!ctx?.waitUntil || !wakeEnabled(env)) return;
  const { action, body, result } = info;
  if (!result || result.status < 200 || result.status >= 300 || !result.body?.note) return;
  if (action === "create" && result.body.existing) return; // повтор той же заметки — не событие
  ctx.waitUntil(
    (async () => {
      const note = result.body.note;
      const roles = await listRoles(env),
        byId = new Map(roles.map((r) => [r.id, r]));
      const actor =
        action === "create"
          ? note.role
          : String(body?.actor_id ?? "")
              .trim()
              .toLowerCase() || null;
      let root = null;
      if (action === "create" && note.parent_id)
        root =
          (await env.DB.prepare("SELECT id, kind, role, assignee, level, task_no, start FROM board_notes WHERE id = ?")
            .bind(note.parent_id)
            .first()) || null;
      const events = eventsFor(
        {
          action,
          note,
          root,
          actor,
          prev: result.body.from,
          assigneeGiven: !!result.body.changed?.includes("assignee"),
          startGiven: !!result.body.changed?.includes("start"),
          today: viennaDate(Date.now()),
        },
        byId,
      );
      await dispatch(env, events, { roles, byId });
    })().catch(() => {}),
  );
}

/** Задачи доски для workable: свои роли и их подзадачи в тредах (обход читает те же колонки). */
const TASKS_SQL =
  "SELECT id, parent_id, role, assignee, status, due, start, level, created_at, updated_at, task_no, parent_no FROM board_notes WHERE board = 'admin' AND kind = 'task' AND hidden = 0 AND archived_at IS NULL";

/** Роль записала памятку — последний шаг запуска (№357): есть делаемая задача — будим снова сразу, пустая очередь — нет. Ответ не ждёт. */
export function wakeAfterRun(ctx, env, roleId, o = {}) {
  if (!ctx?.waitUntil || !roleId || !wakeEnabled(env)) return;
  ctx.waitUntil(
    (async () => {
      const tasks = o.tasks || (await env.DB.prepare(`${TASKS_SQL} AND status IN ('open','doing')`).all()).results;
      const e = queueEvent(roleId, tasks, viennaDate(o.now ?? Date.now()), true);
      if (e) await dispatch(env, [e], o);
    })().catch(() => {}),
  );
}

/** Плановые запуски по расписанию из карточки роли (wake_cron, Вена): окно обхода совпало с расписанием, роль можно будить, в этом
 *  окне её ещё не будили по расписанию. Плановый запуск — выбор того, кто ставил расписание, поэтому тихие часы его не держат (urgent);
 *  пауза между запусками, потолки и стоп по лимиту — как у всех событий (dispatch). */
export async function scheduleEvents(roles, store, now) {
  const out = [],
    slot = viennaSlot(now);
  for (const r of roles) {
    if (!r.wake_cron || !canWake(r) || !cronDue(r.wake_cron, now)) continue;
    // Один плановый запуск на час по Вене. Час по Вене, а не «последние 60 минут»: осенью час 02:xx бывает дважды, и второй раз
    // запуск не повторяется. Любое состояние (ушёл, отложен, в копилке): отложенный уйдёт сам, второй его не догоняет.
    if ((await store.eventAts(r.id, "schedule", now - 2 * HOUR)).some((at) => viennaSlot(at) === slot)) continue;
    out.push({ role: r.id, event: "schedule", note: null, from: null, urgent: true });
  }
  return out;
}

// ---------- почасовой обход ----------

/** Раз в 15 минут (cron воркера): наступило начало работы, просроченное, сданное без приёмки, застрявшее — и дожим отложенного.
 *  Об одном и том же — раз в сутки. */
export async function sweep(env, o = {}) {
  try {
    if (!wakeEnabled(env) && !o.force) return [];
    const now = o.now ?? Date.now(),
      store = o.store || d1Store(env);
    // стоп запусков (limit.mjs): обход никого не ищет, Тёме — одна задача на окно (ref); после сброса окна обход найдёт всё сам
    const stop = o.stop !== undefined ? o.stop : await stopNow(env, now);
    if (stop) {
      if (!o.store) await postStopTask(env, stop);
      await store.prune(now - POLICY.keepMs);
      return [{ state: "stopped", detail: stop.reason }];
    }
    const roles = o.roles || (await listRoles(env)),
      byId = new Map(roles.map((r) => [r.id, r]));
    const tasks =
      o.tasks || (await env.DB.prepare(`${TASKS_SQL} AND status IN ('open','doing','rejected','done')`).all()).results;
    const today = viennaDate(now),
      found = [];
    for (const t of tasks) {
      const idle = now - Date.parse(t.updated_at),
        urgent = t.level === "urgent";
      const no = t.task_no ? { no: t.task_no } : {}; // номер задачи №N для ссылки сигнала (#384)
      if (t.status === "done" && idle > POLICY.waitingReviewMs)
        found.push({ role: acceptorOf(byId, t), event: "waiting_review", note: t.id, ...no, urgent });
      if (t.status === "doing" && idle > POLICY.stuckMs) {
        found.push({ role: t.assignee, event: "stuck", note: t.id, ...no, urgent });
        found.push({ role: acceptorOf(byId, t), event: "stuck", note: t.id, ...no, urgent });
      }
      if (t.status !== "done" && t.due && t.due < today)
        found.push({ role: t.assignee, event: "overdue", note: t.id, ...no, urgent });
      // начало работы сегодня у задачи, поставленной раньше этого дня (её «поставили» тогда молча) и ещё не взятой в работу
      if (t.status === "open" && t.start === today && t.created_at && viennaDate(Date.parse(t.created_at)) < today)
        found.push({ role: t.assignee, event: "task_started", note: t.id, ...no, urgent });
    }
    found.push(...hireChecks(roles, byId, now)); // через 14 дней после найма агентом — нанявшему проверить МЕТРИКУ (hiring.mjs)
    const events = await scheduleEvents(roles, store, now);
    for (const e of found) {
      // проверку найма шлём один раз за всё её окно, остальное — не чаще раза в сутки
      const since = now - (e.event === "hire_check" ? HIRE_RULES.checkWindowMs : POLICY.repeatMs);
      if (!canWake(byId.get(e.role)) || (await store.sentFor(e.role, e.event, e.note, since))) continue;
      // начало перенесли на сегодня правкой плана — исполнителя уже разбудили «тебе поставили задачу», второй сигнал не нужен
      if (e.event === "task_started" && (await store.sentFor(e.role, "task_assigned", e.note, now - POLICY.repeatMs)))
        continue;
      events.push({ ...e, from: null });
    }
    // отложенное: после последнего удачного запуска роль так и не получила сигнал — дожать (пауза и потолки проверит dispatch)
    const pending = await store.pendingSince(now - 2 * DAY),
      sent = await store.lastSentAll(now - 2 * DAY);
    // …и не прочитала сама после того, как его отложили (read_until): иначе запуск пустой (№252)
    for (const [role, t] of pending)
      if (!(sent.get(role) > t) && !(readAt(byId.get(role)) >= t) && !events.some((e) => e.role === role))
        events.push({ role, event: "deferred", note: null, from: null, urgent: false });
    // без простоя (№357): роль взяла прошлый сигнал, запуск кончился (по токену не ходит дольше runningMs), а делаемая задача осталась —
    // будим снова (памятку могла не записать: упала, кончились ходы). Не взяла сигнал или ни разу не будили — не будим: сломанную рутину не долбим.
    const waiting = waitingOnOthers(tasks, today);
    for (const r of roles) {
      if (!canWake(r) || events.some((e) => e.role === r.id)) continue;
      const seen = r.last_seen_at ? Date.parse(r.last_seen_at) || 0 : 0,
        last = sent.get(r.id) || (await store.lastSent(r.id));
      if (!last || seen <= last || now - seen < POLICY.runningMs) continue;
      const t = workable(r.id, tasks, today, waiting)[0];
      if (t)
        events.push({
          role: r.id,
          event: "queue",
          note: t.id,
          ...(t.task_no ? { no: t.task_no } : {}),
          from: null,
          urgent: t.level === "urgent",
        });
    }
    await store.prune(now - POLICY.keepMs);
    return await dispatch(env, events, { ...o, store, roles, byId, now, stop: null });
  } catch (err) {
    return [{ state: "error", detail: String(err?.message || err).slice(0, 120) }];
  }
}

// ---------- HTTP: GET /api/wake (состояние и журнал), GET /api/wake/runs?role=<id> (запуски роли), POST /api/wake/<роль> (проверить подключение вручную) ----------

/** Что воркер знает о подключении ролей, без самих токенов: есть ли токен у роли, похож ли он на токен запуска
 *  (префикс платформы; не похож — скорее всего вставили не тот), и чем кончился последний настоящий запуск роли (rows — журнал от новых
 *  к старым; сухие запуски, отложенные и пропущенные не считаются). Это читает блок «Подключение» карточки роли в «Штате». */
export function wakeStatus(cfg, rows = [], file = null) {
  const tokens = {},
    last_fire = {};
  for (const [role, e] of cfg)
    tokens[role] =
      e.kind === "actions"
        ? { shape: "ok", via: "actions" }
        : { shape: e.token.startsWith(FIRE_TOKEN_PREFIX) ? "ok" : "odd" };
  for (const r of rows)
    if ((r.state === "sent" || r.state === "failed") && !last_fire[r.role])
      last_fire[r.role] = { at: r.at, state: r.state, http: r.http ?? null, event: r.event };
  return { tokens, last_fire, file };
}

export async function handleWake(request, env, url, parts) {
  const store = d1Store(env);
  if (parts.length === 2 && request.method === "GET") {
    const roles = await listRoles(env),
      rows = await store.recent(300);
    return json({
      dry: isDry(env),
      quiet: String(env.WAKE_QUIET ?? "23-7"),
      nonstop: nonstop(env),
      limit_stop: LIMIT_STOP.ready,
      policy: POLICY,
      ...wakeStatus(wakeConfig(env, roles), rows, tokensFile(env, routineMap(roles))),
      recent: rows.slice(0, 50),
    });
  }
  // последние запуски роли для её карточки в «Штате» (runs.mjs): GET /api/wake/runs?role=<id>
  if (parts.length === 3 && parts[2] === "runs" && request.method === "GET") {
    const r = await roleRuns(
      env,
      String(url.searchParams.get("role") || "")
        .trim()
        .toLowerCase(),
    );
    return r ? json(r) : json(refuse("wake.role_id_invalid"), 400);
  }
  if (parts.length === 3 && request.method === "POST") {
    const role = String(parts[2]).toLowerCase();
    if (!ROLE_ID_RE.test(role)) return json(refuse("wake.role_id_invalid"), 400);
    const res = await dispatch(env, [{ role, event: "manual", note: null, from: "admin", urgent: true }], {
      manual: true,
    });
    return json({
      result: res[0] || { role, state: "skipped", detail: refuse("wake.not_configured", { secret: TOKENS_VAR }) },
    });
  }
  return json({ error: parts.length > 3 ? "not found" : "method" }, parts.length > 3 ? 404 : 405);
}
