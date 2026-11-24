// Дерево штата: кто кому подчиняется (reports_to). Чистые функции без обращений к базе — их используют воркер go (проверка
// перед записью), страница «Штат» в админке (граф и подсказки, куда можно перетащить) и тесты. Одно правило для всех:
// у роли один начальник, цикла нет, наверху владелец. Права на доске от графа не зависят — они идут по виду роли (docs/TEAM.md).

const alive = (r) => !!r && r.state !== "fired";
/** Нанята ли роль: живая и не «в плане» (planned — есть в схеме, но ещё не нанята: без токена, задачи ей не ставят). */
export const hired = (r) => alive(r) && r.state !== "planned";

// ---------- отделы и схема команды (решение Тёмы 24.11.2026) ----------

/** Отделы: граф «Штата» ветвится по ним от Тёмы вниз; роль без отдела — в блоке «Без отдела». */
export const DEPARTMENTS = [
  { id: "hq", name: "Штаб", note: "деньги и решения" },
  { id: "revenue", name: "Доход", note: "главный центр прибыли" },
  { id: "audience", name: "Аудитория", note: "рост" },
  { id: "content", name: "Контент", note: "" },
  { id: "site", name: "Сайт", note: "" },
];
export const DEPT_IDS = DEPARTMENTS.map((d) => d.id);
export const deptName = (id) => DEPARTMENTS.find((d) => d.id === id)?.name || "";
/** Кто делает работу роли: агент, человек или вместе ([А] / [Ч] / [А+Ч] в схеме Тёмы). */
export const MODES = ["agent", "human", "mixed"];
export const MODE_NAMES = { agent: "агент", human: "человек", mixed: "вместе" };
export const MODE_SHORT = { agent: "А", human: "Ч", mixed: "А+Ч" };
export const PHASES = [1, 2, 3];

/** Права роли словами, без ярлыков («контролёр», «тимлид», «работник» — спорные слова, решение Тёмы 24.11.2026). Внутри код
 *  по-прежнему живёт на kind: это только текст для интерфейса и документов. */
export const RIGHTS = {
  owner: "владелец: последнее слово, нанимает и увольняет",
  ceo: "единственный, кто подчиняется Тёме: под ним все отделы; ставит задачи руководителям и ролям без руководителя, его задачи принимает только Тёма",
  lead: "руководитель отдела (у отдела он один): ставит задачи ролям отдела и принимает их работу, сам подчиняется ceo",
  worker: "делает работу в своей зоне, отчёт числами",
  controller: "независимая проверка: в графе под руководителем отдела, но ни ceo, ни руководители ей задач не ставят, на паузу ставит только Тёма",
  human: "человек без токена: задачи ему ставят, отвечает через Тёму или письмом",
};
/** Вид для прав из простых ответов формы: кто делает + две галочки («ставит задачи другим», «независимая проверка»). */
export function kindFor({ mode = "agent", leads = false, controls = false, kind = "" } = {}) {
  if (kind === "ceo" || kind === "owner") return kind; // только из схемы или базы: формой не назначаются
  if (mode === "human") return "human";
  if (controls) return "controller";
  if (leads) return "lead";
  return "worker";
}

/** Схема команды Тёмы 24.11.2026 («пока пробная структура»): id латиницей, подпись как в схеме, отдел, фаза Ф1–Ф3, кто делает,
 *  права (kind), кому подчиняется, зона из текста схемы, расписание, чей метод. Метрики пустые — их не выдумывают (правило 2 AGENTS.md).
 *  Все роли схемы — агенты (решение Тёмы 24.11.2026: «там нет людей»); человек в команде один — «почта» (board@).
 *  Роли заводятся «в плане» (planned) и нанимаются кнопкой в «Штате». */
