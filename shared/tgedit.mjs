// Фид редактора канала: пакеты правок постов Telegram (data/tgedit/*.json) → /tgedit.json.
// Пакеты пишут агенты команды PR-ом в этот репозиторий; слияние в main — одобрение. Юзербот на NAS (minion2, движок tgedit)
// читает фид, каждый пакет по id выполняет один раз и по своим правилам: сухая сверка old с постом, лимиты, журнал.
// Схема — та же, что у движка (minions/userbot/core/tgedit.py): ошибка в пакете роняет сборку, а не доходит до канала.

export const ACTIONS = ["edit", "link", "delete", "desc", "pin_new", "pin", "about"];
export const CHANNEL_ACTIONS = ["desc", "pin_new", "about"];
/** pin: new — on (закрепить существующий пост без уведомления) или off (снять закреп); about: описание канала целиком, до лимита Telegram. */
export const PIN_STATES = ["on", "off"];
export const ABOUT_LIMIT = 255;
export const RULES = { max_deletes: 15, min_pause_sec: 10, apply_once: true, old_must_match_once: true };
const ITEM_KEYS = new Set(["post", "action", "old", "new", "only_if_empty", "link_to"]);
/** Адрес, на который правка ставит ссылку (link_to): один https-адрес без пробелов, кавычек и угловых скобок — та же проверка у движка (`_ADDRESS`). */
export const LINK_TO = /^https:\/\/[^\s<>"'\u0000-\u001f\u007f]+$/;
export const LINK_TO_LIMIT = 2000;
const PKG_KEYS = new Set(["id", "author", "why", "edits"]);
const ID = /^\d+-[a-z0-9-]+$/;

/** Проверяет один пакет; возвращает список ошибок (пустой — годен). */
export function checkPackage(pkg, file = "") {
  const errs = [];
  const at = (m) => errs.push(`${file || pkg?.id || "пакет"}: ${m}`);
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    at("не объект");
    return errs;
  }
  for (const k of Object.keys(pkg)) if (!PKG_KEYS.has(k)) at(`лишний ключ ${k}`);
  if (typeof pkg.id !== "string" || !ID.test(pkg.id)) at("id — «номер-слово», например 475-cleanup");
  if (file && pkg.id && file.replace(/\.json$/, "") !== pkg.id) at(`файл должен называться ${pkg.id}.json`);
  if (typeof pkg.author !== "string" || !pkg.author) at("author — id роли");
  if (typeof pkg.why !== "string" || !pkg.why) at("why — одна строка, зачем");
  if (!Array.isArray(pkg.edits) || !pkg.edits.length) {
    at("edits — непустой список");
    return errs;
  }
  let deletes = 0;
  pkg.edits.forEach((e, i) => {
    const n = `правка ${i + 1}`;
    if (!e || typeof e !== "object" || Array.isArray(e)) {
      at(`${n}: не объект`);
      return;
    }
    for (const k of Object.keys(e)) if (!ITEM_KEYS.has(k)) at(`${n}: лишний ключ ${k}`);
    if (!Number.isInteger(e.post) || e.post < 0) at(`${n}: post — целое ≥ 0`);
    if (!ACTIONS.includes(e.action)) {
      at(`${n}: action одно из ${ACTIONS.join(", ")}`);
      return;
    }
    for (const k of ["old", "new"]) if (k in e && typeof e[k] !== "string") at(`${n}: ${k} — текст`);
    if ("only_if_empty" in e && typeof e.only_if_empty !== "boolean") at(`${n}: only_if_empty — true/false`);
    if ("link_to" in e) {
      if (typeof e.link_to !== "string" || e.link_to.length > LINK_TO_LIMIT || !LINK_TO.test(e.link_to))
        at(`${n}: link_to — один https-адрес`);
      else if (e.action !== "edit" || !e.new) at(`${n}: link_to — у edit с непустым new`);
    }
    const onChannel = CHANNEL_ACTIONS.includes(e.action);
    if (onChannel !== (e.post === 0)) at(`${n}: ${e.action} — post ${onChannel ? "0" : "> 0"}`);
    if (["edit", "link", "about"].includes(e.action) && !e.old) at(`${n}: ${e.action} — нужен old`);
    if (["link", "desc", "pin_new", "pin", "about"].includes(e.action) && !e.new) at(`${n}: ${e.action} — нужен new`);
    if (e.action === "pin" && !PIN_STATES.includes(e.new)) at(`${n}: pin — new это ${PIN_STATES.join(" или ")}`);
    if (e.action === "about" && (String(e.old ?? "").length > ABOUT_LIMIT || String(e.new ?? "").length > ABOUT_LIMIT))
      at(`${n}: about — old и new до ${ABOUT_LIMIT} знаков`);
    if (e.action === "delete") deletes++;
  });
  if (deletes > RULES.max_deletes) at(`удалений ${deletes}, можно не больше ${RULES.max_deletes}`);
  if (QUOTE_ID.test(pkg.id)) errs.push(...checkQuotePackage(pkg));
  return errs;
}

