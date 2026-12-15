import platformsJson from "../../data/platforms.json";
import overridesJson from "../../data/merge_overrides.json";
import { clusterItems, type ClusterItem, type ClusterReport, type Overrides } from "./cluster";
import { hashName, sourceKey } from "./golinks";
import { loadTikTok, loadInstagram, loadPinterest, igEmbedUrl, loadSiteOverrides } from "./feeds";
import { mergeOverrides } from "../../shared/sketch.mjs";
import { pickTop, titleKey } from "./top";
import { bestCopy } from "./best";
import { viewsOf, carryViews, readIgViews, writeIgViews } from "./igviews";
import { fetchLongAll, fetchShorts } from "./youtube";

/**
 * The common top of short videos for «Контент»: TikTok + YouTube Shorts + Instagram Reels (+ one Pinterest place).
 * The most viewed across all networks; a network's place is guaranteed only to a strong video (below). A sketch posted on
 * several networks is shown once — as the copy with the most views (the other copies are attached to it and stay off the page).
 *
 * Copies are found by the shared merge module src/lib/cluster.ts (the rule is in docs/ANNOUNCE.md): by normalized caption,
 * date and duration, with a long window for identical captions, weak merging by hashtags and repeats on one network; manual
 * overrides — data/merge_overrides.json and decisions from the admin sketch page. «Посты», «Контент» and «Видео» get the same
 * result.
 * So that other networks are visible in the top, but only with strong videos (`prefer_other_networks`): if a sketch's copy on
 * another network has at least `copy_min_share` (half) of the best copy's views and its network is less represented in the
 * top so far, that copy is shown — so «безопасность хогвартса» plays in the Instagram player (398K), not TikTok (489K).
 * And the general rule "at least one place per network, but only for a strong video" (`min_one_per_network`): if a network is
 * absent from the top and its best unshown video has at least `min_one_share` (a quarter) of the last place's views, it pushes
 * out the last video of a network with more than one place. That is how YouTube gets in with «угомоните эту сироту» (96K),
 * while videos with a couple of hundred likes do not.
 * Pinterest (pins have no views): the newest video pin; attached to a sketch in the top — a link on that sketch, otherwise it
 * takes the last place of a network with more than one place. The selection is the pure module src/lib/top.ts (test
 * tests/shorts-top.test.mjs). Weights in data/platforms.json are view multipliers (1 = as is), in case a network needs a lift.
 */
export type Platform = "tiktok" | "youtube" | "instagram" | "pinterest"; // pinterest — only a place in the «Контент» top, not merged
export interface Short {
  platform: Platform;
  kind: "short" | "long"; // a short video or a long YouTube video (long ones appear only in the /admin/ dashboard)
  id: string;
  title: string;
  caption: string; // the full caption as on the network: with hashtags, handles, links — copies are merged by it (cluster.ts)
  key: string; // title without hashtags, mentions and punctuation — the series key
  tags: string[]; // hashtags without "#", lowercase, ё = е, sorted
  views: number;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saved: number | null; // Instagram only
  published: string | null;
  duration: number | null; // seconds, if the network returns them (TikTok, YouTube)
  url: string; // the video's page on the network
  embed: string; // player address (empty for a Pinterest pin: no player, the card is a cover with a link)
  video?: boolean; // Pinterest pin only: a video pin is shown on «Контент» as the pin widget (Player.astro), otherwise as a card
  thumb?: string | null; // TikTok video only: our own cover on the site (/images/tiktok/<id>.webp, fetch-feeds) — for VideoObject; the player does not show it
  cover?: string | null; // Pinterest pin only: the cover on the site (public/images/pinterest/<id>.webp, fetch-feeds)
  score: number; // views × network weight (the shown copy gets the best copy's score so its place in the top does not change)
  also: Platform[]; // where else this sketch is posted
  copies: Short[]; // the other copies of this sketch (their copies are empty)
  pin?: string | null; // only in the «Контент» top: id of the Pinterest pin attached to this sketch (link pinterest.daetotyoma.com)
}
export interface ShortsResult {
  items: Short[]; // the top, most popular first
  counts: Partial<Record<Platform, number>>; // how many short videos each network had (copies included)
  platforms: Platform[]; // networks the videos came from
  total: number; // distinct sketches after merging copies
}
export interface SketchesResult {
  sketches: Short[]; // all sketches and long videos: the best copy + the rest in copies, by descending views
  items: Short[]; // all videos of all networks before the merge
  report: ClusterReport; // doubtful merge spots: two candidates for one place, a different cut, what merged not by text
}

