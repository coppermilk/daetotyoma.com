/**
 * Единственная точка входа к данным из data/*.json.
 * Правило проекта: факты — отсюда, а все цифры аудитории — только из единого источника истины src/lib/truth.ts (data/audience.json
 * даёт лишь демографию с датой снимка).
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

/** Ролик-кейс для страниц: только id, название и адреса; его просмотры — из фида через src/lib/truth.ts (videos.featured). */
export interface Video {
  playlist: string;
  title: string;
  tiktok_id: string;
  url: string;
  embed: string;
}

export const videos: Video[] = videosJson.videos;
/** Ролик-пример «Продукт в скетче» на «Коллаборациях»: ключ скетча «название|день» (src/lib/best.ts → sketchRef), без id сетей
 *  и цифр — сеть, плеер и просмотры выбирает сборка (truth.videos.collabs). */
export interface CollabVideo {
  title: string;
  sketch: string;
}
export const collabVideos: CollabVideo[] = videosJson.collabs ?? [];
export const playlistSizes: Record<string, number> = videosJson.playlists_size;
// The playlist of the series in data/videos.json (playlists_size): a key of the data, not a phrase
export const SERIES_PLAYLIST = "Если бы я учился в Хогвартсе";
export const audience = audienceJson;
/** Демография для публичного вывода (/truth.json, /media-kit.json): без стран зрителей — география аудитории на сайте скрыта по решению Тёмы 15.12.2026 (она работает против локальной аудитории). Страны остаются в data/audience.json для админки. */
const { countries: _hiddenCountries, ...publicViewers } = audienceJson.viewers_7_days;
export const publicAudience = { ...audienceJson, viewers_7_days: publicViewers };
export const film = filmJson;
export const links = linksJson;
/** Индекс субтитров роликов (data/subtitles/index.json, пишет scripts/subtitles.mjs); разбор файлов и привязка к скетчам — src/lib/subtitles.ts. */
export const subtitlesIndex = subtitlesJson;

/** Кейс коллаборации: настоящий проект со слов Тёмы (data/cases.json). photo и video необязательны. */
export interface Case {
  partner: string;
  project: string;
  year: number;
  text: string;
  /** Суть в третьем лице для машин — на каждом языке сайта. */
  fact: Record<Locale, string>;
  photo?: string;
  video?: string;
}
export const cases: Case[] = CasesData.parse(casesJson).cases;

const t = phrases("meta");

export const SITE_NAME = t.siteName;
export const HANDLE = "@da_eto_tyoma";
/** Хвост <title> внутренних страниц: «Актёрство — Тёма (da_eto_tyoma)» — имя, по которому ищут, и хендл (обход 01.12, №337). */
export const TITLE_SUFFIX = t.titleSuffix;
/** <title> главной: имя сайта и хендл в заголовке главного результата поиска (брендовые запросы «Да это Тёма», «da_eto_tyoma», «daetotyoma»). */
export const HOME_TITLE = t.homeTitle;
/** Одна фраза о Тёме для машин (llms.txt, JSON-LD): только то, что есть на сайте. */
export const BIO = t.bio;
/** Коды подтверждения владения сайтом для Search Console, Вебмастера и Bing Webmaster Tools (data/links.json → verification); пусто — метатег не ставится. */
export const verification = {
  google: (links.verification?.google || "").trim(),
  yandex: (links.verification?.yandex || "").trim(),
  bing: (links.verification?.bing || "").trim(),
};

/** Текст в [квадратных скобках] — то, что заполнит Тёма. */
const isPlaceholder = (s: string) => s.trim().startsWith("[");

/** Подпись-плейсхолдер почты, дословно как в эталоне. */
const EMAIL_PLACEHOLDER = "[почта для сотрудничества]";

/** Почта для сотрудничества: пока не заполнена в data/links.json — показываем плейсхолдер и пустой mailto:, как в эталоне. */
/**
 * Адрес mailto: с готовыми темой и телом письма (data/links.json → mail): почта открывается уже с вопросами, на которые
 * нужно ответить, — брендам проще написать, а Тёме проще ответить. Пробелы кодируем как %20 («+» почтовые клиенты не понимают).
 */
type MailKind = "collab" | "sketch" | "casting" | "manager";
const mail = MailData.parse(links.mail);
export const mailto = (addr: string, kind: MailKind = "collab", lang: Locale = DEFAULT_LOCALE) => {
  // письма по языкам ({ ru, en, de }): языка у письма нет — это ошибка сборки, а не тихо подставленное русское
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
/** Тот же адрес с темой и брифом на языке страницы — для /en/, /de/ (data/links.json → mail.collab.<язык>). */
export const emailIn = (lang: Locale) => (email.filled ? mailto(links.email, "collab", lang) : email.href);
/** Английское письмо — для блока «In English» на «Коллаборациях» и для /media-kit/. */
export const emailEn = emailIn("en");

export const videoById = (id: string): Video => {
  const v = videos.find((x) => x.tiktok_id === id);
  if (!v) throw new Error(`Видео ${id} нет в data/videos.json`);
  return v;
};

/** name_latin — написание латиницей для страниц на английском и немецком и для media-kit.json (стандартная транслитерация; поправьте, если у человека своё). */
export interface Contact {
  name: string;
  name_latin?: string;
  email: string;
}
export const agent: Contact = links.agent;
export const manager: Contact = links.manager;
/** The name of a representative on a page in a language: as it is written in Russian, in Latin letters elsewhere. */
export const nameIn = (c: Contact, lang: Locale) => (lang === DEFAULT_LOCALE ? c.name : c.name_latin || c.name);

/** Ссылка на почту представителя: пока вместо адреса плейсхолдер — ведёт на «Контакты», как в эталоне. */
/** Адрес формы брифа: все кнопки «Написать мне» ведут сюда (письмо — второй ссылкой). */
export const BRIEF_HREF = "/contact/#brief";
export const mailHref = (addr: string, kind: MailKind = "collab", lang: Locale = DEFAULT_LOCALE) =>
  isPlaceholder(addr) ? linksIn(lang)("/contact/") : mailto(addr, kind, lang);

/**
 * Cloudflare Web Analytics (без куки): токен из data/links.json → analytics.cloudflare_web_analytics_token.
 * Пустой — маячок не вставляется (например, если включён автоматический вариант в настройках Cloudflare Pages).
 */
export const analyticsToken = (links.analytics?.cloudflare_web_analytics_token || "").trim();
