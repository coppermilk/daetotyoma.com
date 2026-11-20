import type { APIRoute } from 'astro';
import { loadTikTok, loadInstagram, loadPinterest, loadTelegram, type HistoryPoint } from '../../lib/feeds';
import { fetchLongAll, fetchShorts, workerFeed, cachedYouTube } from '../../lib/youtube';
import { rankShorts } from '../../lib/shorts';
import { computeReach } from '../../lib/reach';
import { formatDate } from '../../lib/format';
import { plural } from '../../../functions/_lib/html.mjs';

/**
 * Сводка последней сборки для админки (реестр команд functions/_lib/commands.mjs читает её через ASSETS: overview, feeds, growth):
 * по каждой сети — что лежало в ленте, подписчики, суммарные просмотры и история точек { d, n, v } из воркера (подписчики и
 * просмотры по дням), что попало в топ «Контента», из чего сложились цифры главной. Живое состояние лент команды берут у воркера сами.
 */
const n = (k: number, one: string, few: string, many: string) => `${new Intl.NumberFormat('ru-RU').format(k)} ${plural(k, one, few, many)}`;
const sum = (xs: Array<number | null | undefined>) => xs.reduce<number>((s, x) => s + (x ?? 0), 0);
const hist = (f: { history?: HistoryPoint[] } | null | undefined): HistoryPoint[] => (f?.history ?? []).slice(-730);

export const GET: APIRoute = async () => {
  const tt = loadTikTok();
  const ig = loadInstagram();
  const pin = loadPinterest();
  const tg = loadTelegram();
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
  const tgViews = (tg?.posts ?? []).slice(0, 30).reduce((s, p) => s + (p.views ?? 0), 0);
  const tgLinks = (tg?.posts ?? []).flatMap((p) => p.links ?? []); // ссылки постов канала: сколько всего и сколько не трекабельных
  const acc = ig?.account ?? null; // инсайты аккаунта Instagram за 30 дней (охват, просмотры профиля, клики по ссылке в био)

  const nets = [
    { id: 'tiktok', name: 'TikTok', at: tt?.fetched_at ?? null, summary: tt ? n(tt.videos.length, 'ролик', 'ролика', 'роликов') : null,
      followers: tt?.user?.followers ?? null, views_total: tt ? sum(tt.videos.map((v) => v.views)) : null, history: hist(tt) },
    { id: 'youtube', name: 'YouTube', at: ytFeed?.fetched_at ?? null, summary: ytKnown ? `${n(ytShorts, 'короткое', 'коротких', 'коротких')} и ${n(ytLong, 'длинное видео', 'длинных видео', 'длинных видео')}` : null,
      followers: ytFeed?.channel?.subscribers ?? yt.channel?.subscribers ?? null, views_total: ytFeed?.channel?.views ?? yt.channel?.views ?? null, history: hist(ytFeed) },
    { id: 'instagram', name: 'Instagram', at: ig?.fetched_at ?? null, summary: ig?.items.length ? `${n(ig.items.length, 'публикация', 'публикации', 'публикаций')}, из них ${n(igReels, 'рилс', 'рилса', 'рилсов')}` : null,
      followers: ig?.user?.followers ?? null, views_total: ig ? sum(ig.items.map((i) => i.views)) : null, history: hist(ig),
      insights: acc ? { reach: acc.totals.reach ?? null, profile_views: acc.totals.profile_views ?? null, website_clicks: acc.totals.website_clicks ?? null, errors: Object.keys(acc.errors ?? {}).length } : null },
    { id: 'pinterest', name: 'Pinterest', at: pin?.fetched_at ?? null, summary: pin?.boards.length ? `${n(pin.boards.length, 'доска', 'доски', 'досок')}, ${n(pins, 'пин', 'пина', 'пинов')}` : null,
      followers: pin?.user?.followers ?? null, views_total: null, history: hist(pin) },
    { id: 'telegram', name: 'Telegram', at: tg?.fetched_at ?? null, summary: tg?.posts?.length ? `${n(tg.posts.length, 'последний пост', 'последних поста', 'последних постов')} в ленте, просмотров у последних 30: ${new Intl.NumberFormat('ru-RU').format(tgViews)}` : null,
      followers: tg?.subscribers ?? null, views_total: null, history: hist(tg),
      links: tg ? { total: tgLinks.length, untracked: new Set(tgLinks.filter((l) => !l.short).map((l) => l.href)).size } : null },
  ];
  const data = {
    builtAt: new Date().toISOString(),
    nets,
    top: ranked.items.map((s) => ({ platform: s.platform, title: s.title.trim(), views: s.views, url: s.url, copies: s.copies.map((c) => ({ platform: c.platform, views: c.views })) })),
    total: ranked.total,
    reach: reach ? { breakdown: reach.breakdown, year: reach.year, allTimeViews: reach.allTimeViews, followers: reach.followers, asOfText: reach.asOf ? formatDate(reach.asOf) : '' } : null,
  };
  return new Response(JSON.stringify(data, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
