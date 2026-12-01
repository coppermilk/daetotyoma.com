import platformsJson from '../../data/platforms.json';
import overridesJson from '../../data/merge_overrides.json';
import { clusterItems, type ClusterItem, type ClusterReport, type Overrides } from './cluster';
import { hashName, sourceKey } from './golinks';
import { loadTikTok, loadInstagram, loadPinterest, igEmbedUrl, loadSiteOverrides } from './feeds';
import { mergeOverrides } from '../../shared/sketch.mjs';
import { pickTop, titleKey } from './top';
import { bestCopy } from './best';
import { viewsOf, carryViews, readIgViews, writeIgViews } from './igviews';
import { fetchLongAll, fetchShorts } from './youtube';

/**
 * Общий топ коротких видео для «Контента»: TikTok + YouTube Shorts + Instagram Reels (+ одно место Pinterest).
 * Самые популярные по просмотрам среди всех сетей; место сети гарантировано только сильным роликом (ниже). Один скетч, выложенный в несколько сетей, показывается один раз —
 * копией с наибольшими просмотрами (остальные копии подклеиваются к ней и на страницу не попадают).
 *
 * Копии ищутся общим модулем склейки src/lib/cluster.ts (правило в docs/ANNOUNCE.md): по подписи после нормализации,
 * дате и длительности, с длинным окном для одинаковых подписей, слабой склейкой по хештегам и повторами в одной сети;
 * ручные правки — data/merge_overrides.json и решения со страницы скетча в админке. Один и тот же результат у «Постов», «Контента» и «Видео».
 * Чтобы в топе были видны и другие сети, но только сильными роликами (`prefer_other_networks`): если копия скетча в другой
 * сети не слабее `copy_min_share` (половины) просмотров лучшей копии, а её сеть в топе пока представлена меньше, показывается
 * она — так «безопасность хогвартса» идёт плеером Instagram (398 тыс.), а не TikTok (489 тыс.).
 * И общее правило «минимум одно место сети, но только сильным роликом» (`min_one_per_network`): если какой-то сети в топе
 * нет, а её лучший ещё не показанный ролик не слабее `min_one_share` (четверти) просмотров последнего места, он вытесняет
 * последний ролик той сети, у которой мест больше одного. Так в топ попадает YouTube с «угомоните эту сироту» (96 тыс.),
 * а ролики с парой сотен лайков — нет.
 * Pinterest (просмотров у пинов нет): самый свежий пин-видео; подклеен к скетчу в топе — ссылка у этого скетча, иначе занимает
 * последнее место сети, у которой мест больше одного. Отбор — чистый модуль src/lib/top.ts (тест tests/shorts-top.test.mjs).
 * Веса из data/platforms.json — множители просмотров (1 = как есть), на случай если какую-то сеть надо приподнять.
 */
export type Platform = 'tiktok' | 'youtube' | 'instagram' | 'pinterest'; // pinterest — только место в топе «Контента», в склейку не идёт
export interface Short {
  platform: Platform;
  kind: 'short' | 'long';  // короткий ролик или длинное видео YouTube (длинные участвуют только в дашборде /admin/)
  id: string;
  title: string;
  caption: string;         // подпись целиком, как в сети: с хештегами, никами, ссылками — по ней склеиваются копии (cluster.ts)
  key: string;             // название без хештегов, упоминаний и знаков — ключ рубрики
  tags: string[];          // хештеги без «#», в нижнем регистре, ё = е, по алфавиту
  views: number;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saved: number | null;    // только Instagram
  published: string | null;
  duration: number | null; // секунды, если сеть их отдаёт (TikTok, YouTube)
  url: string;             // страница ролика в соцсети
  embed: string;           // адрес плеера (у пина Pinterest пусто: плеера нет, карточка — обложка со ссылкой)
  video?: boolean;         // только пин Pinterest: пин-видео — на «Контенте» виджет пина (Player.astro), иначе карточка
  cover?: string | null;   // только пин Pinterest: обложка на сайте (public/images/pinterest/<id>.webp, fetch-feeds)
  score: number;           // просмотры × вес сети (у показанной копии — как у лучшей, чтобы место в топе не менялось)
  also: Platform[];        // где ещё выложен этот скетч
  copies: Short[];         // остальные копии этого скетча (у них copies пустой)
  pin?: string | null;     // только в топе «Контента»: id пина Pinterest, подклеенного к этому скетчу (ссылка pinterest.daetotyoma.com)
}
export interface ShortsResult {
  items: Short[];                            // топ, самые популярные первыми
  counts: Partial<Record<Platform, number>>; // сколько коротких роликов было в каждой сети (вместе с копиями)
  platforms: Platform[];                     // сети, из которых были ролики
  total: number;                             // разных скетчей после склейки копий
}
export interface SketchesResult {
  sketches: Short[];   // все скетчи и длинные видео: лучшая копия + остальные в copies, по убыванию просмотров
  items: Short[];      // все ролики всех сетей до склейки
  report: ClusterReport; // спорные места склейки: два кандидата на одно место, другая нарезка, что склеилось не по тексту
}

