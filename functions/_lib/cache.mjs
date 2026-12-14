// Короткий кэш команд чтения для страниц админки (план упрощения админки 08.12.2026, шаги 1–3): «Сегодня» собирает десять команд,
// «Очередь» — пять, и секунду ответа дают они, а не сеть. Здесь — три вещи на одном хранилище (Cache API Cloudflare, caches.default):
//  1. свежая копия — ответ команды живёт ttl секунд (30–60): повторное открытие страницы не ходит в воркеры заново;
//  2. последняя удачная копия — если команда не ответила (сервис доски отказал при частых запросах), страница показывает прежний
//     ответ с пометкой «копия от ЧЧ:ММ», а не пустоту; копия хранится сутки (KEEP_S);
//  3. замер — сколько заняла каждая команда и откуда ответ (live · cache · stale), для заголовка Server-Timing.
// Свои записи видны сразу: после любого POST и PUT роутер ставит cookie WRITE_COOKIE со временем записи, и копия, снятая раньше
// этого времени, свежей не считается — «Сделано» на «Сегодня» не покажет задачу ещё раз. Записи агентов (MCP) доходят за ttl.
// Кэш — только представление страниц: MCP, /admin/api/ и формы записи зовут run() напрямую и кэша не видят (правило 11 не тронуто).
// Хранилища нет (тесты, локальный запуск без Cloudflare) — команда просто выполняется.
import { t } from "../../shared/phrases/admin.mjs";

/** Сколько хранится последняя удачная копия, секунд. */
export const KEEP_S = 86_400;
/** Cookie «когда я последний раз что-то записал» (миллисекунды): копии старше не показываются как свежие. */
export const WRITE_COOKIE = "adm_w";
const HOST = "https://admin-cache.invalid/v1/";
const store = () => {
  try {
    return globalThis.caches?.default || null;
  } catch {
    return null;
  }
};
const sorted = (o) =>
  Object.fromEntries(
    Object.entries(o || {})
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
export const cacheKey = (name, input = {}) =>
  `${HOST}${encodeURIComponent(name)}?i=${encodeURIComponent(JSON.stringify(sorted(input)))}`;

/** Время последней своей записи из cookie запроса; нет cookie — 0. */
export function writtenAt(request) {
  const m = String(request?.headers?.get?.("cookie") || "").match(
    new RegExp(`(?:^|;\\s*)${WRITE_COOKIE}=(\\d{10,16})`),
  );
  return m ? Number(m[1]) : 0;
}
/** Заголовок Set-Cookie после записи: живёт столько же, сколько самая долгая свежая копия (десять минут с запасом). */
export const writeCookie = (now = Date.now()) =>
  `${WRITE_COOKIE}=${now}; Path=/admin; Max-Age=600; HttpOnly; Secure; SameSite=Lax`;

async function readCopy(key) {
  const c = store();
  if (!c) return null;
  try {
    const hit = await c.match(new Request(key));
    const j = hit ? await hit.json() : null;
    return j && Number.isFinite(j.at) && j.r ? j : null;
  } catch {
    return null;
  }
}
async function writeCopy(key, copy, keep) {
  const c = store();
  if (!c) return;
  try {
    await c.put(
      new Request(key),
      new Response(JSON.stringify(copy), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${keep}` },
      }),
    );
  } catch {
    /* кэш — ускорение, а не обязанность */
  }
}
/**
 * Команда чтения через кэш: run — исполнитель реестра (commands.mjs → run), ttl — сколько секунд копия свежая, fresh — не читать
 * копию (кнопка «Обновить сейчас»). Ответ — тот же { ok, data, error, summary } плюс cache: { from: "live" | "cache" | "stale", at }.
 * Команда не ответила, а копия есть — ответ ok с прежними данными и cache.from = "stale", cache.error — причина словами.
 */
export async function cachedRun(
  run,
  name,
  ctx,
  input = {},
  { ttl = 45, keep = KEEP_S, fresh = false, now = Date.now() } = {},
) {
  const key = cacheKey(name, input),
    started = Date.now();
  const note = (from) => {
    ctx?.timings?.push({ name, ms: Date.now() - started, from });
  };
  const copy = await readCopy(key);
  if (!fresh && copy && now - copy.at < ttl * 1000 && copy.at > (ctx?.freshAfter || 0)) {
    note("cache");
    return { ...copy.r, cache: { from: "cache", at: copy.at } };
  }
  const r = await run(name, ctx, input);
  if (r?.ok) {
    note("live");
    await writeCopy(key, { at: now, r: { ok: true, data: r.data, summary: r.summary || "" } }, keep);
    return { ...r, cache: { from: "live", at: now } };
  }
  if (copy && now - copy.at < keep * 1000) {
    note("stale");
    return { ...copy.r, cache: { from: "stale", at: copy.at, error: r?.error || t("usage.noAnswer") } };
  }
  note("fail");
  return r;
}

/** Замерить часть страницы, которая не команда (снимок сборки, отметки KV): то же попадёт в Server-Timing. */
export async function timed(ctx, name, promise) {
  const started = Date.now();
  try {
    return await promise;
  } finally {
    ctx?.timings?.push({ name, ms: Date.now() - started, from: "live" });
  }
}

/** Значение заголовка Server-Timing из замеров контекста: «board;dur=12;desc="cache", team;dur=230;desc="live", total;dur=260». */
export function serverTiming(ctx, started = 0) {
  const parts = (ctx?.timings || []).map(
    (t) => `${String(t.name).replace(/[^a-z0-9_-]/gi, "_")};dur=${Math.max(0, Math.round(t.ms))};desc="${t.from}"`,
  );
  if (started) parts.push(`total;dur=${Math.max(0, Date.now() - started)}`);
  return parts.join(", ");
}