/** Собирает фид из пакетов { файл: пакет }; бросает, если хоть один пакет плох или id повторяется. */
export function buildFeed(files) {
  const errs = [];
  const seen = new Set();
  const packages = [];
  for (const [file, pkg] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    errs.push(...checkPackage(pkg, file));
    if (seen.has(pkg?.id)) errs.push(`${file}: id ${pkg.id} уже есть`);
    seen.add(pkg?.id);
    packages.push(pkg);
  }
  if (errs.length) throw new Error(`фид редактора: ${errs.join("; ")}`);
  return { version: 1, rules: RULES, packages };
}

// ---------- что движок уже сделал: итог из отчётов версий проекта REPORT_PROJECT ----------
// Движок пишет на NAS tgedit_report.json (свёртка своего журнала, minions/userbot/core/tgedit.py → summary), nas-update пересылает
// его, когда он изменился, в details отчёта версий этого проекта (relay_file в [report]). Пакет, пройденный в режиме on, движок
// больше не тронет (apply_once), поэтому из фида он уходит целиком: выполненные правки — в архив админки, пропущенные и
// упавшие — отдельным списком с причиной (поправить — новым пакетом).

export const REPORT_PROJECT = "minion2-tgedit";
// Общий канал NAS → сайт (№170): движок кладёт тот же итог в outbox/tgedit-report.json, nas-update шлёт его во входящие
// сайта (workers/go/src/inbox.mjs). Пока NAS не переключён, итог идёт и старым путём (отчёты версий REPORT_PROJECT); читаются оба.
export const REPORT_KIND = "tgedit-report";
export const STATUSES = ["applied", "skipped", "error", "dry_ok"];
export const UNREPORTED = "нет в отчёте движка";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const short = (s, n = 200) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .slice(0, n);

/** Один пакет из отчёта движка или null, если он не по схеме (чужой ввод: всё проверяется, лишнее отбрасывается). */
function reportedPackage(p) {
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !ID.test(p.id) || !["on", "dry"].includes(p.mode))
    return null;
  const items = (Array.isArray(p.items) ? p.items : []).flatMap((it) => {
    if (!Array.isArray(it) || !Number.isInteger(it[0]) || !ACTIONS.includes(it[1]) || !STATUSES.includes(it[2]))
      return [];
    return [{ post: it[0], action: it[1], status: it[2], reason: short(it[3], 80) }];
  });
  return {
    id: p.id,
    mode: p.mode,
    at: ISO.test(p.at) ? p.at : null,
    items,
    refused: typeof p.refused === "string" && p.refused ? short(p.refused) : null,
  };
}

/** Обе истории итога в одну, новые сверху: строки входящих { body, received_at } — в вид строк отчётов версий { details, reported_at }. */
export function mergeReportHistory(versions = [], inbox = []) {
  const rows = [...versions, ...inbox.map((m) => ({ details: m?.body, reported_at: m?.received_at ?? null }))];
  return rows.sort((a, b) => String(b?.reported_at ?? "").localeCompare(String(a?.reported_at ?? "")));
}

/** Итог движка из истории отчётов (новые сверху): по пакету берётся самый свежий отчёт, где он есть.
 *  Отчёт без нашей схемы пропускается. lost — сколько пакетов движок вытеснил из свежего итога (dropped: старые, чтобы
 *  влезть в 3900 знаков) и ни один отчёт в истории их уже не помнит: такой пакет молча вернулся бы в фид, поэтому
 *  потеря видна числом. → { reported_at, packages: Map id → пакет, lost } */