const cfg = platformsJson.shorts;
const mergeCfg = platformsJson.merge;
export const PLATFORM_NAMES: Record<string, string> = platformsJson.names;

/** «TikTok», «TikTok и YouTube», «TikTok, YouTube и Instagram». */
export function listPlatforms(platforms: string[]): string {
  const names = platforms.map((p) => PLATFORM_NAMES[p] ?? p);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
}

export { titleKey };

const normTag = (t: string) => t.replace(/^#/, '').toLowerCase().replace(/ё/g, 'е');

/** Хештеги ролика: из готового списка сети или из текста; без «#», в нижнем регистре, без повторов, по алфавиту. */
export function hashtags(text: string, given?: string[] | null): string[] {
  const list = given?.length ? given.map(normTag) : [...(text || '').matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => normTag(m[1]));
  return [...new Set(list)].sort();
}

const time = (s: Short) => (s.published ? Date.parse(s.published) || 0 : 0);

/** Собрать все ролики из фидов в одном формате: короткие всех сетей и длинные видео YouTube. */
async function collect(): Promise<Short[]> {
  const weights = cfg.weights as Partial<Record<Platform, number>>;
  const weight = (p: Platform) => weights[p] ?? 1;
  const items: Short[] = [];

  const tt = loadTikTok();
  if (tt) {
    for (const v of tt.videos) {
      items.push({
        platform: 'tiktok',
        kind: 'short',
        id: v.id,
        title: v.title,
        caption: v.description || v.title,
        key: titleKey(v.title || v.description),
        tags: hashtags(v.title || v.description, v.hashtags),
        views: v.views ?? 0,
        likes: v.likes ?? null,
        comments: v.comments ?? null,
        shares: v.shares ?? null,
        saved: null,
        published: v.created_at || null,
        duration: v.duration ?? null,
        url: v.url ?? `https://www.tiktok.com/@da_eto_tyoma/video/${v.id}`,
        embed: `https://www.tiktok.com/player/v1/${v.id}?rel=0`,
        score: (v.views ?? 0) * weight('tiktok'),
        also: [],
        copies: [],
      });
    }
  }

  const [ytShorts, ytLong] = await Promise.all([fetchShorts(), fetchLongAll()]);
  for (const [kind, list] of [['short', ytShorts], ['long', ytLong]] as const) {
    for (const v of list) {
      items.push({
        platform: 'youtube',
        kind,
        id: v.id,
        title: v.title,
        caption: v.title,
        key: titleKey(v.title),
        tags: hashtags(v.title),
        views: v.views ?? 0,
        likes: v.likes ?? null,
        comments: v.comments ?? null,
        shares: null,
        saved: null,
        published: v.published || null,
        duration: v.seconds ?? null,
        url: kind === 'short' ? `https://www.youtube.com/shorts/${v.id}` : v.url,
        embed: `https://www.youtube-nocookie.com/embed/${v.id}?rel=0`,
        score: (v.views ?? 0) * weight('youtube'),
        also: [],
        copies: [],
      });
    }
  }

  const ig = loadInstagram();
  if (ig) {
    const raw = ig.items.filter((i) => (i.type === 'REELS' || i.type === 'VIDEO') && i.shortcode);
    // Просмотры Instagram — только из insights. Пришли → запомнить снимок (data/instagram-views.json); не пришли → ранжировать по
    // последним известным из снимка, чтобы рилсы не пропадали с «Контента» (23.11.2026 Meta отвечала «(#10) нет права»)
    const fresh = viewsOf(raw);
    if (fresh) writeIgViews({ as_of: ig.fetched_at, views: fresh });
    const { items: reels, carried, as_of } = carryViews(raw, fresh ? null : readIgViews());
    if (carried) console.warn(`[shorts] Instagram без просмотров (insights${ig.insights?.errors?.length ? `: ${ig.insights.errors[0]}` : ''}) — ролики ранжируются по последним известным просмотрам от ${as_of}`);
    for (const i of reels) {
      items.push({
        platform: 'instagram',
        kind: 'short',
        id: i.id,
        title: i.title,
        caption: i.caption || i.title,
        key: titleKey(i.title || i.caption),
        tags: hashtags(i.caption, i.hashtags),
        views: i.views ?? 0, // без insights просмотров нет — такой ролик в топ не попадёт, но копией учтётся
        likes: i.likes,
        comments: i.comments,
        shares: i.shares,
        saved: i.saved,
        published: i.timestamp,
        duration: null,
        url: i.permalink ?? `https://www.instagram.com/reel/${i.shortcode}/`,
        embed: igEmbedUrl(i)!,
        score: (i.views ?? 0) * weight('instagram'),
        also: [],
        copies: [],
      });
    }
  }
  return items;
}

let sketchesMemo: Promise<SketchesResult> | null = null;

/** Все ролики всех сетей, склеенные в скетчи (лучшая копия + copies). Считается один раз за сборку: «Контент», /admin/, выгрузки. */
export function allSketches(): Promise<SketchesResult> {
  sketchesMemo ??= collect().then((items) => {
    const { sketches, report } = cluster(items);
    for (const r of report.ambiguous) console.log(`[sketches] два кандидата на место ${PLATFORM_NAMES[r.net] ?? r.net} у «${r.title}»: ${r.ids.join(', ')} — не склеено`);
    for (const r of report.cuts) console.log(`[sketches] другая нарезка «${r.title}»: ${r.ids.join(' и ')} — не склеено`);
    if (report.merged.length) console.log(`[sketches] склеено не по тексту: ${report.merged.map((m) => `${m.ids.join('+')} (${m.how})`).join('; ')}`);
    return { sketches, items, report };
  });
  return sketchesMemo;
}

/** Имя короткой ссылки ролика без папки (n7su53s): так ролик называется в правках, отчётах и в «Постах». */
export const shortName = (s: Short) => hashName(sourceKey(s.platform, s.id, s.url)).split('/')[1]!;

/**
 * Склейка копий — общий модуль src/lib/cluster.ts (правило в docs/ANNOUNCE.md), конфиг data/platforms.json → merge,
 * ручные правки data/merge_overrides.json. Длинные видео YouTube в склейке не участвуют. Представитель скетча — копия с
 * наибольшими просмотрами (bestCopy, src/lib/best.ts) (она и будет «оригиналом» в топе «Контента»); остальные в copies: сначала по одной на сеть,
 * потом повторы в той же сети (перезаливы).
 */
function cluster(items: Short[]): { sketches: Short[]; report: ClusterReport } {
  const shorts = items.filter((s) => s.kind === 'short');
  const byId = new Map<string, Short>();
  const input: ClusterItem[] = shorts.map((s) => {
    const id = shortName(s);
    byId.set(id, s);
    return { id, net: s.platform, text: s.caption, tags: s.tags, published: s.published, duration: s.duration };
  });
  // ручные правки: файл репозитория плюс решения со страницы скетча в админке (src/data/merge-overrides.json, шаг сборки)
  const { groups, report } = clusterItems(input, mergeCfg, mergeOverrides(overridesJson, loadSiteOverrides()) as Overrides);
  const sketches: Short[] = [];
  for (const g of groups) {
    const members = g.ids.map((id) => byId.get(id)!).filter(Boolean);
    const repeats = new Set(g.repeats);
    const main = members.filter((m) => !repeats.has(shortName(m)));
    // Какую копию показывать — общая функция с «Коллаборациями» (src/lib/best.ts): больше просмотров, при равенстве — лайков
    const best = bestCopy(main) ?? members[0]!;
    best.copies = [...main.filter((m) => m !== best), ...members.filter((m) => repeats.has(shortName(m)))];
    best.also = [...new Set(best.copies.map((c) => c.platform).filter((p) => p !== best.platform))];
    sketches.push(best);
  }
  for (const l of items) if (l.kind === 'long') sketches.push(l);
  sketches.sort((a, b) => b.score - a.score || b.views - a.views || time(b) - time(a));
  return { sketches, report };
}

export async function rankShorts(limit: number = cfg.limit): Promise<ShortsResult> {
  const { sketches, items } = await allSketches();
  const unique = sketches.filter((s) => s.kind === 'short');
  const counts: Partial<Record<Platform, number>> = {};
  for (const it of items) if (it.kind === 'short') counts[it.platform] = (counts[it.platform] ?? 0) + 1;
  const platforms = Object.keys(counts) as Platform[];

  const pins = loadPinterest()?.boards ?? [];
  if (pins.some((b) => b.pins.length)) counts.pinterest = pins.reduce((n, b) => n + b.pins.length, 0);
  const top = pickTop(unique, platforms, { ...cfg, limit }, pins);
  return { items: top.map((t) => (t.pin ? { ...t.item, pin: t.pin } : t.item)), counts, platforms: Object.keys(counts) as Platform[], total: unique.length };
}
