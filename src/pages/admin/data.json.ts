import type { APIRoute } from 'astro';
import { loadTikTok, loadInstagram, loadPinterest, loadTelegram, type HistoryPoint } from '../../lib/feeds';
import { fetchLongAll, fetchShorts, workerFeed, cachedYouTube, youtubeSource, youtubeUrl } from '../../lib/youtube';
import { announceFeed } from '../../lib/announce';
import { allShortLinks } from '../../lib/golinks';
import { sketchRows } from '../../lib/admin';
import { links, audience } from '../../lib/data';
import { COMMANDS, RESOURCES } from '../../../functions/_lib/commands.mjs';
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
  // Первоисточник каждой ленты — для цепочки «откуда берётся» в «Лентах» (у YouTube — какой из путей сработал в этой сборке)
  const YT_SOURCE: Record<string, string> = {
    worker: 'YouTube Data API через воркер social (вход Тёмы)', api: 'YouTube Data API по ключу YOUTUBE_API_KEY (запасной путь)',
    rss: 'RSS канала YouTube (запасной путь)', cache: 'кэш data/youtube.json (запасной путь)',
  };
  const ytSrc = youtubeSource();
  const tgChannel = (links.telegram || '').replace(/^https?:\/\/t\.me\//, '').replace(/\/.*$/, '');

  const nets = [
    { id: 'tiktok', name: 'TikTok', at: tt?.fetched_at ?? null, summary: tt ? n(tt.videos.length, 'ролик', 'ролика', 'роликов') : null,
      followers: tt?.user?.followers ?? null, views_total: tt ? sum(tt.videos.map((v) => v.views)) : null, history: hist(tt),
      origin: { name: 'TikTok Display API (вход Тёмы в воркере social)', url: links.tiktok || null } },
    { id: 'youtube', name: 'YouTube', at: ytFeed?.fetched_at ?? null, summary: ytKnown ? `${n(ytShorts, 'короткое', 'коротких', 'коротких')} и ${n(ytLong, 'длинное видео', 'длинных видео', 'длинных видео')}` : null,
      followers: ytFeed?.channel?.subscribers ?? yt.channel?.subscribers ?? null, views_total: ytFeed?.channel?.views ?? yt.channel?.views ?? null, history: hist(ytFeed),
      origin: { name: ytSrc ? YT_SOURCE[ytSrc] : 'данных нет', url: youtubeUrl || null } },
    { id: 'instagram', name: 'Instagram', at: ig?.fetched_at ?? null, summary: ig?.items.length ? `${n(ig.items.length, 'публикация', 'публикации', 'публикаций')}, из них ${n(igReels, 'рилс', 'рилса', 'рилсов')}` : null,
      followers: ig?.user?.followers ?? null, views_total: ig ? sum(ig.items.map((i) => i.views)) : null, history: hist(ig),
      origin: { name: 'Instagram Graph API (вход Тёмы в воркере social)', url: ig?.user?.username ? `https://www.instagram.com/${ig.user.username}/` : null },
      insights: acc ? { reach: acc.totals.reach ?? null, profile_views: acc.totals.profile_views ?? null, website_clicks: acc.totals.website_clicks ?? null, errors: Object.keys(acc.errors ?? {}).length } : null },
    { id: 'pinterest', name: 'Pinterest', at: pin?.fetched_at ?? null, summary: pin?.boards.length ? `${n(pin.boards.length, 'доска', 'доски', 'досок')}, ${n(pins, 'пин', 'пина', 'пинов')}` : null,
      followers: pin?.user?.followers ?? null, views_total: null, history: hist(pin),
      origin: { name: 'Pinterest API (вход Тёмы в воркере social; пока не подключён)', url: pin?.user?.username ? `https://www.pinterest.com/${pin.user.username}/` : null } },
    { id: 'telegram', name: 'Telegram', at: tg?.fetched_at ?? null, summary: tg?.posts?.length ? `${n(tg.posts.length, 'последний пост', 'последних поста', 'последних постов')} в ленте, просмотров у последних 30: ${new Intl.NumberFormat('ru-RU').format(tgViews)}` : null,
      followers: tg?.subscribers ?? null, views_total: null, history: hist(tg),
      links: tg ? { total: tgLinks.length, untracked: new Set(tgLinks.filter((l) => !l.short).map((l) => l.href)).size } : null,
      origin: { name: 'публичная страница канала t.me/s (без входа)', url: tgChannel ? `https://t.me/s/${tgChannel}` : null } },
  ];
  // Исходящие ленты сборки — для раздела «Ленты»: что отдаём, из чего, кому и сколько в них; доступ — пароль админки или открыто
  const [feedPosts, shortLinks, rows] = await Promise.all([announceFeed(), allShortLinks(), sketchRows()]);
  const sitePages = Object.keys(import.meta.glob('../../pages/**/*.astro')).filter((p) => !/\/admin\/|\/(developers|links|404)\.astro$/.test(p));
  const at = new Date().toISOString();
  const readCommands = (COMMANDS as Array<{ scope: string }>).filter((c) => c.scope === 'read').length;
  const outputs = [
    { id: 'posts', name: 'Посты для постера', path: '/admin/posts.json', page: '/admin/feeds/posts/', made_from: 'ленты сетей, склеенные в скетчи, плюс короткие ссылки (src/lib/announce.ts)', for: 'бот-постер в Telegram; команда posts_feed', count: feedPosts.posts.length, unit: 'готовых постов', built_at: feedPosts.generated_at, auth: 'password', note: null },
    { id: 'links', name: 'Короткие ссылки (бэкап)', path: '/admin/links.json', made_from: 'база сокращателя go на момент сборки', for: 'восстановление базы (POST /api/import); команда links_backup', count: shortLinks.length, unit: 'ссылок', built_at: at, auth: 'password', note: shortLinks.length ? null : 'пусто: при сборке не было пароля сокращателя' },
    { id: 'videos', name: 'Ролики', path: '/admin/videos.json', alt: '/admin/videos.csv', made_from: 'ленты TikTok, YouTube и Instagram, склеенные в скетчи', for: 'Excel и скрипты; команда videos', count: rows.length, unit: 'скетчей', built_at: at, auth: 'password', note: null },
    { id: 'data', name: 'Данные сборки', path: '/admin/data.json', made_from: 'ленты сетей, история подписчиков, этот список', for: 'команды overview, feeds, growth', count: nets.length, unit: 'сетей', built_at: at, auth: 'password', note: null },
    { id: 'audience', name: 'Снимок TikTok Studio', path: '/admin/audience.json', made_from: 'data/audience.json — руками из TikTok Studio', for: '«Аудитория»; команда audience_snapshot', count: null, unit: null, built_at: at, auth: 'password', note: audience.source },
    { id: 'docs', name: 'Документы для MCP', path: '/admin/docs.json', made_from: 'docs/*.md по списку RESOURCES реестра', for: 'ресурсы MCP (resources/read)', count: (RESOURCES as unknown[]).length, unit: 'документов', built_at: at, auth: 'password', note: null },
    { id: 'api', name: 'Оглавление команд', path: '/admin/api/', made_from: 'реестр команд functions/_lib/commands.mjs', for: 'ИИ-агенты без MCP: каждая команда чтения как JSON', count: readCommands, unit: 'команд', built_at: null, auth: 'password', note: null },
    { id: 'media-kit', name: 'Медиакит', path: '/media-kit.json', made_from: 'те же цифры, что на главной и в «Коллаборациях»', for: 'ИИ-агенты брендов, студий и кастингов', count: null, unit: null, built_at: at, auth: 'public', note: null },
    { id: 'llms', name: 'llms.txt', path: '/llms.txt', made_from: 'те же данные текстом: кто такой Тёма, цифры, страницы', for: 'ИИ-агенты и поисковые боты', count: null, unit: null, built_at: at, auth: 'public', note: null },
    { id: 'sitemap', name: 'Карта сайта', path: '/sitemap-index.xml', made_from: 'страницы сайта без админки и документации', for: 'поисковики', count: sitePages.length, unit: 'страниц', built_at: at, auth: 'public', note: null },
  ];
  const data = {
    builtAt: at,
    nets,
    outputs,
    top: ranked.items.map((s) => ({ platform: s.platform, title: s.title.trim(), views: s.views, url: s.url, copies: s.copies.map((c) => ({ platform: c.platform, views: c.views })) })),
    total: ranked.total,
    reach: reach ? { breakdown: reach.breakdown, year: reach.year, allTimeViews: reach.allTimeViews, followers: reach.followers, asOfText: reach.asOf ? formatDate(reach.asOf) : '' } : null,
  };
  return new Response(JSON.stringify(data, null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
