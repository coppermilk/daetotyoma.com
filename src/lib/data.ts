/**
 * Единственная точка входа к данным из data/*.json.
 * Правило проекта: цифры и факты на сайте — только отсюда.
 */
import videosJson from '../../data/videos.json';
import audienceJson from '../../data/audience.json';
import filmJson from '../../data/film.json';
import linksJson from '../../data/links.json';

export interface Video {
  playlist: string;
  title: string;
  views: number;
  tiktok_id: string;
  url: string;
  embed: string;
  cover: string | null;             // путь в assets/ («assets/covers/….jpg») или адрес на сайте («/images/tiktok/….webp»)
  cover_width?: number | null;      // размеры обложки с сайта (из src/data/tiktok.json)
  cover_height?: number | null;
  photo_slot_immich_query: number | null;
}

export const videos: Video[] = videosJson.videos;
export const playlistSizes: Record<string, number> = videosJson.playlists_size;
export const audience = audienceJson;
export const film = filmJson;
export const links = linksJson;

export const SITE_NAME = 'Да это Тёма';
export const HANDLE = '@da_eto_tyoma';
/** Префикс <title> всех страниц, как у magicbymikaila.com: «da_eto_tyoma - Главная». */
export const TITLE_PREFIX = 'da_eto_tyoma';

/** Текст в [квадратных скобках] — то, что заполнит Тёма. */
export const isPlaceholder = (s: string) => s.trim().startsWith('[');

/** Подпись-плейсхолдер почты, дословно как в эталоне. */
export const EMAIL_PLACEHOLDER = '[почта для сотрудничества]';

/** Почта для сотрудничества: пока не заполнена в data/links.json — показываем плейсхолдер и пустой mailto:, как в эталоне. */
/**
 * Адрес mailto: с готовыми темой и телом письма (data/links.json → mail): почта открывается уже с вопросами, на которые
 * нужно ответить, — брендам проще написать, а Тёме проще ответить. Пробелы кодируем как %20 («+» почтовые клиенты не понимают).
 */
export type MailKind = 'collab' | 'sketch' | 'casting' | 'manager';
export const mailto = (addr: string, kind: MailKind = 'collab') => {
  const preset = links.mail?.[kind];
  const params = new URLSearchParams();
  if (preset?.subject) params.set('subject', preset.subject);
  if (preset?.body) params.set('body', preset.body);
  const query = params.toString().replace(/\+/g, '%20');
  return `mailto:${addr}${query ? `?${query}` : ''}`;
};

export const email = isPlaceholder(links.email)
  ? { filled: false, display: EMAIL_PLACEHOLDER, href: 'mailto:' }
  : { filled: true, display: links.email, href: mailto(links.email, 'collab') };

export const videoById = (id: string): Video => {
  const v = videos.find((x) => x.tiktok_id === id);
  if (!v) throw new Error(`Видео ${id} нет в data/videos.json`);
  return v;
};

export interface Contact { name: string; email: string }
export const agent: Contact = links.agent;
export const manager: Contact = links.manager;

/** Ссылка на почту представителя: пока вместо адреса плейсхолдер — ведёт на «Контакты», как в эталоне. */
export const mailHref = (addr: string, kind: MailKind = 'collab') => (isPlaceholder(addr) ? '/contact/' : mailto(addr, kind));

/**
 * Cloudflare Web Analytics (без куки): токен из data/links.json → analytics.cloudflare_web_analytics_token.
 * Пустой — маячок не вставляется (например, если включён автоматический вариант в настройках Cloudflare Pages).
 */
export const analyticsToken = (links.analytics?.cloudflare_web_analytics_token || '').trim();
