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
export const audience = audienceJson;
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
  fact: string;
  fact_en: string;
  fact_de: string;
  photo?: string;
  video?: string;
}
export const cases: Case[] = casesJson.cases;

export const SITE_NAME = "Да это Тёма";
export const HANDLE = "@da_eto_tyoma";
/** Хвост <title> внутренних страниц: «Актёрство — Тёма (da_eto_tyoma)» — имя, по которому ищут, и хендл (обход 01.12, №337). */
export const TITLE_SUFFIX = "Тёма (da_eto_tyoma)";
/** <title> главной: имя сайта и хендл в заголовке главного результата поиска (брендовые запросы «Да это Тёма», «da_eto_tyoma», «daetotyoma»). */
export const HOME_TITLE = "Да это Тёма (da_eto_tyoma) — автор скетчей, актёр, косплеер";
/** Одна фраза о Тёме для машин (llms.txt, JSON-LD): только то, что есть на сайте. */
export const BIO =
  "Тёма — автор комедийных скетчей, актёр и косплеер из Вены: короткие видео про Гарри Поттера, Снейпа, Воланда и бытовые ситуации с миллионами просмотров в TikTok, YouTube и Instagram, главная роль в кино.";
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
type MailKind = "collab" | "collab_en" | "collab_de" | "sketch" | "casting" | "manager";
export const mailto = (addr: string, kind: MailKind = "collab") => {
  const preset = links.mail?.[kind];
  const params = new URLSearchParams();
  if (preset?.subject) params.set("subject", preset.subject);
  if (preset?.body) params.set("body", preset.body);
  const query = params.toString().replace(/\+/g, "%20");
  return `mailto:${addr}${query ? `?${query}` : ""}`;
};

export const email = isPlaceholder(links.email)
  ? { filled: false, display: EMAIL_PLACEHOLDER, href: "mailto:" }
  : { filled: true, display: links.email, href: mailto(links.email, "collab") };
/** Тот же адрес с английской темой и брифом — для блока «In English» на «Коллаборациях» (data/links.json → mail.collab_en). */
export const emailEn = email.filled ? mailto(links.email, "collab_en") : email.href;
/** То же по-немецки — для /de/ (data/links.json → mail.collab_de). */
export const emailDe = email.filled ? mailto(links.email, "collab_de") : email.href;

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

/** Ссылка на почту представителя: пока вместо адреса плейсхолдер — ведёт на «Контакты», как в эталоне. */
/** Адрес формы брифа: все кнопки «Написать мне» ведут сюда (письмо — второй ссылкой). */
export const BRIEF_HREF = "/contact/#brief";
export const mailHref = (addr: string, kind: MailKind = "collab") =>
  isPlaceholder(addr) ? "/contact/" : mailto(addr, kind);

/**
 * Cloudflare Web Analytics (без куки): токен из data/links.json → analytics.cloudflare_web_analytics_token.
 * Пустой — маячок не вставляется (например, если включён автоматический вариант в настройках Cloudflare Pages).
 */
export const analyticsToken = (links.analytics?.cloudflare_web_analytics_token || "").trim();
