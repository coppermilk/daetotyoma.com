// Карта админки: шесть разделов, у каждой страницы ровно один раздел и один адрес (docs/ADMIN.md, «Разделы»).
// Меню строится от задач Тёмы («что мне делать», «что опубликовать», «как идут дела», «что сделала команда», «что сломалось»),
// а не от реестра команд: реестр остаётся агентам (functions/_lib/commands.mjs). Отсюда берут адреса шапка (html.mjs), поиск
// (search.mjs), карта переезда со старых адресов (moved() ниже) и тест маршрутов (tests/admin-routes.test.mjs).
// Новая страница = строка здесь + маршрут в роутере; ссылку на страницу админки в коде брать через href(id), не строкой.
// Этап 1 плана рефакторинга: меню новое, адреса пока прежние (страницы «Команды» различает ?view=, поэтому отрисовщики
// передают в шапку id страницы, а не адрес); новые адреса и редиректы — этап 2.

/** Разделы и их страницы. id страницы — «раздел.страница»; was — прежние названия (подсказки поиска и «(бывш. …)» в меню). */
export const SECTIONS = [
  { id: "today", name: "Сегодня", pages: [
    { id: "today", name: "Сегодня", href: "/admin/overview/", was: ["Обзор"] },
  ] },
  { id: "video", name: "Видео", pages: [
    { id: "video", name: "Видео", href: "/admin/analytics/videos/", was: ["Ролики", "Скетчи"] },
  ] },
  { id: "publish", name: "Публикации", pages: [
    { id: "publish.queue", name: "Очередь", href: "/admin/autopost/", was: ["Автопостинг"] },
    { id: "publish.telegram", name: "Telegram", href: "/admin/feeds/posts/", was: ["Посты"] },
    { id: "publish.channel-edits", name: "Правки канала", href: "/admin/tgedit/", was: ["tgedit"] },
  ] },
  { id: "analytics", name: "Аналитика", pages: [
    { id: "analytics.growth", name: "Рост", href: "/admin/analytics/" },
    { id: "analytics.audience", name: "Аудитория", href: "/admin/analytics/audience/" },
    { id: "analytics.site", name: "Сайт", href: "/admin/analytics/site/" },
    { id: "analytics.links", name: "Ссылки", href: "/admin/analytics/links/" },
  ] },
  { id: "team", name: "Команда", pages: [
    { id: "team.board", name: "Доска", href: "/admin/dashboard/", was: ["Архив", "Заявки", "Инструменты"] },
    { id: "team.staff", name: "Штат", href: "/admin/dashboard?view=staff" },
    { id: "team.activity", name: "Активность", href: "/admin/dashboard?view=time", was: ["Табель", "Время"] },
    { id: "team.access", name: "Доступы", href: "/admin/dashboard?view=access" },
    { id: "team.rules", name: "Правила", href: "/admin/rules/", was: ["Регламент"] },
  ] },
  { id: "system", name: "Система", pages: [
    { id: "system.connections", name: "Подключения", href: "/admin/feeds/connections/" },
    { id: "system.data", name: "Источники данных", href: "/admin/feeds/", was: ["Фиды"] },
    { id: "system.log", name: "Журнал", href: "/admin/feeds/log/" },
    { id: "system.versions", name: "Версии", href: "/admin/versions/" },
    { id: "system.site-pages", name: "Страницы сайта", href: "/admin/pages/" },
    { id: "system.usage", name: "Использование", href: "/admin/dashboard?view=usage", was: ["Вызовы"] },
    { id: "system.docs", name: "Документация", href: "/admin/docs/" },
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
