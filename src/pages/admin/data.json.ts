import "../../lib/admin-build"; // first: the language of the build's admin pages and files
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
import { t } from "../../../shared/phrases/admin.mjs";
import { TELEGRAM_CHANNEL } from "../../../shared/site.mjs";
import { fmtNumber } from "../../../shared/i18n.mjs";

/**
 * The last build's summary for the admin (the command registry functions/_lib/commands.mjs reads it through ASSETS: overview,
 * feeds, growth): per network what the feed held, followers and total views from the single source of truth (truth), the
 * { d, n, v } history points from the worker, what made the «Content» top, and the truth object itself — the same numbers as on
 * the pages. Commands get the live feed state from the worker themselves.
 */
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
  const truth = await computeTruth(); // the single source of truth: network followers and views only from here

  const igReels = ig?.items.filter((i) => i.type === "REELS" || i.type === "VIDEO").length ?? 0;
  const ytShorts = ytFeed ? ytFeed.items.filter((i) => i.short).length : yt.shorts.length;
  const ytLong = ytFeed ? ytFeed.items.length - ytShorts : yt.videos.length;
  const ytKnown = !!ytFeed || yt.shorts.length > 0 || yt.videos.length > 0;
  const pins = pin?.boards.reduce((s, b) => s + b.pins.length, 0) ?? 0;
  const tgViews = (tg?.posts ?? []).slice(0, 30).reduce((s, p) => s + (p.views ?? 0), 0);
  const tgLinks = (tg?.posts ?? []).flatMap((p) => p.links ?? []); // channel post links: how many in total and how many untrackable
  const acc = ig?.account ?? null; // Instagram account insights for 30 days (reach, profile views, bio link clicks)
  // The origin of each feed, for the "where it comes from" chain in «Feeds» (for YouTube, which path worked in this build)
  const YT_SOURCE: Record<string, () => string> = {
    worker: () => t("buildData.youtube.originWorker"),
    rss: () => t("buildData.youtube.originRss"),
    cache: () => t("buildData.youtube.originCache"),
  };
  const ytSrc = youtubeSource();

  const nets = [
    {
      id: "tiktok",
      name: "TikTok",
      at: tt?.fetched_at ?? null,
      summary: tt ? t("buildData.tiktok.summary", { n: tt.videos.length }) : null,
      followers: truth.followers.by.tiktok ?? null,
      views_total: truth.views.by.tiktok ?? null,
      history: hist(tt),
      origin: { name: t("buildData.tiktok.origin"), url: links.tiktok || null },
    },
    {
      id: "youtube",
      name: "YouTube",
      at: ytFeed?.fetched_at ?? null,
      summary: ytKnown
        ? t("buildData.youtube.summary", {
            shorts: t("buildData.youtube.shorts", { n: ytShorts }),
            long: t("buildData.youtube.long", { n: ytLong }),
          })
        : null,
      followers: truth.followers.by.youtube ?? null,
      views_total: truth.views.by.youtube ?? null,
      history: hist(ytFeed),
      origin: { name: ytSrc ? YT_SOURCE[ytSrc]() : t("buildData.youtube.originNone"), url: youtubeUrl || null },
    },
    {
      id: "instagram",
      name: "Instagram",
      at: ig?.fetched_at ?? null,
      summary: ig?.items.length
        ? t("buildData.instagram.summary", {
            items: t("buildData.instagram.items", { n: ig.items.length }),
            reels: t("buildData.instagram.reels", { n: igReels }),
          })
        : null,
      followers: truth.followers.by.instagram ?? null,
      views_total: truth.views.by.instagram ?? null,
      history: hist(ig),
      origin: {
        name: t("buildData.instagram.origin"),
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
        ? t("buildData.pinterest.summary", {
            boards: t("buildData.pinterest.boards", { n: pin.boards.length }),
            pins: t("buildData.pinterest.pins", { n: pins }),
          })
        : null,
      followers: truth.followers.by.pinterest ?? null,
      views_total: truth.views.by.pinterest ?? null,
      history: hist(pin),
      monthly_views: pin?.user?.monthly_views ?? null, // profile impressions for 30 days per Pinterest — a different quantity, not video views
      analytics: pin?.analytics ?? null,
      origin: {
        name: t("buildData.pinterest.origin"),
        url: pin?.user?.username ? `https://www.pinterest.com/${pin.user.username}/` : null,
      },
    },
    {
      id: "telegram",
      name: "Telegram",
      at: tg?.fetched_at ?? null,
      summary: tg?.posts?.length
        ? t("buildData.telegram.summary", {
            posts: t("buildData.telegram.posts", { n: tg.posts.length }),
            views: fmtNumber(tgViews),
          })
        : null,
      followers: truth.followers.by.telegram ?? null,
      views_total: null,
      history: hist(tg),
      links: tg
        ? { total: tgLinks.length, untracked: new Set(tgLinks.filter((l) => !l.short).map((l) => l.href)).size }
        : null,
      origin: {
        name: t("buildData.telegram.origin"),
        url: TELEGRAM_CHANNEL ? `https://t.me/s/${TELEGRAM_CHANNEL}` : null,
      },
    },
  ];
  // The build's outgoing feeds, for «Feeds»: what we serve, from what, to whom and how much is in them; access is the admin password or open
  const [feedPosts, shortLinks, rows] = await Promise.all([announceFeed(), allShortLinks(), sketchRows()]);
  const sitePages = Object.keys(import.meta.glob("../../pages/**/*.astro")).filter(
    (p) => !/\/admin\/|\/(developers|links|404)\.astro$/.test(p),
  );
  const at = new Date().toISOString();
  const readCommands = (COMMANDS as Array<{ scope: string }>).filter((c) => c.scope === "read").length;
  const outputs = [
    {
      id: "posts",
      name: t("buildData.posts.name"),
      path: "/admin/posts.json",
      page: "/admin/content/video/posts/",
      made_from: t("buildData.posts.madeFrom"),
      for: t("buildData.posts.for"),
      count: feedPosts.posts.length,
      unit: t("buildData.posts.unit"),
      built_at: feedPosts.generated_at,
      auth: "password",
      note: null,
    },
    {
      id: "posts-open",
      name: t("buildData.posts-open.name"),
      path: "/posts.json",
      page: "/admin/content/video/posts/",
      made_from: t("buildData.posts-open.madeFrom"),
      for: t("buildData.posts-open.for"),
      count: feedPosts.posts.length,
      unit: t("buildData.posts-open.unit"),
      built_at: feedPosts.generated_at,
      auth: "public",
      note: "noindex",
    },
    {
      id: "links",
      name: t("buildData.links.name"),
      path: "/admin/links.json",
      made_from: t("buildData.links.madeFrom"),
      for: t("buildData.links.for"),
      count: shortLinks.length,
      unit: t("buildData.links.unit"),
      built_at: at,
      auth: "password",
      note: shortLinks.length ? null : t("buildData.links.empty"),
    },
    {
      id: "videos",
      name: t("buildData.videos.name"),
      path: "/admin/videos.json",
      alt: "/admin/videos.csv",
      made_from: t("buildData.videos.madeFrom"),
      for: t("buildData.videos.for"),
      count: rows.length,
      unit: t("buildData.videos.unit"),
      built_at: at,
      auth: "password",
      note: null,
    },
    {
      id: "subtitles",
      name: t("buildData.subtitles.name"),
      path: "/admin/subtitles.json",
      alt: "/admin/subtitles/<id>.ru.vtt",
      made_from: t("buildData.subtitles.madeFrom"),
      for: t("buildData.subtitles.for"),
      count: subtitleEntries.filter((e) => e.subtitles).length,
      unit: t("buildData.subtitles.unit"),
      built_at: at,
      auth: "password",
      note: subtitlesIndex.generated
        ? t("buildData.subtitles.index", { day: subtitlesIndex.generated.slice(0, 10) })
        : null,
    },
    {
      id: "data",
      name: t("buildData.data.name"),
      path: "/admin/data.json",
      made_from: t("buildData.data.madeFrom"),
      for: t("buildData.data.for"),
      count: nets.length,
      unit: t("buildData.data.unit"),
      built_at: at,
      auth: "password",
      note: null,
    },
    {
      id: "audience",
      name: t("buildData.audience.name"),
      path: "/admin/audience.json",
      made_from: t("buildData.audience.madeFrom"),
      for: t("buildData.audience.for"),
      count: null,
      unit: null,
      built_at: at,
      auth: "password",
      note: audience.source,
    },
    {
      id: "docs",
      name: t("buildData.docs.name"),
      path: "/admin/docs.json",
      made_from: t("buildData.docs.madeFrom"),
      for: t("buildData.docs.for"),
      count: (RESOURCES as unknown[]).length,
      unit: t("buildData.docs.unit"),
      built_at: at,
      auth: "password",
      note: null,
    },
    {
      id: "api",
      name: t("buildData.api.name"),
      path: "/admin/api/",
      made_from: t("buildData.api.madeFrom"),
      for: t("buildData.api.for"),
      count: readCommands,
      unit: t("buildData.api.unit"),
      built_at: null,
      auth: "password",
      note: null,
    },
    {
      id: "truth",
      name: t("buildData.truth.name"),
      path: "/truth.json",
      made_from: t("buildData.truth.madeFrom"),
      for: t("buildData.truth.for"),
      count: truth.sources.length,
      unit: t("buildData.truth.unit"),
      built_at: at,
      auth: "public",
      note: truth.stale
        ? t("buildData.truth.stale", { at: truth.as_of })
        : t("buildData.truth.fresh", { at: truth.as_of }),
    },
    {
      id: "media-kit",
      name: t("buildData.media-kit.name"),
      path: "/media-kit.json",
      made_from: t("buildData.media-kit.madeFrom"),
      for: t("buildData.media-kit.for"),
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
      made_from: t("buildData.llms.madeFrom"),
      for: t("buildData.llms.for"),
      count: null,
      unit: null,
      built_at: at,
      auth: "public",
      note: null,
    },
    {
      id: "sitemap",
      name: t("buildData.sitemap.name"),
      path: "/sitemap.xml",
      made_from: t("buildData.sitemap.madeFrom"),
      for: t("buildData.sitemap.for"),
      count: sitePages.length,
      unit: t("buildData.sitemap.unit"),
      built_at: at,
      auth: "public",
      note: null,
    },
  ];
  const data = {
    builtAt: at,
    projects: projectsJson.projects, // the «Versions» section: which projects to poll and whom to expect reports from (data/projects.json)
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
