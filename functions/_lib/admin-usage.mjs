// Журнал использования админки (этап 0 плана рефакторинга, решения Тёмы 01.12.2026): какие страницы открывают, с телефона или с
// компьютера, и сколько минут в день в админке — чтобы нижняя панель телефона и состав меню решались по факту, а «минут в день»
// из метрик плана было чем мерить. Хранилище — KV проекта Pages (ADMIN_KV), ключ на день по Вене, запись живёт 120 дней; воркеры не
// задействованы. Считаются только переходы на страницы (не фоновые запросы и не статика). Личных данных нет: в админку ходит Тёма.
// Читает команда usage (поле admin), показывает «Система» → «Использование».
import { pageOf } from "./nav.mjs";

export const USAGE_PREFIX = "usage:admin:";
export const USAGE_TTL = 120 * 86_400;
const TZ = "Europe/Vienna";
const parts = (ms) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
/** День по Вене (ГГГГ-ММ-ДД) и минута суток 0…1439. */
export const viennaDay = (ms) => { const p = parts(ms); return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) }; };
/** Телефон или компьютер — по User-Agent (планшет считается телефоном: у него та же нижняя панель). */
export const deviceOf = (ua) => (/Mobi|Android|iPhone|iPad|iPod/i.test(String(ua || "")) ? "m" : "d");
/** Ключ страницы для счётчика: id страницы карты разделов; задача, поиск и прочее вне карты — своим словом. */
export function pageKey(path) {
  const p = String(path || "").replace(/\/+$/, "") || "/";
  if (/^\/admin\/dashboard\/(task\/)?\d+/.test(p)) return "task";
  if (p === "/admin/search") return "search";
  return pageOf(`${p}/`)?.id || "other";
}
/** Добавить переход в запись дня: { pages: { id: { d, m } }, minutes: [минуты суток с активностью] }. */
export function addVisit(rec, { key, device, minute }) {
  const next = { pages: { ...(rec?.pages || {}) }, minutes: [...(rec?.minutes || [])] };
  const row = { d: 0, m: 0, ...(next.pages[key] || {}) };
  row[device] += 1;
  next.pages[key] = row;
  if (!next.minutes.includes(minute)) next.minutes.push(minute);
  return next;
}
/** Записать переход на страницу админки. Сбой хранилища страницу не трогает; без KV — тихо ничего. */
export async function noteVisit(env, request, path, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv || request.method !== "GET" || (request.headers.get("sec-fetch-dest") || "document") !== "document") return false;
  try {
    const { day, minute } = viennaDay(now);
    const rec = await kv.get(`${USAGE_PREFIX}${day}`, "json");
    await kv.put(`${USAGE_PREFIX}${day}`, JSON.stringify(addVisit(rec, { key: pageKey(path), device: deviceOf(request.headers.get("user-agent")), minute })), { expirationTtl: USAGE_TTL });
    return true;
  } catch { return false; }
}
/** Сводка за days дней: по дням (переходов, минут с активностью, доля телефона) и по страницам (с компьютера и с телефона). */
export async function readUsage(env, days = 30, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const list = [];
  for (let i = 0; i < days; i++) list.push(viennaDay(now - i * 86_400_000).day);
  const recs = await Promise.all([...new Set(list)].map(async (day) => ({ day, rec: await kv.get(`${USAGE_PREFIX}${day}`, "json").catch(() => null) })));
  return summarize(recs.filter((x) => x.rec), days);
}
export function summarize(recs, days) {
  const pages = new Map();
  const by_day = recs.map(({ day, rec }) => {
    let d = 0, m = 0;
    for (const [key, row] of Object.entries(rec.pages || {})) {
      d += row.d || 0; m += row.m || 0;
      const p = pages.get(key) || { page: key, d: 0, m: 0 };
      p.d += row.d || 0; p.m += row.m || 0;
      pages.set(key, p);
    }
    return { day, views: d + m, desktop: d, phone: m, minutes: (rec.minutes || []).length };
  }).sort((a, b) => (a.day < b.day ? 1 : -1));
  const total = by_day.reduce((s, x) => s + x.views, 0), phone = by_day.reduce((s, x) => s + x.phone, 0);
  return {
    days, days_with_data: by_day.length, views: total, phone, phone_share: total ? Math.round((100 * phone) / total) : null,
    minutes_per_day: by_day.length ? Math.round(by_day.reduce((s, x) => s + x.minutes, 0) / by_day.length) : null,
    by_day, pages: [...pages.values()].map((p) => ({ ...p, n: p.d + p.m })).sort((a, b) => b.n - a.n),
  };
}
