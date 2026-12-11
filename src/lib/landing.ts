import { audience, cases, playlistSizes, videos, type Video } from "./data";
import { fmtStat } from "./format";
import { computeTruth, listNetworks, type Truth } from "./truth";
import { allSketches, type Short } from "./shorts";
import { mediaKitFormats } from "./mediakit";
import { phrases, fill } from "../i18n";

/**
 * Общие куски посадочных страниц под задачу заказчика (план «как ИИ найдёт Тёму», п. 3): вопросы и ответы, ролики-примеры и
 * серия. Тексты — только из утверждённых (форматы mediaKitFormats, BIO, кейс) и данных; цифры — из единого источника истины.
 */
export interface Faq {
  q: string;
  a: string;
}

const ph = phrases("landing");

export const SERIES_KEY = "если бы я учился в хогвартсе";
// The playlist of the series in data/videos.json (playlists_size): a key of the data, not a phrase
export const SERIES_PLAYLIST = "Если бы я учился в Хогвартсе";
export const SERIES_TITLE = ph.series.title;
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
  `${fill(ph.series.episode, { series: SERIES_TITLE, date: day(s.published) })}${episodeTag(s) ? ` (#${episodeTag(s)})` : ""}`;

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Что показывать про зрителей: одна фраза с цифрами из истины и снимка TikTok Studio. */
function whoWatches(t: Truth): string {
  const v = audience.viewers_7_days;
  const nums = t.followers.total
    ? ` ${fill(ph.faq.audience.numbers, { followers: fmtStat(t.followers.total), views: fmtStat(t.views.year), networks: listNetworks(t), perVideo: fmtStat(t.derived.views_per_video) })}`
    : "";
  return `${fill(ph.faq.audience.text, { age: v.age_18_34, female: v.female })}${nums}`;
}

/**
 * Вопросы и ответы страницы. Видны на странице целиком и в разметке FAQPage без отличий. topic: 'collabs' — общий набор,
 * 'collabs' — страница «Брендам» (форма брифа на ней самой), 'hp' — реклама по «Гарри Поттеру», 'recaps' — пересказы к премьере.
 */
export async function faqFor(topic: "collabs" | "hp" | "recaps"): Promise<Faq[]> {
  const t = await computeTruth();
  const f = mediaKitFormats(t, "first");
  const series = playlistSizes[SERIES_PLAYLIST];
  const case0 = cases[0];
  const how: Faq = ph.faq.how;
  const where: Faq = ph.faq.where;
  const proof: Faq[] = case0
    ? [
        {
          q: ph.faq.proof.q,
          a: fill(ph.faq.proof.a, { partner: case0.partner, project: lowerFirst(case0.project), year: case0.year }),
        },
      ]
    : [];
  if (topic === "hp")
    return [
      {
        q: ph.faq.hp.look.q,
        a: fill(ph.faq.hp.look.a, { format: f[1].text }),
      },
      {
        q: ph.faq.hp.series.q,
        a: fill(ph.faq.hp.series.a, { series: SERIES_TITLE, count: series }),
      },
      { q: ph.faq.hp.audience.q, a: whoWatches(t) },
      ...proof,
      how,
      where,
    ];
  if (topic === "recaps")
    return [
      { q: ph.faq.recaps.what.q, a: f[0].text },
      { q: ph.faq.recaps.audience.q, a: whoWatches(t) },
      ...proof,
      how,
      where,
    ];
  // «Брендам» — форма брифа внизу этой же страницы
  const howHere: Faq = ph.faq.collabs.how;
  return [
    {
      q: ph.faq.collabs.what.q,
      a: fill(ph.faq.collabs.what.a, { formats: f.map((x) => lowerFirst(x.title)).join("; ") }),
    },
    ph.faq.collabs.difference,
    { q: ph.faq.collabs.audience.q, a: whoWatches(t) },
    ...proof,
    {
      q: ph.faq.collabs.series.q,
      a: fill(ph.faq.collabs.series.a, { series: SERIES_TITLE, count: series }),
    },
    howHere,
    where,
  ];
}
