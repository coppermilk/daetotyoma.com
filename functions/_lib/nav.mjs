// Карта админки: пять разделов и 15 страниц, у каждой страницы ровно один раздел и один адрес (docs/ADMIN.md, «Разделы»; план упрощения
// админки 08.12.2026, шаг 8: было шесть разделов и 25 страниц). Три правила: одна сущность — одно место (всё про агентов — в «Команде»,
// всё про сети — в «Подключениях»), разделы стоят в порядке, который выбрал Тёма (с 11.12.2026 «Контент» первым — до «Сегодня»), диагностика для разработчика убрана с ежедневных
// страниц. Меню строится от задач Тёмы, а не от реестра команд: реестр остаётся агентам (functions/_lib/commands.mjs). Отсюда берут
// адреса шапка (html.mjs), поиск (search.mjs), карта переезда со старых адресов (moved() ниже) и тест маршрутов
// (tests/admin-routes.test.mjs). Новая страница = строка здесь + маршрут в роутере; ссылку на страницу админки в коде брать через
// href(id), не строкой. Адреса — вида /admin/<раздел>/<страница>/; прежние адреса отвечают редиректом — moved() ниже.
// Адреса для машин (/admin/api/…, записи POST /admin/dashboard…, PUT /admin/versions/<проект>, вход) не переезжают: «Не ломать».
// The names of sections and pages are phrases of shared/phrases/<language>/admin/nav.mjs by id: `name` reads the phrase in the
// language of the request each time it is asked for.
import { t } from "../../shared/phrases/admin.mjs";

/** The name of a section or a page by its id, in the language of the request. */
export const navName = (id) => t(`nav.${id}`);
/** A section or a page with its name read from the catalog each time it is asked for.
 *  @template {{ id: string }} T @param {T} o @returns {T & { name: string }} */
const named = (o) =>
  /** @type {T & { name: string }} */ (
    Object.defineProperty(o, "name", { get: () => navName(o.id), enumerable: true, configurable: true })
  );

/** Sections and their pages, each with its name read from the catalog. A function, so a bundle that takes one export of a
 *  module importing this one (the MCP windows take ARROW from html.mjs) can leave the map and the catalogs out.
 *  @template {Array<{ id: string, pages: Array<{ id: string }> }>} T @param {T} sections @returns {T} */
function withNames(sections) {
  for (const s of sections) for (const p of [s, ...s.pages]) named(p);
  return sections;
}

/** Разделы и их страницы. id страницы — «раздел.страница»; was — прежние названия и слитые сюда страницы: только подсказки поиска.
 *  @type {Array<{ id: string, name?: string, pages: Array<{ id: string, href: string, name?: string, was?: string[] }> }>} */
export const SECTIONS = /* @__PURE__ */ withNames([
  {
    id: "content",
    pages: [
      {
        id: "content.plan",
        href: "/admin/content/plan/",
        was: ["План", "Бумажки", "Темы роликов", "Листы"],
      }, // первая страница первого раздела: админка открывается на ней (решение Тёмы 11.12.2026)
      {
        id: "content.video",
        href: "/admin/content/video/",
        was: ["Ролики", "Скетчи", "Telegram", "Посты"],
      },
      { id: "content.queue", href: "/admin/content/queue/", was: ["Автопостинг", "Публикации"] },
    ],
  },
  { id: "today", pages: [{ id: "today", href: "/admin/today/", was: ["Обзор"] }] },
  {
    id: "team",
    pages: [
      {
        id: "team.board",
        href: "/admin/team/board/",
        was: ["Архив", "Заявки", "Инструменты", "Задача"],
      },
      { id: "team.staff", href: "/admin/team/staff/" },
      {
        id: "team.spend",
        href: "/admin/team/spend/",
        was: ["Токены", "Активность", "Стоп запусков", "Табель", "Время", "Лимит", "Лимит Claude", "Отключить всех"],
      },
      {
        id: "team.docs",
        href: "/admin/team/docs/",
        was: ["Документация", "Правила", "Регламент", "Конкуренты", "Скиллы"],
      },
      {
        id: "team.commands",
        href: "/admin/team/commands/",
        was: ["Доступы", "Права", "API", "MCP", "Реестр", "Использование", "Вызовы"],
      },
    ],
  },
  {
    id: "analytics",
    pages: [
      { id: "analytics.growth", href: "/admin/analytics/growth/", was: ["Аудитория"] },
      { id: "analytics.site", href: "/admin/analytics/site/" },
      { id: "analytics.links", href: "/admin/analytics/links/" },
    ],
  },
  {
    id: "settings",
    pages: [
      {
        id: "settings.connections",
        href: "/admin/settings/connections/",
        was: ["Источники данных", "Фиды", "Подхват с Диска", "Публикация в сети"],
      },
      {
        id: "settings.status",
        href: "/admin/settings/status/",
        was: ["Версии", "Журнал", "Правки канала", "tgedit", "Система"],
      },
      { id: "settings.site-pages", href: "/admin/settings/site-pages/" },
    ],
  },
]);