export function readReports(history = []) {
  const packages = new Map();
  let reportedAt = null,
    dropped = 0,
    inLatest = 0;
  for (const row of history) {
    const d = row?.details;
    if (!d || typeof d !== "object" || d.v !== 1 || !Array.isArray(d.packages)) continue;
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
  if (rep.refused) return pkg.edits.map((e) => ({ edit: e, status: "skipped", reason: rep.refused }));
  const used = new Set();
  const out = [];
  for (const it of rep.items) {
    const i = pkg.edits.findIndex((e, n) => !used.has(n) && e.post === it.post && e.action === it.action);
    if (i < 0) continue;
    used.add(i);
    out.push({ edit: pkg.edits[i], status: it.status, reason: it.reason });
  }
  // правки, о которых движок не отчитался (пакет правили после прохода, отчёт обрезан), — не теряются, а видны пропущенными
  pkg.edits.forEach((e, n) => {
    if (!used.has(n)) out.push({ edit: e, status: "skipped", reason: UNREPORTED });
  });
  return out;
}

/** Делит фид по итогу движка: пакеты, пройденные on, уходят из фида; их правки — в архив (applied) или в skipped (с причиной).
 *  → { feed, archive, skipped, dry, reported_at, lost }; feed — тот же формат version 1 плюс skipped, reported_at и lost. */
export function splitFeed(feed, reports) {
  const archive = [],
    skipped = [],
    dry = [],
    packages = [];
  for (const pkg of feed.packages) {
    const rep = reports.packages.get(pkg.id);
    if (!rep || rep.mode !== "on") {
      if (rep) dry.push({ package: pkg.id, at: rep.at, items: rep.items });
      packages.push(pkg);
      continue;
    }
    for (const { edit, status, reason } of matchEdits(pkg, rep)) {
      const row = {
        package: pkg.id,
        at: rep.at,
        post: edit.post,
        action: edit.action,
        status,
        reason,
        old: edit.old ?? null,
        new: edit.new ?? null,
        ...(edit.link_to ? { link_to: edit.link_to } : {}),
      };
      (status === "applied" ? archive : skipped).push(row);
    }
  }
  const publicSkip = skipped.map(({ package: p, at, post, action, status, reason }) => ({
    package: p,
    at,
    post,
    action,
    status,
    reason,
  }));
  const lost = reports.lost ?? 0;
  return {
    feed: { ...feed, packages, skipped: publicSkip, reported_at: reports.reported_at, lost },
    archive,
    skipped,
    dry,
    reported_at: reports.reported_at,
    lost,
  };
}

// ---------- пакет В3: реплика из ролика и вопрос под названием автопоста (№204, docs/FEEDS.md) ----------
// Расшифровки в момент поста нет, поэтому реплику и вопрос дописывает пакет, когда у ролика появился текст. Дописывают ПОСЛЕ
// названия, а не вместо строки «👁‍🗨 … ⬇️»: эмодзи автопоста — премиум, движок их не трогает (PROTECTED), и правка, чей old
// задевает эмодзи, пропускается. Поэтому old — только название, без эмодзи. Сверка реплики с расшифровкой — при сборке
// (src/pages/tgedit.json.ts): тексты YouTube есть только там.

/** id пакета В3: номер поста и -v3. */
export const QUOTE_ID = /^\d+-v3$/;
const QUOTE_WHY = /^В3 · ролик (\S+) · /;
const QUOTE_TAIL = /^\n\n«([^«»\n]+)»\n(<tg-emoji emoji-id="\d{1,20}">[^<>]{1,16}<\/tg-emoji> [^\n<>]*\?[^\n<>]*)$/;
const EMOJI_GLYPH = /\p{Extended_Pictographic}/u;
const BUTTONS = /Посмотреть|сотрудничество|Смотреть видео|Смотреть:/;
/** Сплошной текст для сверки «дословно»: пробелы и переносы — один пробел. */
const flat = (s) => String(s).replace(/\s+/g, " ").trim();

/** Что дописывает пакет В3: { video, quote, question } или null, если пакет не В3 или не по шаблону. */
export function quoteOf(pkg) {
  const video = QUOTE_ID.test(pkg?.id ?? "") && String(pkg?.why ?? "").match(QUOTE_WHY)?.[1];
  const e = pkg?.edits?.length === 1 ? pkg.edits[0] : null;
  if (!video || e?.action !== "edit" || !e.old || !e.new?.startsWith(e.old)) return null;
  const m = e.new.slice(e.old.length).match(QUOTE_TAIL);
  return m ? { video, quote: m[1], question: m[2] } : null;
}

/** Проверяет пакет В3 по шаблону; transcript — сплошной текст расшифровки ролика (null — не сверять). → список ошибок.
 *  @param {any} pkg
 *  @param {string | null} [transcript] */
export function checkQuotePackage(pkg, transcript = null) {
  const at = (m) => `${pkg?.id ?? "пакет"}: ${m}`;
  if (!QUOTE_WHY.test(String(pkg?.why ?? ""))) return [at("why начинается с «В3 · ролик <id из subtitles> · »")];
  if (pkg.edits?.length !== 1 || pkg.edits[0].action !== "edit") return [at("ровно одна правка edit")];
  const { old = "", new: next = "" } = pkg.edits[0];
  const errs = [];
  if (EMOJI_GLYPH.test(old))
    errs.push(at("old — только название, без эмодзи: эмодзи автопоста премиум, движок их не трогает"));
  if (BUTTONS.test(old) || BUTTONS.test(next))
    errs.push(at("кнопки «Посмотреть» и строка сотрудничества не трогаются"));
  const q = quoteOf(pkg);
  if (!q) return [...errs, at("new — old, пустая строка, «реплика», строка «<tg-emoji …>…</tg-emoji> вопрос?»")];
  if (transcript !== null && !flat(transcript).includes(flat(q.quote)))
    errs.push(at(`реплики «${q.quote}» нет в расшифровке ролика ${q.video}`));
  return errs;
}
