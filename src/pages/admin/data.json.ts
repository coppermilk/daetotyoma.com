import type { APIRoute } from "astro";
import { loadTikTok, loadInstagram, loadPinterest, loadTelegram, type HistoryPoint } from "../../lib/feeds";
import { fetchLongAll, fetchShorts, workerFeed, cachedYouTube, youtubeSource, youtubeUrl } from "../../lib/youtube";
import { announceFeed } from "../../lib/announce";
import { allShortLinks } from "../../lib/golinks";
import { sketchRows } from "../../lib/admin";
import { subtitleEntries } from "../../lib/subtitles";
import { links, audience, subtitlesIndex } from "../../lib/data";
import { COMMANDS, RESOURCES } from "../../../functions/_lib/commands.mjs";
import { rankShorts } from "../../lib/shorts";
import { computeTruth } from "../../lib/truth";
import projectsJson from "../../../data/projects.json";
import { formatDate } from "../../lib/format";
import { plural } from "../../../functions/_lib/html.mjs";
import { TELEGRAM_CHANNEL } from "../../../shared/site.mjs";

/**
 * Сводка последней сборки для админки (реестр команд functions/_lib/commands.mjs читает её через ASSETS: overview, feeds, growth):
 * по каждой сети — что лежало в фиде, подписчики и суммарные просмотры из единого источника истины (truth), история точек
 * { d, n, v } из воркера, что попало в топ «Контента», и сам объект truth — те же цифры, что на страницах. Живое состояние фидов команды берут у воркера сами.
 */
