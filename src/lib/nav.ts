/** Address of the «Ссылки» page: its own subdomain for the TikTok profile (one version of the page; the site only links there). */
import { LINKS_URL, DONATE_URL } from "../../shared/site.mjs";
import { HIDEABLE, MENU, TABS, DONATE_PATH } from "../../shared/pages.mjs";
export { LINKS_URL, DONATE_URL, DONATE_PATH };

/** Site menu — five items (the list and sections are in shared/pages.mjs, which the admin page switcher also reads). Addresses
 *  end with a slash — that way any static host works without redirects. «Ссылки» and «Поддержать» are viewer pages and are not linked from the site. */
export const menu = MENU;
/** Items the admin can hide: their links carry data-page, by which functions/_middleware.js cuts the item out. */
export const hideable = (href: string) => HIDEABLE.includes(href);

const strip = (p: string) => p.replace(/\/+$/, "") || "/";

/** Whether this is the current page (a trailing slash is ignored). */
export const isCurrent = (pathname: string, href: string) => strip(pathname) === strip(href);

type MenuItem = (typeof MENU)[number];
/** Whether a page is in a menu item's section: the page itself or any below it («Брендам» covers /collabs/harry-potter/). */
export const inSection = (pathname: string, item: MenuItem) => {
  const here = strip(pathname);
  return item.section.some((p) => here === strip(p) || here.startsWith(`${strip(p)}/`));
};

/** Section tabs for a page (the row above the heading): «Актёр» — Актёрство · Премьеры · Ивенты; no tabs — null. */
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
