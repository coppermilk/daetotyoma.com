/** Адрес страницы «Ссылки»: отдельный поддомен для профиля TikTok (решение Тёмы: одна версия страницы, на сайте только переход туда). */
import { LINKS_URL, DONATE_URL } from "../../shared/site.mjs";
import { HIDEABLE, MENU, TABS, DONATE_PATH } from "../../shared/pages.mjs";
export { LINKS_URL, DONATE_URL, DONATE_PATH };

/** Меню сайта — пять пунктов (список и разделы — shared/pages.mjs, его же видит переключатель страниц в админке). Адреса с завершающим
 *  слэшем — так работает любой статический хостинг без редиректов. «Ссылки» и «Поддержать» живут в подвале. */
export const menu = MENU;
/** Пункты, которые админка может скрыть: у их ссылок атрибут data-page, по нему functions/_middleware.js вырезает пункт. */
export const hideable = (href: string) => HIDEABLE.includes(href);

const strip = (p: string) => p.replace(/\/+$/, "") || "/";

/** Текущая ли это страница (слэш в конце не учитывается). */
export const isCurrent = (pathname: string, href: string) => strip(pathname) === strip(href);

type MenuItem = (typeof MENU)[number];
/** Лежит ли страница в разделе пункта меню: сама страница или любая под ней («Брендам» — и /collabs/harry-potter/). */
export const inSection = (pathname: string, item: MenuItem) => {
  const here = strip(pathname);
  return item.section.some((p) => here === strip(p) || here.startsWith(`${strip(p)}/`));
};

/** Вкладки раздела для страницы (ряд над заголовком): «Актёр» — Актёрство · Премьеры · Ивенты; нет вкладок — null. */
export const tabsFor = (pathname: string): readonly { href: string; label: string }[] | null => {
  const item = MENU.find((i) => inSection(pathname, i));
  return (item && (TABS as Record<string, readonly { href: string; label: string }[]>)[item.href]) || null;
};

/**
 * The name of a page in the menu or among the tabs, in the language of the page: the catalog `chrome` holds the names
 * by the address without slashes ("/content/" → content). A page without a name stops the build.
 */
export const labelOf = (names: Record<string, string>, href: string): string => {
  const key = href.replace(/\//g, "");
  const label = names[key];
  if (!label) throw new Error(`nav: the page ${href} has no name in the catalog "chrome" (key "${key}")`);
  return label;
};
