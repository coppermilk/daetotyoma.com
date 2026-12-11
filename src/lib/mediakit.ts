import {
  SITE_NAME,
  HANDLE,
  film,
  audience,
  email,
  agent,
  manager,
  mailto,
  playlistSizes,
  videoById,
  cases,
} from "./data";
import { fmtStat, fmtStatEn, fmtStatDe, fmtPercent, pluralRu } from "./format";
import { offerOf } from "./offer";
import { computeTruth, listNetworks, type Truth } from "./truth";
import { LINKS_URL, GO_URL } from "../../shared/site.mjs";

/**
 * Общие блоки медиакита: одни данные для /media-kit.json (formats, cases) и для «Коллабораций» (блоки «Форматы» и «Кейс»),
 * чтобы на странице и в JSON не было двух копий текста. Числа — только из единого источника истины (src/lib/truth.ts).
 */
export interface Format {
  title: string;
  text: string;
}

/**
 * Голос текста: 'third' — для машин (/media-kit.json, llms.txt), 'first' — на странице «Брендам», от первого лица
 * (AGENTS.md, голос сайта), 'en' — по-английски для /media-kit/ и media-kit.json → en. Одни данные и числа — три голоса
 * (задачи #224, №183).
 */
export type Voice = "first" | "third" | "en" | "de";

/**
 * Посадочные страницы под задачу заказчика (план «как ИИ найдёт Тёму», п. 3): адрес, название и что на странице. Один список —
 * для sitemap-ссылок, llms.txt, media-kit.json → pages и взаимных ссылок со страницы «Брендам» (/collabs/ — сама главная посадочная для брендов, в списке её нет).
 */
export const LANDINGS = [
  {
    id: "harry_potter_ads",
    path: "/collabs/harry-potter/",
    title: "Реклама в скетчах по «Гарри Поттеру»",
    about:
      "один из форматов рекламы у блогера — фандомный скетч с интеграцией: продукт попадает в Хогвартс и становится частью шутки",
  },
  {
    id: "recaps",
    path: "/collabs/recaps/",
    title: "Пересказ фильма или сериала к премьере",
    about: "один из форматов рекламы у блогера — пересказ за минуту, все роли играет сам: к выходу фильма или сериала",
  },
  {
    id: "series_hogwarts",
    path: "/series/hogwarts/",
    title: "Серия «Если бы я учился в Хогвартсе»",
    about: "серия скетчей: выпуски, число эпизодов, бренд может жить в нескольких подряд",
  },
  {
    id: "events",
    path: "/events/",
    title: "Актёр и косплеер на ивент в Вене",
    about: "видео с ивентов: Vienna Comic Con, премьера фильма, концерт, новогоднее поздравление",
  },
] as const;
export const LANGUAGE_PAGES = { ru: "/", en: "/en/", de: "/de/" } as const;
/** Адрес приёма брифа для агентов (воркер go): тот же, что у формы на /contact/. */
export const BRIEF_API = `${GO_URL}/api/brief`;

