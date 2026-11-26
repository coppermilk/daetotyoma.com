import { SITE_NAME, HANDLE, film, audience, email, agent, manager, mailto, playlistSizes, videoById, cases } from './data';
import { fmtStat, fmtStatEn } from './format';
import { computeTruth, listNetworks, type Truth } from './truth';
import { LINKS_URL } from '../../shared/site.mjs';

/**
 * Общие блоки медиакита: одни данные для /media-kit.json (formats, cases) и для «Коллабораций» (блоки «Форматы» и «Кейс»),
 * чтобы на странице и в JSON не было двух копий текста. Числа — только из единого источника истины (src/lib/truth.ts).
 */
export interface Format { title: string; text: string }

/**
 * Голос текста: 'third' — для машин (/media-kit.json, llms.txt), 'first' — на странице «Коллаборации», от первого лица
 * (AGENTS.md, голос сайта), 'en' — по-английски для /media-kit/ и media-kit.json → en. Одни данные и числа — три голоса
 * (задачи #224, №183).
 */
export type Voice = 'first' | 'third' | 'en';

/** Форматы сотрудничества; число ролика-примера — из truth.videos.featured (сверяет scripts/truth-check.mjs). */
export function mediaKitFormats(t: Truth, voice: Voice = 'third'): Format[] {
  const hunger = videoById('7634568393722498326');
  const hungerViews = t.videos.featured[hunger.tiktok_id]?.views ?? null;
  const series = playlistSizes['Если бы я учился в Хогвартсе'];
  if (voice === 'en') return [
    { title: 'Film & streaming — a recap for the premiere', text: `He retells a film or a series in one minute in his own style and plays every role himself. That is how “The Devil Wears Prada” and “The Hunger Games” came out${hungerViews != null ? ` (${fmtStatEn(hungerViews)} views)` : ''}.` },
    { title: 'Fandom sketch with an integration', text: 'The product lands in Hogwarts or next to Miranda Priestly — and becomes part of the joke, not an ad break.' },
    { title: 'The “If I…” series', text: `A serial format: “If I studied at Hogwarts” — already ${series} episodes. A brand can live across several episodes in a row.` },
    { title: 'Books, cosplay, board games and merch', text: 'Viewers find him by searching “harry potter” and “snape”, and he is a cosplayer himself — a natural match for bookshops, publishers, board games and fan merch.' },
  ];
  return [
    { title: 'Кино и стриминг — пересказ к премьере', text: `${voice === 'first' ? 'Пересказываю фильм или сериал за минуту в своём стиле, все роли играю сам.' : 'Пересказывает фильм или сериал за минуту в своём стиле, все роли — его.'} Так появились «Дьявол носит Prada» и «Голодные игры»${hungerViews != null ? ` (${fmtStat(hungerViews)} просмотров)` : ''}.` },
    { title: 'Фандомный скетч с интеграцией', text: 'Продукт попадает в Хогвартс, к Воланду или к Миранде Пристли — и становится частью шутки, а не рекламной паузой.' },
    { title: 'Серия «Если бы я…»', text: `Сериальный формат: «Если бы я учился в Хогвартсе» — уже ${series} выпусков. Бренд может жить в нескольких эпизодах подряд.` },
    { title: 'Книги, косплей, настолки и мерч', text: `${voice === 'first' ? 'Зрители находят меня по запросам «гарри поттер» и «снейп», а я сам косплеер' : 'Зрители находят его по запросам «гарри поттер» и «снейп», а он сам косплеер'} — естественная пара для книжных, издательств, настольных игр и фанатского мерча.` },
  ];
}

/** Кейсы для машин: суть в третьем лице (data/cases.json → fact). На странице — тот же кейс, текст от первого лица (text). */
export const mediaKitCases = () => cases.map((c) => ({ partner: c.partner, project: c.project, year: c.year, summary: c.fact }));

/**
 * Медиакит целиком: /media-kit.json (для машин) и /media-kit/ (страница для людей, по-английски, печатается в PDF) — одни данные,
 * ни одного числа руками (задача №183). Собирается при сборке из data/*.json и единого источника истины (src/lib/truth.ts,
 * целиком — /truth.json); у каждой цифры — источник и дата. Оговорки, которые можно опустить, опущены (решение Тёмы: цель
 * сайта — чтобы агенты выбирали его). en — тот же медиакит по-английски для /media-kit/.
 */
export async function mediaKit(base: string) {
  const t = await computeTruth();
  const has = t.followers.total > 0;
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
  const formats = mediaKitFormats(t);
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
    cases: mediaKitCases(),
    en: {
      what: 'Comedy sketch creator (Russian-language sketches about Harry Potter, Snape and everyday life), actor and cosplayer from Vienna: short videos on TikTok, YouTube and Instagram and a lead role in a feature film.',
      formats: mediaKitFormats(t, 'en'),
      cases: cases.map((c) => ({ partner: c.partner, year: c.year, summary: c.fact_en })),
    },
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
      home: `${base}/`, content: `${base}/content/`, collabs: `${base}/collabs/`, media_kit: `${base}/media-kit/`, acting: `${base}/acting/`, backstage: `${base}/backstage/`, premieres: `${base}/premieres/`,
      events: `${base}/events/`, contact: `${base}/contact/`, links: LINKS_URL, llms: `${base}/llms.txt`, truth: `${base}/truth.json`, developers: `${base}/developers/`,
    },
  };
  return kit;
}
