// Журнал использования админки (этап 0 плана рефакторинга, решения Тёмы 01.12.2026): какие страницы открывают, с телефона или с
// компьютера, и сколько минут в день в админке — чтобы нижняя панель телефона и состав меню решались по факту, а «минут в день»
// из метрик плана было чем мерить. Хранилище — KV проекта Pages (ADMIN_KV), ключ на день по Вене, запись живёт 120 дней; воркеры не
// задействованы. Считаются только переходы на страницы (не фоновые запросы и не статика). Личных данных нет: в админку ходит Тёма.
// Читает команда usage (поле admin), показывает «Настройки» → «Состояние» (счётчики) и «Команда» → «Команды» (вызовы).
// Счётчик элементов (просьба Тёмы 08.12.2026: «счётчик в каждую кнопку и каждую ссылку»): скрипт оболочки (public/admin/assets/admin.js)
// шлёт на POST /admin/usage/hit, какие кнопки и ссылки были на открытой странице (показы) и какую нажали. Элемент руками не
// размечается: ключ выводится из вида (ссылка, кнопка, раскрытие), места (шапка, страницы раздела, нижняя панель, окно, страница),
// цели (адрес ссылки или формы — приведён к маршруту, без номеров и имён) и подписи кнопки; атрибут data-u у элемента или его
// контейнера даёт своё имя. Показы и нажатия лежат в двух своих ключах дня, чтобы записи не затирали друг друга и переходы.
import { pageOf, PAGES } from "./nav.mjs";
import { TIME_ZONE } from "../../shared/i18n.mjs";

export const USAGE_PREFIX = "usage:admin:";
export const USAGE_TTL = 120 * 86_400;
const TZ = TIME_ZONE;
const parts = (ms) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
/** День по Вене (ГГГГ-ММ-ДД) и минута суток 0…1439. */
export const viennaDay = (ms) => {
  const p = parts(ms);
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
};
/** Телефон или компьютер — по User-Agent (планшет считается телефоном: у него та же нижняя панель). */
export const deviceOf = (ua) => (/Mobi|Android|iPhone|iPad|iPod/i.test(String(ua || "")) ? "m" : "d");
/** Ключ страницы для счётчика: id страницы карты разделов; задача, поиск и прочее вне карты — своим словом. */
export function pageKey(path) {
  const p = String(path || "").replace(/\/+$/, "") || "/";
  if (/^\/admin\/(dashboard|team\/board)\/(task\/)?\d+/.test(p)) return "task";
  if (p === "/admin/search") return "search";
  const dir = `${p}/`;
  if (dir !== "/admin/" && !PAGES.some((x) => dir.startsWith(x.href)) && !dir.startsWith("/admin/dashboard/"))
    return "other"; // адрес вне карты разделов
  return pageOf(dir)?.id || "other";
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
  if (!kv || request.method !== "GET" || (request.headers.get("sec-fetch-dest") || "document") !== "document")
    return false;
  try {
    const { day, minute } = viennaDay(now);
    const rec = await kv.get(`${USAGE_PREFIX}${day}`, "json");
    await kv.put(
      `${USAGE_PREFIX}${day}`,
      JSON.stringify(
        addVisit(rec, { key: pageKey(path), device: deviceOf(request.headers.get("user-agent")), minute }),
      ),
      { expirationTtl: USAGE_TTL },
    );
    return true;
  } catch {
    return false;
  }
}
/** Сводка за days дней: по дням (переходов, минут с активностью, доля телефона) и по страницам (с компьютера и с телефона). */
export async function readUsage(env, days = 30, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const list = [];
  for (let i = 0; i < days; i++) list.push(viennaDay(now - i * 86_400_000).day);
  const recs = await Promise.all(
    [...new Set(list)].map(async (day) => ({
      day,
      rec: await kv.get(`${USAGE_PREFIX}${day}`, "json").catch(() => null),
    })),
  );
  return summarize(
    recs.filter((x) => x.rec),
    days,
  );
}
export function summarize(recs, days) {
  const pages = new Map();
  const by_day = recs
    .map(({ day, rec }) => {
      let d = 0,
        m = 0;
      for (const [key, row] of Object.entries(rec.pages || {})) {
        d += row.d || 0;
        m += row.m || 0;
        const p = pages.get(key) || { page: key, d: 0, m: 0 };
        p.d += row.d || 0;
        p.m += row.m || 0;
        pages.set(key, p);
      }
      return { day, views: d + m, desktop: d, phone: m, minutes: (rec.minutes || []).length };
    })
    .sort((a, b) => (a.day < b.day ? 1 : -1));
  const total = by_day.reduce((s, x) => s + x.views, 0),
    phone = by_day.reduce((s, x) => s + x.phone, 0);
  return {
    days,
    days_with_data: by_day.length,
    views: total,
    phone,
    phone_share: total ? Math.round((100 * phone) / total) : null,
    minutes_per_day: by_day.length ? Math.round(by_day.reduce((s, x) => s + x.minutes, 0) / by_day.length) : null,
    by_day,
    pages: [...pages.values()].map((p) => ({ ...p, n: p.d + p.m })).sort((a, b) => b.n - a.n),
  };
}

