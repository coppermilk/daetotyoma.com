// Connections of external apps: for each network — whether it is connected, the last successful sync, when to sign in again,
// and what broke. Pure functions without network calls: one rule for the `connections` registry command (the «Фиды →
// Подключения» page, MCP) and for the go worker's cron that sets Tyoma a task (workers/go/src/connections.mjs).
// Input is the social worker's /status (network status and token dates, the token field) and its /log.json; there is no
// second source.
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

/** The page's networks in order — from the network directory (shared/networks.mjs). login — sign-in through the social worker
 *  (/login/<id>); without login — a network without a token (Telegram) or not connected yet (planned).
 *  @type {Array<{ id: string, name: string, planned?: boolean, login?: boolean, login_via?: string }>} */
export const CONNECTIONS = NETWORKS.map((n) => ({
  id: n.id,
  name: n.name,
  ...(n.planned ? { planned: true } : { login: !!n.login, ...(n.login_via ? { login_via: n.login_via } : {}) }),
}));

/** soonDays — how many days before sign-in expiry the network turns yellow and Tyoma gets a "week" task; alertHours — hours
 *  without a successful sync before a task for Tyoma (the nightly run is once a day: one failure gone by the next night sets no
 *  task); staleHours — a status older than the nightly cycle with margin means there were no syncs at all. */
export const CONN_RULES = { soonDays: 7, alertHours: 24, staleHours: 48 };

const DAY = 86_400_000,
  HOUR = 3_600_000;
const ms = (iso) => {
  const t = Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};

/** A network's last successful sync: the status if it is successful, otherwise the first successful log event (log is newest first). */
export function lastOkAt(id, status, events = []) {
  if (status?.ok && status.at) return status.at;
  return events.find((e) => e?.platform === id && e.ok && e.at)?.at ?? null;
}

/**
 * A network row. state: planned (not connected) · off (worker exists, no sign-in) · expired (sign-in expired) · failing (the
 * last sync failed or there were none for staleHours) · soon (sign-in expires in ≤ soonDays) · ok. alert — a task for Tyoma:
 * { level, ref, why } or null; reason and why are coded words ({ error, params }, shared/refusal.mjs): the edge builds the
 * phrase (spoken — the `connections` command, the go cron).
 * Tyoma gets a task only for networks with a sign-in: he can sign in again in five minutes; a Telegram failure is code work, it
 * only shows red. ref is one per failure: the sign-in expiry (shared by soon and expired) or the last successful sync, so a
 * repeated cron run creates no duplicates.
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

/** All networks: rows and a summary by state. statuses — the social worker's /status answer (null — no answer), log — its /log.json. */
export function connectionsModel(statuses, log, now = Date.now(), rules = CONN_RULES) {
  const events = log?.events ?? [];
  const own = CONNECTIONS.filter((n) => !n.login_via).map((n) =>
    connectionRow(n, statuses?.[n.id] ?? null, events, now, rules),
  );
  // a network with a shared sign-in (Facebook — the Meta sign-in): the sign-in state belongs to the one it signs in through;
  // it sets no task for Tyoma of its own
  /** @type {Array<Record<string, any>>} the network row: its own or that of the shared sign-in network */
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

/** Text and expect of Tyoma's task for a row with an alert: what happened, where to sign in, how to check. loginUrl — the
 *  social worker's /login/<network>. row — a row the edge has already voiced (spoken): its reason is a phrase. */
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
