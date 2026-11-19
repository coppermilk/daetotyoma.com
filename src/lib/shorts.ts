import platformsJson from '../../data/platforms.json';
import { loadTikTok } from './tiktok';
import { loadInstagram, igEmbedUrl } from './social';
import { fetchLongAll, fetchShorts } from './youtube';

/**
 * Общий топ коротких видео для «Контента»: TikTok + YouTube Shorts + Instagram Reels.
 * По решению Тёмы — просто самые популярные по просмотрам среди всех сетей, без квот и «минимум одного места на сеть»:
 * если у сети нет сильных роликов, её в топе не будет. Один скетч, выложенный в несколько сетей, показывается один раз —
 * копией с наибольшими просмотрами (остальные копии подклеиваются к ней и на страницу не попадают).
 *
 * Копии ищутся по названию без хештегов, но у рубрик название повторяется («Если бы я учился в Хогвартсе» — больше
 * десяти разных выпусков), поэтому копия должна ещё:
 *  - выйти в пределах `dedupe_days` дней (все сети Тёма обычно заполняет в один день);
 *  - совпасть по длительности с точностью до 2 с, если она известна у обоих (TikTok и YouTube её отдают) — так разные
 *    выпуски рубрики не склеиваются;
 *  - у Instagram длительности нет — сравниваются хештеги (у копий они совпадают один в один, у разных выпусков разные),
 *    а если хештегов нет, хватает названия и даты. Из нескольких кандидатов берётся ближайший по дате, по одному на сеть.
 * Чтобы в топе были видны и другие сети, но только сильными роликами (`prefer_other_networks`): если копия скетча в другой
 * сети не слабее `copy_min_share` (половины) просмотров лучшей копии, а её сеть в топе пока представлена меньше, показывается
 * она — так «безопасность хогвартса» идёт плеером Instagram (398 тыс.), а не TikTok (489 тыс.).
 * И общее правило «минимум одно место сети, но только сильным роликом» (`min_one_per_network`): если какой-то сети в топе
 * нет, а её лучший ещё не показанный ролик не слабее `min_one_share` (четверти) просмотров последнего места, он вытесняет
 * последний ролик той сети, у которой мест больше одного. Так в топ попадает YouTube с «угомоните эту сироту» (96 тыс.),
 * а ролики с парой сотен лайков — нет.
 * Веса из data/platforms.json — множители просмотров (1 = как есть), на случай если какую-то сеть надо приподнять.
 */
export type Platform = 'tiktok' | 'youtube' | 'instagram';
export interface Short {
  platform: Platform;
  kind: 'short' | 'long';  // короткий ролик или длинное видео YouTube (длинные участвуют только в дашборде /admin/)
  id: string;
  title: string;
  key: string;             // название без хештегов, упоминаний и знаков — по нему ищутся копии
  tags: string[];          // хештеги без «#», в нижнем регистре, ё = е, по алфавиту
  views: number;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saved: number | null;    // только Instagram
  published: string | null;
  duration: number | null; // секунды, если сеть их отдаёт (TikTok, YouTube)
  url: string;             // страница ролика в соцсети
  embed: string;           // адрес плеера
  score: number;           // просмотры × вес сети (у показанной копии — как у лучшей, чтобы место в топе не менялось)
  also: Platform[];        // где ещё выложен этот скетч
  copies: Short[];         // остальные копии этого скетча (у них copies пустой)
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
}

const cfg = platformsJson.shorts;
export const PLATFORM_NAMES: Record<string, string> = platformsJson.names;
const DAY = 86_400_000;
const DURATION_TOLERANCE = 2; // секунд
const MIN_KEY = 4;            // слишком короткое название («ха») копией не считаем

/** «TikTok», «TikTok и YouTube», «TikTok, YouTube и Instagram». */
export function listPlatforms(platforms: string[]): string {
  const names = platforms.map((p) => PLATFORM_NAMES[p] ?? p);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
}

