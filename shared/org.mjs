// Дерево штата: кто кому подчиняется (reports_to). Чистые функции без обращений к базе — их используют воркер go (проверка
// перед записью), страница «Штат» в админке (граф и подсказки, куда можно перетащить) и тесты. Одно правило для всех:
// у роли один начальник, цикла нет, наверху владелец. Права на доске от графа не зависят — они идут по виду роли (docs/TEAM.md).

const alive = (r) => !!r && r.state !== "fired";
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

/** Почему роль boss не может быть начальником роли id; null — может. Тексты идут в ответ 400 и в подсказки админки. */
export function bossProblem(roles, id, boss) {
  const m = byId(roles), b = m.get(boss), me = m.get(id);
  if (!boss) return "У роли должен быть начальник";
  if (!b) return `Начальника ${boss} нет в команде`;
  if (b.state === "fired") return `«${b.name}» расстались с командой — начальником не назначить`;
  if (b.kind === "human") return `«${b.name}» — человек без токена, начальником не бывает`;
  if (boss === id) return "Роль не может подчиняться самой себе";
  if (descendants(roles, id).has(boss)) return `Так получится круг: «${b.name}» уже подчиняется «${me?.name || id}» (прямо или через других)`;
  return null;
}

/** Кого можно предложить в начальники роли id: живые не-люди, не она сама и не её подчинённые. */
export function bossOptions(roles, id) {
  const below = descendants(roles, id);
  return (roles || []).filter((r) => alive(r) && r.kind !== "human" && r.id !== id && !below.has(r.id));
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
