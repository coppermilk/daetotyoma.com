import linksJson from '../../data/links.json';
import filmJson from '../../data/film.json';
import { sourceOfUrl, videoLink, profileLink, videoNames, LINK_DOMAIN } from './golinks';
import { loadTikTok, loadInstagram, loadPinterest } from './feeds';
import { workerFeed } from './youtube';

/**
 * Трекинг исходящих ссылок сайта (решение Тёмы «в самом сайте трекинг по ссылкам»): ссылка на соцсеть или на ролик ведёт
 * через сокращатель — telegram.daetotyoma.com, youtube.daetotyoma.com/jt5ukdv (одна конвенция: слово впереди говорит, куда ведёт;
 * у профиля слово и есть адрес; никаких хвостов ?s= — решение Тёмы «тут должна быть сокращённая ссылка»).
 * Переход мгновенный, а в разделе «Ссылки» админки видно, с какой страницы сайта куда уходят (срез «Метка размещения»):
 * страницу сокращатель узнаёт по referrer (link.daetotyoma.com → links, /contact/ → contact, главная → home).
 * Профили: имена из PROFILES воркера go (wrangler.toml; те же адреса, что здесь, в data/links.json) — заводятся сами при первом
 * переходе. Ролики: хешевое имя из id, если ролик есть в фидах сборки (иначе сокращатель его не узнает — тогда адрес как есть).
 * Клиентского JS для этого не нужно; почта (mailto:) не трекается.
 */
const norm = (u: string) => u.trim().toLowerCase().replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/, '');

const PROFILES: Record<string, string> = {
  tiktok: linksJson.tiktok,
  telegram: linksJson.telegram,
  youtube: linksJson.youtube.url,
  instagram: linksJson.instagram,
  pinterest: linksJson.pinterest,
  letterboxd: linksJson.letterboxd || filmJson.letterboxd || '',
};
const profileByUrl = new Map(Object.entries(PROFILES).filter(([, u]) => u).map(([slug, u]) => [norm(u), slug]));

let known: Set<string> | null = null;
/** Ролики, которые есть в фидах сборки: только для них хешевое имя точно разрешится у сокращателя. */
function knownSources(): Set<string> {
  if (known) return known;
  known = new Set<string>();
  for (const v of loadTikTok()?.videos ?? []) known.add(`tiktok:${v.id}`);
  for (const i of workerFeed()?.items ?? []) known.add(`youtube:${i.id}`);
  for (const i of loadInstagram()?.items ?? []) if (i.shortcode) known.add(`instagram:${i.shortcode}`);
  for (const b of loadPinterest()?.boards ?? []) for (const pin of b.pins) known.add(`pinterest:${pin.id}`);
  return known;
}

/** Адрес ролика для постов: читаемое имя от воркера go (tiktok.daetotyoma.com/chernyy-pidzhak), если оно выдано, иначе хешевый код. */
export async function readableVideoLink(source: string): Promise<string> {
  const name = (await videoNames()).get(source);
  return name ? `https://${source.split(':')[0]}.${LINK_DOMAIN}/${name}` : videoLink(source);
}

/** Адрес для href: через сокращатель, если это профиль или известный ролик; иначе как есть. Без хвоста ?s=: откуда нажали,
 *  сокращатель узнаёт по referrer, поэтому у ссылок из track() стоит referrerpolicy={REFERRER}. */
export function track(url: string | null | undefined): string {
  if (!url || !/^https?:\/\//i.test(url)) return url ?? '';
  const profile = profileByUrl.get(norm(url));
  if (profile) return profileLink(profile);
  const source = sourceOfUrl(url);
  if (source && knownSources().has(source)) return videoLink(source);
  return url;
}

/** Политика referrer для ссылок через сокращатель: полный адрес страницы уходит только на наш же воркер (та же зона daetotyoma.com);
 *  общая политика сайта strict-origin-when-cross-origin оставила бы ему один домен, и метка размещения потерялась бы. */
export const REFERRER = 'no-referrer-when-downgrade' as const;
