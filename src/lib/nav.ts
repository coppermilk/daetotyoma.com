/** Адрес страницы «Ссылки»: отдельный поддомен для профиля TikTok (решение Тёмы: одна версия страницы, на сайте только переход туда). */
import { LINKS_URL } from '../../shared/site.mjs';
export { LINKS_URL };

/** Меню сайта: 9 страниц в порядке эталона. Адреса с завершающим слэшем — так работает любой статический хостинг без редиректов. */
export const nav = [
  { href: '/', label: 'Главная' },
  { href: '/content/', label: 'Контент' },
  { href: '/backstage/', label: 'За кадром' },
  { href: '/collabs/', label: 'Коллаборации' },
  { href: '/premieres/', label: 'Премьеры и пересказы' },
  { href: '/events/', label: 'События' },
  { href: LINKS_URL, label: 'Ссылки' },
  { href: '/acting/', label: 'Актёрство' },
  { href: '/contact/', label: 'Контакты' },
] as const;

/** Меню в два ряда, как у magicbymikaila.com: четыре пункта сверху, пять снизу. */
export const navRows = [nav.slice(0, 4), nav.slice(4)] as const;

const strip = (p: string) => p.replace(/\/+$/, '') || '/';

/** Текущая ли это страница (слэш в конце не учитывается). */
export const isCurrent = (pathname: string, href: string) => strip(pathname) === strip(href);
