// Дерево штата: кто кому подчиняется (reports_to). Чистые функции без обращений к базе — их используют воркер go (проверка
// перед записью), страница «Штат» в админке (граф и подсказки, куда можно перетащить) и тесты. Одно правило для всех:
// у роли один начальник, цикла нет, наверху владелец. Права на доске от графа не зависят — они идут по виду роли (docs/TEAM.md).

const alive = (r) => !!r && r.state !== "fired";
/** Нанята ли роль: живая и не «в плане» (planned — есть в схеме, но ещё не нанята: без токена, задачи ей не ставят). */
export const hired = (r) => alive(r) && r.state !== "planned";

/**
 * Размер команды — одно определение на «Штат», «Расход» и карточки (план упрощения админки, шаг 5: раньше «нанято 24»,
 * «агентов 29» и «2 из 25» считались по-разному и стояли рядом без пояснения). В команде — Тёма и нанятые роли (работают
 * или на паузе); «в плане» и «расстались» — отдельно и в команду не входят. Тёма — человек: людей не бывает ноль.
 * → { team (Тёма + нанятые), hired (нанятые роли без Тёмы), agents, humans (вместе с Тёмой), planned, fired }
 */
export function teamSize(roles = []) {
  const list = roles || [],
    owner = list.some((r) => r.kind === "owner") ? 1 : 0;
  const staff = list.filter((r) => r.kind !== "owner" && hired(r));
  const human = (r) => (r.mode ? r.mode === "human" : r.kind === "human");
  const people = staff.filter(human).length;
  return {
    team: staff.length + owner,
    hired: staff.length,
    agents: staff.length - people,
    humans: people + owner,
    planned: list.filter((r) => r.kind !== "owner" && r.state === "planned").length,
    fired: list.filter((r) => r.state === "fired").length,
  };
}

/** Окно «на связи»: агент входил на сайт по своему токену не раньше этого времени назад — его сессия, видимо, ещё идёт. То же окно,
 *  что POLICY.runningMs в workers/go/src/wake.mjs (будильник не будит роль, пока она на связи); тест держит их равными. */
export const LIVE_MS = 5 * 60_000;
/** Роль на связи: нанятый агент с токеном, чей последний вход по токену (last_seen_at) был в пределах LIVE_MS, — и владелец (Тёма),
 *  открывавший админку по паролю в те же пять минут (воркер go отмечает его в POST /api/team/presence). Остальным людям, ролям «в плане»,
 *  на паузе и без токена — никогда. now — для тестов. */
export function isLive(r, now = Date.now()) {
  if (!r || r.state !== "active" || !r.last_seen_at) return false;
  if (r.kind !== "owner" && (!r.has_token || r.kind === "human" || r.mode === "human")) return false;
  const age = now - Date.parse(r.last_seen_at);
  return Number.isFinite(age) && age > -60_000 && age < LIVE_MS; // чуть вперёд — расхождение часов, не «на связи»
}

// ---------- отделы — только данные ----------
// Списка отделов и «схемы команды» в коде нет (решение Тёмы 24.11.2026: «департаменты полностью настраиваемые и конструируемые с
// админки»): отделы живут в базе воркера go (team_depts), роли — в team_roles; заводятся и правятся в «Штате», наружу их отдаёт
// команда team (departments, roles). Здесь — только правила, которые от состава не зависят.

/** Кто делает работу роли: агент, человек или вместе ([А] / [Ч] / [А+Ч] в схеме Тёмы). */
export const MODES = ["agent", "human", "mixed"];
export const MODE_NAMES = { agent: "агент", human: "человек", mixed: "вместе" };
export const MODE_SHORT = { agent: "А", human: "Ч", mixed: "А+Ч" };
export const PHASES = [1, 2, 3];

/** Кто убирает в архив и возвращает из него: руководство — Тёма, ceo и руководители отделов (решение Тёмы 25.11.2026: «вышестоящее
 *  руководство может убирать задачи»; раньше ceo не мог убрать даже заменённую задачу отдела — #107 → #113). Одно правило для воркера go
 *  (проверка перед записью) и для MCP (отказ до воркера). */
/** Права Тёмы (решение Тёмы 06.12.2026: «права ceo такие же, как у Тёмы»): владелец и действующий ceo. На себя ceo эти права не направляет
 *  (уволить, поставить на паузу, править бриф и скиллы себе — только Тёма); правки прав ролей («Доступы») пишет только страница под паролем. */
export const isFull = (a) => !!a && (a.kind === "owner" || (a.kind === "ceo" && a.state === "active"));
export const ARCHIVE_KINDS = ["owner", "ceo", "lead"];
export const mayArchive = (kind) => ARCHIVE_KINDS.includes(kind);
export const ARCHIVE_DENIED = "В архив убирает и возвращает руководство: руководитель отдела, ceo или Тёма";

