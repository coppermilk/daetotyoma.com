// Сторона social для реестра событий (№595/№598): ролик вышел → сразу сообщить воркеру go, а не ждать часового цикла.
// go ловит событие в POST /api/signals (идемпотентно по ключу сеть+id), а «через 10 минут поста в TG нет» проверяет
// POST /api/signals/tick — его зовёт крон. Правила — не здесь (shared/event-rules.mjs, docs/EVENTS.md): воркер только источник события.
// Модуль чистый: KV, fetch и адрес приходят снаружи, поэтому tests/social-events.test.mjs гоняет его без Cloudflare.

import { GO_URL } from "../../../shared/site.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const PENDING_KEY = "fresh:pending"; // неотправленные события: [{ network, id, title, published_at, queued_at }]
export const LAST_ERROR_KEY = "fresh:events:error"; // последняя записанная в журнал ошибка отправки (чтобы не писать одно и то же каждые пять минут)
// Ролики, а не пины: у Pinterest «свежий» пин — не повод будить автора постов Telegram
export const EVENT_NETWORKS = ["tiktok", "instagram", "youtube"];
// Старше — не событие: первая синхронизация сети отдаёт сразу двадцать старых роликов, а после долгого сбоя go ролик месячной давности будить не должен
export const MAX_AGE_MS = 48 * 3600_000;
const TIMEOUT_MS = 8000;

/** Заголовок входа в go: пароль службы, как у остальных вызовов воркер → go (Basic); нового секрета нет. */
export function eventsAuth(env) {
  if (env.DASHBOARD_PASSWORD) return `Basic ${btoa(`admin:${env.DASHBOARD_PASSWORD}`)}`;
  return null;
}

const iso = (v) => {
  if (v == null || v === "") return null;
  const t = typeof v === "number" || /^\d+$/.test(String(v)) ? Number(v) * 1000 : Date.parse(v); // TikTok отдаёт create_time секундами
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** События video_fresh по новым id сети: название и время выхода берутся из свежесинхронизированного фида. */
export function videoEvents(network, feed, ids, now = Date.now()) {
  if (!EVENT_NETWORKS.includes(network)) return [];
  const rows = network === "tiktok" ? feed?.videos : feed?.items;
  const byId = new Map((rows || []).map((r) => [String(r.id), r]));
  const out = [];
  for (const id of ids) {
    const r = byId.get(String(id));
    if (!r) continue; // фид id не отдал (фото, приватное видео) — не ролик
    if (network === "instagram" && r.type && r.type !== "REELS") continue; // фото и карусели — не ролики
    const published_at = iso(r.create_time ?? r.timestamp ?? r.published_at);
    if (published_at && now - Date.parse(published_at) > MAX_AGE_MS) continue;
    const title = String(r.title || r.video_description || r.caption || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    out.push({ network, id: String(id), ...(title ? { title } : {}), ...(published_at ? { published_at } : {}) });
  }
  return out;
}

/** Запрос в go. Ошибка — отказ кодом (shared/refusal.mjs), без секретов; исключений не бросает. */
export async function callGo(env, path, body, { fetchImpl = fetch, goUrl = GO_URL } = {}) {
  // Over the service binding (env.GO_API, entrypoint Internal of the worker go) the call needs no password; without the
  // binding it goes to the public address with the password, as before.
  const bound = env.GO_API?.fetch ? env.GO_API : null;
  const auth = bound ? null : eventsAuth(env);
  if (!bound && !auth) return { ok: false, ...refuse("socialevents.no_service_password") };
  try {
    const init = {
      method: "POST",
      headers: { ...(auth ? { Authorization: auth } : {}), "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    };
    const res = bound ? await bound.fetch(`${goUrl}${path}`, init) : await fetchImpl(`${goUrl}${path}`, init);
    return res.ok
      ? { ok: true, status: res.status }
      : { ok: false, status: res.status, ...refuse("socialevents.go_answered", { status: res.status }) };
  } catch (err) {
    return {
      ok: false,
      ...refuse("socialevents.go_unreachable", { message: String(err.message || err).slice(0, 120) }),
    };
  }
}

const pendingOf = async (kv) => (await kv.get(PENDING_KEY)) || [];

/** Поставить события в очередь отправки (повтор того же сеть+id очередь не растит). */
export async function queueFresh(kv, events, now = Date.now()) {
  if (!events.length) return;
  const pending = await pendingOf(kv);
  const have = new Set(pending.map((e) => `${e.network}:${e.id}`));
  const add = events
    .filter((e) => !have.has(`${e.network}:${e.id}`))
    .map((e) => ({ ...e, queued_at: new Date(now).toISOString() }));
  if (add.length) await kv.put(PENDING_KEY, [...pending, ...add]);
}

/**
 * Отправить очередь в go: каждое событие — отдельный POST /api/signals; снимается только после ответа 2xx.
 * `skip` — ключи, которые этот запуск уже пробовал (повторять в тот же запуск нечего). Возвращает { sent, failed, errors, tried };
 * errors: [{ event: "<network> <id>", error, params }] — the refusal as a code; index.mjs writes the line of the journal.
 */
export async function flushFresh(env, kv, { fetchImpl, goUrl, skip = new Set(), now = Date.now() } = {}) {
  const pending = await pendingOf(kv);
  if (!pending.length) return { sent: 0, failed: 0, errors: [], tried: new Set() };
  const keep = [],
    errors = [],
    tried = new Set();
  let sent = 0;
  for (const e of pending) {
    const key = `${e.network}:${e.id}`;
    // слишком старое — не отправляем и из очереди убираем (go давно недоступен: ролик уже не «свежий»)
    if (e.published_at && now - Date.parse(e.published_at) > MAX_AGE_MS) continue;
    if (e.queued_at && now - Date.parse(e.queued_at) > MAX_AGE_MS) continue;
    if (skip.has(key)) {
      keep.push(e);
      continue;
    }
    tried.add(key);
    const { queued_at, ...payload } = e;
    const r = await callGo(env, "/api/signals", { event: "video_fresh", payload }, { fetchImpl, goUrl });
    if (r.ok) sent++;
    else {
      keep.push(e);
      errors.push({ event: `${e.network} ${e.id}`, error: r.error, ...(r.params ? { params: r.params } : {}) });
    }
  }
  if (keep.length !== pending.length) await kv.put(PENDING_KEY, keep);
  return { sent, failed: errors.length, errors, tried };
}

/** Контроль go: «через 10 минут поста в TG нет». Вызывается кроном после freshCheck. */
export const tickEvents = (env, opts) => callGo(env, "/api/signals/tick", {}, opts);

/** Ошибку отправки — в журнал один раз, пока текст не изменится (go ещё не выкачен: 404 каждые пять минут журнал не заполнит). */
export async function shouldLogError(kv, error) {
  const last = await kv.get(LAST_ERROR_KEY);
  if (!error) {
    if (last) await kv.put(LAST_ERROR_KEY, "");
    return false;
  }
  if (last === error) return false;
  await kv.put(LAST_ERROR_KEY, error);
  return true;
}