/** Форматы сотрудничества; число ролика-примера — из truth.videos.featured (сверяет scripts/truth-check.mjs). */
export function mediaKitFormats(t: Truth, voice: Voice = "third"): Format[] {
  const hunger = videoById("7634568393722498326");
  const hungerViews = t.videos.featured[hunger.tiktok_id]?.views ?? null;
  const series = playlistSizes["Если бы я учился в Хогвартсе"];
  if (voice === "en")
    return [
      {
        title: "Film & streaming — a recap for the premiere",
        text: `I retell a film or a series in one minute in my own style and play every role myself. That is how “The Devil Wears Prada” and “The Hunger Games” came out${hungerViews != null ? ` (${fmtStatEn(hungerViews)} views)` : ""}.`,
      },
      {
        title: "Fandom sketch with an integration",
        text: "The product lands in Hogwarts or next to Miranda Priestly — and becomes part of the joke, not an ad break.",
      },
      {
        title: "The “If I…” series",
        text: `A serial format: “If I studied at Hogwarts” — already ${series} episodes. A brand can live across several episodes in a row.`,
      },
      {
        title: "Books, cosplay, board games and merch",
        text: "Viewers find me by searching “harry potter” and “snape”, and I am a cosplayer myself — a natural match for bookshops, publishers, board games and fan merch.",
      },
    ];
  if (voice === "de")
    return [
      {
        title: "Film & Streaming — ein Recap zur Premiere",
        text: `Ich erzähle einen Film oder eine Serie in einer Minute in meinem eigenen Stil nach und spiele alle Rollen selbst. So entstanden „Der Teufel trägt Prada“ und „Die Tribute von Panem“${hungerViews != null ? ` (${fmtStatDe(hungerViews)} Aufrufe)` : ""}.`,
      },
      {
        title: "Fandom-Sketch mit Integration",
        text: "Das Produkt landet in Hogwarts oder neben Miranda Priestly — und wird Teil des Witzes statt einer Werbepause.",
      },
      {
        title: "Die Serie „Wenn ich …“",
        text: `Ein Serienformat: „Wenn ich in Hogwarts lernen würde“ — schon ${series} Folgen. Eine Marke kann in mehreren Folgen hintereinander vorkommen.`,
      },
      {
        title: "Bücher, Cosplay, Brettspiele und Merch",
        text: "Zuschauer finden mich über die Suchbegriffe „Harry Potter“ und „Snape“, und ich bin selbst Cosplayer — eine natürliche Verbindung zu Buchhandlungen, Verlagen, Brettspielen und Fan-Merch.",
      },
    ];
  return [
    {
      title: "Кино и стриминг — пересказ к премьере",
      text: `${voice === "first" ? "Пересказываю фильм или сериал за минуту в своём стиле, все роли играю сам." : "Пересказывает фильм или сериал за минуту в своём стиле, все роли — его."} Так появились «Дьявол носит Prada» и «Голодные игры»${hungerViews != null ? ` (${fmtStat(hungerViews)} просмотров)` : ""}.`,
    },
    {
      title: "Фандомный скетч с интеграцией",
      text: "Продукт попадает в Хогвартс, к Воланду или к Миранде Пристли — и становится частью шутки, а не рекламной паузой.",
    },
    {
      title: "Серия «Если бы я…»",
      text: `Сериальный формат: «Если бы я учился в Хогвартсе» — уже ${series} выпусков. Бренд может жить в нескольких эпизодах подряд.`,
    },
    {
      title: "Книги, косплей, настолки и мерч",
      text: `${voice === "first" ? "Зрители находят меня по запросам «гарри поттер» и «снейп», а я сам косплеер" : "Зрители находят его по запросам «гарри поттер» и «снейп», а он сам косплеер"} — естественная пара для книжных, издательств, настольных игр и фанатского мерча.`,
    },
  ];
}