/** Типы задач доски (№338, слова Тёмы в №274): одна строка для проверки в воркере go (board.mjs) и для схем входа MCP (commands.mjs). */
export const TASK_TYPES = Object.freeze(["epic", "task", "defect"]);

/** Права роли словами, без ярлыков («контролёр», «тимлид», «работник» — спорные слова, решение Тёмы 24.11.2026). Внутри код
 *  по-прежнему живёт на kind: это только текст для интерфейса и документов. */
export const RIGHTS = {
  owner: "владелец: последнее слово, нанимает и увольняет, назначает скиллы любой роли",
  ceo: "единственный, кто подчиняется Тёме: под ним все отделы; ставит задачи руководителям и ролям без руководителя, задачи, которые Тёма поставил ceo, ceo принимает сам после сверки с инструментом, вердикт с числами — ответом в треде; Тёма может вернуть любую; назначает скиллы руководителям и работникам (team_skills)",
  lead: "руководитель отдела (у отдела он один): ставит задачи ролям отдела и принимает их работу, сам подчиняется ceo",
  worker:
    "делает работу в своей зоне, отчёт числами; задачу Тёме — заявкой своему руководителю (если начальник не сам Тёма)",
  controller:
    "независимая проверка: в графе под руководителем отдела, но ни ceo, ни руководители ей задач не ставят, на паузу ставит только Тёма",
  human: "человек без ключа роли: задачи ему ставят, отвечает через Тёму или письмом",
  service:
    "служебная учётка без ИИ (бот, скрипт): читает доску и пишет только вопрос, отчёт или заметку; задач ей не ставят, начальником не бывает; без рейтинга, очереди, будильника, памятки и брифа",
};

/** Служебная учётка (решение Тёмы #1798, №399): программа с токеном, а не агент и не человек — например userbot автопоста на NAS.
 *  Что она пишет на доску — только эти виды заметок; остальное (задачи, статусы, памятка, start) воркер go отклоняет 403. */
export const SERVICE_NOTE_KINDS = ["question", "report", "note"];
export const isService = (r) => r?.kind === "service";
export const SERVICE_DENIED =
  "Служебная учётка читает доску и пишет только заметки kind=question, report или note: задач, статусов, памятки и start у неё нет";
/** Вид для прав из простых ответов формы: кто делает + две галочки («ставит задачи другим», «независимая проверка»). */
export function kindFor({ mode = "agent", leads = false, controls = false, service = false, kind = "" } = {}) {
  if (kind === "ceo" || kind === "owner") return kind; // только из схемы или базы: формой не назначаются
  if (mode === "human") return "human";
  if (service) return "service"; // служебная учётка — не руководитель и не проверка, даже если галочки стоят вместе
  if (controls) return "controller";
  if (leads) return "lead";
  return "worker";
}

const byId = (roles) => new Map((roles || []).map((r) => [r.id, r]));

/** Все, кто ниже роли id по цепочке reports_to (прямые и через других), без неё самой. Расстались — тоже считаются: цикл не должен
 *  возникать и через них. */
export function descendants(roles, id) {
  const kids = new Map();
  for (const r of roles || []) if (r.reports_to) kids.set(r.reports_to, [...(kids.get(r.reports_to) || []), r.id]);
  const out = new Set(),
    stack = [...(kids.get(id) || [])];
  while (stack.length) {
    const x = stack.pop();
    if (out.has(x) || x === id) continue;
    out.add(x);
    stack.push(...(kids.get(x) || []));
  }
  return out;
}

/** Кто меняет расписание и модель роли (просьба Тёмы №271: «модель можно настраивать и ее будильник прямо в админке, и вниз по
 *  вертикали каждый руководитель нижнему»): Тёма — у любой роли-агента; ceo и руководитель отдела — у своих прямых подчинённых
 *  (reports_to), кроме независимой проверки: её, как и паузу ей, настраивает только Тёма. Себе — никто, кроме Тёмы. */
export function mayTuneWake(actor, target) {
  if (
    !actor ||
    !target ||
    target.state === "fired" ||
    target.kind === "owner" ||
    target.kind === "human" ||
    target.mode === "human" ||
    isService(target)
  )
    return false;
  if (actor.kind === "owner") return true;
  if (isFull(actor)) return actor.id !== target.id;
  if ((actor.kind !== "ceo" && actor.kind !== "lead") || actor.state !== "active" || actor.id === target.id)
    return false;
  return target.kind !== "controller" && target.reports_to === actor.id;
}
export const TUNE_DENIED =
  "Расписание и модель роли меняет Тёма, а ceo и руководитель отдела — у своих прямых подчинённых (кроме независимой проверки)";