// ---------- элементы: кнопки и ссылки ----------

export const CLICKS_PREFIX = "usage:clicks:";
export const SHOWN_PREFIX = "usage:shown:";
/** Потолки: длина части ключа, сколько разных элементов помнит страница за день (остальное — в «прочее»), элементов в одном сообщении. */
export const PART_MAX = 60,
  KEYS_PER_PAGE = 150,
  HIT_KEYS = 400,
  HIT_BYTES = 64_000;
export const ELEMENTS_LIMIT = 200;
export const KINDS = ["a", "b", "s"]; // ссылка, кнопка, раскрытие (<summary>)
export const ZONES = ["top", "sub", "bar", "pop", "main"]; // шапка, страницы раздела, нижняя панель телефона, окно, сама страница
export const OTHER_KEY = "x|main||прочее";
/** Маршруты с номером, именем или id внутри: счётчику нужен маршрут, а не тысяча адресов. Первое совпадение выигрывает.
 *  @type {Array<[RegExp, string]>} */
const SHAPES = [
  [/^\/admin\/team\/board\/task\/[^/]+/, "/admin/team/board/task/*"],
  [/^\/admin\/dashboard\/task\/[^/]+/, "/admin/dashboard/task/*"],
  [/^\/admin\/dashboard\/(team|wake)\/[^/]+/, "/admin/dashboard/$1/*"],
  [/^\/admin\/dashboard\/\d+/, "/admin/dashboard/*"],
  [/^\/admin\/analytics\/links\/(?!sync$).+?(\/delete)?$/, "/admin/analytics/links/*$1"],
  [/^\/admin\/analytics\/site\/people\/.+/, "/admin/analytics/site/people/*"],
  [/^\/admin\/content\/video\/(?!posts(\/|$)|part\/)[^/]+/, "/admin/content/video/*"],
  [/^\/admin\/team\/docs\/(?!start(\/|$)|competitors(\/|$))[^/]+/, "/admin/team/docs/*"],
  [/^\/admin\/team\/staff\/[^/]+/, "/admin/team/staff/*"],
  [/^\/admin\/settings\/status\/[^/]+/, "/admin/settings/status/*"],
  [/^\/admin\/subtitles\/.+/, "/admin/subtitles/*"],
];
const part = (v) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PART_MAX);
/**
 * Цель элемента → маршрут: «ext:хост» остаётся, у своего адреса номера и имена внутри заменяются на «*» (хвост маршрута — действие —
 * сохраняется: /admin/dashboard/2073/status/done → /admin/dashboard/*\/status/done), запрос и якорь — как прислал скрипт.
 */