/** Кейсы для машин: суть в третьем лице (data/cases.json → fact). На странице — тот же кейс, текст от первого лица (text). */
export const mediaKitCases = () =>
  cases.map((c) => ({ partner: c.partner, project: c.project, year: c.year, summary: c.fact }));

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
  const contact = (c: { name: string; name_latin?: string; email: string }, kind: "casting" | "manager") =>
    c.email && !c.email.startsWith("[")
      ? { name: c.name_latin || c.name, email: c.email, mailto: mailto(c.email, kind) }
      : null;
  const highlights = [
    ...(has
      ? [
          `${fmtStat(t.views.year)} просмотров роликов за последние 365 дней в ${listNetworks(t)}`,
          `${fmtStat(t.followers.total)} подписчиков в соцсетях`,
        ]
      : []),
    ...(has && t.derived.views_per_video != null
      ? [
          `${fmtStat(t.derived.views_per_video)} просмотров в среднем на ролик (${pluralRu(t.engagement_year.videos, ["ролик", "ролика", "роликов"])} за 365 дней)`,
        ]
      : []),
    ...(has && t.derived.engagement_rate != null
      ? [
          `вовлечённость ${fmtPercent(t.derived.engagement_rate)}: лайки, репосты и комментарии к просмотрам за 365 дней`,
        ]
      : []),
    `${audience.viewers_7_days.age_18_34} зрителей — 18–34 года, ${audience.viewers_7_days.female} — девушки`,
    `главная роль в фильме «${film.title}» (Австрия, ${film.year})`,
    `серия «Если бы я учился в Хогвартсе» — ${playlistSizes["Если бы я учился в Хогвартсе"]} выпусков`,
    ...cases.map((c) => `кейс: ${c.fact}`),
  ];
  const formats = mediaKitFormats(t);
  const kit = {
    generated_at: new Date().toISOString(),
    name: "Тёма",
    ...(actor ? { actor_name: actor } : {}),
    brand: SITE_NAME,
    handle: HANDLE,
    site: `${base}/`,
    language: "ru",
    city: "Вена",
    what: "Автор комедийных скетчей (Гарри Поттер, Снейп, Воланд, бытовые ситуации), актёр, косплеер: короткие видео с миллионами просмотров в TikTok, YouTube и Instagram, главная роль в кино.",
    highlights,
    formats,
    cases: mediaKitCases(),
    offer: offerOf("ru"),
    brief: {
      form: `${base}/contact/#brief`,
      api: {
        method: "POST",
        url: BRIEF_API,
        content_type: "application/json",
        required: ["contact", "message"],
        optional: ["name", "company", "kind", "budget", "timing", "source", "lang"],
        kinds: ["sketch", "recap", "event", "casting", "pr", "other"],
        note: "бриф попадает к Тёме сразу; в source — откуда узнали о нём",
      },
    },
    languages: {
      ru: `${base}${LANGUAGE_PAGES.ru}`,
      en: `${base}${LANGUAGE_PAGES.en}`,
      de: `${base}${LANGUAGE_PAGES.de}`,
    },
    en: {
      what: "Comedy sketch creator (Russian-language sketches about Harry Potter, Snape and everyday life), actor and cosplayer from Vienna: short videos on TikTok, YouTube and Instagram and a lead role in a short film.",
      formats: mediaKitFormats(t, "en"),
      cases: cases.map((c) => ({ partner: c.partner, year: c.year, summary: c.fact_en })),
      offer: offerOf("en"),
    },
    de: {
      what: "Autor komödiantischer Sketche (russischsprachige Sketche über Harry Potter, Snape und den Alltag), Schauspieler und Cosplayer aus Wien: Kurzvideos auf TikTok, YouTube und Instagram und eine Hauptrolle in einem Kurzfilm.",
      formats: mediaKitFormats(t, "de"),
      cases: cases.map((c) => ({ partner: c.partner, year: c.year, summary: c.fact_de })),
      offer: offerOf("de"),
    },
    profiles,
    audience: has
      ? {
          source: `фиды соцсетей при сборке сайта (${t.sources.map((x) => x.name).join(", ")}); единый источник истины — ${base}/truth.json`,
          as_of: t.as_of,
          followers: { total: t.followers.total, by_network: t.followers.by },
          views_last_365_days: { total: t.views.year, by_network: t.views.year_by, videos: t.engagement_year.videos },
          views_per_video_last_365_days: t.derived.views_per_video,
          engagement_rate_percent_last_365_days: t.derived.engagement_rate,
          views_all_time: t.views.all_time,
          likes_last_365_days: t.engagement_year.likes,
          definitions: t.definitions,
        }
      : null,
    demographics: {
      source: audience.source,
      as_of: t.demographics.as_of,
      viewers_7_days: audience.viewers_7_days,
      followers: audience.followers,
      traffic_sources: audience.traffic,
      posting: audience.posting,
    },
    film: {
      title: film.title,
      year: film.year,
      role: "главная роль",
      ...(actor ? { actor } : {}),
      director: film.director,
      language: film.language,
      runtime_min: film.runtime_min,
      country: "Австрия",
      ...(premiere ? { premiere: `${premiere[3]}-${premiere[2]}-${premiere[1]}` } : {}),
      production: film.production.replace(/\s*\(по постеру\)/, ""),
      letterboxd: film.letterboxd,
    },
    contacts: {
      collaborations: email.filled ? { email: email.display, mailto: email.href } : null,
      casting: contact(agent, "casting"),
      pr: contact(manager, "manager"),
    },
    pages: {
      home: `${base}/`,
      content: `${base}/content/`,
      collabs: `${base}/collabs/`,
      media_kit: `${base}/media-kit/`,
      acting: `${base}/acting/`,
      backstage: `${base}/backstage/`,
      premieres: `${base}/premieres/`,
      events: `${base}/events/`,
      contact: `${base}/contact/`,
      ...Object.fromEntries(LANDINGS.filter((l) => l.id !== "events").map((l) => [l.id, `${base}${l.path}`])),
      english: `${base}/en/`,
      german: `${base}/de/`,
      links: LINKS_URL,
      llms: `${base}/llms.txt`,
      truth: `${base}/truth.json`,
      developers: `${base}/developers/`,
    },
  };
  return kit;
}