/** Если назначить начальником роли id роль boss, получится цикл: boss — это сама роль или кто-то из её подчинённых. */
export const wouldCycle = (roles, id, boss) => !!id && !!boss && (boss === id || descendants(roles, id).has(boss));

/** Почему роль boss не может быть начальником роли id; null — может. Тексты идут в ответ 400 и в подсказки админки.
 *  Правило Тёмы 24.11.2026: Тёме подчиняется только ceo; у каждого отдела один руководитель (ceo или lead этого отдела), он
 *  подчиняется только ceo; все остальные роли отдела — своему руководителю, а пока его нет — ceo. Роли без отдела — под ceo или под
 *  любым руководителем (люди без отдела, как почта, могут и на Тёме). Пока ceo в команде нет, роли вешаются на Тёму. me — сама роль
 *  (для найма, когда её ещё нет в списке, передаётся { kind, dept }). Роль «в плане» начальником быть может: структура — тоже план. */
export function bossProblem(roles, id, boss, me = null) {
  const m = byId(roles),
    b = m.get(boss);
  me = me || m.get(id) || null;
  if (!boss) return "У роли должен быть начальник";
  if (!b) return `Начальника ${boss} нет в команде`;
  if (b.state === "fired") return `«${b.name}» расстались с командой — начальником не назначить`;
  if (b.kind === "human") return `«${b.name}» — человек без ключа роли, начальником не бывает`;
  if (isService(b)) return `«${b.name}» — служебная учётка, начальником не бывает`;
  if (boss === id) return "Роль не может подчиняться самой себе";
  if (descendants(roles, id).has(boss))
    return `Так получится круг: «${b.name}» уже подчиняется «${me?.name || id}» (прямо или через других)`;
  const ceo = ceoOf(roles, id);
  if (me?.kind === "ceo") return b.kind === "owner" ? null : "ceo подчиняется только Тёме";
  if (me?.kind === "lead") {
    if (ceo) return b.kind === "ceo" ? null : `Руководитель отдела подчиняется только ceo («${ceo.name}»)`;
    return b.kind === "owner" ? null : "Руководитель отдела подчиняется ceo, а пока ceo нет — Тёме";
  }
  const head = deptHead(roles, me?.dept, id);
  if (head)
    return boss === head.id
      ? null
      : `В отделе «${me?.dept_name || me?.dept}» все подчиняются его руководителю — «${head.name}»`;
  if (me?.dept) {
    if (ceo)
      return b.kind === "ceo"
        ? null
        : `У отдела «${me?.dept_name || me.dept}» пока нет руководителя: его роли подчиняются ceo («${ceo.name}»)`;
    return b.kind === "owner"
      ? null
      : "Пока у отдела нет руководителя, а в команде нет ceo, роли отдела подчиняются Тёме";
  }
  if (b.kind === "owner" && ceo && me?.kind !== "human")
    return `Тёме подчиняется только ceo («${ceo.name}»): остальные — под ceo или под руководителем отдела`;
  return null;
}
/** Почему роль не может быть руководителем своего отдела (руководитель у отдела один); null — может. */
export function headProblem(roles, id, me) {
  if (!me || (me.kind !== "lead" && me.kind !== "ceo") || !me.dept) return null;
  const other = deptHead(roles, me.dept, id);
  return other
    ? `В отделе «${me.dept_name || me.dept}» уже есть руководитель — «${other.name}»: руководитель у отдела один`
    : null;
}
/** Руководитель отдела: живая роль отдела с правами ceo или lead (кроме самой роли id); нанятый важнее «в плане». */
export const deptHead = (roles, dept, id = null) =>
  dept
    ? (roles || [])
        .filter((r) => alive(r) && r.dept === dept && (r.kind === "ceo" || r.kind === "lead") && r.id !== id)
        .sort((a, b) => Number(hired(b)) - Number(hired(a)))[0] || null
    : null;
/** Действующий ceo (не расстались), кроме самой роли id; нанятый важнее «в плане». */
export const ceoOf = (roles, id = null) =>
  (roles || [])
    .filter((r) => r.kind === "ceo" && alive(r) && r.id !== id)
    .sort((a, b) => Number(hired(b)) - Number(hired(a)))[0] || null;
/** Начальник по правилу для роли me ({ id, kind, dept }; строка — kind): ceo — Тёма; руководитель — ceo; роль отдела — руководитель
 *  отдела, без него — ceo; без отдела — ceo. Нет ceo — Тёма.
 *  @param {string | { id?: string, kind: string, dept?: string | null }} [me] */
export function defaultBoss(roles, me = "worker") {
  if (typeof me === "string") me = { kind: me };
  const owner = (roles || []).find((r) => r.kind === "owner")?.id || null;
  if (me.kind === "ceo") return owner;
  const ceo = ceoOf(roles, me.id);
  if (me.kind === "lead") return ceo?.id || owner;
  return deptHead(roles, me.dept, me.id)?.id || ceo?.id || owner;
}

