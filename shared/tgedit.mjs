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

// ---------- что движок уже сделал: итог из отчётов версий проекта REPORT_PROJECT ----------
// Движок пишет на NAS tgedit_report.json (свёртка своего журнала, minions/userbot/core/tgedit.py → summary), nas-update пересылает
// его, когда он изменился, в details отчёта версий этого проекта (relay_file в [report]). Пакет, пройденный в режиме on, движок
// больше не тронет (apply_once), поэтому из фида он уходит целиком: выполненные правки — в архив админки, пропущенные и
// упавшие — отдельным списком с причиной (поправить — новым пакетом).

export const REPORT_PROJECT = 'minion2-tgedit';
// Общий канал NAS → сайт (№170): движок кладёт тот же итог в outbox/tgedit-report.json, nas-update шлёт его во входящие
// сайта (workers/go/src/inbox.mjs). Пока NAS не переключён, итог идёт и старым путём (отчёты версий REPORT_PROJECT); читаются оба.
export const REPORT_KIND = 'tgedit-report';
export const STATUSES = ['applied', 'skipped', 'error', 'dry_ok'];
export const UNREPORTED = 'нет в отчёте движка';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const short = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, n);

/** Один пакет из отчёта движка или null, если он не по схеме (чужой ввод: всё проверяется, лишнее отбрасывается). */
function reportedPackage(p) {
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !ID.test(p.id) || !['on', 'dry'].includes(p.mode)) return null;
  const items = (Array.isArray(p.items) ? p.items : []).flatMap((it) => {
    if (!Array.isArray(it) || !Number.isInteger(it[0]) || !ACTIONS.includes(it[1]) || !STATUSES.includes(it[2])) return [];
    return [{ post: it[0], action: it[1], status: it[2], reason: short(it[3], 80) }];
  });
  return { id: p.id, mode: p.mode, at: ISO.test(p.at) ? p.at : null, items, refused: typeof p.refused === 'string' && p.refused ? short(p.refused) : null };
}

/** Обе истории итога в одну, новые сверху: строки входящих { body, received_at } — в вид строк отчётов версий { details, reported_at }. */
export function mergeReportHistory(versions = [], inbox = []) {
  const rows = [...versions, ...inbox.map((m) => ({ details: m?.body, reported_at: m?.received_at ?? null }))];
  return rows.sort((a, b) => String(b?.reported_at ?? '').localeCompare(String(a?.reported_at ?? '')));
}

/** Итог движка из истории отчётов (новые сверху): по пакету берётся самый свежий отчёт, где он есть.
 *  Отчёт без нашей схемы пропускается. lost — сколько пакетов движок вытеснил из свежего итога (dropped: старые, чтобы
 *  влезть в 3900 знаков) и ни один отчёт в истории их уже не помнит: такой пакет молча вернулся бы в фид, поэтому
 *  потеря видна числом. → { reported_at, packages: Map id → пакет, lost } */
export function readReports(history = []) {
  const packages = new Map();
  let reportedAt = null, dropped = 0, inLatest = 0;
  for (const row of history) {
    const d = row?.details;
    if (!d || typeof d !== 'object' || d.v !== 1 || !Array.isArray(d.packages)) continue;
    const latest = reportedAt === null;
    reportedAt ??= row.reported_at ?? null;
    for (const p of d.packages.map(reportedPackage)) if (p && !packages.has(p.id)) packages.set(p.id, p);
    if (latest) {
      dropped = Number.isInteger(d.dropped) && d.dropped > 0 ? d.dropped : 0;
      inLatest = packages.size;
    }
  }
  // вытеснены всегда самые старые, значит пакеты, которые помнят только старые отчёты, — из числа вытесненных
  return { reported_at: reportedAt, packages, lost: Math.max(0, dropped - (packages.size - inLatest)) };
}

/** Сопоставить итоги с правками пакета по порядку: post и action совпадают, каждая правка — один раз (у поста бывает две
 *  правки одного вида, движок отчитывается о них в порядке пакета). Пакет, отвергнутый целиком, — все правки skipped. */
function matchEdits(pkg, rep) {
  if (rep.refused) return pkg.edits.map((e) => ({ edit: e, status: 'skipped', reason: rep.refused }));
  const used = new Set();
  const out = [];
  for (const it of rep.items) {
    const i = pkg.edits.findIndex((e, n) => !used.has(n) && e.post === it.post && e.action === it.action);
    if (i < 0) continue;
    used.add(i);
    out.push({ edit: pkg.edits[i], status: it.status, reason: it.reason });
  }
  // правки, о которых движок не отчитался (пакет правили после прохода, отчёт обрезан), — не теряются, а видны пропущенными
  pkg.edits.forEach((e, n) => { if (!used.has(n)) out.push({ edit: e, status: 'skipped', reason: UNREPORTED }); });
  return out;
}

/** Делит фид по итогу движка: пакеты, пройденные on, уходят из фида; их правки — в архив (applied) или в skipped (с причиной).
 *  → { feed, archive, skipped, dry, reported_at, lost }; feed — тот же формат version 1 плюс skipped, reported_at и lost. */
export function splitFeed(feed, reports) {
  const archive = [], skipped = [], dry = [], packages = [];
  for (const pkg of feed.packages) {
    const rep = reports.packages.get(pkg.id);
    if (!rep || rep.mode !== 'on') {
      if (rep) dry.push({ package: pkg.id, at: rep.at, items: rep.items });
      packages.push(pkg);
      continue;
    }
    for (const { edit, status, reason } of matchEdits(pkg, rep)) {
      const row = { package: pkg.id, at: rep.at, post: edit.post, action: edit.action, status, reason, old: edit.old ?? null, new: edit.new ?? null };
      (status === 'applied' ? archive : skipped).push(row);
    }
  }
  const publicSkip = skipped.map(({ package: p, at, post, action, status, reason }) => ({ package: p, at, post, action, status, reason }));
  const lost = reports.lost ?? 0;
  return { feed: { ...feed, packages, skipped: publicSkip, reported_at: reports.reported_at, lost }, archive, skipped, dry, reported_at: reports.reported_at, lost };
}
