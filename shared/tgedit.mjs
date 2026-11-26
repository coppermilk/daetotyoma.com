// Фид редактора канала: пакеты правок постов Telegram (data/tgedit/*.json) → /tgedit.json.
// Пакеты пишут агенты команды PR-ом в этот репозиторий; слияние в main — одобрение. Юзербот на NAS (minion2, движок tgedit)
// читает фид, каждый пакет по id выполняет один раз и по своим правилам: сухая сверка old с постом, лимиты, журнал.
// Схема — та же, что у движка (minions/userbot/core/tgedit.py): ошибка в пакете роняет сборку, а не доходит до канала.

export const ACTIONS = ['edit', 'link', 'delete', 'desc', 'pin_new'];
export const CHANNEL_ACTIONS = ['desc', 'pin_new'];
export const RULES = { max_deletes: 15, min_pause_sec: 10, apply_once: true, old_must_match_once: true };
const ITEM_KEYS = new Set(['post', 'action', 'old', 'new', 'only_if_empty']);
const PKG_KEYS = new Set(['id', 'author', 'why', 'edits']);
const ID = /^\d+-[a-z0-9-]+$/;

/** Проверяет один пакет; возвращает список ошибок (пустой — годен). */
export function checkPackage(pkg, file = '') {
  const errs = [];
  const at = (m) => errs.push(`${file || pkg?.id || 'пакет'}: ${m}`);
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) { at('не объект'); return errs; }
  for (const k of Object.keys(pkg)) if (!PKG_KEYS.has(k)) at(`лишний ключ ${k}`);
  if (typeof pkg.id !== 'string' || !ID.test(pkg.id)) at('id — «номер-слово», например 475-cleanup');
  if (file && pkg.id && file.replace(/\.json$/, '') !== pkg.id) at(`файл должен называться ${pkg.id}.json`);
  if (typeof pkg.author !== 'string' || !pkg.author) at('author — id роли');
  if (typeof pkg.why !== 'string' || !pkg.why) at('why — одна строка, зачем');
  if (!Array.isArray(pkg.edits) || !pkg.edits.length) { at('edits — непустой список'); return errs; }
  let deletes = 0;
  pkg.edits.forEach((e, i) => {
    const n = `правка ${i + 1}`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) { at(`${n}: не объект`); return; }
    for (const k of Object.keys(e)) if (!ITEM_KEYS.has(k)) at(`${n}: лишний ключ ${k}`);
    if (!Number.isInteger(e.post) || e.post < 0) at(`${n}: post — целое ≥ 0`);
    if (!ACTIONS.includes(e.action)) { at(`${n}: action одно из ${ACTIONS.join(', ')}`); return; }
    for (const k of ['old', 'new']) if (k in e && typeof e[k] !== 'string') at(`${n}: ${k} — текст`);
    if ('only_if_empty' in e && typeof e.only_if_empty !== 'boolean') at(`${n}: only_if_empty — true/false`);
    const onChannel = CHANNEL_ACTIONS.includes(e.action);
    if (onChannel !== (e.post === 0)) at(`${n}: ${e.action} — post ${onChannel ? '0' : '> 0'}`);
    if (['edit', 'link'].includes(e.action) && !e.old) at(`${n}: ${e.action} — нужен old`);
    if (['link', 'desc', 'pin_new'].includes(e.action) && !e.new) at(`${n}: ${e.action} — нужен new`);
    if (e.action === 'delete') deletes++;
  });
  if (deletes > RULES.max_deletes) at(`удалений ${deletes}, можно не больше ${RULES.max_deletes}`);
  return errs;
}

/** Собирает фид из пакетов { файл: пакет }; бросает, если хоть один пакет плох или id повторяется. */
export function buildFeed(files) {
  const errs = [];
  const seen = new Set();
  const packages = [];
  for (const [file, pkg] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))) {
    errs.push(...checkPackage(pkg, file));
    if (seen.has(pkg?.id)) errs.push(`${file}: id ${pkg.id} уже есть`);
    seen.add(pkg?.id);
    packages.push(pkg);
  }
  if (errs.length) throw new Error(`фид редактора: ${errs.join('; ')}`);
  return { version: 1, rules: RULES, packages };
}