export const CHART = [
  // Штаб — деньги и решения
  { id: "strateg", name: "Стратег-CEO", dept: "hq", phase: 1, mode: "agent", kind: "ceo", reports_to: "admin", zone: "недельный обзор: выручка, расходы, приоритеты; куда бьёт команда и что должен знать Тёма", schedule: "раз в неделю", mentor: "Тиньков" },
  { id: "fincontrol", name: "Финконтролёр", dept: "hq", phase: 1, mode: "agent", kind: "worker", reports_to: "strateg", zone: "доход по источникам, стоимость скетча, прайс", schedule: "раз в неделю", mentor: "Порат" },
  { id: "steuerberater", name: "Бухгалтер / Steuerberater", dept: "hq", phase: 1, mode: "agent", kind: "worker", reports_to: "strateg", zone: "аутсорс: налоги, счета", schedule: "по запросу", mentor: "" },
  { id: "lawyer", name: "Юрист", dept: "hq", phase: 1, mode: "agent", kind: "worker", reports_to: "strateg", zone: "по запросу: договоры, права на вселенные, оплата из РФ/БЛ и санкции", schedule: "по запросу", mentor: "Лессиг" },
  // Доход — главный центр прибыли
  { id: "revenue-head", name: "Руководитель дохода", dept: "revenue", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg", zone: "отдел «Доход»: ставит задачи ролям отдела и принимает их работу", schedule: "", mentor: "" },
  { id: "partnerships", name: "Менеджер по партнёрствам", dept: "revenue", phase: 1, mode: "agent", kind: "worker", reports_to: "revenue-head", zone: "сделки с брендами; оплата процентом от сделки", schedule: "", mentor: "Овиц" },
  { id: "brand-research", name: "Ресёрчер брендов и питчей", dept: "revenue", phase: 1, mode: "agent", kind: "worker", reports_to: "revenue-head", zone: "список брендов под аудиторию, письма, медиакит", schedule: "", mentor: "" },
  { id: "merch", name: "Мерч", dept: "revenue", phase: 2, mode: "agent", kind: "worker", reports_to: "revenue-head", zone: "только на своих персонажах и фразах, не на чужих вселенных", schedule: "", mentor: "Лукас" },
  { id: "support", name: "Прямая поддержка аудитории", dept: "revenue", phase: 2, mode: "agent", kind: "worker", reports_to: "revenue-head", zone: "подписка и донаты; платформа под оплату из РФ/КЗ/UA/БЛ", schedule: "", mentor: "" },
  { id: "events", name: "Мероприятия и актёрство", dept: "revenue", phase: 2, mode: "agent", kind: "worker", reports_to: "revenue-head", zone: "фестивали, кастинги", schedule: "", mentor: "" },
  // Аудитория — рост
  { id: "audience-head", name: "Руководитель аудитории", dept: "audience", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg", zone: "рост аудитории: ведёт бренд-стратега, ищейку каналов и аналитика; принимает их работу", schedule: "", mentor: "Бернейс" },
  { id: "brand-strategist", name: "Бренд-стратег", dept: "audience", phase: 1, mode: "agent", kind: "worker", reports_to: "audience-head", zone: "рубрики, позиционирование", schedule: "", mentor: "Займан" },
  { id: "channel-scout", name: "Ищейка каналов", dept: "audience", phase: 1, mode: "agent", kind: "worker", reports_to: "audience-head", zone: "неочевидные площадки, ссылки, новые фичи платформ", schedule: "", mentor: "Холидей" },
  { id: "analyst", name: "Аналитик", dept: "audience", phase: 1, mode: "agent", kind: "worker", reports_to: "audience-head", zone: "сайт и соцсети; отчёт раз в неделю", schedule: "раз в неделю", mentor: "Фишкин / Каушик" },
  { id: "smm", name: "SMM и комьюнити", dept: "audience", phase: 2, mode: "agent", kind: "worker", reports_to: "audience-head", zone: "Telegram, Instagram, Pinterest", schedule: "", mentor: "" },
  { id: "creative-junior", name: "Креативный младший", dept: "audience", phase: 2, mode: "agent", kind: "worker", reports_to: "audience-head", zone: "что смешно на этой неделе", schedule: "", mentor: "" },
  // Контент
  { id: "content-head", name: "Руководитель контента", dept: "content", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg", zone: "отдел «Контент»: ставит задачи ролям отдела и принимает их работу", schedule: "", mentor: "" },
  { id: "editor", name: "Монтажёр", dept: "content", phase: 1, mode: "agent", kind: "worker", reports_to: "content-head", zone: "монтаж", schedule: "", mentor: "" },
  { id: "writers-room", name: "Сценарный стол", dept: "content", phase: 1, mode: "agent", kind: "worker", reports_to: "content-head", zone: "идеи и сценарии скетчей", schedule: "", mentor: "Брукс" },
  { id: "producer", name: "Продюсер", dept: "content", phase: 2, mode: "agent", kind: "worker", reports_to: "content-head", zone: "", schedule: "", mentor: "" },
  { id: "designer", name: "Дизайнер", dept: "content", phase: 2, mode: "agent", kind: "worker", reports_to: "content-head", zone: "превью, медиакит, мерч", schedule: "", mentor: "Глейзер" },
  { id: "film-director", name: "Режиссёр-постановщик", dept: "content", phase: 3, mode: "agent", kind: "worker", reports_to: "content-head", zone: "", schedule: "", mentor: "Вайтити" },
  // Сайт
  { id: "site-lead", name: "Тимлид сайта", dept: "site", phase: 1, mode: "agent", kind: "lead", reports_to: "strateg", zone: "сайт daetotyoma.com: ревью и слияние PR, задачи разработчику, порядок на доске", schedule: "", mentor: "Возняк" },
  { id: "astro-dev", name: "Разработчик Astro", dept: "site", phase: 1, mode: "agent", kind: "worker", reports_to: "site-lead", zone: "по часам", schedule: "по часам", mentor: "" },
  { id: "site-security", name: "Безопасник", dept: "site", phase: 1, mode: "agent", kind: "controller", reports_to: "site-lead", zone: "безопасность репозиториев и сайта; независимая проверка", schedule: "раз в неделю", mentor: "Митник" },
  { id: "architect", name: "Страж архитектуры", dept: "site", phase: 1, mode: "agent", kind: "controller", reports_to: "site-lead", zone: "архитектура кода и репозиториев; независимая проверка", schedule: "раз в месяц", mentor: "Мартин" },
];
/** Старые роли до схемы 24.11.2026 — при импорте схемы закрываются (решение Тёмы: «старые удалить, новые добавить»). */
export const RETIRED_BY_CHART = ["ceo", "director", "marketer", "security"];
const byId = (roles) => new Map((roles || []).map((r) => [r.id, r]));

/** Все, кто ниже роли id по цепочке reports_to (прямые и через других), без неё самой. Расстались — тоже считаются: цикл не должен
 *  возникать и через них. */
export function descendants(roles, id) {
  const kids = new Map();
  for (const r of roles || []) if (r.reports_to) kids.set(r.reports_to, [...(kids.get(r.reports_to) || []), r.id]);
  const out = new Set(), stack = [...(kids.get(id) || [])];
  while (stack.length) {
    const x = stack.pop();
    if (out.has(x) || x === id) continue;
    out.add(x);
    stack.push(...(kids.get(x) || []));
  }
  return out;
}

/** Если назначить начальником роли id роль boss, получится цикл: boss — это сама роль или кто-то из её подчинённых. */
export const wouldCycle = (roles, id, boss) => !!id && !!boss && (boss === id || descendants(roles, id).has(boss));

/** Почему роль boss не может быть начальником роли id; null — может. Тексты идут в ответ 400 и в подсказки админки.
 *  Правило Тёмы 24.11.2026: Тёме подчиняется только ceo; у каждого отдела один руководитель (ceo или lead этого отдела), он
 *  подчиняется только ceo; все остальные роли отдела — своему руководителю, а пока его нет — ceo. Роли без отдела — под ceo или под
 *  любым руководителем (люди без отдела, как почта, могут и на Тёме). Пока ceo в команде нет, роли вешаются на Тёму. me — сама роль
 *  (для найма, когда её ещё нет в списке, передаётся { kind, dept }). Роль «в плане» начальником быть может: структура — тоже план. */
export function bossProblem(roles, id, boss, me = null) {
  const m = byId(roles), b = m.get(boss);
  me = me || m.get(id) || null;
  if (!boss) return "У роли должен быть начальник";
  if (!b) return `Начальника ${boss} нет в команде`;
  if (b.state === "fired") return `«${b.name}» расстались с командой — начальником не назначить`;
  if (b.kind === "human") return `«${b.name}» — человек без токена, начальником не бывает`;
  if (boss === id) return "Роль не может подчиняться самой себе";
  if (descendants(roles, id).has(boss)) return `Так получится круг: «${b.name}» уже подчиняется «${me?.name || id}» (прямо или через других)`;
  const ceo = ceoOf(roles, id);
  if (me?.kind === "ceo") return b.kind === "owner" ? null : "ceo подчиняется только Тёме";
  if (me?.kind === "lead") {
    if (ceo) return b.kind === "ceo" ? null : `Руководитель отдела подчиняется только ceo («${ceo.name}»)`;
    return b.kind === "owner" ? null : "Руководитель отдела подчиняется ceo, а пока ceo нет — Тёме";
  }
  const head = deptHead(roles, me?.dept, id);
  if (head) return boss === head.id ? null : `В отделе «${me?.dept_name || deptName(me?.dept) || me?.dept}» все подчиняются его руководителю — «${head.name}»`;
  if (me?.dept) {
    if (ceo) return b.kind === "ceo" ? null : `У отдела «${me?.dept_name || deptName(me.dept) || me.dept}» пока нет руководителя: его роли подчиняются ceo («${ceo.name}»)`;
    return b.kind === "owner" ? null : "Пока у отдела нет руководителя, а в команде нет ceo, роли отдела подчиняются Тёме";
  }
  if (b.kind === "owner" && ceo && me?.kind !== "human") return `Тёме подчиняется только ceo («${ceo.name}»): остальные — под ceo или под руководителем отдела`;
  return null;
}
/** Почему роль не может быть руководителем своего отдела (руководитель у отдела один); null — может. */
export function headProblem(roles, id, me) {
  if (!me || (me.kind !== "lead" && me.kind !== "ceo") || !me.dept) return null;
  const other = deptHead(roles, me.dept, id);
  return other ? `В отделе «${me.dept_name || deptName(me.dept) || me.dept}» уже есть руководитель — «${other.name}»: руководитель у отдела один` : null;
}
/** Руководитель отдела: живая роль отдела с правами ceo или lead (кроме самой роли id); нанятый важнее «в плане». */
export const deptHead = (roles, dept, id = null) => (dept ? (roles || []).filter((r) => alive(r) && r.dept === dept && (r.kind === "ceo" || r.kind === "lead") && r.id !== id).sort((a, b) => Number(hired(b)) - Number(hired(a)))[0] || null : null);
/** Действующий ceo (не расстались), кроме самой роли id; нанятый важнее «в плане». */
export const ceoOf = (roles, id = null) => (roles || []).filter((r) => r.kind === "ceo" && alive(r) && r.id !== id).sort((a, b) => Number(hired(b)) - Number(hired(a)))[0] || null;
/** Начальник по правилу для роли me ({ id, kind, dept }; строка — kind): ceo — Тёма; руководитель — ceo; роль отдела — руководитель
 *  отдела, без него — ceo; без отдела — ceo. Нет ceo — Тёма. */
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
  return (roles || []).filter((r) => alive(r) && r.kind !== "human" && r.id !== id && !below.has(r.id) && !bossProblem(roles, id, r.id, me));
}

const ORDER = { owner: 0, ceo: 1, lead: 2, worker: 3, controller: 4, human: 5 };

/** Дерево для графа: корень — владелец (или первая роль без начальника); у каждой живой роли родитель — ближайший живой начальник
 *  по цепочке. Нет начальника, он расстался или цепочка зациклена (старые записи) — роль вешается на корень, чтобы граф не терял людей.
 *  Расстались в граф не входят: они отдельным списком. */
export function buildTree(roles) {
  const list = roles || [], m = byId(list);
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
      if (seen.has(up.id)) { p = null; break; }
      seen.add(up.id);
      if (alive(up)) { p = up; break; }
    }
    parent.set(r.id, (p || root).id);
  }
  // круг среди живых (в базе его быть не должно, но граф не теряет людей): первую роль, чья цепочка не доходит до корня, вешаем на корень
  for (const r of living) {
    const seen = new Set([r.id]);
    for (let id = parent.get(r.id); id && id !== root.id; id = parent.get(id)) {
      if (seen.has(id)) { parent.set(r.id, root.id); break; }
      seen.add(id);
    }
  }
  for (const r of living) {
    const p = parent.get(r.id);
    if (p) kids.set(p, [...(kids.get(p) || []), r]);
  }
  // порядок братьев: по виду (ceo, тимлид, работник, контролёр, человек), дальше как пришли (по дате найма)
  for (const [k, v] of kids) kids.set(k, v.slice().sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9)));
  return { root, kids, parent, fired: list.filter((r) => !alive(r)) };
}
