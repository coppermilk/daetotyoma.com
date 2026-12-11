// Страницы сайта в меню и переключатель «показывать страницу» (задача №323, слова Тёмы в №276) — один список для меню сайта
// (src/lib/nav.ts), функций Pages (functions/_middleware.js, команды site_pages / site_page в реестре) и тестов.
// Скрытые страницы — список путей в KV ADMIN_KV под ключом HIDDEN_KEY; пишет его только команда site_page (Тёма), читает middleware:
// скрытая страница отдаёт 404, её пункт меню (атрибут data-page) вырезается из HTML, а адрес — из sitemap. Сборка не нужна.
import { LINKS_URL, DONATE_URL } from "./site.mjs";

export const DONATE_PATH = "/donate/";
/** Ключ списка скрытых страниц в KV ADMIN_KV (JSON-массив путей вида "/events/"). */
export const HIDDEN_KEY = "site:hidden-pages";

/** Все страницы, которые знает переключатель «показывать страницу» (админка, команды site_pages / site_page), в порядке разделов;
 *  fixed — страницы, которые не скрываются (главная; «Ссылки» живут на своём поддомене). Это не меню сайта: меню — MENU ниже.
 *  «Контакты» — последняя, «Поддержать» перед ней (слова Тёмы 07.12.2026). «Поддержать» — только когда в data/links.json есть ссылка Revolut
 *  (donate.revolut): нет ссылки — нет страницы и пункта. */
export const PAGES = Object.freeze([
  { href: "/", label: "Главная", fixed: true },
  { href: "/content/", label: "Скетчи" },
  { href: "/collabs/", label: "Брендам" },
  { href: "/acting/", label: "Актёрство" },
  { href: "/premieres/", label: "Премьеры" },
  { href: "/events/", label: "Ивенты" },
  { href: "/about/", label: "Обо мне" },
  { href: "/backstage/", label: "За кадром" },
  { href: LINKS_URL, label: "Ссылки", fixed: true },
  ...(DONATE_URL ? [{ href: DONATE_PATH, label: "Поддержать" }] : []),
  { href: "/contact/", label: "Контакты" },
]);

/** Меню сайта — пять пунктов (аудит 09.12.2026: десять пунктов в два ряда прятали главное). Пункт подсвечен на любой странице своего
 *  раздела (section: путь страницы и всё под ним). «Ссылки» и «Поддержать» — в подвале, язык — переключатель RU · EN · DE в шапке. */
export const MENU = Object.freeze([
  { href: "/content/", label: "Скетчи", section: ["/content/", "/series/"] },
  { href: "/collabs/", label: "Брендам", section: ["/collabs/"] },
  { href: "/acting/", label: "Актёр", section: ["/acting/", "/premieres/", "/events/"] },
  { href: "/about/", label: "Обо мне", section: ["/about/", "/backstage/"] },
  { href: "/contact/", label: "Контакты", section: ["/contact/"] },
]);

/** Страницы внутри раздела меню: ряд вкладок над заголовком (ключ — href пункта MENU). Страницы остались на своих адресах. */
export const TABS = Object.freeze({
  "/acting/": Object.freeze([
    { href: "/acting/", label: "Актёрство" },
    { href: "/premieres/", label: "Премьеры" },
    { href: "/events/", label: "Ивенты" },
  ]),
  "/about/": Object.freeze([
    { href: "/about/", label: "Обо мне" },
    { href: "/backstage/", label: "За кадром" },
  ]),
});

/** Языки сайта для переключателя в шапке: страницы-представительства на английском и немецком (src/lib/mediakit.ts → LANGUAGE_PAGES). */
export const LANGS = Object.freeze([
  { code: "ru", label: "RU", href: "/" },
  { code: "en", label: "EN", href: "/en/" },
  { code: "de", label: "DE", href: "/de/" },
]);

/** Пути, которые можно скрыть из админки. */
export const HIDEABLE = Object.freeze(PAGES.filter((p) => !p.fixed).map((p) => p.href));

/** Путь страницы как в меню: "/events", "/events/index.html" → "/events/". */
export function pagePath(pathname) {
  const p = String(pathname || "/")
    .replace(/\/index\.html?$/i, "/")
    .replace(/\/+$/, "");
  return `${p}/`.toLowerCase();
}

/** Список из KV → только известные скрываемые пути, без повторов, в порядке меню. */
export function cleanHidden(list) {
  const set = new Set((Array.isArray(list) ? list : []).map(pagePath));
  return HIDEABLE.filter((h) => set.has(h));
}

/** Скрыта ли страница по этому адресу (сама страница и всё под ней). */
export function isHidden(pathname, hidden) {
  const p = pagePath(pathname);
  return hidden.some((h) => p === h || p.startsWith(h));
}

/** sitemap без скрытых страниц: убирает блоки <url> с их адресами. */
export function stripSitemap(xml, hidden, origin) {
  if (!hidden.length) return xml;
  return String(xml).replace(/<url>[\s\S]*?<\/url>/g, (block) => {
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1] || "";
    let path = "";
    try {
      path = new URL(loc, origin).pathname;
    } catch {
      return block;
    }
    return isHidden(path, hidden) ? "" : block;
  });
}

/** Скрытые страницы из KV (кэш KV на краю — 60 с: переключатель доходит до всех за минуту). Нет KV или ошибка — ничего не скрыто. */
export async function readHidden(env) {
  if (!env?.ADMIN_KV) return [];
  try {
    return cleanHidden(await env.ADMIN_KV.get(HIDDEN_KEY, { type: "json", cacheTtl: 60 }));
  } catch {
    return [];
  }
}