const cfg = platformsJson.shorts;
const mergeCfg = platformsJson.merge;
export const PLATFORM_NAMES: Record<string, string> = platformsJson.names;

export { titleKey };

const normTag = (t: string) => t.replace(/^#/, "").toLowerCase().replace(/ё/g, "е");

/** A video's hashtags: from the network's ready list or from the text; without "#", lowercase, no duplicates, sorted. */
export function hashtags(text: string, given?: string[] | null): string[] {
  const list = given?.length
    ? given.map(normTag)
    : [...(text || "").matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => normTag(m[1]));
  return [...new Set(list)].sort();
}

const time = (s: Short) => (s.published ? Date.parse(s.published) || 0 : 0);

/** Collect all videos from the feeds in one format: short videos of all networks and long YouTube videos. */
async function collect(): Promise<Short[]> {
  const weights = cfg.weights as Partial<Record<Platform, number>>;
  const weight = (p: Platform) => weights[p] ?? 1;
  const items: Short[] = [];

  const tt = loadTikTok();
  if (tt) {
    for (const v of tt.videos) {
      items.push({
        platform: "tiktok",
        kind: "short",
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
        thumb: v.thumb ?? null,
        score: (v.views ?? 0) * weight("tiktok"),
        also: [],
        copies: [],
      });
    }
  }

  const [ytShorts, ytLong] = await Promise.all([fetchShorts(), fetchLongAll()]);
  for (const [kind, list] of [
    ["short", ytShorts],
    ["long", ytLong],
  ] as const) {
    for (const v of list) {
      items.push({
        platform: "youtube",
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
        url: kind === "short" ? `https://www.youtube.com/shorts/${v.id}` : v.url,
        embed: `https://www.youtube-nocookie.com/embed/${v.id}?rel=0`,
        score: (v.views ?? 0) * weight("youtube"),
        also: [],
        copies: [],
      });
    }
  }

  const ig = loadInstagram();
  if (ig) {
    const raw = ig.items.filter((i) => (i.type === "REELS" || i.type === "VIDEO") && i.shortcode);
    // Instagram views come only from insights. Arrived → remember the snapshot (data/instagram-views.json); did not arrive → rank
    // by the last known ones from the snapshot so reels do not vanish from «Контент» (Meta may answer "(#10) no permission")
    const fresh = viewsOf(raw);
    if (fresh) writeIgViews({ as_of: ig.fetched_at, views: fresh });
    const { items: reels, carried, as_of } = carryViews(raw, fresh ? null : readIgViews());
    if (carried)
      console.warn(
        `[shorts] Instagram без просмотров (insights${ig.insights?.errors?.length ? `: ${ig.insights.errors[0]}` : ""}) — ролики ранжируются по последним известным просмотрам от ${as_of}`,
      );
    for (const i of reels) {
      items.push({
        platform: "instagram",
        kind: "short",
        id: i.id,
        title: i.title,
        caption: i.caption || i.title,
        key: titleKey(i.title || i.caption),
        tags: hashtags(i.caption, i.hashtags),
        views: i.views ?? 0, // without insights there are no views — such a video does not get into the top but still counts as a copy
        likes: i.likes,
        comments: i.comments,
        shares: i.shares,
        saved: i.saved,
        published: i.timestamp,
        duration: null,
        url: i.permalink ?? `https://www.instagram.com/reel/${i.shortcode}/`,
        embed: igEmbedUrl(i)!,
        score: (i.views ?? 0) * weight("instagram"),
        also: [],
        copies: [],
      });
    }
  }
  return items;
}

let sketchesMemo: Promise<SketchesResult> | null = null;

/** All videos of all networks merged into sketches (best copy + copies). Computed once per build: «Контент», /admin/, exports. */
export function allSketches(): Promise<SketchesResult> {
  sketchesMemo ??= collect().then((items) => {
    const { sketches, report } = cluster(items);
    for (const r of report.ambiguous)
      console.log(
        `[sketches] два кандидата на место ${PLATFORM_NAMES[r.net] ?? r.net} у «${r.title}»: ${r.ids.join(", ")} — не склеено`,
      );
    for (const r of report.cuts)
      console.log(`[sketches] другая нарезка «${r.title}»: ${r.ids.join(" и ")} — не склеено`);
    if (report.merged.length)
      console.log(
        `[sketches] склеено не по тексту: ${report.merged.map((m) => `${m.ids.join("+")} (${m.how})`).join("; ")}`,
      );
    return { sketches, items, report };
  });
  return sketchesMemo;
}

/** A video's short link name without the folder (n7su53s): the video's name in overrides, reports and «Посты». */
export const shortName = (s: Short) => hashName(sourceKey(s.platform, s.id, s.url)).split("/")[1]!;

/**
 * Merging copies — the shared module src/lib/cluster.ts (the rule is in docs/ANNOUNCE.md), config data/platforms.json → merge,
 * manual overrides data/merge_overrides.json. Long YouTube videos are not merged. The sketch's representative is the copy with
 * the most views (bestCopy, src/lib/best.ts) (it becomes the "original" in the «Контент» top); the rest go to copies: first
 * one per network, then repeats on the same network (re-uploads).
 */
function cluster(items: Short[]): { sketches: Short[]; report: ClusterReport } {
  const shorts = items.filter((s) => s.kind === "short");
  const byId = new Map<string, Short>();
  const input: ClusterItem[] = shorts.map((s) => {
    const id = shortName(s);
    byId.set(id, s);
    return { id, net: s.platform, text: s.caption, tags: s.tags, published: s.published, duration: s.duration };
  });
  // manual overrides: the repository file plus decisions from the admin sketch page (src/data/merge-overrides.json, a build step)
  const { groups, report } = clusterItems(
    input,
    mergeCfg,
    mergeOverrides(overridesJson, loadSiteOverrides()) as Overrides,
  );
  const sketches: Short[] = [];
  for (const g of groups) {
    const members = g.ids.map((id) => byId.get(id)!).filter(Boolean);
    const repeats = new Set(g.repeats);
    const main = members.filter((m) => !repeats.has(shortName(m)));
    // Which copy to show — a function shared with «Коллаборации» (src/lib/best.ts): more views, on a tie more likes
    const best = bestCopy(main) ?? members[0]!;
    best.copies = [...main.filter((m) => m !== best), ...members.filter((m) => repeats.has(shortName(m)))];
    best.also = [...new Set(best.copies.map((c) => c.platform).filter((p) => p !== best.platform))];
    sketches.push(best);
  }
  for (const l of items) if (l.kind === "long") sketches.push(l);
  sketches.sort((a, b) => b.score - a.score || b.views - a.views || time(b) - time(a));
  return { sketches, report };
}

export async function rankShorts(limit: number = cfg.limit): Promise<ShortsResult> {
  const { sketches, items } = await allSketches();
  const unique = sketches.filter((s) => s.kind === "short");
  const counts: Partial<Record<Platform, number>> = {};
  for (const it of items) if (it.kind === "short") counts[it.platform] = (counts[it.platform] ?? 0) + 1;
  const platforms = Object.keys(counts) as Platform[];

  const pins = loadPinterest()?.boards ?? [];
  if (pins.some((b) => b.pins.length)) counts.pinterest = pins.reduce((n, b) => n + b.pins.length, 0);
  const top = pickTop(unique, platforms, { ...cfg, limit }, pins);
  return {
    items: top.map((t) => (t.pin ? { ...t.item, pin: t.pin } : t.item)),
    counts,
    platforms: Object.keys(counts) as Platform[],
    total: unique.length,
  };
}
