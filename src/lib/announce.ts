import { buildAuth } from "../../scripts/build-auth.mjs";
import announceJson from "../../data/announce.json";
import platformsJson from "../../data/platforms.json";
import { allSketches, shortName, type Short } from "./shorts";
import { pinMatcher } from "./top";
import type { ClusterReport } from "./cluster";
import { loadInstagram, loadPinterest, loadTelegram, loadTikTok } from "./feeds";
import { cleanTitle } from "./admin";
import { hashName, sourceKey, slugOfShort, linksByVideo, SITE_URL } from "./golinks";
import { readableVideoLink } from "./golinks";
import { youtubeCover } from "../../shared/video-thumb.mjs";
import { BUILD_OFFLINE } from "./snapshot.ts";
import { postReady, channelSlugs, announcedInChannel } from "../../shared/announce-ready.mjs";

const offlineFetch = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;
import fs from "node:fs";

/**
 * Feed of ready posts about new videos — for Telegram and any other outlet (docs/ANNOUNCE.md).
 * What "one video on several networks" means comes from allSketches() — the same as for «Контент» and «Видео»; here the
 * Pinterest pin is only attached to the sketch (by title and date), and link names and readiness are computed.
 * A post is ready by shared/announce-ready.mjs: all networks from data/announce.json collected, or the core networks (TikTok,
 * YouTube, Instagram) collected and core_wait_minutes passed since the earliest upload, or wait_hours passed.
 * Links are the readable names the go worker issued and fixed (readableVideoLink); no answer from the worker — the hash code
 * (videoLink). The post id is a member's hash name (hashName), a pure function of network and id: the same on any rebuild and
 * without the shortener's database.
 */
export type Net = "tiktok" | "youtube" | "instagram" | "pinterest";
export interface Post {
  id: string; // member name without the folder (n23x885): a stable dedup key for the poster — the one already published, else the earliest
  title: string; // without hashtags
  cover: string | null; // cover: YouTube (a stable address), else the temporary cover link from the TikTok/Instagram feed, else none
  links: Partial<Record<Net, string>>; // https://<network>.daetotyoma.com/<readable name> (else /<hash>) — only where the video is out
  published: string | null; // earliest upload across networks
  nets: Net[];
  missing: Net[]; // networks from the config where the video is not out (yet)
  ready: boolean; // false while `duplicate`
  duplicate: boolean; // the channel already has a post with a short link of this video (Tyoma posted it himself)
  kind: "short" | "long";
  duration: number | null;
  ids: string[]; // all members (with repeats) — names without the folder
  published_ids: string[]; // members already in the published feed (more than one = a duplicate in the channel)
}

const cfg = announceJson as {
  platforms: Net[];
  core_platforms: Net[];
  core_wait_minutes: number;
  wait_hours: number;
  shorts_only: boolean;
  max_duration_sec: number;
  cover_from: Net[];
};
const DEDUPE_DAYS = platformsJson.shorts.dedupe_days ?? 14;

/** A pin is a copy of a sketch by title and date (dedupe_days): the rule shared with the «Контент» top, src/lib/top.ts. */
const pinIndex = () => pinMatcher(loadPinterest()?.boards ?? [], DEDUPE_DAYS);

let memo: Promise<Post[]> | null = null;

/** All sketches as posts, newest first (computed once per build). */
export function announcePosts(): Promise<Post[]> {
  memo ??= build();
  return memo;
}

/**
 * Which ids the poster has already seen: the previous deploy's feed (ANNOUNCE_PREVIOUS — a file path or an address; otherwise
 * SITE_URL/admin/posts.json behind the build password). Needed for stability: an old sketch must not get a new id, or the
 * poster would publish it again. Without access — an empty set, and the id is taken from the earliest member.
 */
