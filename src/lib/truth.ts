/**
 * Единый источник истины для цифр сайта (решение Тёмы 20.11.2026): один расчёт за сборку по формулам shared/metrics.mjs над
 * фидами src/data/*.json. Всё, что показывает цифры — главная, «Коллаборации», «Контент», llms.txt, медиакит, JSON-LD, /truth.json,
 * /admin/data.json и через него админка, — читает только отсюда. Правило: новая цифра на странице = новое поле Truth + строка в
 * scripts/truth-check.mjs. Ручной снимок TikTok Studio (data/audience.json) даёт только то, чего нет в API: демографию с датой.
 *
 * Без фидов или без части сетей из снимка (воркер не ответил при сборке) берётся снимок последней истины data/truth.json целиком,
 * с пометкой stale и громким логом — сайт не подменяет цифры ручными, не выдумывает и не «проседает» до оставшихся сетей;
 * без снимка цифр не будет вовсе (страницы это переживают).
 */
import fs from 'node:fs';
import path from 'node:path';
import { summarize, itemsOf, sketchViews, incomplete, DEFINITIONS, NETWORKS } from '../../shared/metrics.mjs';
import type { WorkerYouTube } from './youtube';
import { loadTikTok, loadInstagram, loadPinterest, loadTelegram } from './feeds';
import { workerFeed, fetchLongAll, fetchShorts, cachedYouTube } from './youtube';
import { audience, links, videos as featuredList, collabVideos } from './data';

export interface TruthSource { net: string; name: string; kind: 'video' | 'channel'; fetched_at: string | null; items: number }
/** Форма сводки summarize() из shared/metrics.mjs (модуль без типов — описываем здесь). */
interface Summary {
  as_of: string | null; sources: TruthSource[];
  followers: { total: number; by: Record<string, number> };
  views: { all_time: number; by: Record<string, number>; year: number; year_by: Record<string, number> };
  engagement_year: { likes: number; shares: number; comments: number; videos: number };
  videos: { total: number; by: Record<string, number> };
}
export interface Featured { net: string; title: string; url: string | null; views: number | null }
/** Ролик-пример «Коллабораций»: просмотры суммарно по сетям (shared/metrics.mjs → sketchViews), by — по каждой сети. */
export interface CollabTruth { title: string; views: number | null; by: Record<string, number> }
export interface Truth {
  generated_at: string;
  as_of: string | null;                 // самый старый из фидов, попавших в сборку
  stale: boolean;                       // true — цифры из снимка data/truth.json, фидов при сборке не было
  followers: { total: number; by: Record<string, number> };
  views: { all_time: number; by: Record<string, number>; year: number; year_by: Record<string, number> };
  engagement_year: { likes: number; shares: number; comments: number; videos: number };
  videos: { total: number; by: Record<string, number>; featured: Record<string, Featured>; collabs?: Record<string, CollabTruth> };
  demographics: { source: string; as_of: string | null; viewers_7_days: typeof audience.viewers_7_days; followers: typeof audience.followers; traffic: typeof audience.traffic; posting: string };
  profiles: Record<string, string>;      // адреса профилей по сетям (Instagram — из фида, остальные — data/links.json)
  sources: TruthSource[];
  definitions: typeof DEFINITIONS;
}

