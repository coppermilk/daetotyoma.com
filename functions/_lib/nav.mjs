// Карта админки: шесть разделов, у каждой страницы ровно один раздел и один адрес (docs/ADMIN.md, «Разделы»).
// Меню строится от задач Тёмы («что мне делать», «что опубликовать», «как идут дела», «что сделала команда», «что сломалось»),
// а не от реестра команд: реестр остаётся агентам (functions/_lib/commands.mjs). Отсюда берут адреса шапка (html.mjs), поиск
// (search.mjs), карта переезда со старых адресов (moved() ниже) и тест маршрутов (tests/admin-routes.test.mjs).
// Новая страница = строка здесь + маршрут в роутере; ссылку на страницу админки в коде брать через href(id), не строкой.
// Адреса — вида /admin/<раздел>/<страница>/ (этап 2 плана рефакторинга); прежние адреса отвечают редиректом — moved() ниже.
// Адреса для машин (/admin/api/…, /admin/dashboard/N и /task/N, PUT /admin/versions/<проект>, вход) не переезжают: «Не ломать».

/** Разделы и их страницы. id страницы — «раздел.страница»; was — прежние названия (подсказки поиска и «(бывш. …)» в меню). */
export const SECTIONS = [
  { id: "today", name: "Сегодня", pages: [
    { id: "today", name: "Сегодня", href: "/admin/today/", was: ["Обзор"] },
  ] },
  { id: "video", name: "Видео", pages: [
    { id: "video", name: "Видео", href: "/admin/video/", was: ["Ролики", "Скетчи"] },
  ] },
  { id: "publish", name: "Публикации", pages: [
    { id: "publish.queue", name: "Очередь", href: "/admin/publish/queue/", was: ["Автопостинг"] },
    { id: "publish.telegram", name: "Telegram", href: "/admin/publish/telegram/", was: ["Посты"] },
    { id: "publish.channel-edits", name: "Правки канала", href: "/admin/publish/channel-edits/", was: ["tgedit"] },
  ] },
  { id: "analytics", name: "Аналитика", pages: [
    { id: "analytics.growth", name: "Рост", href: "/admin/analytics/growth/" },
    { id: "analytics.audience", name: "Аудитория", href: "/admin/analytics/audience/" },
    { id: "analytics.site", name: "Сайт", href: "/admin/analytics/site/" },
    { id: "analytics.links", name: "Ссылки", href: "/admin/analytics/links/" },
  ] },
  { id: "team", name: "Команда", pages: [
    { id: "team.board", name: "Доска", href: "/admin/team/board/", was: ["Архив", "Заявки", "Инструменты"] },
    { id: "team.staff", name: "Штат", href: "/admin/team/staff/" },
    { id: "team.activity", name: "Активность", href: "/admin/team/activity/", was: ["Табель", "Время"] },
    { id: "team.access", name: "Доступы", href: "/admin/team/access/" },
    { id: "team.rules", name: "Правила", href: "/admin/team/rules/", was: ["Регламент"] },
  ] },
  { id: "system", name: "Система", pages: [
    { id: "system.connections", name: "Подключения", href: "/admin/system/connections/" },
    { id: "system.data", name: "Источники данных", href: "/admin/system/data/", was: ["Фиды"] },
    { id: "system.log", name: "Журнал", href: "/admin/system/data/log/" },
    { id: "system.versions", name: "Версии", href: "/admin/system/versions/" },
    { id: "system.site-pages", name: "Страницы сайта", href: "/admin/system/site-pages/" },
    { id: "system.usage", name: "Использование", href: "/admin/system/usage/", was: ["Вызовы"] },
    { id: "system.docs", name: "Документация", href: "/admin/system/docs/" },
  ] },
];

export const PAGES = SECTIONS.flatMap((s) => s.pages.map((p) => ({ ...p, section: s.id })));
const BY_ID = new Map(PAGES.map((p) => [p.id, p]));
/** Первый экран: логотип и /admin/ ведут сюда. */
export const HOME = SECTIONS[0].pages[0].href;
/** Нижняя панель телефона: три раздела и «Ещё» (состав — гипотеза плана, пересматривается по журналу использования). */
export const BAR = ["today", "video", "publish"];