export function shapeOf(target) {
  const t = part(target);
  if (!t || t.startsWith("ext:") || !t.startsWith("/")) return t;
  const cut = t.search(/[?#]/),
    path = (cut < 0 ? t : t.slice(0, cut)).replace(/\/+$/, "") || "/",
    tail = cut < 0 ? "" : t.slice(cut);
  for (const [re, to] of SHAPES) {
    const m = path.match(re);
    if (m) return `${path.replace(re, to)}${tail}`.replace(/\/\d+(?=\/|$)/g, "/*").slice(0, PART_MAX);
  }
  return `${path.replace(/\/\d+(?=\/|$)/g, "/*")}${tail}`.slice(0, PART_MAX);
}
/** Сообщение скрипта об элементе («вид|место|цель|подпись») → ключ счётчика; мусор — null. */
export function elementKey(raw) {
  const [kind, zone, target = "", ...label] = String(raw ?? "")
    .slice(0, 400)
    .split("|");
  if (!KINDS.includes(kind) || !ZONES.includes(zone)) return null;
  const key = `${kind}|${zone}|${shapeOf(target)}|${part(label.join(" "))}`;
  return key.endsWith("||") ? null : key; // ни цели, ни подписи — считать нечего
}
export const parseKey = (key) => {
  const [kind, zone, target = "", ...label] = String(key).split("|");
  return { kind, zone, target, label: label.join("|") };
};
/** Ключ в записи страницы: знакомый или новый, пока страница не набрала KEYS_PER_PAGE разных, дальше — «прочее». */
const slot = (row, key) => (key in row || Object.keys(row).length < KEYS_PER_PAGE ? key : OTHER_KEY);
/** Нажатие в запись дня: { страница: { ключ: [с компьютера, с телефона] } }. */
export function addClick(rec, { page, key, device }) {
  const next = { ...(rec || {}) },
    row = { ...(next[page] || {}) },
    k = slot(row, key),
    cell = [...(row[k] || [0, 0])];
  cell[device === "m" ? 1 : 0] += 1;
  row[k] = cell;
  next[page] = row;
  return next;
}
/** Показы в запись дня: { страница: { ключ: сколько раз страница открылась с этим элементом } }; повтор ключа в одном сообщении — один показ. */
export function addShown(rec, { page, keys }) {
  const next = { ...(rec || {}) },
    row = { ...(next[page] || {}) };
  for (const key of new Set(keys)) {
    const k = slot(row, key);
    row[k] = (row[k] || 0) + 1;
  }
  next[page] = row;
  return next;
}
/**
 * Принять сообщение скрипта оболочки: { t: "c", p: путь страницы, k: элемент } — нажатие, { t: "s", p, keys: [элементы] } — показы.
 * Возвращает, сколько элементов учтено; сбой хранилища и мусор — 0, страница этого не замечает.
 */
export async function noteHit(env, request, body, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv || !body || typeof body !== "object") return 0;
  const page = pageKey(String(body.p || "").split(/[?#]/)[0]);
  try {
    const { day } = viennaDay(now);
    if (body.t === "c") {
      const key = elementKey(body.k);
      if (!key) return 0;
      const rec = await kv.get(`${CLICKS_PREFIX}${day}`, "json");
      await kv.put(
        `${CLICKS_PREFIX}${day}`,
        JSON.stringify(addClick(rec, { page, key, device: deviceOf(request.headers.get("user-agent")) })),
        { expirationTtl: USAGE_TTL },
      );
      return 1;
    }
    if (body.t === "s" && Array.isArray(body.keys)) {
      const keys = [...new Set(body.keys.slice(0, HIT_KEYS).map(elementKey).filter(Boolean))];
      if (!keys.length) return 0;
      const rec = await kv.get(`${SHOWN_PREFIX}${day}`, "json");
      await kv.put(`${SHOWN_PREFIX}${day}`, JSON.stringify(addShown(rec, { page, keys })), {
        expirationTtl: USAGE_TTL,
      });
      return keys.length;
    }
  } catch {
    /* счётчик не мешает работе */
  }
  return 0;
}
/**
 * Сводка элементов из записей дней: clicks и shown — [{ day, rec }]. elements — нажатые, частые сверху: { page, kind, zone, target,
 * label, n, d, m, shown }; never — показанные за период, но не нажатые ни разу (shown — сколько раз были на открытой странице).
 */
export function summarizeElements(clicks, shown, days) {
  const all = new Map(),
    at = (page, key) => {
      const id = `${page}\n${key}`;
      if (!all.has(id)) all.set(id, { page, ...parseKey(key), n: 0, d: 0, m: 0, shown: 0 });
      return all.get(id);
    };
  for (const { rec } of clicks)
    for (const [page, row] of Object.entries(rec || {}))
      for (const [key, c] of Object.entries(row || {})) {
        const e = at(page, key);
        e.d += c?.[0] || 0;
        e.m += c?.[1] || 0;
        e.n = e.d + e.m;
      }
  for (const { rec } of shown)
    for (const [page, row] of Object.entries(rec || {}))
      for (const [key, n] of Object.entries(row || {})) at(page, key).shown += n || 0;
  const list = [...all.values()];
  const elements = list
    .filter((e) => e.n)
    .sort((a, b) => b.n - a.n || a.page.localeCompare(b.page) || a.target.localeCompare(b.target));
  const never = list
    .filter((e) => !e.n)
    .sort((a, b) => b.shown - a.shown || a.page.localeCompare(b.page) || a.target.localeCompare(b.target));
  return {
    days,
    days_with_data: new Set([...clicks, ...shown].map((x) => x.day)).size,
    known: list.length,
    clicked: elements.length,
    clicks: elements.reduce((s, e) => s + e.n, 0),
    elements,
    never,
  };
}
/**
 * Кнопки и ссылки админки за days дней: что нажимают и что показывают, но не нажимают. Списки — не длиннее limit строк
 * (сколько всего — clicked и never_total). Без KV — null.
 */
export async function readElements(env, days = 30, now = Date.now(), limit = ELEMENTS_LIMIT) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const dayList = [...new Set(Array.from({ length: days }, (_, i) => viennaDay(now - i * 86_400_000).day))];
  const load = (prefix) =>
    Promise.all(
      dayList.map(async (day) => ({ day, rec: await kv.get(`${prefix}${day}`, "json").catch(() => null) })),
    ).then((l) => l.filter((x) => x.rec));
  const [clicks, shown] = await Promise.all([load(CLICKS_PREFIX), load(SHOWN_PREFIX)]);
  const sum = summarizeElements(clicks, shown, days);
  return {
    ...sum,
    never_total: sum.never.length,
    elements: sum.elements.slice(0, limit),
    never: sum.never.slice(0, limit),
  };
}

// ---------- команды реестра по поверхностям (этап 2 плана реорганизации, 08.12.2026) ----------
// Откуда пришёл вызов команды: форма админки, JSON /admin/api/, страница (её отрисовка), машина (NAS, апплеты IFTTT, открытые фиды).
// Вызовы MCP по-прежнему считает воркер go (mcpcalls.mjs: роли, ошибки, время) — здесь их второй раз не пишем, команда usage
// складывает обе стороны в одну строку «MCP · админка · JSON». Считает run() реестра: он сообщает вызов запросу (note), роутер
// после ответа одним чтением и одной записью сбрасывает всё, что набралось за запрос (flush) — страница, которая зовёт пять
// команд, пишет в хранилище один раз. Запись дня — «прочитать, прибавить, записать»: два запроса в одно мгновение могут дать один.
export const COMMANDS_PREFIX = "usage:cmd:";
/** Поверхности, которые считаем здесь; mcp — в воркере go. Ключ в записи дня — первая буква: f, a, p, m; e — ошибки. */
export const SURFACES = { form: "f", api: "a", page: "p", machine: "m" };
/** Поверхность вызова: mcp (токен роли), api (/admin/api/), form (POST со страницы админки), page (GET страницы), machine (ключи и открытые фиды). */
export function surfaceOf(request, actor = "admin") {
  if (actor === "mcp") return "mcp";
  if (actor !== "admin") return "machine";
  if (/^\/admin\/api(\/|$)/.test(new URL(request.url).pathname)) return "api";
  return request.method === "GET" || request.method === "HEAD" ? "page" : "form";
}
const TALLIES = new WeakMap();
/** Запомнить вызов команды за этот запрос; mcp и сбой счёта — молча мимо. */
export function noteCommand(request, name, surface, ok = true) {
  if (!SURFACES[surface] || !request || typeof request !== "object") return;
  const t = TALLIES.get(request) || new Map();
  const row = t.get(name) || {};
  row[surface] = (row[surface] || 0) + 1;
  if (!ok) row.e = (row.e || 0) + 1;
  t.set(name, row);
  TALLIES.set(request, t);
}
/** Прибавить набранное запросом к записи дня; возвращает, сколько вызовов учтено. Без KV и при сбое — 0. */
export async function flushCommands(env, request, now = Date.now()) {
  const t = TALLIES.get(request),
    kv = env?.ADMIN_KV;
  if (!t || !t.size || !kv) return 0;
  TALLIES.delete(request);
  try {
    const { day } = viennaDay(now);
    const rec = { ...((await kv.get(`${COMMANDS_PREFIX}${day}`, "json")) || {}) };
    let n = 0;
    for (const [name, add] of t) {
      const row = { ...(rec[name] || {}) };
      for (const [k, v] of Object.entries(add)) {
        row[k === "e" ? "e" : SURFACES[k]] = (row[k === "e" ? "e" : SURFACES[k]] || 0) + v;
        if (k !== "e") n += v;
      }
      rec[name] = row;
    }
    await kv.put(`${COMMANDS_PREFIX}${day}`, JSON.stringify(rec), { expirationTtl: USAGE_TTL });
    return n;
  } catch {
    return 0;
  }
}
/** Вызовы команд по поверхностям за days дней: { имя: { form, api, page, machine, errors } }. Без KV — null. */
export async function readCommands(env, days = 30, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const dayList = [...new Set(Array.from({ length: days }, (_, i) => viennaDay(now - i * 86_400_000).day))];
  const recs = await Promise.all(dayList.map((day) => kv.get(`${COMMANDS_PREFIX}${day}`, "json").catch(() => null)));
  const out = {};
  for (const rec of recs)
    for (const [name, r] of Object.entries(rec || {})) {
      const o = out[name] || (out[name] = { form: 0, api: 0, page: 0, machine: 0, errors: 0 });
      o.form += r.f || 0;
      o.api += r.a || 0;
      o.page += r.p || 0;
      o.machine += r.m || 0;
      o.errors += r.e || 0;
    }
  return out;
}