const SNAPSHOT = path.join(process.cwd(), 'data', 'truth.json');
const dateOf = (source: string): string | null => { const m = source.match(/(\d{2})\.(\d{2})\.(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const profilesOf = (igUser: string | null | undefined): Record<string, string> => {
  const p: Record<string, string> = {};
  if (links.tiktok) p.tiktok = links.tiktok;
  if (links.youtube?.url) p.youtube = links.youtube.url;
  if (igUser) p.instagram = `https://www.instagram.com/${igUser}/`;
  if (links.telegram) p.telegram = links.telegram;
  return p;
};
const demographics = (): Truth['demographics'] => ({ source: audience.source, as_of: dateOf(audience.source), viewers_7_days: audience.viewers_7_days, followers: audience.followers, traffic: audience.traffic, posting: audience.posting });

let memo: Promise<Truth> | null = null;
/** Считается один раз за сборку: все страницы и выгрузки получают один и тот же объект. */
export function computeTruth(): Promise<Truth> {
  memo ??= compute();
  return memo;
}

/** Имена сетей для подписей: 'views' — где считаются просмотры («TikTok, YouTube и Instagram»), 'all' — все сети сборки;
 *  and — союз перед последней сетью (для «In English» — 'and'). */
export const listNetworks = (t: Truth, kind: 'views' | 'all' = 'views', and = 'и'): string => {
  const names = t.sources.filter((s) => kind === 'all' || t.views.by[s.net] != null).map((s) => s.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}` : names[0] ?? '';
};

async function compute(): Promise<Truth> {
  const tt = loadTikTok(), ig = loadInstagram(), pin = loadPinterest(), tg = loadTelegram();
  // YouTube: фид воркера; без него — запасные пути youtube.ts (ключ API, RSS, кэш) в той же форме фида
  let yt: WorkerYouTube | Record<string, unknown> | null = workerFeed();
  const [long, shorts] = await Promise.all([fetchLongAll(), fetchShorts()]);
  if (!yt) {
    const cache = cachedYouTube();
    const items = [...long, ...shorts];
    yt = items.length ? { fetched_at: cache.fetched, channel: cache.channel ? { subscribers: cache.channel.subscribers } : null, items: items.map((v) => ({ id: v.id, title: v.title, published_at: v.published, views: v.views, likes: v.likes, comments: v.comments, url: v.url })) } : null;
  }
  const s = summarize({ tiktok: tt, youtube: yt, instagram: ig, pinterest: pin, telegram: tg }) as Summary;
  // Истина либо полная, либо прошлая: если какой-то сети из снимка в этой сборке нет (воркер не ответил, фид пустой) или она
  // пришла без просмотров (Instagram без insights, 23.11.2026), цифры не «проседают» молча до оставшихся сетей — берётся снимок
  // целиком с пометкой stale. Отключённая навсегда сеть уйдёт из снимка только после удаления data/truth.json (тогда следующая
  // сборка запишет новый).
  const snap = readSnapshot();
  const { missing, degraded } = incomplete(s, snap);
  if (!s.sources.some((x: TruthSource) => x.kind === 'video') || missing.length || degraded.length) {
    if (snap) {
      const igErrors = (ig as { insights?: { errors?: string[] } } | null)?.insights?.errors ?? [];
      const why = [missing.length ? `в сборке нет фидов: ${missing.join(', ')}` : '', degraded.length ? `фид без просмотров: ${degraded.join(', ')}${igErrors.length ? ` (${igErrors.join('; ')})` : ''}` : ''].filter(Boolean).join('; ') || 'фидов при сборке нет';
      console.warn(`[truth] ${why} — цифры из снимка data/truth.json на ${snap.as_of} (stale)`);
      return { ...snap, generated_at: new Date().toISOString(), stale: true, demographics: demographics(), profiles: snap.profiles ?? profilesOf(null) };
    }
    console.warn('[truth] фидов нет и снимка data/truth.json нет — цифр на сайте не будет');
    return { generated_at: new Date().toISOString(), as_of: null, stale: true, followers: { total: 0, by: {} }, views: { all_time: 0, by: {}, year: 0, year_by: {} }, engagement_year: { likes: 0, shares: 0, comments: 0, videos: 0 }, videos: { total: 0, by: {}, featured: {} }, demographics: demographics(), profiles: profilesOf(null), sources: [], definitions: DEFINITIONS };
  }
  // Ролики-кейсы со страниц (data/videos.json: только id, название, адрес) — их просмотры из фида по id
  const featured: Record<string, Featured> = {};
  const ttItems = itemsOf('tiktok', tt) as Array<{ id: string; views: number | null }>;
  for (const v of featuredList) featured[v.tiktok_id] = { net: 'tiktok', title: v.title, url: v.url, views: ttItems.find((i) => i.id === v.tiktok_id)?.views ?? snap?.videos.featured?.[v.tiktok_id]?.views ?? null };
  // Ролики-примеры «Коллабораций» (data/videos.json → collabs): просмотры суммарно по сетям; ролика нет в фидах — из снимка
  const collabs: Record<string, CollabTruth> = {};
  for (const v of collabVideos) {
    const sv = sketchViews({ tiktok: v.tiktok_id, youtube: v.youtube_id, instagram: v.instagram_id }, { tiktok: tt, youtube: yt, instagram: ig }) as { total: number | null; by: Record<string, number> };
    const old = snap?.videos.collabs?.[v.tiktok_id];
    collabs[v.tiktok_id] = sv.total != null ? { title: v.title, views: sv.total, by: sv.by } : { title: v.title, views: old?.views ?? null, by: old?.by ?? {} };
  }
  const truth: Truth = {
    generated_at: new Date().toISOString(), as_of: s.as_of, stale: false,
    followers: s.followers, views: s.views, engagement_year: s.engagement_year,
    videos: { total: s.videos.total, by: s.videos.by, featured, collabs },
    demographics: demographics(), profiles: profilesOf(ig?.user?.username), sources: s.sources, definitions: DEFINITIONS,
  };
  writeSnapshot(truth);
  console.log(`[truth] подписчики ${truth.followers.total} ${JSON.stringify(truth.followers.by)}; просмотры всего ${truth.views.all_time}, за 365 дней ${truth.views.year}; сети: ${truth.sources.map((x) => `${x.net} ${x.items} от ${x.fetched_at ?? '?'}`).join(', ')}`);
  return truth;
}

function readSnapshot(): Truth | null {
  try { return JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as Truth; } catch { return null; }
}
/** Снимок без generated_at: при тех же цифрах файл не меняется (в git — последняя известная истина). */
function writeSnapshot(truth: Truth) {
  const { generated_at: _g, ...rest } = truth;
  const next = JSON.stringify({ ...rest, stale: false }, null, 1) + '\n';
  try { if (fs.existsSync(SNAPSHOT) && fs.readFileSync(SNAPSHOT, 'utf8') === next) return; fs.writeFileSync(SNAPSHOT, next); }
  catch (e) { console.warn(`[truth] снимок не записан: ${(e as Error).message}`); }
}
export { NETWORKS };