/** Адрес страницы по id; незнакомый id — ошибка сразу, а не битая ссылка на странице. */
export function href(id) {
  const p = BY_ID.get(id);
  if (!p) throw new Error(`nav: нет страницы «${id}»`);
  return p.href;
}
const norm = (p) => (String(p || "").split(/[?#]/)[0].replace(/\/+$/, "") || "/") + "/";
/** Страница по id или адресу: адрес — самый длинный подходящий префикс (детальные страницы — /admin/video/<id>/, ссылка, роль —
 *  принадлежат своему списку); что не узнали — первый экран. /developers/ — публичная копия «Документации». */
export function pageOf(current) {
  if (BY_ID.has(current)) return BY_ID.get(current);
  if (current === "search") return null; // страница вне разделов: в меню ничего не подсвечено
  const cur = norm(current);
  if (cur.startsWith("/developers/")) return BY_ID.get("system.docs");
  return PAGES.filter((p) => cur.startsWith(p.href)).sort((a, b) => b.href.length - a.href.length)[0] || PAGES[0];
}
export const sectionOf = (current) => { const page = pageOf(current); return { section: page ? SECTIONS.find((s) => s.id === page.section) : null, page }; };

// ---------- переезд со старых адресов ----------

/** Постоянный ли редирект со старых адресов. Пока переезд не принят — временный 302: браузеры запоминают 301 надолго, и откат стал
 *  бы невозможен. После приёмки этапа 2 контролёром — true (301), меняется одной строкой. */
/** До этого дня (две недели после переезда, план рефакторинга: «Тёма привыкнет к старым названиям») прежнее название страницы
 *  видно в меню в скобках; в поиске прежние названия остаются подсказками и дальше. */
export const WAS_UNTIL = "2026-12-16";
/** Страницы, которые переименованы (а не собраны из нескольких): id → прежнее название в меню. */
export const RENAMED = Object.freeze({ today: "Обзор", video: "Ролики", "publish.queue": "Автопостинг", "publish.telegram": "Посты", "team.activity": "Табель", "team.rules": "Регламент", "system.data": "Фиды", "system.usage": "Вызовы" });
/** Прежнее название страницы для меню — пока не прошли две недели; потом пусто. */
export const wasName = (page, now = Date.now()) => (RENAMED[page?.id] && now < Date.parse(`${WAS_UNTIL}T00:00:00Z`) ? RENAMED[page.id] : "");
export const MOVED_PERMANENT = false;
/** Прежние адреса страниц → id страницы (хвост пути после /admin, без завершающего «/»). */
export const MOVED_PAGES = {
  "/overview": "today", "/autopost": "publish.queue", "/feeds/posts": "publish.telegram", "/tgedit": "publish.channel-edits",
  "/analytics/videos": "video", "/analytics": "analytics.growth", "/rules": "team.rules",
  "/feeds": "system.data", "/feeds/log": "system.log", "/feeds/connections": "system.connections",
  "/versions": "system.versions", "/pages": "system.site-pages", "/docs": "system.docs",
};
/** Виды прежней страницы «Команда» (/admin/dashboard?view=…) → страница; архив и заявки остаются видами доски. */
export const MOVED_VIEWS = { board: "team.board", archive: "team.board", tools: "team.board", staff: "team.staff", time: "team.activity", access: "team.access", usage: "system.usage", rules: "team.rules" };
/** Вид страницы «Команды» по её адресу в карте: team.staff → staff. */
export const VIEW_OF_PAGE = { "team.board": "board", "team.staff": "staff", "team.activity": "time", "team.access": "access", "system.usage": "usage" };
/** Адрес вида «Команды» с параметрами: viewHref("staff", { role: "ceo" }) → /admin/team/staff/?role=ceo. Архив и заявки — ?view=. */
export function viewHref(view, params = {}) {
  const q = new URLSearchParams();
  if (view === "archive" || view === "tools") q.set("view", view);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `${href(MOVED_VIEWS[view] || "team.board")}${s ? `?${s}` : ""}`;
}
/** Адрес карточки роли — своя страница: roleHref("strateg", { tab: "launch" }) → /admin/team/staff/strateg/?tab=launch. */
export function roleHref(id, params = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `${href("team.staff")}${encodeURIComponent(id)}/${s ? `?${s}` : ""}`;
}
/**
 * Куда переехал прежний адрес страницы: sub — путь после /admin без завершающего «/», params — запрос. null — адрес не переезжал.
 * Только для GET страницы: записи (POST, PUT) и форматы для машин (.json, .txt, .md, Atom) роутер сюда не отдаёт. Запрос
 * сохраняется; у /dashboard вид (?view=, старое ?archived=1) решает страницу — это разбирает функция, а не файл редиректов.
 */
export function moved(sub, params = new URLSearchParams()) {
  const rest = new URLSearchParams(params);
  const tail = () => { const s = rest.toString(); return s ? `?${s}` : ""; };
  if (sub === "/dashboard") {
    const view = Object.hasOwn(MOVED_VIEWS, rest.get("view")) ? rest.get("view") : rest.get("archived") === "1" ? "archive" : "board";
    rest.delete("view"); rest.delete("archived");
    if (view === "staff" && /^[a-z][a-z0-9_-]{1,31}$/.test(rest.get("role") || "")) { const id = rest.get("role"); rest.delete("role"); return `${roleHref(id)}${tail()}`; }
    if (view === "archive" || view === "tools") { const q = new URLSearchParams({ view }); for (const [k, v] of rest) q.append(k, v); return `${href("team.board")}?${q}`; }
    return `${href(MOVED_VIEWS[view])}${tail()}`;
  }
  if (Object.hasOwn(MOVED_PAGES, sub)) return `${href(MOVED_PAGES[sub])}${tail()}`;
  const project = sub.match(/^\/versions\/([a-z0-9][a-z0-9._-]{0,39})$/); // история проекта: GET — страница, PUT и POST — отчёт (не сюда)
  if (project) return `${href("system.versions")}${project[1]}/${tail()}`;
  return null;
}