let prevMemo: Promise<Set<string>> | null = null;
export function previousIds(): Promise<Set<string>> {
  prevMemo ??= (async () => {
    const src = (process.env.ANNOUNCE_PREVIOUS || "").trim();
    const auth = buildAuth();
    try {
      let text: string | null = null;
      if (src && !/^https?:/.test(src)) text = fs.readFileSync(src, "utf8");
      else if (src || auth) {
        const url = src || `${SITE_URL}/admin/posts.json`;
        const res = await fetch(url, {
          headers: auth ? { Authorization: auth } : {},
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        text = await res.text();
      }
      if (!text) return new Set();
      const ids = new Set<string>((JSON.parse(text).posts ?? []).map((p: { id: string }) => String(p.id)));
      console.log(`[announce] в предыдущем фиде ${ids.size} постов`);
      return ids;
    } catch (e) {
      console.warn(`[announce] предыдущий фид не прочитан: ${(e as Error).message}`);
      return new Set();
    }
  })();
  return prevMemo;
}

/** Merge report for the «Посты» section: doubtful spots and groups where the poster already published more than one member. */
export async function announceReport(): Promise<{ cluster: ClusterReport; duplicates: Post[] }> {
  const [{ report }, posts] = await Promise.all([allSketches(), announcePosts()]);
  return { cluster: report, duplicates: posts.filter((p) => p.published_ids.length > 1) };
}

async function build(): Promise<Post[]> {
  const [{ sketches }, previous] = await Promise.all([allSketches(), previousIds()]);
  const findPin = pinIndex();
  const inChannel = channelSlugs(loadTelegram()?.posts ?? [], Date.now(), DEDUPE_DAYS, slugOfShort);
  const aliases = await linksByVideo();
  const ttCover = new Map((loadTikTok()?.videos ?? []).map((v) => [v.id, v.cover] as const));
  const igCover = new Map((loadInstagram()?.items ?? []).map((i) => [i.id, i.thumbnail ?? null] as const));
  const posts: Post[] = [];
  for (const s of sketches) {
    if (cfg.shorts_only && s.kind !== "short") continue;
    if (s.duration != null && s.duration > cfg.max_duration_sec) continue;
    const copies: Short[] = [s, ...s.copies];
    const parts = copies.map((c) => ({
      net: c.platform as Net,
      id: c.id,
      source: sourceKey(c.platform, c.id, c.url),
      published: c.published,
      name: shortName(c),
    }));
    const published =
      parts
        .map((p) => p.published)
        .filter((d): d is string => !!d)
        .sort()[0] ?? null;
    const pin = findPin(s.key, published);
    if (pin)
      parts.push({
        net: "pinterest",
        id: pin.id,
        source: `pinterest:${pin.id}`,
        published: pin.created_at,
        name: hashName(`pinterest:${pin.id}`).split("/")[1]!,
      });
    parts.sort((a, b) => (a.published ?? "9").localeCompare(b.published ?? "9"));
    const links: Partial<Record<Net, string>> = {};
    for (const net of cfg.platforms) {
      const part = parts.find((p) => p.net === net); // the earliest on the network: a repeat (re-upload) gets no link
      if (part) links[net] = await readableVideoLink(part.source);
    }
    const ids = parts.map((p) => p.name);
    const publishedIds = ids.filter((id) => previous.has(id));
    // The post caption comes from the first network in config order (usually TikTok), not from the copy with the most views
    const primary =
      cfg.platforms.map((net) => copies.find((c) => c.platform === net)).find((c): c is Short => !!c) ?? s;
    const nets = cfg.platforms.filter((n) => n in links);
    const missing = cfg.platforms.filter((n) => !(n in links));
    // By video id and network, not by text: the issued names plus every alias of the same video (custom slugs)
    const videoSlugs = parts.flatMap((p) => [
      slugOfShort(links[p.net] ?? "") ?? "",
      hashName(p.source),
      ...(aliases.get(p.source) ?? []).map((l) => l.slug),
    ]);
    const duplicate = announcedInChannel(videoSlugs.filter(Boolean), inChannel);
    const ready = !duplicate && postReady({ nets, published, now: Date.now() }, cfg);
    posts.push({
      id: publishedIds[0] ?? ids[0]!, // an already published member (the earliest of them), else the earliest
      title: cleanTitle(primary.title),
      cover: await coverOf(parts, ttCover, igCover),
      links,
      published,
      nets,
      missing,
      ready,
      duplicate,
      kind: s.kind,
      duration: s.duration,
      ids,
      published_ids: publishedIds,
    });
  }
  posts.sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""));
  return posts;
}

async function coverOf(
  parts: { net: Net; id: string }[],
  tt: Map<string, string | null>,
  ig: Map<string, string | null>,
): Promise<string | null> {
  for (const net of cfg.cover_from) {
    const part = parts.find((p) => p.net === net);
    if (!part) continue;
    if (net === "youtube") return BUILD_OFFLINE ? youtubeCover(part.id, offlineFetch) : youtubeCover(part.id);
    const local = net === "tiktok" ? tt.get(part.id) : net === "instagram" ? ig.get(part.id) : null;
    if (local) return local.startsWith("/") ? `${SITE_URL}${local}` : local;
  }
  return null;
}

/** The feed for the poster: only ready posts and only the needed fields (docs/ANNOUNCE.md). */
export async function announceFeed(): Promise<{
  generated_at: string;
  posts: Pick<Post, "id" | "title" | "cover" | "links">[];
}> {
  const posts = (await announcePosts())
    .filter((p) => p.ready)
    .map(({ id, title, cover, links }) => ({ id, title, cover, links }));
  return { generated_at: new Date().toISOString(), posts };
}
