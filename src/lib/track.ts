import linksJson from '../../data/links.json';
import filmJson from '../../data/film.json';
import { sourceOfUrl, videoLink, profileLink } from './golinks';
import { loadTikTok } from './tiktok';
import { loadInstagram } from './social';
import { workerFeed } from './youtube';

/**
 * Трекинг исходящих ссылок сайта (решение Тёмы «в самом сайте трекинг по ссылкам»): ссылка на соцсеть или на ролик ведёт
 * через сокращатель с меткой страницы, откуда нажали, — telegram.daetotyoma.com/?s=links, youtube.daetotyoma.com/jt5ukdv?s=premieres
 * (одна конвенция: слово впереди говорит, куда ведёт; у профиля слово и есть адрес).
 * Переход мгновенный, а в разделе «Ссылки» админки видно, с какой страницы сайта куда уходят (срез «Метка размещения»).
 * Профили: имена из PROFILES воркера go (wrangler.toml; те же адреса, что здесь, в data/links.json) — заводятся сами при первом
 * переходе. Ролики: хешевое имя из id, если ролик есть в лентах сборки (иначе сокращатель его не узнает — тогда адрес как есть).
 * Клиентского JS для этого не нужно; почта (mailto:) не трекается.
 */
const norm = (u: string) => u.trim().toLowerCase().replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/, '');

const PROFILES: Record<string, string> = {
  tiktok: linksJson.tiktok,
  telegram: linksJson.telegram,
  youtube: linksJson.youtube.url,
  letterboxd: linksJson.letterboxd || filmJson.letterboxd || '',
};
const profileByUrl = new Map(Object.entries(PROFILES).filter(([, u]) => u).map(([slug, u]) => [norm(u), slug]));

let known: Set<string> | null = null;
/** Ролики, которые есть в лентах сборки: только для них хешевое имя точно разрешится у сокращателя. */
function knownSources(): Set<string> {
  if (known) return known;
  known = new Set<string>();
  for (const v of loadTikTok()?.videos ?? []) known.add(`tiktok:${v.id}`);
  for (const i of workerFeed()?.items ?? []) known.add(`youtube:${i.id}`);
  for (const i of loadInstagram()?.items ?? []) if (i.shortcode) known.add(`instagram:${i.shortcode}`);
  return known;
}

/** Адрес для href: через сокращатель с меткой размещения, если это профиль или известный ролик; иначе как есть. */
export function track(url: string | null | undefined, placement: string): string {
  if (!url || !/^https?:\/\//i.test(url)) return url ?? '';
  const tag = `?s=${encodeURIComponent(placement)}`;
  const profile = profileByUrl.get(norm(url));
  if (profile) return `${profileLink(profile)}${tag}`;
  const source = sourceOfUrl(url);
  if (source && knownSources().has(source)) return `${videoLink(source)}${tag}`;
  return url;
}