/** Ключ названия: без тегов, упоминаний, эмодзи и знаков, в нижнем регистре, ё = е. */
export function titleKey(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/@[\w.]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const normTag = (t: string) => t.replace(/^#/, '').toLowerCase().replace(/ё/g, 'е');

/** Хештеги ролика: из готового списка сети или из текста; без «#», в нижнем регистре, без повторов, по алфавиту. */
export function hashtags(text: string, given?: string[] | null): string[] {
  const list = given?.length ? given.map(normTag) : [...(text || '').matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => normTag(m[1]));
  return [...new Set(list)].sort();
}

const time = (s: Short) => (s.published ? Date.parse(s.published) || 0 : 0);

/** Тот же скетч в другой сети (или явный повтор в той же)? Правила — в шапке файла. */
export function sameSketch(a: Short, b: Short, days: number = cfg.dedupe_days ?? 14): boolean {
  if (a.key !== b.key || a.key.length < MIN_KEY) return false;
  const ta = time(a), tb = time(b);
  if (ta && tb && Math.abs(ta - tb) > days * DAY) return false;
  if (a.duration != null && b.duration != null) return Math.abs(a.duration - b.duration) <= DURATION_TOLERANCE;
  if (a.platform === b.platform) return false; // внутри одной сети без длительности повтор не отличить от нового выпуска
  if (a.tags.length && b.tags.length) return a.tags.join(' ') === b.tags.join(' ');
  return true;
}

/** Чем меньше, тем вероятнее копия: разница в днях, при равенстве — в секундах. */
const distance = (a: Short, b: Short) =>
  (Math.abs(time(a) - time(b)) / DAY) * 1000 + (a.duration != null && b.duration != null ? Math.abs(a.duration - b.duration) : 0);

/** Собрать все ролики из лент в одном формате: короткие всех сетей и длинные видео YouTube. */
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
    const reels = ig.items.filter((i) => (i.type === 'REELS' || i.type === 'VIDEO') && i.shortcode);
    for (const i of reels) {
      items.push({
        platform: 'instagram',
        kind: 'short',
        id: i.id,
        title: i.title,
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
  sketchesMemo ??= collect().then((items) => ({ sketches: cluster(items), items }));
  return sketchesMemo;
}

/** Склейка копий: самые популярные первыми, они и будут «оригиналами», к которым подклеиваются копии послабее. */
function cluster(items: Short[]): Short[] {
  items.sort((a, b) => b.score - a.score || b.views - a.views || time(b) - time(a));
  const byKey = new Map<string, Short[]>();
  for (const it of items) {
    if (it.key.length < MIN_KEY) continue;
    const list = byKey.get(it.key) ?? [];
    list.push(it);
    byKey.set(it.key, list);
  }

  const claimed = new Set<Short>();
  const unique: Short[] = [];
  for (const a of items) {
    if (claimed.has(a)) continue;
    claimed.add(a);
    if (cfg.dedupe_titles) {
      const taken = new Set<Platform>(); // по одной копии на сеть — ближайшей по дате
      const copies = (byKey.get(a.key) ?? []).filter((b) => !claimed.has(b) && sameSketch(a, b)).sort((x, y) => distance(a, x) - distance(a, y));
      for (const b of copies) {
        if (taken.has(b.platform)) continue;
        taken.add(b.platform);
        claimed.add(b);
        a.copies.push(b);
        if (b.platform !== a.platform && !a.also.includes(b.platform)) a.also.push(b.platform);
      }
    }
    unique.push(a);
  }
  return mergeByTime(unique);
}

/** Длительность скетча: у лучшей копии или у любой копии, где она известна. */
const durationOf = (s: Short) => [s, ...s.copies].map((c) => c.duration).find((d) => d != null) ?? null;
const earliest = (s: Short) => Math.min(...[s, ...s.copies].map(time).filter((t) => t > 0));
const platformsOf = (s: Short) => new Set<Platform>([s, ...s.copies].map((c) => c.platform));

/**
 * Второй проход: тот же ролик с разными подписями в разных сетях (решение Тёмы «это одно и то же видео»: «Дедушка тоже начинал
 * с плана» на YouTube и Instagram и «лопату, кстати, так и не нашли» в TikTok). Склеиваем два скетча, если их сети не пересекаются,
 * оба вышли в пределах same_video_hours, а длительность известна у обоих и совпадает с точностью до 2 с. Без длительности
 * (только Instagram) не склеиваем — слишком легко ошибиться. Длинные видео не трогаем.
 */
function mergeByTime(unique: Short[]): Short[] {
  const hours = cfg.same_video_hours ?? 0;
  if (!(hours > 0)) return unique;
  const merged = new Set<Short>();
  const log: string[] = [];
  for (let i = 0; i < unique.length; i++) {
    const a = unique[i]!;
    if (merged.has(a) || a.kind !== 'short') continue;
    for (let j = i + 1; j < unique.length; j++) {
      const b = unique[j]!;
      if (merged.has(b) || b.kind !== 'short') continue;
      const da = durationOf(a), db = durationOf(b);
      if (da == null || db == null || Math.abs(da - db) > DURATION_TOLERANCE) continue;
      const ta = earliest(a), tb = earliest(b);
      if (!Number.isFinite(ta) || !Number.isFinite(tb) || Math.abs(ta - tb) > hours * 3_600_000) continue;
      const pa = platformsOf(a);
      if ([...platformsOf(b)].some((p) => pa.has(p))) continue;
      merged.add(b);
      for (const c of [b, ...b.copies]) {
        c.copies = [];
        a.copies.push(c);
        if (c.platform !== a.platform && !a.also.includes(c.platform)) a.also.push(c.platform);
      }
      log.push(`«${a.title.trim().slice(0, 40)}» + «${b.title.trim().slice(0, 40)}» (${da} с, ${listPlatforms([...platformsOf(a)])})`);
    }
  }
  if (log.length) console.log(`[shorts] склеено по дате и длительности: ${log.join('; ')}`);
  return unique.filter((s) => !merged.has(s));
}

export async function rankShorts(limit: number = cfg.limit): Promise<ShortsResult> {
  const { sketches, items } = await allSketches();
  const unique = sketches.filter((s) => s.kind === 'short');
  const counts: Partial<Record<Platform, number>> = {};
  for (const it of items) if (it.kind === 'short') counts[it.platform] = (counts[it.platform] ?? 0) + 1;
  const platforms = Object.keys(counts) as Platform[];

  // Топ: по одному скетчу, самые популярные первыми. Если у скетча есть почти такая же сильная копия в сети, которой
  // в топе пока меньше, показываем её — так другие сети видны, но слабые ролики не проходят
  type Choice = { anchor: Short; pick: Short }; // anchor — лучшая копия скетча (по ней место в топе), pick — что показываем
  const choices: Choice[] = [];
  const shown: Partial<Record<Platform, number>> = {};
  const count = (p: Platform) => shown[p] ?? 0;
  const asPick = (anchor: Short, copy: Short): Short => {
    if (copy === anchor) return anchor;
    const rest = [anchor, ...anchor.copies.filter((c) => c !== copy)];
    return { ...copy, score: anchor.score, copies: rest, also: [...new Set(rest.map((c) => c.platform).filter((p) => p !== copy.platform))] };
  };
  for (const a of unique) {
    if (a.views <= 0) continue;
    if (choices.length >= limit) break;
    let pick = a;
    if (cfg.prefer_other_networks) {
      const alt = a.copies
        .filter((c) => c.views >= (cfg.copy_min_share ?? 0.5) * a.views && count(c.platform) < count(a.platform))
        .sort((x, y) => y.views - x.views)[0];
      if (alt) pick = asPick(a, alt);
    }
    shown[pick.platform] = count(pick.platform) + 1;
    choices.push({ anchor: a, pick });
  }

  // Минимум одно место каждой сети, но только сильным роликом: если сети в топе нет, а её лучший ещё не показанный ролик
  // не слабее min_one_share от последнего места, он вытесняет с конца ролик сети, у которой мест больше одного
  if (cfg.min_one_per_network && limit > 0 && choices.length >= limit) {
    const floor = (cfg.min_one_share ?? 0.25) * choices[choices.length - 1].anchor.views;
    const taken = new Set(choices.map((c) => c.anchor));
    for (const p of platforms) {
      if (count(p)) continue;
      const best = unique
        .filter((c) => !taken.has(c))
        .flatMap((c) => [c, ...c.copies].filter((x) => x.platform === p && x.views > 0).map((x) => ({ anchor: c, pick: asPick(c, x) })))
        .sort((x, y) => y.pick.views - x.pick.views)[0];
      if (!best || best.pick.views < floor) continue;
      let drop = -1;
      for (let i = choices.length - 1; i >= 0; i--) {
        if (count(choices[i].pick.platform) > 1) { drop = i; break; }
      }
      if (drop < 0) break;
      shown[choices[drop].pick.platform] = count(choices[drop].pick.platform) - 1;
      choices.splice(drop, 1);
      shown[p] = 1;
      taken.add(best.anchor);
      choices.push(best);
    }
    choices.sort((x, y) => y.anchor.score - x.anchor.score || y.anchor.views - x.anchor.views);
  }

  return { items: choices.map((c) => c.pick), counts, platforms, total: unique.length };
}
