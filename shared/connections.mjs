// Подключения внешних приложений (просьба Тёмы №275, задача №329): по каждой сети — подключена ли, последняя удачная синхронизация,
// когда войти заново, и что сломалось. Чистые функции без обращений к сети: одно правило для команды connections реестра
// (страница «Фиды → Подключения», MCP) и для крона воркера go, который ставит Тёме задачу (workers/go/src/connections.mjs).
// Вход — /status воркера social (статус сети и даты токена, поле token) и его журнал /log.json; второго источника нет.
import { NETWORKS } from "./networks.mjs";
import { SITE_URL } from "./site.mjs";
import { refuse } from "./refusal.mjs";

/**
 * Where a person starts the login of a network: an address of the admin (under its own login). The site asks the worker
 * social for the start of the login over the service binding and sends the browser to the network; the worker itself
 * asks for no password (docs/ARCHITECTURE.md, phase 1). One address for every screen, command and task text.
 */
export const LOGIN_PATH = "/admin/settings/connections/login";
export const loginUrl = (id, site = SITE_URL) => `${site}${LOGIN_PATH}/${id}`;
/** Flags a login may carry to the worker (extra rights of the same login): nothing else passes. */
export const LOGIN_FLAGS = ["comments", "drive", "upload", "publish"];
export const loginQuery = (params) => {
  const kept = LOGIN_FLAGS.filter((f) => params?.get?.(f) === "1").map((f) => `${f}=1`);
  return kept.length ? `?${kept.join("&")}` : "";
};

/** Сети страницы по порядку — из справочника сетей (shared/networks.mjs). login — вход через воркер social (/login/<id>); без login — сеть без токена (Telegram) или ещё не подключена (planned).
 *  @type {Array<{ id: string, name: string, planned?: boolean, login?: boolean, login_via?: string }>} */
export const CONNECTIONS = NETWORKS.map((n) => ({
  id: n.id,
  name: n.name,
  ...(n.planned ? { planned: true } : { login: !!n.login, ...(n.login_via ? { login_via: n.login_via } : {}) }),
}));

/** soonDays — за сколько дней до срока входа сеть жёлтая и Тёме задача «на неделе»; alertHours — сколько часов без удачной синхронизации
 *  до задачи Тёме (ночной прогон раз в сутки: один сбой, который прошёл к следующей ночи, задачи не ставит); staleHours — статус старше,
 *  чем ночной цикл с запасом, значит синхронизаций не было вовсе. */
export const CONN_RULES = { soonDays: 7, alertHours: 24, staleHours: 48 };

const DAY = 86_400_000,
  HOUR = 3_600_000;
const ms = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};

/** Последняя удачная синхронизация сети: статус, если он удачный, иначе первое удачное событие журнала (журнал — новые сверху). */
export function lastOkAt(id, status, events = []) {
  if (status?.ok && status.at) return status.at;
  return events.find((e) => e?.platform === id && e.ok && e.at)?.at ?? null;
}

/**
 * Строка сети. state: planned (не подключали) · off (воркер есть, входа нет) · expired (срок входа прошёл) · failing (последняя
 * синхронизация с ошибкой или их не было staleHours) · soon (до срока входа ≤ soonDays) · ok. alert — задача Тёме: { level, ref, why } или null;
 * reason и why — слова кодом ({ error, params }, shared/refusal.mjs): фразу собирает край (spoken — команда connections, крон go);
 * Задачу Тёме ставим только сетям со входом: войти заново он может за пять минут, сбой Telegram — работа кода, он только красный.
 * ref — один на сбой: срок входа (у soon и expired общий) или последняя удачная синхронизация, поэтому повтор крона дублей не плодит.
 */
