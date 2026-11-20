import type { APIRoute } from 'astro';
import { SITE_NAME, HANDLE, links, film, audience, email, agent, manager, mailto } from '../lib/data';
import { computeReach } from '../lib/reach';
import { loadInstagram, loadTelegram } from '../lib/feeds';

/**
 * /media-kit.json — медиакит для машин (ассистентов брендов и агентств): те же цифры, что на главной и в «Коллаборациях»,
 * профили, демография из снимка TikTok Studio, контакты и страницы. Публично, без пароля, собирается при сборке из
 * data/*.json и лент; ничего не выдумывается, у каждой цифры — источник и дата.
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL('https://daetotyoma.com')).href.replace(/\/$/, '');
  const reach = await computeReach();
  const ig = loadInstagram();
  const tg = loadTelegram();
  const profiles: Record<string, string> = {};
  if (links.tiktok) profiles.tiktok = links.tiktok;
  if (links.youtube?.url) profiles.youtube = links.youtube.url;
  if (ig?.user?.username) profiles.instagram = `https://www.instagram.com/${ig.user.username}/`;
  if (links.telegram) profiles.telegram = links.telegram;
  const followers = { ...(reach?.followers.by ?? {}), ...(tg?.subscribers != null ? { telegram: tg.subscribers } : {}) };
  const contact = (c: { name: string; email: string }, kind: 'casting' | 'manager') => (c.email && !c.email.startsWith('[') ? { name: c.name, email: c.email, mailto: mailto(c.email, kind) } : null);
  const kit = {
    generated_at: new Date().toISOString(),
    name: 'Тёма',
    alternate_name: film.role.match(/\(([^)]+)\)/)?.[1] ?? null,
    brand: SITE_NAME,
    handle: HANDLE,
    site: `${base}/`,
    language: 'ru',
    city: 'Вена',
    what: 'Комедийные скетчи (Гарри Поттер, Снейп, бытовые ситуации), актёрство, косплей; короткие видео в TikTok, YouTube и Instagram.',
    profiles,
    audience: reach
      ? {
          source: 'ленты соцсетей при сборке сайта (TikTok Display API, YouTube Data API, Instagram Graph API, публичная страница канала Telegram)',
          as_of: reach.asOf,
          followers: { total: Object.values(followers).reduce((s, n) => s + (n || 0), 0), by_network: followers },
          views_last_365_days: { total: reach.year.views, by_network: Object.fromEntries(Object.entries(reach.breakdown).map(([k, v]) => [k, v.views])), videos: Object.fromEntries(Object.entries(reach.breakdown).map(([k, v]) => [k, v.videos])) },
          views_all_time: reach.allTimeViews,
          likes_last_365_days: reach.year.likes,
        }
      : null,
    demographics: { source: audience.source, viewers_7_days: audience.viewers_7_days, followers: audience.followers, traffic_sources: audience.traffic, posting: audience.posting },
    film: { title: film.title, role: film.role, release: film.release, runtime_min: film.runtime_min, director: film.director, letterboxd: film.letterboxd },
    contacts: {
      collaborations: email.filled ? { email: email.display, mailto: email.href } : null,
      casting: contact(agent, 'casting'),
      pr: contact(manager, 'manager'),
    },
    pages: {
      home: `${base}/`, content: `${base}/content/`, backstage: `${base}/backstage/`, collabs: `${base}/collabs/`, premieres: `${base}/premieres/`,
      events: `${base}/events/`, acting: `${base}/acting/`, contact: `${base}/contact/`, links: 'https://link.daetotyoma.com/', llms: `${base}/llms.txt`, developers: `${base}/developers/`,
    },
  };
  return new Response(JSON.stringify(kit, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
