import type { APIRoute } from 'astro';
import { loadTikTok } from '../../lib/tiktok';
import { loadInstagram, loadPinterest } from '../../lib/social';
import { fetchLongAll, fetchShorts, workerFeed, cachedYouTube } from '../../lib/youtube';
import { rankShorts } from '../../lib/shorts';
import { computeReach } from '../../lib/reach';
import { formatDate } from '../../lib/format';

/**
 * Сводка последней сборки для раздела «Обзор» админки (functions/admin/[[path]].js читает этот файл через ASSETS):
 * что лежало в лентах, подписчики, что попало в топ «Контента», из чего сложились цифры главной. Живое состояние лент
 * функция берёт у воркера сама.
 */
const n = (k: number, one: string, few: string, many: string) => {
  const m10 = k % 10, m100 = k % 100;
  const word = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return `${new Intl.NumberFormat('ru-RU').format(k)} ${word}`;
};

export const GET: APIRoute = async () => {
  const tt = loadTikTok();
  const ig = loadInstagram();
  const pin = loadPinterest();
  await Promise.all([fetchLongAll(), fetchShorts()]);
  const ytFeed = workerFeed();
  const yt = cachedYouTube();
  const ranked = await rankShorts();
  const reach = await computeReach();

  const igReels = ig?.items.filter((i) => i.type === 'REELS' || i.type === 'VIDEO').length ?? 0;
  const ytShorts = ytFeed ? ytFeed.items.filter((i) => i.short).length : yt.shorts.length;
  const ytLong = ytFeed ? ytFeed.items.length - ytShorts : yt.videos.length;
  const ytKnown = !!ytFeed || yt.shorts.length > 0 || yt.videos.length > 0;
  const pins = pin?.boards.reduce((s, b) => s + b.pins.length, 0) ?? 0;

  const nets = [
    { id: 'tiktok', name: 'TikTok', at: tt?.fetched_at ?? null, summary: tt ? n(tt.videos.length, 'ролик', 'ролика', 'роликов') : null, followers: tt?.user?.followers ?? null },
    { id: 'youtube', name: 'YouTube', at: ytFeed?.fetched_at ?? null, summary: ytKnown ? `${n(ytShorts, 'короткое', 'коротких', 'коротких')} и ${n(ytLong, 'длинное видео', 'длинных видео', 'длинных видео')}` : null, followers: yt.channel?.subscribers ?? null },
    { id: 'instagram', name: 'Instagram', at: ig?.fetched_at ?? null, summary: ig?.items.length ? `${n(ig.items.length, 'публикация', 'публикации', 'публикаций')}, из них ${n(igReels, 'рилс', 'рилса', 'рилсов')}` : null, followers: ig?.user?.followers ?? null },
    { id: 'pinterest', name: 'Pinterest', at: pin?.fetched_at ?? null, summary: pin?.boards.length ? `${n(pin.boards.length, 'доска', 'доски', 'досок')}, ${n(pins, 'пин', 'пина', 'пинов')}` : null, followers: pin?.user?.followers ?? null },
  ];
  const data = {
    builtAt: new Date().toISOString(),
    nets,
    top: ranked.items.map((s) => ({ platform: s.platform, title: s.title.trim(), views: s.views, url: s.url, copies: s.copies.map((c) => ({ platform: c.platform, views: c.views })) })),
    total: ranked.total,
    reach: reach
      ? { breakdown: reach.breakdown, year: reach.year, allTimeViews: reach.allTimeViews, followers: reach.followers, asOf: reach.asOf, asOfText: reach.asOf ? formatDate(reach.asOf) : '' }
      : null,
  };
  return new Response(JSON.stringify(data, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
