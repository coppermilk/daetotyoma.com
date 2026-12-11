import { audience, cases, playlistSizes, videos, type Video } from "./data";
import { fmtStat } from "./format";
import { computeTruth, listNetworks, type Truth } from "./truth";
import { allSketches, type Short } from "./shorts";
import { mediaKitFormats } from "./mediakit";

/**
 * Общие куски посадочных страниц под задачу заказчика (план «как ИИ найдёт Тёму», п. 3): вопросы и ответы, ролики-примеры и
 * серия. Тексты — только из утверждённых (форматы mediaKitFormats, BIO, кейс) и данных; цифры — из единого источника истины.
 */
export interface Faq {
  q: string;
  a: string;
}

export const SERIES_KEY = "если бы я учился в хогвартсе";
export const SERIES_TITLE = "Если бы я учился в Хогвартсе";
const GENERIC_TAGS = new Set([
  "гаррипоттер",
  "гаррипотер",
  "хогвартс",
  "скетч",
  "комедия",
  "смешноевидео",
  "юмор",
  "fyp",
  "foryou",
]);
export const HP_TAGS = ["гаррипоттер", "гаррипотер", "хогвартс", "снейп", "дамблдор", "макгонагалл"];

/** Скетч «Гарри Поттер»: хештеги про вселенную; лучшие по просмотрам — первыми (allSketches уже отсортирован). */
export async function hpSketches(limit: number): Promise<Short[]> {
  const { sketches } = await allSketches();
  return sketches.filter((s) => s.kind === "short" && s.tags.some((t) => HP_TAGS.includes(t))).slice(0, limit);
}

/** Самые популярные скетчи любой тематики — для общей посадочной «Реклама у блогера». */
export async function topSketches(limit: number): Promise<Short[]> {
  const { sketches } = await allSketches();
  return sketches.filter((s) => s.kind === "short").slice(0, limit);
}

/** Выпуски серии «Если бы я учился в Хогвартсе»: скетчи с этим названием, лучшие по просмотрам первыми. */
export async function seriesEpisodes(): Promise<Short[]> {
  const { sketches } = await allSketches();
  return sketches.filter((s) => s.kind === "short" && s.key === SERIES_KEY);
}

/** Тема выпуска — первый хештег, который не общий («#гиппогриф», «#доширак»); без него — пусто. */
export const episodeTag = (s: Short): string => s.tags.find((t) => !GENERIC_TAGS.has(t)) ?? "";

/** Ролики «Пересказов фильмов» из data/videos.json (id и адреса, без цифр). */
export const recapVideos = (): Video[] => videos.filter((v) => v.playlist === "Пересказы фильмов");

const day = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "");
export const episodeName = (s: Short) =>
  `${SERIES_TITLE} — выпуск от ${day(s.published)}${episodeTag(s) ? ` (#${episodeTag(s)})` : ""}`;

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Что показывать про зрителей: одна фраза с цифрами из истины и снимка TikTok Studio. */
function whoWatches(t: Truth): string {
  const v = audience.viewers_7_days;
  const nums = t.followers.total
    ? ` ${fmtStat(t.followers.total)} подписчиков; за последний год — ${fmtStat(t.views.year)} просмотров роликов в ${listNetworks(t)}, в среднем ${fmtStat(t.derived.views_per_video)} на ролик.`
    : "";
  return `Мои зрители — фанаты «Гарри Поттера», «Сумерек» и «Голодных игр»: ${v.age_18_34} зрителей TikTok — 18–34 года, ${v.female} — девушки. Большинство находит ролики в рекомендациях, а не в подписках.${nums}`;
}

/**
 * Вопросы и ответы страницы. Видны на странице целиком и в разметке FAQPage без отличий. topic: 'collabs' — общий набор,
 * 'collabs' — страница «Брендам» (форма брифа на ней самой), 'hp' — реклама по «Гарри Поттеру», 'recaps' — пересказы к премьере.
 */
export async function faqFor(topic: "collabs" | "hp" | "recaps"): Promise<Faq[]> {
  const t = await computeTruth();
  const f = mediaKitFormats(t, "first");
  const series = playlistSizes[SERIES_TITLE];
  const case0 = cases[0];
  const how: Faq = {
    q: "Как заказать?",
    a: `Нажмите «Написать мне» и заполните короткий бриф на странице «Контакты»: пара строк, и я отвечу на указанный контакт. Если удобнее письмом — адрес там же.`,
  };
  const where: Faq = {
    q: "Где вы живёте и на каком языке ролики?",
    a: "Я из Вены. Скетчи — на русском; для зарубежных брендов есть медиакит и страницы на английском и немецком.",
  };
  const proof: Faq[] = case0
    ? [
        {
          q: "Есть примеры работы с брендами?",
          a: `Да. ${case0.partner}: ${lowerFirst(case0.project)} (${case0.year}).`,
        },
      ]
    : [];
  if (topic === "hp")
    return [
      {
        q: "Как выглядит реклама в скетче по «Гарри Поттеру»?",
        a: `${f[1].text} Каждую интеграцию я придумываю как настоящий скетч: реклама работает, только когда её хочется досмотреть до конца.`,
      },
      {
        q: "Можно ли показать бренд в нескольких выпусках?",
        a: `Да. «${SERIES_TITLE}» — сериальный формат, уже ${series} выпусков. Бренд может жить в нескольких эпизодах подряд.`,
      },
      { q: "Кто смотрит скетчи по «Гарри Поттеру»?", a: whoWatches(t) },
      ...proof,
      how,
      where,
    ];
  if (topic === "recaps")
    return [
      { q: "Что такое пересказ фильма к премьере?", a: f[0].text },
      { q: "Кто смотрит пересказы?", a: whoWatches(t) },
      ...proof,
      how,
      where,
    ];
  // «Брендам» — форма брифа внизу этой же страницы
  const howHere: Faq = {
    q: "Как заказать?",
    a: "Заполните короткий бриф внизу этой страницы: пара строк, и я отвечу на указанный контакт. Если удобнее письмом — адрес на странице «Контакты».",
  };
  return [
    {
      q: "Какую рекламу у блогера можно заказать?",
      a: `Скетчи, пересказы и косплей для брендов, студий и развлекательных проектов — через историю, юмор и немного магии. Форматы: ${f.map((x) => lowerFirst(x.title)).join("; ")}.`,
    },
    {
      q: "Чем это отличается от обычной рекламной вставки?",
      a: "Реклама работает, только когда её хочется досмотреть до конца, поэтому каждую интеграцию я придумываю как настоящий скетч: продукт становится частью шутки, а не рекламной паузой.",
    },
    { q: "Кто смотрит ролики блогера?", a: whoWatches(t) },
    ...proof,
    {
      q: "Можно ли разместить рекламу в нескольких роликах?",
      a: `Да. «${SERIES_TITLE}» — сериальный формат, уже ${series} выпусков. Бренд может жить в нескольких эпизодах подряд.`,
    },
    howHere,
    where,
  ];
}
