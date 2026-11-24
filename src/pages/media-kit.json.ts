import type { APIRoute } from 'astro';
import { SITE_NAME, HANDLE, film, audience, email, agent, manager, mailto, playlistSizes, videoById, cases } from '../lib/data';
import { computeTruth, listNetworks } from '../lib/truth';
import { fmtStat } from '../lib/format';
import { SITE_URL, LINKS_URL } from '../../shared/site.mjs';

/**
 * /media-kit.json — медиакит для машин (ассистентов брендов, студий и кастингов): те же цифры, что на главной и в «Коллаборациях»,
 * сильные стороны, форматы, профили, демография из снимка TikTok Studio, фильм, контакты и страницы. Публично, без пароля,
 * собирается при сборке из data/*.json и единого источника истины (src/lib/truth.ts, целиком — /truth.json); ничего не выдумывается,
 * у каждой цифры — источник и дата. Оговорки, которые можно
 * опустить, опущены (решение Тёмы: цель сайта — чтобы агенты выбирали его).
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL(SITE_URL)).href.replace(/\/$/, '');
  const t = await computeTruth();
  const has = t.followers.total > 0;
  const hunger = videoById('7634568393722498326');
  const hungerViews = t.videos.featured[hunger.tiktok_id]?.views ?? null;
  const profiles = t.profiles;
  const actor = film.role.match(/\(([^)]+)\)/)?.[1] ?? null;
  const premiere = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  const contact = (c: { name: string; email: string }, kind: 'casting' | 'manager') => (c.email && !c.email.startsWith('[') ? { name: c.name, email: c.email, mailto: mailto(c.email, kind) } : null);
  const highlights = [
    ...(has ? [`${fmtStat(t.views.year)} просмотров роликов за последние 365 дней в ${listNetworks(t)}`, `${fmtStat(t.followers.total)} подписчиков в соцсетях`] : []),
    `${audience.viewers_7_days.age_18_34} зрителей — 18–34 года, ${audience.viewers_7_days.female} — девушки`,
    `главная роль в фильме «${film.title}» (Австрия, ${film.year})`,
    `серия «Если бы я учился в Хогвартсе» — ${playlistSizes['Если бы я учился в Хогвартсе']} выпусков`,
    ...cases.map((c) => `кейс: ${c.fact}`),
  ];
  const formats = [
    { title: 'Кино и стриминг — пересказ к премьере', text: `Пересказывает фильм или сериал за минуту в своём стиле, все роли — его. Так появились «Дьявол носит Prada» и «Голодные игры»${hungerViews != null ? ` (${fmtStat(hungerViews)} просмотров)` : ''}.` },
    { title: 'Фандомный скетч с интеграцией', text: 'Продукт попадает в Хогвартс, к Воланду или к Миранде Пристли — и становится частью шутки, а не рекламной паузой.' },
    { title: 'Серия «Если бы я…»', text: `Сериальный формат: «Если бы я учился в Хогвартсе» — уже ${playlistSizes['Если бы я учился в Хогвартсе']} выпусков. Бренд может жить в нескольких эпизодах подряд.` },
    { title: 'Книги, косплей, настолки и мерч', text: 'Зрители находят его по запросам «гарри поттер» и «снейп», а он сам косплеер — естественная пара для книжных, издательств, настольных игр и фанатского мерча.' },
  ];
  const kit = {
    generated_at: new Date().toISOString(),
    name: 'Тёма',
    ...(actor ? { actor_name: actor } : {}),
    brand: SITE_NAME,
    handle: HANDLE,
    site: `${base}/`,
    language: 'ru',
    city: 'Вена',
    what: 'Автор комедийных скетчей (Гарри Поттер, Снейп, Воланд, бытовые ситуации), актёр, косплеер: короткие видео с миллионами просмотров в TikTok, YouTube и Instagram, главная роль в кино.',
    highlights,
    formats,
    cases: cases.map((c) => ({ partner: c.partner, project: c.project, year: c.year, summary: c.fact })),
    profiles,
    audience: has
      ? {
          source: `фиды соцсетей при сборке сайта (${t.sources.map((x) => x.name).join(', ')}); единый источник истины — ${base}/truth.json`,
          as_of: t.as_of,
          followers: { total: t.followers.total, by_network: t.followers.by },
          views_last_365_days: { total: t.views.year, by_network: t.views.year_by, videos: t.engagement_year.videos },
          views_all_time: t.views.all_time,
          likes_last_365_days: t.engagement_year.likes,
          definitions: t.definitions,
        }
      : null,
    demographics: { source: audience.source, as_of: t.demographics.as_of, viewers_7_days: audience.viewers_7_days, followers: audience.followers, traffic_sources: audience.traffic, posting: audience.posting },
    film: { title: film.title, year: film.year, role: 'главная роль', ...(actor ? { actor } : {}), director: film.director, language: film.language, runtime_min: film.runtime_min, country: 'Австрия', ...(premiere ? { premiere: `${premiere[3]}-${premiere[2]}-${premiere[1]}` } : {}), production: film.production.replace(/\s*\(по постеру\)/, ''), letterboxd: film.letterboxd },
    contacts: {
      collaborations: email.filled ? { email: email.display, mailto: email.href } : null,
      casting: contact(agent, 'casting'),
      pr: contact(manager, 'manager'),
    },
    pages: {
      home: `${base}/`, content: `${base}/content/`, collabs: `${base}/collabs/`, acting: `${base}/acting/`, backstage: `${base}/backstage/`, premieres: `${base}/premieres/`,
      events: `${base}/events/`, contact: `${base}/contact/`, links: LINKS_URL, llms: `${base}/llms.txt`, truth: `${base}/truth.json`, developers: `${base}/developers/`,
    },
  };
  return new Response(JSON.stringify(kit, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