const n = (k: number, one: string, few: string, many: string) =>
  `${new Intl.NumberFormat("ru-RU").format(k)} ${plural(k, one, few, many)}`;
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
  const truth = await computeTruth(); // единый источник истины: подписчики и просмотры сетей только отсюда

  const igReels = ig?.items.filter((i) => i.type === "REELS" || i.type === "VIDEO").length ?? 0;
  const ytShorts = ytFeed ? ytFeed.items.filter((i) => i.short).length : yt.shorts.length;
  const ytLong = ytFeed ? ytFeed.items.length - ytShorts : yt.videos.length;
  const ytKnown = !!ytFeed || yt.shorts.length > 0 || yt.videos.length > 0;
  const pins = pin?.boards.reduce((s, b) => s + b.pins.length, 0) ?? 0;
  const tgViews = (tg?.posts ?? []).slice(0, 30).reduce((s, p) => s + (p.views ?? 0), 0);
  const tgLinks = (tg?.posts ?? []).flatMap((p) => p.links ?? []); // ссылки постов канала: сколько всего и сколько не трекабельных
  const acc = ig?.account ?? null; // инсайты аккаунта Instagram за 30 дней (охват, просмотры профиля, клики по ссылке в био)
  // Первоисточник каждого фида — для цепочки «откуда берётся» в «Фидах» (у YouTube — какой из путей сработал в этой сборке)
  const YT_SOURCE: Record<string, string> = {
    worker: "YouTube Data API через воркер social (вход Тёмы)",
    rss: "RSS канала YouTube (запасной путь)",
    cache: "кэш data/youtube.json (запасной путь)",
  };
  const ytSrc = youtubeSource();

  const nets = [
    {
      id: "tiktok",
      name: "TikTok",
      at: tt?.fetched_at ?? null,
      summary: tt ? n(tt.videos.length, "ролик", "ролика", "роликов") : null,
      followers: truth.followers.by.tiktok ?? null,
      views_total: truth.views.by.tiktok ?? null,
      history: hist(tt),
      origin: { name: "TikTok Display API (вход Тёмы в воркере social)", url: links.tiktok || null },
    },
    {
      id: "youtube",
      name: "YouTube",
      at: ytFeed?.fetched_at ?? null,
      summary: ytKnown
        ? `${n(ytShorts, "короткое", "коротких", "коротких")} и ${n(ytLong, "длинное видео", "длинных видео", "длинных видео")}`
        : null,
      followers: truth.followers.by.youtube ?? null,
      views_total: truth.views.by.youtube ?? null,
      history: hist(ytFeed),
      origin: { name: ytSrc ? YT_SOURCE[ytSrc] : "данных нет", url: youtubeUrl || null },
    },
    {
      id: "instagram",
      name: "Instagram",
      at: ig?.fetched_at ?? null,
      summary: ig?.items.length
        ? `${n(ig.items.length, "публикация", "публикации", "публикаций")}, из них ${n(igReels, "рилс", "рилса", "рилсов")}`
        : null,
      followers: truth.followers.by.instagram ?? null,
      views_total: truth.views.by.instagram ?? null,
      history: hist(ig),
      origin: {
        name: "Instagram Graph API (вход Тёмы в воркере social)",
        url: ig?.user?.username ? `https://www.instagram.com/${ig.user.username}/` : null,
      },
      insights: acc
        ? {
            reach: acc.totals.reach ?? null,
            profile_views: acc.totals.profile_views ?? null,
            website_clicks: acc.totals.website_clicks ?? null,
            errors: Object.keys(acc.errors ?? {}).length,
          }
        : null,
    },
    {
      id: "pinterest",
      name: "Pinterest",
      at: pin?.fetched_at ?? null,
      summary: pin?.boards.length
        ? `${n(pin.boards.length, "доска", "доски", "досок")}, ${n(pins, "пин", "пина", "пинов")}`
        : null,
      followers: truth.followers.by.pinterest ?? null,
      views_total: truth.views.by.pinterest ?? null,
      history: hist(pin),
      monthly_views: pin?.user?.monthly_views ?? null, // показы профиля за 30 дней по данным Pinterest — другая величина, не просмотры роликов
      analytics: pin?.analytics ?? null,
      origin: {
        name: "Pinterest API v5 (вход Тёмы в воркере social; показы за 30 дней — отдельная метрика, не просмотры роликов)",
        url: pin?.user?.username ? `https://www.pinterest.com/${pin.user.username}/` : null,
      },
    },
    {
      id: "telegram",
      name: "Telegram",
      at: tg?.fetched_at ?? null,
      summary: tg?.posts?.length
        ? `${n(tg.posts.length, "последний пост", "последних поста", "последних постов")} в фиде, просмотров у последних 30: ${new Intl.NumberFormat("ru-RU").format(tgViews)}`
        : null,
      followers: truth.followers.by.telegram ?? null,
      views_total: null,
      history: hist(tg),
      links: tg
        ? { total: tgLinks.length, untracked: new Set(tgLinks.filter((l) => !l.short).map((l) => l.href)).size }
        : null,
      origin: {
        name: "публичная страница канала t.me/s (без входа)",
        url: TELEGRAM_CHANNEL ? `https://t.me/s/${TELEGRAM_CHANNEL}` : null,
      },
    },
  ];
  // Исходящие фиды сборки — для раздела «Фиды»: что отдаём, из чего, кому и сколько в них; доступ — пароль админки или открыто
  const [feedPosts, shortLinks, rows] = await Promise.all([announceFeed(), allShortLinks(), sketchRows()]);
  const sitePages = Object.keys(import.meta.glob("../../pages/**/*.astro")).filter(
    (p) => !/\/admin\/|\/(developers|links|404)\.astro$/.test(p),
  );
  const at = new Date().toISOString();
  const readCommands = (COMMANDS as Array<{ scope: string }>).filter((c) => c.scope === "read").length;
  const outputs = [
    {
      id: "posts",
      name: "Посты для постера",
      path: "/admin/posts.json",
      page: "/admin/content/video/posts/",
      made_from: "фиды сетей, склеенные в скетчи, плюс короткие ссылки (src/lib/announce.ts)",
      for: "бот-постер в Telegram; команда posts_feed",
      count: feedPosts.posts.length,
      unit: "готовых постов",
      built_at: feedPosts.generated_at,
      auth: "password",
      note: null,
    },
    {
      id: "posts-open",
      name: "Посты для юзербота",
      path: "/posts.json",
      page: "/admin/content/video/posts/",
      made_from: "тот же ответ, что /admin/posts.json",
      for: "движок grid юзербота minion2: дописывает в пост сети, вышедшие позже",
      count: feedPosts.posts.length,
      unit: "готовых постов",
      built_at: feedPosts.generated_at,
      auth: "public",
      note: "noindex",
    },
    {
      id: "links",
      name: "Короткие ссылки (бэкап)",
      path: "/admin/links.json",
      made_from: "база сокращателя go на момент сборки",
      for: "восстановление базы (POST /api/import); команда links_backup",
      count: shortLinks.length,
      unit: "ссылок",
      built_at: at,
      auth: "password",
      note: shortLinks.length ? null : "пусто: при сборке не было пароля сокращателя",
    },
    {
      id: "videos",
      name: "Ролики",
      path: "/admin/videos.json",
      alt: "/admin/videos.csv",
      made_from: "фиды TikTok, YouTube и Instagram, склеенные в скетчи",
      for: "Excel и скрипты; команда videos",
      count: rows.length,
      unit: "скетчей",
      built_at: at,
      auth: "password",
      note: null,
    },
    {
      id: "subtitles",
      name: "Текст роликов",
      path: "/admin/subtitles.json",
      alt: "/admin/subtitles/<id>.ru.vtt",
      made_from:
        "data/subtitles/ — расшифровки из папок FilmCraft (scripts/subtitles.mjs), подшитые к скетчам по id ролика",
      for: "аналитика тем и слов; команды subtitles и video",
      count: subtitleEntries.filter((e) => e.subtitles).length,
      unit: "роликов с текстом",
      built_at: at,
      auth: "password",
      note: subtitlesIndex.generated ? `индекс от ${subtitlesIndex.generated.slice(0, 10)}` : null,
    },
    {
      id: "data",
      name: "Данные сборки",
      path: "/admin/data.json",
      made_from: "фиды сетей, история подписчиков, этот список",
      for: "команды overview, feeds, growth",
      count: nets.length,
      unit: "сетей",
      built_at: at,
      auth: "password",
      note: null,
    },
    {
      id: "audience",
      name: "Снимок TikTok Studio",
      path: "/admin/audience.json",
      made_from: "data/audience.json — руками из TikTok Studio",
      for: "«Аудитория»; команда audience_snapshot",
      count: null,
      unit: null,
      built_at: at,
      auth: "password",
      note: audience.source,
    },
    {
      id: "docs",
      name: "Документы для MCP",
      path: "/admin/docs.json",
      made_from: "docs/*.md по списку RESOURCES реестра",
      for: "ресурсы MCP (resources/read)",
      count: (RESOURCES as unknown[]).length,
      unit: "документов",
      built_at: at,
      auth: "password",
      note: null,
    },
    {
      id: "api",
      name: "Оглавление команд",
      path: "/admin/api/",
      made_from: "реестр команд functions/_lib/commands.mjs",
      for: "ИИ-агенты без MCP: каждая команда чтения как JSON",
      count: readCommands,
      unit: "команд",
      built_at: null,
      auth: "password",
      note: null,
    },
    {
      id: "truth",
      name: "Источник истины",
      path: "/truth.json",
      made_from: "фиды сетей по формулам shared/metrics.mjs (src/lib/truth.ts), один расчёт за сборку",
      for: "главная, «Коллаборации», llms.txt, медиакит, JSON-LD, админка; проверка truth-check после сборки",
      count: truth.sources.length,
      unit: "сетей",
      built_at: at,
      auth: "public",
      note: truth.stale ? `снимок data/truth.json (stale), фиды на ${truth.as_of}` : `фиды на ${truth.as_of}`,
    },
    {
      id: "media-kit",
      name: "Медиакит",
      path: "/media-kit.json",
      made_from: "те же цифры, что в /truth.json",
      for: "ИИ-агенты брендов, студий и кастингов",
      count: null,
      unit: null,
      built_at: at,
      auth: "public",
      note: null,
    },
    {
      id: "llms",
      name: "llms.txt",
      path: "/llms.txt",
      made_from: "те же данные текстом: кто такой Тёма, цифры из /truth.json, страницы",
      for: "ИИ-агенты и поисковые боты",
      count: null,
      unit: null,
      built_at: at,
      auth: "public",
      note: null,
    },
    {
      id: "sitemap",
      name: "Карта сайта",
      path: "/sitemap.xml",
      made_from: "страницы сайта без админки и документации",
      for: "поисковики",
      count: sitePages.length,
      unit: "страниц",
      built_at: at,
      auth: "public",
      note: null,
    },
  ];
  const data = {
    builtAt: at,
    projects: projectsJson.projects, // раздел «Версии»: какие проекты опрашивать и от кого ждать отчёты (data/projects.json)
    nets,
    outputs,
    top: ranked.items.map((s) => ({
      platform: s.platform,
      title: s.title.trim(),
      views: s.views,
      url: s.url,
      copies: s.copies.map((c) => ({ platform: c.platform, views: c.views })),
    })),
    total: ranked.total,
    truth,
  };
  return new Response(JSON.stringify(data, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