/** Кого можно предложить в начальники роли id: живые не-люди, не она сама и не её подчинённые. */
export function bossOptions(roles, id, me = null) {
  const below = descendants(roles, id);
  return (roles || []).filter(
    (r) => alive(r) && r.kind !== "human" && r.id !== id && !below.has(r.id) && !bossProblem(roles, id, r.id, me),
  );
}

const ORDER = { owner: 0, ceo: 1, lead: 2, worker: 3, controller: 4, service: 5, human: 6 };

/** Дерево для графа: корень — владелец (или первая роль без начальника); у каждой живой роли родитель — ближайший живой начальник
 *  по цепочке. Нет начальника, он расстался или цепочка зациклена (старые записи) — роль вешается на корень, чтобы граф не терял людей.
 *  Расстались в граф не входят: они отдельным списком. */
export function buildTree(roles) {
  const list = roles || [],
    m = byId(list);
  const living = list.filter(alive);
  const root = living.find((r) => r.kind === "owner") || living.find((r) => !r.reports_to) || living[0] || null;
  const kids = new Map();
  if (!root) return { root: null, kids, fired: list.filter((r) => !alive(r)), parent: new Map() };
  const parent = new Map();
  for (const r of living) {
    if (r.id === root.id) continue;
    let p = null;
    const seen = new Set([r.id]);
    for (let up = r.reports_to ? m.get(r.reports_to) : null; up; up = up.reports_to ? m.get(up.reports_to) : null) {
      if (seen.has(up.id)) {
        p = null;
        break;
      }
      seen.add(up.id);
      if (alive(up)) {
        p = up;
        break;
      }
    }
    parent.set(r.id, (p || root).id);
  }
  // круг среди живых (в базе его быть не должно, но граф не теряет людей): первую роль, чья цепочка не доходит до корня, вешаем на корень
  for (const r of living) {
    const seen = new Set([r.id]);
    for (let id = parent.get(r.id); id && id !== root.id; id = parent.get(id)) {
      if (seen.has(id)) {
        parent.set(r.id, root.id);
        break;
      }
      seen.add(id);
    }
  }
  for (const r of living) {
    const p = parent.get(r.id);
    if (p) kids.set(p, [...(kids.get(p) || []), r]);
  }
  // порядок братьев: по виду (ceo, тимлид, работник, контролёр, человек), дальше как пришли (по дате найма)
  for (const [k, v] of kids)
    kids.set(
      k,
      v.slice().sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9)),
    );
  return { root, kids, parent, fired: list.filter((r) => !alive(r)) };
}

// ---------- рейтинг ролей (№346, п.16 списка Тёмы: «Рейтинг агентов от руководства») ----------
// Числа — только с доски за окно (teamStats воркера go, 30 дней), руками не пишутся; формула — docs/BOARD.md, «Рейтинг ролей».
/** Веса балла: принято с первого раза (approved, returns = 0) +3, сдвиг метрики (принятая задача с отчётом исполнителя «число → число») +2,
 *  возврат (каждое rejected) −2, просрочка (open/doing после срока сейчас) −1. */
export const RATING_WEIGHTS = { first_time: 3, metric_moved: 2, returned: -2, overdue: -1 };
/** Балл роли по её числам штата. */
export const ratingScore = (s = {}) =>
  Object.entries(RATING_WEIGHTS).reduce((sum, [k, w]) => sum + w * (Number(s[k]) || 0), 0);
/** В рейтинге — нанятые агенты (не владелец, не люди и не служебные учётки): у них задач по доске не бывает. */
export const rated = (r) => hired(r) && r.kind !== "owner" && r.kind !== "human" && r.mode !== "human" && !isService(r);
/** Место роли в рейтинге: по баллу, при равенстве — больше принятых с первого раза, меньше возвратов, затем id (порядок стабилен).
 *  Возвращает Map id → { score, place, of }; кто не в рейтинге — в Map нет. */
export function rankRoles(roles) {
  const list = (roles || []).filter(rated).map((r) => ({ id: r.id, s: r.stats || {}, score: ratingScore(r.stats) }));
  list.sort(
    (a, b) =>
      b.score - a.score ||
      (b.s.first_time || 0) - (a.s.first_time || 0) ||
      (a.s.returned || 0) - (b.s.returned || 0) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return new Map(list.map((x, i) => [x.id, { score: x.score, place: i + 1, of: list.length }]));
}
/** Отчёт с числом «до → после»: цифра, стрелка (→ или ->), цифра — так роль пишет сдвиг метрики. */
export const MOVED_RE = /\d[\d\s.,%]*\s*(?:→|->)\s*[-−]?\d/;
