// Правки прав ролей на инструменты MCP (план рефакторинга админки, этап 6в, решение Тёмы 01.12.2026). Что роль может по умолчанию,
// решает реестр команд (functions/_lib/commands.mjs: чтение — все, запись — все, кроме ролей на паузе, scope admin — только Тёма);
// здесь — только ПРАВКИ Тёмы поверх этого: «выключить команду для вида ролей» и «исключение для одной роли». Правки лежат в
// хранилище админки, а не в коде, и меняются только со страницы «Команда» → «Доступы» из сессии Тёмы: команды реестра, которая их
// пишет, нет нарочно — иначе роль могла бы выдать права себе. Чистые функции без сети: их же проверяют тесты.

/** Виды ролей, у которых есть общий переключатель. Владельца (Тёму) правки не касаются. */
export const ACCESS_KINDS = Object.freeze(["ceo", "lead", "worker", "controller", "service"]);
/** Вид роли словами для заголовка столбца: без ярлыков, которые Тёма просил не писать (shared/org.mjs, RIGHTS). */
export const KIND_WORDS = Object.freeze({
  ceo: "ceo",
  lead: "руководители отделов",
  worker: "исполнители",
  controller: "независимая проверка",
  service: "служебные учётки",
});
/** Сколько строк журнала правок хранится. */
export const ACCESS_LOG_MAX = 300;

const ROLE_ID = /^[a-z][a-z0-9_-]{1,31}$/;
const own = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {});

/**
 * Сохранённое → { rev, roles: { id роли: { команда: true|false } }, kinds: { вид: { команда: false } } }. Чужие ключи, неизвестные
 * команды (names — имена реестра) и значения не того типа отбрасываются: испорченная запись не должна ни дать, ни отнять право.
 */
export function cleanRules(raw, names = null) {
  const known = names ? new Set(names) : null;
  const take = (src, okKey, denyOnly) => {
    const out = {};
    for (const [key, map] of Object.entries(own(src))) {
      if (!okKey(key)) continue;
      const m = {};
      for (const [cmd, v] of Object.entries(own(map)))
        if (typeof v === "boolean" && (!known || known.has(cmd)) && (!denyOnly || v === false)) m[cmd] = v;
      if (Object.keys(m).length) out[key] = m;
    }
    return out;
  };
  return {
    rev: Number.isInteger(raw?.rev) && raw.rev > 0 ? raw.rev : 0,
    roles: take(raw?.roles, (k) => ROLE_ID.test(k), false),
    kinds: take(raw?.kinds, (k) => ACCESS_KINDS.includes(k), true),
  };
}

/** Что вид роли говорит о команде: «выключено для вида» или «можно» по умолчанию. */
export const kindAllows = (rules, kind, cmd) => rules?.kinds?.[kind]?.[cmd] !== false;

/**
 * Решение правок для роли: её исключение, иначе её вид, иначе «можно». rules.locked — правки не прочитаны (хранилище не ответило и
 * прежней копии нет): на это время роли только читают. Это не всё право: паузу и «только Тёма» решает реестр (access.mjs, visible).
 */
export function allows(rules, who, c) {
  if (rules?.locked) return c.scope === "read";
  const mine = rules?.roles?.[who?.id]?.[c.name];
  return typeof mine === "boolean" ? mine : kindAllows(rules, who?.kind, c.name);
}

/** Исключение роли, которое расходится с её видом: такую клетку матрица отмечает точкой. */
export const isException = (rules, role, cmd) =>
  typeof rules?.roles?.[role?.id]?.[cmd] === "boolean" &&
  rules.roles[role.id][cmd] !== kindAllows(rules, role.kind, cmd);

/**
 * Применить изменения: changes — [{ level: "kind" | "role", id, cmd, now }], kindOf(id) — вид роли. Сначала виды, потом роли: клетка
 * роли, которая после правки вида совпала с видом, исключением не становится. Возвращает новые правки (rev + 1) и строки журнала —
 * только там, где запись в хранилище действительно изменилась.
 * @param {any} rules
 * @param {any[]} changes
 * @param {{ kindOf?: (id: string) => string | null, by?: string, at?: string, reason?: string, undoOf?: number | null }} [opts]
 */
export function applyChanges(
  rules,
  changes,
  { kindOf = () => null, by = "Тёма", at = new Date().toISOString(), reason = "", undoOf = null } = {},
) {
  const next = {
    rev: (rules?.rev || 0) + 1,
    roles: structuredClone(own(rules?.roles)),
    kinds: structuredClone(own(rules?.kinds)),
  };
  const put = (box, key, cmd, v) => {
    if (v === undefined) {
      if (box[key]) {
        delete box[key][cmd];
        if (!Object.keys(box[key]).length) delete box[key];
      }
    } else (box[key] ||= {})[cmd] = v;
  };
  const entries = [];
  const note = (e) =>
    entries.push({
      id: `${next.rev}.${entries.length + 1}`,
      at,
      by,
      ...e,
      ...(reason ? { reason } : {}),
      ...(undoOf ? { undo_of: undoOf } : {}),
    });
  for (const ch of changes) {
    if (ch.level !== "kind" || !ACCESS_KINDS.includes(ch.id)) continue;
    const was = kindAllows(next, ch.id, ch.cmd);
    if (was === !!ch.now) continue;
    put(next.kinds, ch.id, ch.cmd, ch.now ? undefined : false);
    note({ level: "kind", target: ch.id, cmd: ch.cmd, was, now: !!ch.now });
  }
  for (const ch of changes) {
    if (ch.level !== "role" || !ROLE_ID.test(String(ch.id))) continue;
    const kind = kindOf(ch.id),
      before = next.roles[ch.id]?.[ch.cmd];
    const after = !!ch.now === kindAllows(next, kind, ch.cmd) ? undefined : !!ch.now;
    if (before === after) continue;
    const was = allows(rules, { id: ch.id, kind }, { name: ch.cmd, scope: "" });
    put(next.roles, ch.id, ch.cmd, after);
    note({ level: "role", target: ch.id, cmd: ch.cmd, was, now: !!ch.now });
  }
  return { rules: entries.length ? next : { ...next, rev: rules?.rev || 0 }, entries };
}

/** Изменения, которым нужна причина: включение команды записи (роли или виду) — «Дать роли X право на Y?». */
export const needReason = (changes, scopeOf) => changes.filter((ch) => ch.now && scopeOf(ch.cmd) === "write");

/** Журнал после записи: новые строки сверху, откат помечает исходную строку, хвост обрезается. */
export function appendLog(log, entries) {
  const undone = new Set(entries.map((e) => e.undo_of).filter(Boolean));
  const old = (Array.isArray(log) ? log : []).map((e) => (undone.has(e.id) ? { ...e, undone: true } : e));
  return [...[...entries].reverse(), ...old].slice(0, ACCESS_LOG_MAX);
}
