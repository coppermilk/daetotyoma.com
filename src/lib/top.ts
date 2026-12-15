import type { Platform, Short } from "./shorts";
import type { Pin, PinBoard } from "./feeds";

/**
 * The pure part of the «Контент» short video top (no reading of feeds or JSON — tests/shorts-top.test.mjs checks it):
 * the title key, attaching a Pinterest pin to a sketch (the same rule as «Посты» — src/lib/announce.ts) and picking the top.
 * Rules and settings — data/platforms.json → shorts, docs/ANNOUNCE.md.
 */

/** Title key: without tags, mentions, emoji and punctuation, lowercase, ё = е. */
export function titleKey(title: string): string {
  return (title || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/@[\w.]+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const DAY = 86_400_000;

/**
 * Pins by title key: a pin is a copy of a sketch if the title key matches and its date is within dedupe_days of the sketch's
 * upload (the nearest by date). Keys shorter than 4 characters are not matched.
 */
export function pinMatcher(
  boards: PinBoard[],
  dedupeDays: number,
): (key: string, published: string | null) => Pin | null {
  const byKey = new Map<string, Pin[]>();
  for (const b of boards) {
    for (const pin of b.pins) {
      const key = titleKey(pin.title || pin.description);
      if (key.length < 4) continue;
      byKey.set(key, [...(byKey.get(key) ?? []), pin]);
    }
  }
  return (key, published) => {
    const list = byKey.get(key);
    if (!list?.length) return null;
    if (!published) return list[0];
    const t = Date.parse(published);
    const near = list
      .filter((p) => !p.created_at || Math.abs(Date.parse(p.created_at) - t) <= dedupeDays * DAY)
      .sort(
        (a, b) =>
          Math.abs(Date.parse(a.created_at ?? published) - t) - Math.abs(Date.parse(b.created_at ?? published) - t),
      );
    return near[0] ?? null;
  };
}

/** The sketch a pin is attached to, and why (the pin's sketch field in /admin/data.json and by.pinterest.match in /admin/videos.json). */
export interface PinSketch {
  key: string;
  title: string;
  published: string | null;
  delta_days: number | null;
  reason: string;
}

/**
 * Pin → sketch by the same rule as pinMatcher (title + time): for each sketch, the nearest-dated pin with the same title key
 * within dedupeDays is taken; a pin claimed by two sketches stays with the nearest. sketch — the sketch and the match reason
 * (key, difference in days, window); null — not attached, and reason says why (short title, no sketch with that title, or a
 * date outside the window).
 */
export function pinSketches(
  boards: PinBoard[],
  sketches: { key: string; title: string; published: string | null }[],
  dedupeDays: number,
): Map<string, { sketch: PinSketch | null; reason: string }> {
  const match = pinMatcher(boards, dedupeDays);
  const best = new Map<string, PinSketch>();
  const keys = new Map<string, { title: string; published: string | null }[]>();
  for (const s of sketches) {
    if (s.key.length < 4) continue;
    keys.set(s.key, [...(keys.get(s.key) ?? []), s]);
    const pin = match(s.key, s.published);
    if (!pin) continue;
    const delta =
      pin.created_at && s.published ? Math.round((Date.parse(pin.created_at) - Date.parse(s.published)) / DAY) : null;
    const prev = best.get(pin.id);
    if (prev && Math.abs(prev.delta_days ?? 0) <= Math.abs(delta ?? 0)) continue;
    const when =
      delta == null
        ? "дата неизвестна"
        : `пин ${delta >= 0 ? "через" : "за"} ${Math.abs(delta)} дн. от публикации скетча`;
    best.set(pin.id, {
      key: s.key,
      title: s.title,
      published: s.published,
      delta_days: delta,
      reason: `название «${s.key}» + время: ${when} (окно ±${dedupeDays} дн.)`,
    });
  }
  const out = new Map<string, { sketch: PinSketch | null; reason: string }>();
  for (const pin of boards.flatMap((b) => b.pins)) {
    const sk = best.get(pin.id);
    if (sk) {
      out.set(pin.id, { sketch: sk, reason: sk.reason });
      continue;
    }
    const key = titleKey(pin.title || pin.description);
    const same = keys.get(key);
    const reason =
      key.length < 4
        ? "название пина короче 4 знаков — не клеится"
        : !same
          ? `нет скетча с названием «${key}»`
          : same.some(
                (x) =>
                  !pin.created_at ||
                  !x.published ||
                  Math.abs(Date.parse(pin.created_at) - Date.parse(x.published)) <= dedupeDays * DAY,
              )
            ? `название «${key}» и время совпали, но к скетчу ближе по времени другой пин`
            : `название «${key}» совпало, но время нет: пин ${pin.created_at?.slice(0, 10) ?? "без даты"}, скетч ${same.map((x) => x.published?.slice(0, 10) ?? "без даты").join(", ")} (окно ±${dedupeDays} дн.)`;
    out.set(pin.id, { sketch: null, reason });
  }
  return out;
}

/** The earliest upload among a sketch's copies — the pin is attached relative to it (as in «Посты»). */
export const firstPublished = (s: Short): string | null =>
  [s, ...s.copies]
    .map((c) => c.published)
    .filter((d): d is string => !!d)
    .sort()[0] ?? null;

/**
 * A pin in the top entry format: without views (pins have none). «Контент» shows a video pin (video) with the official pin
 * widget in a frame of exactly its size (Player.astro), an image pin as a 9:16 card with a cover (cover) and a link
 * (PinCard.astro).
 */
export function pinShort(pin: Pin): Short {
  return {
    platform: "pinterest",
    kind: "short",
    id: pin.id,
    title: pin.title || pin.description,
    caption: pin.description || pin.title,
    key: titleKey(pin.title || pin.description),
    tags: [],
    views: 0,
    likes: null,
    comments: null,
    shares: null,
    saved: null,
    published: pin.created_at,
    duration: null,
    url: pin.url || `https://www.pinterest.com/pin/${pin.id}/`,
    embed: "",
    video: !!pin.is_video,
    cover: pin.image?.src ?? null,
    score: 0,
    also: [],
    copies: [],
  };
}

/** A pin's number for the top: video views over the analytics window (stats.days, 90 days), else impressions; null — no numbers. */
export const pinScore = (p: Pin): number | null => p.stats?.video_views ?? p.stats?.impressions ?? null;

/**
 * Which pin represents Pinterest in the top: among video pins (or all pins if there are no videos), first those with a cover on
 * the site, then by pinScore (video views, else impressions over 90 days from the worker's analytics), and among pins without
 * numbers — the newest created_at.
 */
export function choosePin(boards: PinBoard[]): Pin | null {
  const all = boards.flatMap((b) => b.pins);
  const videos = all.filter((p) => p.is_video);
  // A pin with a cover on the site (fetch-feeds downloaded the image) beats one without: a card without a cover has nothing to show
  const best = (list: Pin[]) =>
    [...list].sort(
      (a, b) =>
        Number(!!b.image?.src) - Number(!!a.image?.src) ||
        (pinScore(b) ?? -1) - (pinScore(a) ?? -1) ||
        (b.created_at ?? "").localeCompare(a.created_at ?? "") ||
        b.id.localeCompare(a.id),
    )[0] ?? null;
  return best(videos.length ? videos : all);
}

export interface TopConfig {
  limit: number;
  prefer_other_networks?: boolean;
  copy_min_share?: number;
  min_one_per_network?: boolean;
  min_one_share?: number;
  dedupe_days?: number;
}
export interface TopItem {
  item: Short; // what is shown (the player)
  pin: string | null; // Pinterest pin id, if Pinterest is represented by a link on this sketch
}

/**
 * The top, one entry per sketch, most popular first. unique — sketches (best copy + copies) by descending score, platforms —
 * networks with videos. Pinterest (pins, if there is a feed) comes after the rules for networks with views: see the comment at
 * that step below.
 */
export function pickTop(unique: Short[], platforms: Platform[], cfg: TopConfig, pins: PinBoard[] = []): TopItem[] {
  const limit = cfg.limit;
  // If a sketch has an almost equally strong copy on a network with fewer places in the top so far, show that one — so other
  // networks are visible, but weak videos do not get in
  type Choice = { anchor: Short; pick: Short; pin: string | null }; // anchor — the best copy (it sets the place), pick — what is shown
  const choices: Choice[] = [];
  const shown: Partial<Record<Platform, number>> = {};
  const count = (p: Platform) => shown[p] ?? 0;
  const asPick = (anchor: Short, copy: Short): Short => {
    if (copy === anchor) return anchor;
    const rest = [anchor, ...anchor.copies.filter((c) => c !== copy)];
    return {
      ...copy,
      score: anchor.score,
      copies: rest,
      also: [...new Set(rest.map((c) => c.platform).filter((p) => p !== copy.platform))],
    };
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
    choices.push({ anchor: a, pick, pin: null });
  }
  const dropLast = (): boolean => {
    for (let i = choices.length - 1; i >= 0; i--) {
      if (count(choices[i].pick.platform) > 1) {
        shown[choices[i].pick.platform] = count(choices[i].pick.platform) - 1;
        choices.splice(i, 1);
        return true;
      }
    }
    return false;
  };

  // At least one place per network, but only for a strong video: if a network is absent from the top and its best unshown video
  // is at least min_one_share of the last place, it pushes out from the end a video of a network with more than one place
  if (cfg.min_one_per_network && limit > 0 && choices.length >= limit) {
    const floor = (cfg.min_one_share ?? 0.25) * choices[choices.length - 1].anchor.views;
    const taken = new Set(choices.map((c) => c.anchor));
    for (const p of platforms) {
      if (p === "pinterest" || count(p)) continue;
      const best = unique
        .filter((c) => !taken.has(c))
        .flatMap((c) =>
          [c, ...c.copies]
            .filter((x) => x.platform === p && x.views > 0)
            .map((x) => ({ anchor: c, pick: asPick(c, x), pin: null })),
        )
        .sort((x, y) => y.pick.views - x.pick.views)[0];
      if (!best || best.pick.views < floor) continue;
      if (!dropLast()) break;
      shown[p] = 1;
      taken.add(best.anchor);
      choices.push(best);
    }
    choices.sort((x, y) => y.anchor.score - x.anchor.score || y.anchor.views - x.anchor.views);
  }

  // Pinterest: pin views are 90-day analytics, not all-time like the networks', so min_one_share does not apply to it.
  // choosePin picks a pin (the video pin with the highest number, without numbers — the newest) among pins whose sketch is not
  // in the top, and it takes the last place of a network with more than one place (or a free one if the top is not full; on
  // «Контент» a video pin is the Pinterest widget). If all pins are copies of sketches in the top, there is no separate place:
  // Pinterest is represented by a link on the best pin's sketch.
  if (cfg.min_one_per_network && limit > 0 && pins.some((b) => b.pins.length)) {
    const match = pinMatcher(pins, cfg.dedupe_days ?? 14);
    const hosted = new Set(choices.map((c) => match(c.anchor.key, firstPublished(c.anchor))?.id).filter(Boolean));
    const free = pins.map((b) => ({ ...b, pins: b.pins.filter((p) => !hosted.has(p.id)) }));
    const pin = choosePin(free.some((b) => b.pins.length) ? free : pins);
    if (pin) {
      const host = choices.find((c) => match(c.anchor.key, firstPublished(c.anchor))?.id === pin.id);
      if (host) host.pin = pin.id;
      else if (choices.length < limit || dropLast()) {
        const item = pinShort(pin);
        shown.pinterest = 1;
        choices.push({ anchor: item, pick: item, pin: null });
      }
    }
  }

  return choices.map((c) => ({ item: c.pick, pin: c.pin }));
}
