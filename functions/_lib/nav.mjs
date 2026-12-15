// The admin map: five sections and 15 pages, each page has exactly one section and one address (docs/ADMIN.md, «Разделы»). Three
// rules: one entity — one place (everything about agents in Team, everything about networks in Connections), sections stand in the
// order Tyoma chose (Content first, before Today), developer diagnostics are removed from daily pages. The menu is built from Tyoma's
// tasks, not from the command registry: the registry stays for agents (functions/_lib/commands.mjs). Addresses are taken from here by
// the header (html.mjs), search (search.mjs), the map of moves from old addresses (moved() below) and the route test
// (tests/admin-routes.test.mjs). A new page = a line here + a route in the router; a link to an admin page in code goes through
// href(id), not a string. Addresses look like /admin/<section>/<page>/; former addresses answer with a redirect — moved() below.
// Machine addresses (/admin/api/…, POST writes /admin/dashboard…, PUT /admin/versions/<project>, sign-in) do not move: do not break them.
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

/** Sections and their pages. A page id is «section.page»; was — former names and pages merged here: search hints only.
 *  @type {Array<{ id: string, name?: string, pages: Array<{ id: string, href: string, name?: string, was?: string[] }> }>} */
export const SECTIONS = /* @__PURE__ */ withNames([
  {
    id: "content",
    pages: [
      {
        id: "content.plan",
        href: "/admin/content/plan/",
        was: ["План", "Бумажки", "Темы роликов", "Листы"],
      }, // the first page of the first section: the admin opens on it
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

/** Pages inside menu pages — they have their own address but no menu item: opened by a button or link from the host page. */
export const SUBPAGES = {
  "team.commands.access": "/admin/team/commands/access/", // rights matrix: rights are shown in a command's row, the matrix opens by a button
  "team.docs.start": "/admin/team/docs/start/", // what an agent gets at launch (formerly «Rules»)
  "team.docs.competitors": "/admin/team/docs/competitors/",
  "content.video.posts": "/admin/content/video/posts/", // ready channel posts by sketch (formerly «Telegram»)
  "settings.connections.sources": "/admin/settings/connections/sources/", // «where it comes from» chains (formerly «Data sources»)
};

/** @returns {Record<string, string>} */
const subpageNames = () =>
  Object.defineProperties(
    {},
    Object.fromEntries(Object.keys(SUBPAGES).map((id) => [id, { get: () => navName(id), enumerable: true }])),
  );
/** How a page inside an item is named in links («У команды есть своя страница: …»). */
export const SUBPAGE_NAMES = /* @__PURE__ */ subpageNames();

export const PAGES = /* @__PURE__ */ SECTIONS.flatMap((s) => s.pages.map((p) => named({ ...p, section: s.id })));
/** @typedef {{ id: string, href: string, name: string, section: string, was?: string[], sub?: boolean }} Page  A map page: sub — a page inside an item. */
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
/** The first screen: the logo and /admin/ lead here. */
export const HOME = /* @__PURE__ */ firstPage(SECTIONS);
/** Phone bottom bar: three sections and «More», in the same order as the top menu — Content, Today, Team (Team and Today get most of
 *  the opens). The set is revisited by the usage log. */
export const BAR = ["content", "today", "team"];

/** Page address by id; an unknown id is an error at once, not a broken link on the page. */
export function href(id) {
  const p = BY_ID.get(id);
  if (!p) throw new Error(`nav: нет страницы «${id}»`);
  return p.href;
}
const norm = (p) =>
  (String(p || "")
    .split(/[?#]/)[0]
    .replace(/\/+$/, "") || "/") + "/";
/** A page by id or address: for an address — the longest matching prefix (detail pages — /admin/video/<id>/, a link, a role — belong
 *  to their list); what is not recognised — the first screen. /developers/ is the public copy of the documentation.
 *  @returns {Page | null} */
export function pageOf(current) {
  if (BY_ID.has(current)) return BY_ID.get(current);
  if (current === "search") return null; // a page outside the sections: nothing is highlighted in the menu
  const cur = norm(current);
  if (cur.startsWith("/developers/")) return BY_ID.get("team.docs");
  // task and note threads live under the board; writes and machine formats are at the former /admin/dashboard…
  if (cur.startsWith("/admin/dashboard/")) return BY_ID.get("team.board");
  return PAGES.filter((p) => cur.startsWith(p.href)).sort((a, b) => b.href.length - a.href.length)[0] || PAGES[0];
}
export const sectionOf = (current) => {
  const found = pageOf(current),
    page = found?.sub ? PAGES.find((p) => found.href.startsWith(p.href)) : found;
  return { section: page ? SECTIONS.find((s) => s.id === page.section) : null, page };
};

// ---------- moves from old addresses ----------

/** Whether the redirect from old addresses is permanent. Until the move is accepted — a temporary 302: browsers remember 301 for long,
 *  and a rollback would become impossible. After acceptance — true (301), a one-line change. */
export const MOVED_PERMANENT = false;
/**
 * Former page addresses → page id (the path tail after /admin, without a trailing «/»). Two generations of addresses: before six
 * sections (/admin/overview, /admin/feeds…) and six sections (/admin/publish/…, /admin/system/…) — both lead to today's pages.
 * A value with «#» is a block anchor on a combined page; «?…» is its view.
 */
export const MOVED_PAGES = {
  // before six sections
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
  // six sections → five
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
/** Former addresses with a tail: [path pattern after /admin, page id, how to build the tail]. Sketch, document, command, project history.
 *  @type {Array<[RegExp, string, (m: RegExpMatchArray) => string]>} */
const MOVED_TAILS = [
  [/^\/video\/([A-Za-z0-9_-]{3,40})$/, "content.video", (m) => `${m[1]}/`],
  [/^\/system\/docs\/([a-z0-9-]{1,60})$/, "team.docs", (m) => `${m[1]}/`],
  [/^\/system\/commands\/([a-z0-9_]+)$/, "team.commands", (m) => `${m[1]}/`],
  [/^\/(?:system\/)?versions\/([a-z0-9][a-z0-9._-]{0,39})$/, "settings.status", (m) => `${m[1]}/`], // GET — project history; PUT and POST — a report (not here)
];
/** Views of the former Team page (/admin/dashboard?view=…) → a page; archive and requests stay board views. */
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
/** Address of a Team view with parameters: viewHref("staff", { role: "ceo" }) → /admin/team/staff/?role=ceo. Archive and requests — ?view=. */
export function viewHref(view, params = {}) {
  const q = new URLSearchParams();
  if (view === "archive" || view === "tools") q.set("view", view);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `${href(MOVED_VIEWS[view] || "team.board")}${s ? `?${s}` : ""}`;
}
/** A role card address is its own page: roleHref("strateg", { tab: "launch" }) → /admin/team/staff/strateg/?tab=launch. */
export function roleHref(id, params = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `${href("team.staff")}${encodeURIComponent(id)}/${s ? `?${s}` : ""}`;
}
/** The task page is under the board. */
export const taskPage = (no) => `${href("team.board")}task/${Number(no)}`;
/** Address from the move map: «id», «id#anchor» or «id?query#anchor» → an address with the query rest and the anchor. */
function target(spec, rest, tail = "") {
  const [, id, query = "", hash = ""] = spec.match(/^([^?#]+)(?:\?([^#]*))?(#.*)?$/);
  const q = new URLSearchParams(query);
  for (const [k, v] of rest) if (!q.has(k)) q.append(k, v);
  const s = q.toString();
  return `${href(id)}${tail}${s ? `?${s}` : ""}${hash}`;
}
/**
 * Where a former page address moved: sub — the path after /admin without a trailing «/», params — the query. null — did not move.
 * Only for a page GET: writes (POST, PUT) and machine formats (.json, .txt, .md, Atom) are not sent here by the router. The query is
 * kept; for /dashboard the view (?view=, the old ?archived=1) decides the page — the function parses it, not a redirects file.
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
    // former views that became blocks: open the block, not a collapsed page
    if (view === "usage") {
      rest.set("calls", "1");
      return `${href("team.commands")}${tail()}#calls`;
    }
    if (view === "time") return `${href("team.spend")}${tail()}#activity`;
    return `${href(MOVED_VIEWS[view])}${tail()}`;
  }
  // a task in the browser: /admin/dashboard/task/N → under the board (a note thread without a task number stays at /admin/dashboard/N)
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
