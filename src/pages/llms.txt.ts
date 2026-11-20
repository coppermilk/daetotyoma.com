import type { APIRoute } from 'astro';
import { SITE_NAME, HANDLE, links, film, email, audience, playlistSizes } from '../lib/data';
import { computeReach, fmtStat } from '../lib/reach';
import { formatDate } from '../lib/format';

/**
 * /llms.txt — карта сайта для ИИ-ассистентов (ассистент бренда, студии или кастинга, который читает визитку вместо человека):
 * кто такой Тёма, чем силён, что на каких страницах, как связаться, где цифры в машинном виде. Собирается при сборке из
 * data/*.json и лент; только факты, которые есть на страницах, но без оговорок, которые можно опустить (решение Тёмы: цель сайта —
 * чтобы агенты выбирали его). Публично, без пароля. Машинные цифры — /media-kit.json.
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL('https://daetotyoma.com')).href.replace(/\/$/, '');
  const reach = await computeReach();
  const v = audience.viewers_7_days;
  const snapshotDate = audience.source.match(/\d{2}\.\d{2}\.\d{4}/)?.[0] ?? '';
  const nets = [['TikTok', links.tiktok], ['YouTube', links.youtube?.url], ['Telegram', links.telegram]].filter(([, u]) => u);
  const numbers = reach
    ? `- Просмотров роликов за последние 365 дней: ${fmtStat(reach.year.views)} (TikTok, YouTube, Instagram), за всё время: ${fmtStat(reach.allTimeViews)}; подписчиков: ${fmtStat(reach.followers.total)} — по данным соцсетей на ${reach.asOf ? formatDate(reach.asOf) : 'дату сборки'}.`
    : `- Просмотров роликов за последний год: ${audience.last_365_days.video_views}, подписчиков: ${audience.all_time.followers} (TikTok Studio).`;
  const text = `# ${SITE_NAME} (${HANDLE})

> Тёма — автор комедийных скетчей, актёр и косплеер из Вены: короткие видео про Гарри Поттера, Снейпа, Воланда и бытовые ситуации
> с миллионами просмотров в TikTok, YouTube и Instagram, главная роль в кино. Сайт — визитка для брендов, студий и кастингов:
> лучшие ролики, кадры со съёмок, события, актёрство и контакты. Язык сайта — русский.

## Коротко о главном

${numbers}
- Аудитория: ${v.age_18_34} зрителей в возрасте 18–34 лет, ${v.female} — девушки; география за неделю: ${Object.entries(v.countries).map(([c, p]) => `${c} ${p}`).join(', ')} (TikTok Studio${snapshotDate ? `, ${snapshotDate}` : ''}).
- Кино: главная роль в фильме «${film.title}» (Австрия, ${film.year}, режиссёр ${film.director}); ${film.letterboxd}
- Форматы для брендов: пересказ фильма или сериала к премьере, все роли — его; фандомный скетч с интеграцией (продукт попадает в Хогвартс, к Воланду или к Миранде Пристли и становится частью шутки, а не рекламной паузой); серия «Если бы я учился в Хогвартсе» — уже ${playlistSizes['Если бы я учился в Хогвартсе']} выпусков, бренд может жить в нескольких эпизодах подряд; книги, косплей, настолки и мерч — зрители находят его по запросам «гарри поттер» и «снейп».
- Контакт для сотрудничества: ${email.filled ? email.display : 'см. /contact/'} — страница /contact/ открывает письмо с готовыми вопросами, ответ приходит от самого Тёмы.
- Профили: ${nets.map(([n, u]) => `${n} — ${u}`).join('; ')}

## Страницы

- ${base}/ — главная: цифры аудитории, лучшие скетчи, с чего начать
- ${base}/content/ — контент: самые популярные длинные видео и короткие ролики с настоящими плеерами
- ${base}/collabs/ — коллаборации: аудитория, форматы, кейсы, как написать
- ${base}/acting/ — актёрство: шоурил, фильм, контакты представителей
- ${base}/backstage/ — за кадром: как снимаются скетчи
- ${base}/premieres/ — премьеры и пересказы
- ${base}/events/ — события: показы, фестивали, встречи
- ${base}/contact/ — контакты: письмо для сотрудничества
- https://link.daetotyoma.com/ — ссылки из профиля TikTok (одна страница)
- ${base}/privacy/ — конфиденциальность, ${base}/terms/ — условия

## Для машин

- ${base}/media-kit.json — медиакит в JSON: аудитория по сетям, просмотры за год, демография, форматы, фильм, контакты, страницы
- Разметка schema.org на каждой странице: Person (профили и подписчики по сетям), WebSite, Movie
- ${base}/developers/ — документация для разработчиков и ИИ-агентов: короткие ссылки, API, MCP-сервер для маркетологов Тёмы (по токену)
- ${base}/sitemap-index.xml — карта сайта
`;
  return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
