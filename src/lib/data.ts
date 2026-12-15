/**
 * The only entry point to the data in data/*.json.
 * Project rule: facts come from here, and all audience numbers only from the single source of truth src/lib/truth.ts
 * (data/audience.json gives only demographics with the snapshot date).
 */
import videosJson from "../../data/videos.json";
import audienceJson from "../../data/audience.json";
import filmJson from "../../data/film.json";
import linksJson from "../../data/links.json";
import casesJson from "../../data/cases.json";
import subtitlesJson from "../../data/subtitles/index.json";
import { phrases } from "../i18n";
import { DEFAULT_LOCALE, type Locale } from "../../shared/i18n.mjs";
import { CasesData, MailData } from "../../shared/localized.mjs";
import { linksIn } from "./routes";

/** A case video for pages: only id, title and addresses; its views come from the feed through src/lib/truth.ts (videos.featured). */
export interface Video {
  playlist: string;
  title: string;
  tiktok_id: string;
  url: string;
  embed: string;
}

export const videos: Video[] = videosJson.videos;
/** The «Продукт в скетче» example video on «Коллаборации»: the sketch key "title|day" (src/lib/best.ts → sketchRef), without
 *  network ids or numbers — the build picks the network, player and views (truth.videos.collabs). */
export interface CollabVideo {
  title: string;
  sketch: string;
}
export const collabVideos: CollabVideo[] = videosJson.collabs ?? [];
export const playlistSizes: Record<string, number> = videosJson.playlists_size;
// The playlist of the series in data/videos.json (playlists_size): a key of the data, not a phrase
export const SERIES_PLAYLIST = "Если бы я учился в Хогвартсе";
export const audience = audienceJson;
/** Demographics for public output (/truth.json, /media-kit.json): without viewer countries — audience geography is hidden on
 *  the site (it works against the local audience). Countries stay in data/audience.json for the admin. */
const { countries: _hiddenCountries, ...publicViewers } = audienceJson.viewers_7_days;
export const publicAudience = { ...audienceJson, viewers_7_days: publicViewers };
export const film = filmJson;
export const links = linksJson;
/** The video subtitle index (data/subtitles/index.json, written by scripts/subtitles.mjs); file parsing and sketch binding — src/lib/subtitles.ts. */
export const subtitlesIndex = subtitlesJson;

/** A collaboration case: a real project as Tyoma described it (data/cases.json). photo and video are optional. */
export interface Case {
  partner: string;
  project: string;
  year: number;
  text: string;
  /** The gist in the third person for machines — in each site language. */
  fact: Record<Locale, string>;
  photo?: string;
  video?: string;
}
export const cases: Case[] = CasesData.parse(casesJson).cases;

const t = phrases("meta");

export const SITE_NAME = t.siteName;
export const HANDLE = "@da_eto_tyoma";
/** The <title> tail of inner pages: «Актёрство — Тёма (da_eto_tyoma)» — the name people search by, and the handle. */
export const TITLE_SUFFIX = t.titleSuffix;
/** The home <title>: the site name and handle in the heading of the main search result (brand queries «Да это Тёма», "da_eto_tyoma", "daetotyoma"). */
export const HOME_TITLE = t.homeTitle;
/** One sentence about Tyoma for machines (llms.txt, JSON-LD): only what is on the site. */
export const BIO = t.bio;
/** Site ownership verification codes for Search Console, Yandex Webmaster and Bing Webmaster Tools (data/links.json →
 *  verification); empty — no meta tag. */
export const verification = {
  google: (links.verification?.google || "").trim(),
  yandex: (links.verification?.yandex || "").trim(),
  bing: (links.verification?.bing || "").trim(),
};

/** Text in [square brackets] is what Tyoma will fill in. */
const isPlaceholder = (s: string) => s.trim().startsWith("[");

/** The email placeholder label, verbatim as in the reference site. */
const EMAIL_PLACEHOLDER = "[почта для сотрудничества]";

/** Collaboration email: until it is filled in data/links.json, show the placeholder and an empty mailto:, as in the reference site. */
/**
 * A mailto: address with a ready subject and body (data/links.json → mail): the mail opens with the questions to answer
 * already in it — easier for brands to write and for Tyoma to reply. Spaces are encoded as %20 (mail clients do not
 * understand "+").
 */
type MailKind = "collab" | "sketch" | "casting" | "manager";
const mail = MailData.parse(links.mail);
export const mailto = (addr: string, kind: MailKind = "collab", lang: Locale = DEFAULT_LOCALE) => {
  // emails per language ({ ru, en, de }): a missing language is a build error, not a silently substituted Russian one
  const preset = mail[kind][lang];
  if (!preset) throw new Error(`data/links.json: у письма mail.${kind} нет языка ${lang}`);
  const params = new URLSearchParams();
  if (preset.subject) params.set("subject", preset.subject);
  if (preset.body) params.set("body", preset.body);
  const query = params.toString().replace(/\+/g, "%20");
  return `mailto:${addr}${query ? `?${query}` : ""}`;
};

export const email = isPlaceholder(links.email)
  ? { filled: false, display: EMAIL_PLACEHOLDER, href: "mailto:" }
  : { filled: true, display: links.email, href: mailto(links.email, "collab") };
/** The same address with the subject and brief in the page's language — for /en/, /de/ (data/links.json → mail.collab.<locale>). */
export const emailIn = (lang: Locale) => (email.filled ? mailto(links.email, "collab", lang) : email.href);
/** The English email — for the "In English" block on «Коллаборации» and for /media-kit/. */
export const emailEn = emailIn("en");

export const videoById = (id: string): Video => {
  const v = videos.find((x) => x.tiktok_id === id);
  if (!v) throw new Error(`Видео ${id} нет в data/videos.json`);
  return v;
};

/** name_latin — the Latin spelling for English and German pages and media-kit.json (standard transliteration; correct it if
 *  the person spells it differently). */
export interface Contact {
  name: string;
  name_latin?: string;
  email: string;
}
export const agent: Contact = links.agent;
export const manager: Contact = links.manager;
/** The name of a representative on a page in a language: as it is written in Russian, in Latin letters elsewhere. */
export const nameIn = (c: Contact, lang: Locale) => (lang === DEFAULT_LOCALE ? c.name : c.name_latin || c.name);

/** Link to the representative's email: while the address is a placeholder it leads to «Контакты», as in the reference site. */
/** The brief form address: every «Написать мне» button leads here (email is the second link). */
export const BRIEF_HREF = "/contact/#brief";
export const mailHref = (addr: string, kind: MailKind = "collab", lang: Locale = DEFAULT_LOCALE) =>
  isPlaceholder(addr) ? linksIn(lang)("/contact/") : mailto(addr, kind, lang);

/**
 * Cloudflare Web Analytics (no cookies): the token from data/links.json → analytics.cloudflare_web_analytics_token.
 * Empty — the beacon is not inserted (e.g. when the automatic variant is on in the Cloudflare Pages settings).
 */
export const analyticsToken = (links.analytics?.cloudflare_web_analytics_token || "").trim();
