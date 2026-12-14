// Расход Cloudflare AI Gateway за текущий месяц (№454): третья строка «Стоп запусков» рядом с процентами плана Claude.
// Агент в GitHub Actions тратит через шлюз, и стоп по процентам подписки этого расхода не видел. Раз в час (крон go) воркер берёт
// сумму оценки стоимости из GraphQL Analytics Cloudflare (датасет aiGatewayRequestsAdaptiveGroups, sum { cost }; окно — календарный
// месяц по UTC, это меньше 32 дней) и хранит в `meta` под ключом team_gateway. Это оценка по токенам, а не счёт провайдера.
// Потолок и порог вводит Тёма на странице (limit.mjs); сам потолок Spend limits у Cloudflare по API не читается.
// Секрет CF_API_TOKEN (Account Analytics Read) и переменная CF_ACCOUNT_ID — те же, что у архива посещаемости (traffic.mjs, docs/SECRETS.md).
// Нет настройки или ответ не получен — ошибка пишется рядом с прежним числом, а стоп не включается: сбой чтения не должен останавливать команду.

import { Refused } from "../../../shared/refusal.mjs";

export const GATEWAY = { key: "team_gateway", capUsd: 20, refreshMs: 50 * 60_000, timeoutMs: 25_000 };

const API = (env) => (env.CF_API_BASE || "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
/** Начало календарного месяца по UTC для момента ms. */
export const monthStart = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
/** Начало следующего месяца по UTC: когда счётчик шлюза обнуляется. */
export const nextMonthStart = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
};
export const monthKey = (ms) => new Date(ms).toISOString().slice(0, 7);

// Our own reason is thrown as Refused with a code (shared/refusal.mjs); the words of Cloudflare stay an Error with text.
/** Запрос к Cloudflare: сумма оценки стоимости за месяц, доллары. Бросает Error с понятной строкой. */
export async function fetchGatewaySpend(env, now = Date.now()) {
  if (!env?.CF_API_TOKEN || !env?.CF_ACCOUNT_ID) throw new Refused("gateway.not_configured");
  const from = new Date(monthStart(now)).toISOString(),
    to = new Date(now).toISOString();
  const query = `{ viewer { accounts(filter: { accountTag: ${JSON.stringify(String(env.CF_ACCOUNT_ID))} }) { aiGatewayRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: ${JSON.stringify(from)}, datetime_leq: ${JSON.stringify(to)} }) { sum { cost } } } } }`;
  const res = await fetch(`${API(env)}/graphql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(GATEWAY.timeoutMs),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Cloudflare API ${res.status}: ${JSON.stringify(data?.errors || data).slice(0, 160)}`);
  if (data?.errors?.length)
    throw new Error(
      `GraphQL: ${data.errors
        .map((e) => e.message)
        .join("; ")
        .slice(0, 200)}`,
    );
  const groups = data?.data?.viewer?.accounts?.[0]?.aiGatewayRequestsAdaptiveGroups;
  if (!Array.isArray(groups)) throw new Refused("gateway.no_data");
  const usd = groups.reduce((sum, g) => sum + (Number(g?.sum?.cost) || 0), 0);
  return Math.round(usd * 10_000) / 10_000;
}

/** Сохранённое число → { usd, month, fetched_at, checked_at, error } или null. Битое — как пустое. */
export function parseSpend(raw) {
  let s = null;
  try {
    s = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    s = null;
  }
  if (!s || typeof s !== "object") return null;
  return {
    usd: Number.isFinite(s.usd) && s.usd >= 0 ? s.usd : null,
    month: typeof s.month === "string" ? s.month : null,
    fetched_at: typeof s.fetched_at === "string" ? s.fetched_at : null,
    checked_at: typeof s.checked_at === "string" ? s.checked_at : null,
    error: typeof s.error === "string" && s.error ? s.error.slice(0, 240) : null,
  };
}
export async function readSpend(env) {
  if (!env?.DB) return null;
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = ?")
    .bind(GATEWAY.key)
    .first()
    .catch(() => null);
  return parseSpend(row?.v ?? null);
}

/** Крон раз в час: обновить число. Свежее (≤ refreshMs, тот же месяц, без ошибки) не перечитывается. Возвращает сохранённое состояние. */
export async function refreshGateway(env, now = Date.now(), { fetchFn } = {}) {
  if (!env?.DB) return null;
  const prev = await readSpend(env);
  const fresh =
    prev &&
    !prev.error &&
    prev.month === monthKey(now) &&
    prev.fetched_at &&
    now - Date.parse(prev.fetched_at) < GATEWAY.refreshMs;
  if (fresh) return prev;
  const stamp = new Date(now).toISOString();
  let next;
  try {
    const usd = await (fetchFn ? fetchFn(env, now) : fetchGatewaySpend(env, now));
    next = { usd, month: monthKey(now), fetched_at: stamp, checked_at: stamp, error: null };
  } catch (e) {
    // прежнее число (если это тот же месяц) остаётся видно; стоп по нему считается как раньше, ошибка — рядом
    const keep = prev && prev.month === monthKey(now) ? prev : null;
    next = {
      usd: keep?.usd ?? null,
      month: keep?.month ?? null,
      fetched_at: keep?.fetched_at ?? null,
      checked_at: stamp,
      // our own reason is stored as its code (the edge puts the phrase in), a third party's message stays text
      error: (e instanceof Refused ? e.code : String(e?.message || e)).slice(0, 240),
    };
  }
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2")
    .bind(GATEWAY.key, JSON.stringify(next))
    .run();
  return next;
}