/** Страницы внутри страниц меню — у них свой адрес, но не свой пункт: открываются кнопкой или ссылкой со страницы-хозяина. */
export const SUBPAGES = {
  "team.commands.access": "/admin/team/commands/access/", // матрица прав: «права показаны в строке команды, матрица открывается по кнопке»
  "team.docs.start": "/admin/team/docs/start/", // что получает агент при запуске (бывш. «Правила»)
  "team.docs.competitors": "/admin/team/docs/competitors/",
  "content.video.posts": "/admin/content/video/posts/", // готовые посты канала по скетчам (бывш. «Telegram»)
  "settings.connections.sources": "/admin/settings/connections/sources/", // цепочки «откуда берётся» (бывш. «Источники данных»)
};

/** @returns {Record<string, string>} */
const subpageNames = () =>
  Object.defineProperties(
    {},
    Object.fromEntries(Object.keys(SUBPAGES).map((id) => [id, { get: () => navName(id), enumerable: true }])),
  );
/** Как страница внутри пункта называется в ссылках («У команды есть своя страница: …»). */
export const SUBPAGE_NAMES = /* @__PURE__ */ subpageNames();

export const PAGES = /* @__PURE__ */ SECTIONS.flatMap((s) => s.pages.map((p) => named({ ...p, section: s.id })));
/** @typedef {{ id: string, href: string, name: string, section: string, was?: string[], sub?: boolean }} Page  Страница карты: sub — страница внутри пункта. */
/** Every page of the map by id: the pages of the menu and the pages inside them. @returns {Map<string, Page>} */
function pagesById() {
  /** @type {Map<string, Page>} */
  const byId = new Map(PAGES.map((p) => [p.id, p]));
  for (const [id, to] of Object.entries(SUBPAGES)) {
    const host = PAGES.find((p) => to.startsWith(p.href));
    byId.set(id, {
      id,
      href: to,
      get name() {
        return host.name;
      },
      section: id.split(".")[0],
      sub: true,
    });
  }
  return byId;
}
const BY_ID = /* @__PURE__ */ pagesById();
const firstPage = (sections) => sections[0].pages[0].href;
/** Первый экран: логотип и /admin/ ведут сюда. */
export const HOME = /* @__PURE__ */ firstPage(SECTIONS);
/** Нижняя панель телефона: три раздела и «Ещё», в том же порядке, что и верхнее меню — «Контент», «Сегодня», «Команда» («Контент»
 *  первым — решение Тёмы 11.12.2026; за 7 дней журнала «Команда» и «Сегодня» дали 71% открытий, аудит 08.12.2026, с телефона идёт 28%
 *  открытий). Состав пересматривается по журналу использования. */
export const BAR = ["content", "today", "team"];

