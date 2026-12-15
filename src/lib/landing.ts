import { audience, cases, playlistSizes, videos, SERIES_PLAYLIST, type Video } from "./data";
import { fmtStat } from "./format";
import { computeTruth, listNetworks, type Truth } from "./truth";
import { allSketches, type Short } from "./shorts";
import { mediaKitFormats } from "./mediakit";
import { phrases, fill } from "../i18n";
import { untranslated } from "../../shared/localized.mjs";
import { isoDay, type Locale } from "../../shared/i18n.mjs";

/**
 * Shared parts of the landing pages for a client's task: questions and answers, example videos and a series. Texts come only
 * from approved ones (mediaKitFormats formats, BIO, the case) and data; numbers come from the single source of truth.
 * Words come from the `landing` catalog in the page's language: every function that writes text takes the locale as a
 * required parameter.
 */
export interface Faq {
  q: string;
  a: string;
}

export const SERIES_KEY = "если бы я учился в хогвартсе";
export { SERIES_PLAYLIST };
/** The series title in the page's language. */
export const seriesTitle = (locale: Locale) => phrases("landing", locale).series.title;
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

/** A "Harry Potter" sketch: hashtags about the universe; best by views first (allSketches is already sorted). */
export async function hpSketches(limit: number): Promise<Short[]> {
  const { sketches } = await allSketches();
  return sketches.filter((s) => s.kind === "short" && s.tags.some((t) => HP_TAGS.includes(t))).slice(0, limit);
}

/** The most popular sketches on any topic — for the general «Реклама у блогера» landing. */
export async function topSketches(limit: number): Promise<Short[]> {
  const { sketches } = await allSketches();
  return sketches.filter((s) => s.kind === "short").slice(0, limit);
}

/** Episodes of the «Если бы я учился в Хогвартсе» series: sketches with this title, best by views first. */
export async function seriesEpisodes(): Promise<Short[]> {
  const { sketches } = await allSketches();
  return sketches.filter((s) => s.kind === "short" && s.key === SERIES_KEY);
}

/** The episode's topic — the first hashtag that is not a common one («#гиппогриф», «#доширак»); none — empty. */
export const episodeTag = (s: Short): string => s.tags.find((t) => !GENERIC_TAGS.has(t)) ?? "";

/** Videos of «Пересказы фильмов» from data/videos.json (ids and addresses, no numbers). */
export const recapVideos = (): Video[] => videos.filter((v) => v.playlist === "Пересказы фильмов");

/** Episode day "2025-04-21" — in the site's time zone, like the date under the player (formatDate). */
const day = (iso: string | null) => (iso ? isoDay(new Date(iso)) : "");
export const episodeName = (s: Short, locale: Locale) =>
  `${fill(phrases("landing", locale).series.episode, { series: seriesTitle(locale), date: day(s.published) })}${episodeTag(s) ? ` (#${episodeTag(s)})` : ""}`;

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** What to show about viewers: one phrase with numbers from the truth and the TikTok Studio snapshot. */
function whoWatches(t: Truth, locale: Locale): string {
  const ph = phrases("landing", locale);
  const v = audience.viewers_7_days;
  const nums = t.followers.total
    ? ` ${fill(ph.faq.audience.numbers, { followers: fmtStat(t.followers.total, locale), views: fmtStat(t.views.year, locale), networks: listNetworks(t, "views", locale), perVideo: fmtStat(t.derived.views_per_video, locale) })}`
    : "";
  return `${fill(ph.faq.audience.text, { age: v.age_18_34, female: v.female })}${nums}`;
}

/**
 * The page's questions and answers. Shown in full on the page and in the FAQPage markup, identically. topic: 'collabs' — the
 * general set, for the «Брендам» page (the brief form is on it), 'hp' — "Harry Potter" ads, 'recaps' — recaps for a
 * premiere. The case in an answer is data text in Russian only: on a page in another language the build names the field
 * (untranslated).
 */
export async function faqFor(topic: "collabs" | "hp" | "recaps", locale: Locale): Promise<Faq[]> {
  const ph = phrases("landing", locale);
  const t = await computeTruth();
  const f = mediaKitFormats(t, "first", locale);
  const series = playlistSizes[SERIES_PLAYLIST];
  const case0 = cases[0];
  const how: Faq = ph.faq.how;
  const where: Faq = ph.faq.where;
  const proof: Faq[] = case0
    ? [
        {
          q: ph.faq.proof.q,
          a: fill(ph.faq.proof.a, {
            partner: case0.partner,
            project: lowerFirst(untranslated(case0.project, locale, "data/cases.json → cases[0].project")),
            year: case0.year,
          }),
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
        a: fill(ph.faq.hp.series.a, { series: seriesTitle(locale), count: series }),
      },
      { q: ph.faq.hp.audience.q, a: whoWatches(t, locale) },
      ...proof,
      how,
      where,
    ];
  if (topic === "recaps")
    return [
      { q: ph.faq.recaps.what.q, a: f[0].text },
      { q: ph.faq.recaps.audience.q, a: whoWatches(t, locale) },
      ...proof,
      how,
      where,
    ];
  // «Брендам» — the brief form is at the bottom of this same page
  const howHere: Faq = ph.faq.collabs.how;
  return [
    {
      q: ph.faq.collabs.what.q,
      a: fill(ph.faq.collabs.what.a, { formats: f.map((x) => lowerFirst(x.title)).join("; ") }),
    },
    ph.faq.collabs.difference,
    { q: ph.faq.collabs.audience.q, a: whoWatches(t, locale) },
    ...proof,
    {
      q: ph.faq.collabs.series.q,
      a: fill(ph.faq.collabs.series.a, { series: seriesTitle(locale), count: series }),
    },
    howHere,
    where,
  ];
}
