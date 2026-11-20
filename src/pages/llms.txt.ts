import type { APIRoute } from 'astro';
import { SITE_NAME, HANDLE, links, film, email } from '../lib/data';
import { computeReach, fmtStat } from '../lib/reach';
import { loadTelegram } from '../lib/feeds';
import { formatDate } from '../lib/format';

/**
 * /llms.txt — карта сайта для ИИ-ассистентов (ассистент бренда, который читает визитку вместо человека): кто такой Тёма,
 * что на каких страницах, как связаться, где цифры в машинном виде. Собирается при сборке из data/*.json и лент; ничего
 * сверх того, что есть на страницах. Публично, без пароля. Машинные цифры — /media-kit.json.
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL('https://daetotyoma.com')).href.replace(/\/$/, '');
  const reach = await computeReach();
  const tg = loadTelegram();
  const nets = [['TikTok', links.tiktok], ['YouTube', links.youtube?.url], ['Telegram', links.telegram]].filter(([, u]) => u);
  const numbers = reach
    ? `- Просмотров роликов за последние 365 дней: ${fmtStat(reach.year.views)} (TikTok, YouTube, Instagram), всего: ${fmtStat(reach.allTimeViews)}; подписчиков: ${fmtStat(reach.followers.total)}${tg?.subscribers ? ` в соцсетях и ${tg.subscribers} в Telegram` : ''} — по данным соцсетей на ${reach.asOf ? formatDate(reach.asOf) : 'дату сборки'}.`
    : '- Цифры аудитории: см. /media-kit.json и страницу /collabs/.';
  const text = `# ${SITE_NAME} (${HANDLE})

> Сайт-визитка Тёмы — автора комедийных скетчей, актёра и косплеера из Вены. Короткие видео про Гарри Поттера, Снейпа и бытовые
> ситуации выходят в TikTok, YouTube и Instagram; на сайте — лучшие ролики, кадры со съёмок, события, актёрство и контакты для
> сотрудничества. Язык сайта — русский.

## Главное

${numbers}
- Контакт для сотрудничества: ${email.filled ? email.display : 'см. /contact/'} (страница /contact/ открывает письмо с готовыми вопросами).
- Фильм «${film.title}»: ${film.role}; ${film.release}; ${film.letterboxd}
- Профили: ${nets.map(([n, u]) => `${n} — ${u}`).join('; ')}

## Страницы

- ${base}/ — главная: цифры аудитории, лучшие скетчи, с чего начать
- ${base}/content/ — контент: самые популярные длинные видео и короткие ролики с настоящими плеерами
- ${base}/backstage/ — за кадром: как снимаются скетчи
- ${base}/collabs/ — коллаборации: аудитория (возраст, пол, страны), форматы, кейсы, как написать
- ${base}/premieres/ — премьеры и пересказы
- ${base}/events/ — события: показы, фестивали, встречи
- ${base}/acting/ — актёрство: шоурил, фильм, контакты представителей
- ${base}/contact/ — контакты: письмо для сотрудничества
- https://link.daetotyoma.com/ — ссылки из профиля TikTok (одна страница)
- ${base}/privacy/ — конфиденциальность, ${base}/terms/ — условия

## Для машин

- ${base}/media-kit.json — медиакит в JSON: аудитория по сетям, просмотры за год, демография, контакты, страницы
- Разметка schema.org на каждой странице: Person (профили и подписчики по сетям), WebSite, Movie
- ${base}/developers/ — документация для разработчиков и ИИ-агентов: короткие ссылки, API, MCP-сервер для маркетологов Тёмы (по токену)
- ${base}/sitemap-index.xml — карта сайта
`;
  return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