/** Адрес страницы по id; незнакомый id — ошибка сразу, а не битая ссылка на странице. */
export function href(id) {
  const p = BY_ID.get(id);
  if (!p) throw new Error(`nav: нет страницы «${id}»`);
  return p.href;
}
const norm = (p) =>
  (String(p || "")
    .split(/[?#]/)[0]
    .replace(/\/+$/, "") || "/") + "/";
/** Страница по id или адресу: адрес — самый длинный подходящий префикс (детальные страницы — /admin/video/<id>/, ссылка, роль —
 *  принадлежат своему списку); что не узнали — первый экран. /developers/ — публичная копия «Документации».
 *  @returns {Page | null} */
export function pageOf(current) {
  if (BY_ID.has(current)) return BY_ID.get(current);
  if (current === "search") return null; // страница вне разделов: в меню ничего не подсвечено
  const cur = norm(current);
  if (cur.startsWith("/developers/")) return BY_ID.get("team.docs");
  // тред задачи и заметки живёт под доской; записи и форматы для машин — на прежнем /admin/dashboard…
  if (cur.startsWith("/admin/dashboard/")) return BY_ID.get("team.board");
  return PAGES.filter((p) => cur.startsWith(p.href)).sort((a, b) => b.href.length - a.href.length)[0] || PAGES[0];
}
export const sectionOf = (current) => {
  const found = pageOf(current),
    page = found?.sub ? PAGES.find((p) => found.href.startsWith(p.href)) : found;
  return { section: page ? SECTIONS.find((s) => s.id === page.section) : null, page };
};

// ---------- переезд со старых адресов ----------

/** Постоянный ли редирект со старых адресов. Пока переезд не принят — временный 302: браузеры запоминают 301 надолго, и откат стал
 *  бы невозможен. После приёмки шага 8 — true (301), меняется одной строкой. */
export const MOVED_PERMANENT = false;
/**
 * Прежние адреса страниц → id страницы (хвост пути после /admin, без завершающего «/»). Два поколения адресов: до шести разделов
 * (/admin/overview, /admin/feeds…) и шесть разделов 01.12.2026 (/admin/publish/…, /admin/system/…) — оба ведут в сегодняшние 14 страниц.
 * Значение со «#» — якорь блока на объединённой странице; «?…» — её вид.
 */
export const MOVED_PAGES = {
  // до шести разделов
  "/overview": "today",
  "/autopost": "content.queue",
  "/feeds/posts": "content.video.posts",
  "/tgedit": "settings.status?log=edits#log",
  "/analytics/videos": "content.video",
  "/analytics": "analytics.growth",
  "/rules": "team.docs.start",
  "/feeds": "settings.connections.sources",
  "/feeds/log": "settings.status#log",
  "/feeds/connections": "settings.connections",
  "/versions": "settings.status",
  "/pages": "settings.site-pages",
  "/docs": "team.docs",
  // шесть разделов (01.12.2026) → пять (08.12.2026)
  "/video": "content.video",
  "/publish/queue": "content.queue",
  "/publish/telegram": "content.video.posts",
  "/publish/channel-edits": "settings.status?log=edits#log",
  "/analytics/audience": "analytics.growth#audience",
  "/analytics/competitors": "team.docs.competitors",
  "/team/activity": "team.spend#activity",
  "/team/limit": "team.spend#limit",
  "/team/access": "team.commands.access",
  "/team/rules": "team.docs.start",
  "/system/connections": "settings.connections",
  "/system/data": "settings.connections.sources",
  "/system/data/log": "settings.status#log",
  "/system/versions": "settings.status",
  "/system/site-pages": "settings.site-pages",
  "/system/commands": "team.commands",
  "/system/usage": "settings.status?dev=1#usage",
  "/system/tokens": "team.spend#tokens",
  "/system/docs": "team.docs",
};
/** Прежние адреса с хвостом: [образец пути после /admin, id страницы, как собрать хвост]. Скетч, документ, команда, история проекта.
 *  @type {Array<[RegExp, string, (m: RegExpMatchArray) => string]>} */
const MOVED_TAILS = [
  [/^\/video\/([A-Za-z0-9_-]{3,40})$/, "content.video", (m) => `${m[1]}/`],
  [/^\/system\/docs\/([a-z0-9-]{1,60})$/, "team.docs", (m) => `${m[1]}/`],
  [/^\/system\/commands\/([a-z0-9_]+)$/, "team.commands", (m) => `${m[1]}/`],
  [/^\/(?:system\/)?versions\/([a-z0-9][a-z0-9._-]{0,39})$/, "settings.status", (m) => `${m[1]}/`], // GET — история проекта; PUT и POST — отчёт (не сюда)
];
/** Виды прежней страницы «Команда» (/admin/dashboard?view=…) → страница; архив и заявки остаются видами доски. */
export const MOVED_VIEWS = {
  board: "team.board",
  archive: "team.board",
  tools: "team.board",
  staff: "team.staff",
  time: "team.spend",
  access: "team.commands.access",
  usage: "team.commands",
  rules: "team.docs.start",
};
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
/** Страница задачи — под доской (шаг 8: «задача переезжает с /admin/dashboard/task/ под /admin/team/board/»). */
export const taskPage = (no) => `${href("team.board")}task/${Number(no)}`;
/** Адрес из карты переезда: «id», «id#якорь» или «id?запрос#якорь» → адрес с запросом rest и якорем. */
function target(spec, rest, tail = "") {
  const [, id, query = "", hash = ""] = spec.match(/^([^?#]+)(?:\?([^#]*))?(#.*)?$/);
  const q = new URLSearchParams(query);
  for (const [k, v] of rest) if (!q.has(k)) q.append(k, v);
  const s = q.toString();
  return `${href(id)}${tail}${s ? `?${s}` : ""}${hash}`;
}
/**
 * Куда переехал прежний адрес страницы: sub — путь после /admin без завершающего «/», params — запрос. null — адрес не переезжал.
 * Только для GET страницы: записи (POST, PUT) и форматы для машин (.json, .txt, .md, Atom) роутер сюда не отдаёт. Запрос
 * сохраняется; у /dashboard вид (?view=, старое ?archived=1) решает страницу — это разбирает функция, а не файл редиректов.
 */
export function moved(sub, params = new URLSearchParams()) {
  const rest = new URLSearchParams(params);
  if (sub === "/dashboard") {
    const view = Object.hasOwn(MOVED_VIEWS, rest.get("view"))
      ? rest.get("view")
      : rest.get("archived") === "1"
        ? "archive"
        : "board";
    rest.delete("view");
    rest.delete("archived");
    const tail = () => {
      const s = rest.toString();
      return s ? `?${s}` : "";
    };
    if (view === "staff" && /^[a-z][a-z0-9_-]{1,31}$/.test(rest.get("role") || "")) {
      const id = rest.get("role");
      rest.delete("role");
      return `${roleHref(id)}${tail()}`;
    }
    if (view === "archive" || view === "tools") {
      const q = new URLSearchParams({ view });
      for (const [k, v] of rest) q.append(k, v);
      return `${href("team.board")}?${q}`;
    }
    // прежние виды, ставшие блоками: открыть блок, а не свёрнутую страницу
    if (view === "usage") {
      rest.set("calls", "1");
      return `${href("team.commands")}${tail()}#calls`;
    }
    if (view === "time") return `${href("team.spend")}${tail()}#activity`;
    return `${href(MOVED_VIEWS[view])}${tail()}`;
  }
  // задача в браузере: /admin/dashboard/task/N → под доску (тред заметки без номера задачи остаётся на /admin/dashboard/N)
  const task = sub.match(/^\/dashboard\/task\/(\d{1,9})$/);
  if (task) {
    const s = rest.toString();
    return `${taskPage(task[1])}${s ? `?${s}` : ""}`;
  }
  if (Object.hasOwn(MOVED_PAGES, sub)) return target(MOVED_PAGES[sub], rest);
  for (const [re, id, tail] of MOVED_TAILS) {
    const m = sub.match(re);
    if (m) return target(id, rest, tail(m));
  }
  return null;
}
