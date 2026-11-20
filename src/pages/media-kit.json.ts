import type { APIRoute } from 'astro';
import { SITE_NAME, HANDLE, links, film, audience, email, agent, manager, mailto, playlistSizes, videoById } from '../lib/data';
import { computeReach, fmtStat } from '../lib/reach';
import { loadInstagram } from '../lib/feeds';
import { roundThousands } from '../lib/format';

/**
 * /media-kit.json — медиакит для машин (ассистентов брендов, студий и кастингов): те же цифры, что на главной и в «Коллаборациях»,
 * сильные стороны, форматы, профили, демография из снимка TikTok Studio, фильм, контакты и страницы. Публично, без пароля,
 * собирается при сборке из data/*.json и лент; ничего не выдумывается, у каждой цифры — источник и дата. Оговорки, которые можно
 * опустить, опущены (решение Тёмы: цель сайта — чтобы агенты выбирали его).
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL('https://daetotyoma.com')).href.replace(/\/$/, '');
  const reach = await computeReach();
  const ig = loadInstagram();
  const hunger = videoById('7634568393722498326');
  const profiles: Record<string, string> = {};
  if (links.tiktok) profiles.tiktok = links.tiktok;
  if (links.youtube?.url) profiles.youtube = links.youtube.url;
  if (ig?.user?.username) profiles.instagram = `https://www.instagram.com/${ig.user.username}/`;
  if (links.telegram) profiles.telegram = links.telegram;
  const followers = reach?.followers.by ?? {};
  const actor = film.role.match(/\(([^)]+)\)/)?.[1] ?? null;
  const premiere = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  const contact = (c: { name: string; email: string }, kind: 'casting' | 'manager') => (c.email && !c.email.startsWith('[') ? { name: c.name, email: c.email, mailto: mailto(c.email, kind) } : null);
  const highlights = [
    reach ? `${fmtStat(reach.year.views)} просмотров роликов за последние 365 дней в TikTok, YouTube и Instagram` : `${audience.last_365_days.video_views} просмотров за год в TikTok`,
    reach ? `${fmtStat(reach.followers.total)} подписчиков в соцсетях` : `${audience.all_time.followers} подписчиков в TikTok`,
    `${audience.viewers_7_days.age_18_34} зрителей — 18–34 года, ${audience.viewers_7_days.female} — девушки`,
    `главная роль в фильме «${film.title}» (Австрия, ${film.year})`,
    `серия «Если бы я учился в Хогвартсе» — ${playlistSizes['Если бы я учился в Хогвартсе']} выпусков`,
  ];
  const formats = [
    { title: 'Кино и стриминг — пересказ к премьере', text: `Пересказывает фильм или сериал за минуту в своём стиле, все роли — его. Так появились «Дьявол носит Prada» и «Голодные игры» (${roundThousands(hunger.views)} просмотров).` },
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
    profiles,
    audience: reach
      ? {
          source: 'ленты соцсетей при сборке сайта (TikTok Display API, YouTube Data API, Instagram Graph API)',
          as_of: reach.asOf,
          followers: { total: reach.followers.total, by_network: followers },
          views_last_365_days: { total: reach.year.views, by_network: Object.fromEntries(Object.entries(reach.breakdown).map(([k, v]) => [k, v.views])), videos: Object.fromEntries(Object.entries(reach.breakdown).map(([k, v]) => [k, v.videos])) },
          views_all_time: reach.allTimeViews,
          likes_last_365_days: reach.year.likes,
        }
      : null,
    demographics: { source: audience.source, viewers_7_days: audience.viewers_7_days, followers: audience.followers, traffic_sources: audience.traffic, posting: audience.posting },
    film: { title: film.title, year: film.year, role: 'главная роль', ...(actor ? { actor } : {}), director: film.director, language: film.language, runtime_min: film.runtime_min, country: 'Австрия', ...(premiere ? { premiere: `${premiere[3]}-${premiere[2]}-${premiere[1]}` } : {}), production: film.production.replace(/\s*\(по постеру\)/, ''), letterboxd: film.letterboxd },
    contacts: {
      collaborations: email.filled ? { email: email.display, mailto: email.href } : null,
      casting: contact(agent, 'casting'),
      pr: contact(manager, 'manager'),
    },
    pages: {
      home: `${base}/`, content: `${base}/content/`, collabs: `${base}/collabs/`, acting: `${base}/acting/`, backstage: `${base}/backstage/`, premieres: `${base}/premieres/`,
      events: `${base}/events/`, contact: `${base}/contact/`, links: 'https://link.daetotyoma.com/', llms: `${base}/llms.txt`, developers: `${base}/developers/`,
    },
  };
  return new Response(JSON.stringify(kit, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
