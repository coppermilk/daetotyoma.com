// «Тёма в админке»: страница админки открыта по паролю — воркер go отмечает last_seen_at у роли-владельца (POST /api/team/presence),
// и isLive (shared/org.mjs) показывает на аватарке админа зелёную точку на те же пять минут, что и у агентов по токену.
// Отмечают переходы на страницу и действия (формы, кнопки доски); фоновые запросы скриптов (граф раз в минуту, статика) — нет:
// открытая и забытая вкладка не держит точку.
import { context } from "./commands.mjs";

const EVERY_MS = 60_000;
let sentAt = 0; // на изолят: воркер отмечает не чаще раза в минуту, лишние вызовы ему не нужны

/** Переход на страницу (Sec-Fetch-Dest: document; браузер без заголовка — как переход) или действие (не GET); не фоновый fetch. */
export function isActivity(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return true;
  return (request.headers.get("sec-fetch-dest") || "document") === "document";
}

/** Отметить присутствие до отрисовки страницы (аватарка админа на ней уже с точкой). Раз в минуту на изолят, ответ воркера ждём не
 *  дольше двух секунд, сбой воркера на страницу не влияет. */
export async function touchAdmin(env, request, now = Date.now()) {
  if (!isActivity(request) || now - sentAt < EVERY_MS) return false;
  sentAt = now;
  await context(env, request)
    .callGo("/api/team/presence", { method: "POST", timeoutMs: 2_000 })
    .catch(() => {});
  return true;
}