export function connectionRow(net, status, events = [], now = Date.now(), rules = CONN_RULES) {
  const base = { id: net.id, name: net.name, login: !!net.login };
  if (net.planned)
    return { ...base, state: "planned", connected: false, reason: refuse("connections.reason_planned"), alert: null };
  if (!status?.at) {
    const reason = net.login ? refuse("connections.reason_no_login") : refuse("connections.reason_never_synced");
    return {
      ...base,
      state: "off",
      connected: false,
      reason,
      last_ok_at: null,
      token: null,
      alert: net.login ? { level: "urgent", ref: `connections:${net.id}:off`, why: reason } : null,
    };
  }
  const token = status.token ?? null;
  const relogin = ms(token?.relogin_by);
  const days_left = relogin == null ? null : Math.floor((relogin - now) / DAY);
  const last_ok_at = lastOkAt(net.id, status, events);
  const okAge = last_ok_at ? now - ms(last_ok_at) : Infinity;
  const row = {
    ...base,
    connected: true,
    last_sync: {
      at: status.at,
      ok: !!status.ok,
      error: status.error ?? null,
      warning: status.warning ?? null,
      source: status.source ?? null,
    },
    last_ok_at,
    token,
    relogin_by: token?.relogin_by ?? null,
    days_left,
  };
  const reloginRef = `connections:${net.id}:relogin:${String(token?.relogin_by ?? "").slice(0, 10)}`;
  if (relogin != null && relogin <= now)
    return {
      ...row,
      state: "expired",
      reason: refuse("connections.reason_expired"),
      alert: { level: "urgent", ref: reloginRef, why: refuse("connections.reason_expired") },
    };
  const stale = now - ms(status.at) > rules.staleHours * HOUR;
  if (!status.ok || stale) {
    const reason = !status.ok
      ? status.error
        ? refuse("connections.reason_sync_failed", { error: status.error })
        : refuse("connections.reason_sync_failed_blank")
      : refuse("connections.reason_stale", { hours: rules.staleHours });
    const alert =
      net.login && okAge > rules.alertHours * HOUR
        ? { level: "urgent", ref: `connections:${net.id}:sync:${last_ok_at ?? "never"}`, why: reason }
        : null;
    return { ...row, state: "failing", reason, alert };
  }
  if (relogin != null && relogin - now <= rules.soonDays * DAY)
    return {
      ...row,
      state: "soon",
      reason: refuse("connections.reason_soon", { days: days_left }),
      alert: { level: "week", ref: reloginRef, why: refuse("connections.why_soon") },
    };
  return {
    ...row,
    state: "ok",
    reason: token?.never
      ? refuse("connections.reason_never_expires")
      : relogin == null && net.login
        ? refuse("connections.reason_term_unknown")
        : "",
    alert: null,
  };
}

/** Все сети: строки и сводка по состояниям. statuses — ответ /status воркера social (null — воркер не ответил), log — его /log.json. */
export function connectionsModel(statuses, log, now = Date.now(), rules = CONN_RULES) {
  const events = log?.events ?? [];
  const own = CONNECTIONS.filter((n) => !n.login_via).map((n) =>
    connectionRow(n, statuses?.[n.id] ?? null, events, now, rules),
  );
  // сеть с общим входом (Facebook — вход Meta): состояние входа — у той, через которую входят; своей задачи Тёме она не ставит
  /** @type {Array<Record<string, any>>} строка сети: своя или сети с общим входом */
  const rows = CONNECTIONS.map(
    (n) =>
      own.find((r) => r.id === n.id) ?? {
        ...own.find((r) => r.id === n.login_via),
        id: n.id,
        name: n.name,
        login: false,
        via: n.login_via,
        relogin_by: null,
        token: null,
        days_left: null,
        alert: null,
      },
  );
  const counts = {};
  for (const r of rows) counts[r.state] = (counts[r.state] || 0) + 1;
  return {
    worker_alive: !!statuses,
    rows,
    counts,
    known_deadline: rows.filter((r) => r.relogin_by || r.token?.never).length,
    connected: rows.filter((r) => r.connected).length,
  };
}

/** Текст и ожидание задачи Тёме по строке с alert: что случилось, где войти, как проверить. loginUrl — /login/<сеть> воркера social.
 *  row — строка, которую край уже озвучил (spoken): reason в ней — фраза. */
export function alertTask(row, loginUrl, pageUrl) {
  const head =
    row.state === "soon"
      ? `${row.name}: войти заново до ${row.relogin_by.slice(0, 10)} (осталось ${row.days_left} дн.)`
      : row.state === "expired"
        ? `${row.name}: срок входа прошёл ${row.relogin_by.slice(0, 10)} — фид сети не обновляется`
        : row.state === "off"
          ? `${row.name}: сеть не подключена к воркеру фидов`
          : `${row.name}: ${row.reason}; последняя удачная синхронизация — ${row.last_ok_at ?? "нет в журнале"}`;
  const text =
    `${head}.\nЧТО: открыть ${loginUrl} и войти аккаунтом Тёмы (2 минуты).\nПРОВЕРКА: ${pageUrl} — строка ${row.name} зелёная.\n` +
    `Если вход прошёл, а строка красная — ответь в этот тред: это код, разберёт разработчик.`;
  return { text, expect: `Строка ${row.name} на странице «Подключения» зелёная` };
}
