/** Адрес страницы «Ссылки»: отдельный поддомен для профиля TikTok (решение Тёмы: одна версия страницы, на сайте только переход туда). */
import { LINKS_URL } from '../../shared/site.mjs';
import { PAGES, HIDEABLE } from '../../shared/pages.mjs';
export { LINKS_URL };

/** Меню сайта: страницы в порядке эталона (+ «Поддержать», если есть ссылка на донат) — список в shared/pages.mjs, его же видит
 *  переключатель страниц в админке. Адреса с завершающим слэшем — так работает любой статический хостинг без редиректов. */
export const nav = PAGES;
/** Пункты, которые админка может скрыть: у их ссылок атрибут data-page, по нему functions/_middleware.js вырезает пункт. */
export const hideable = (href: string) => HIDEABLE.includes(href);

/** Меню в два ряда, как у magicbymikaila.com: четыре пункта сверху, остальные снизу. */
export const navRows = [nav.slice(0, 4), nav.slice(4)] as const;

const strip = (p: string) => p.replace(/\/+$/, '') || '/';

/** Текущая ли это страница (слэш в конце не учитывается). */
export const isCurrent = (pathname: string, href: string) => strip(pathname) === strip(href);
