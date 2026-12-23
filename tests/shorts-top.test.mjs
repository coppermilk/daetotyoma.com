// The Content top of short videos (src/lib/top.ts) on the feed snapshot: tests/fixtures/feeds.json (TikTok, YouTube Shorts, Instagram)
// and tests/fixtures/pinterest.json (pins of the Sketches board). The merge is the shared module cluster.ts, as in the build.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { clusterItems } from "../src/lib/cluster.ts";
import { pickTop, choosePin, titleKey, pinSketches } from "../src/lib/top.ts";

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), "utf8"));
const feeds = read("./fixtures/feeds.json");
const pins = read("./fixtures/pinterest.json");
const platforms = read("../data/platforms.json");
const cfg = platforms.shorts;

const short = (platform, id, title, views, published) => ({
  platform,
  kind: "short",
  id,
  title,
  caption: title,
  key: titleKey(title),
  tags: [],
  views,
  likes: null,
  comments: null,
  shares: null,
  saved: null,
  published,
  duration: null,
  url: `https://example.com/${platform}/${id}`,
  embed: `https://example.com/embed/${id}`,
  score: views,
  also: [],
  copies: [],
});
const items = [
  ...feeds.tiktok.videos.map((v) => short("tiktok", v.id, v.title, v.views, v.created_at)),
  ...feeds.youtube.items.filter((v) => v.short).map((v) => short("youtube", v.id, v.title, v.views, v.published_at)),
  ...feeds.instagram.items.map((v) => short("instagram", v.id, v.title, v.views, v.timestamp)),
];

/** Sketches as in shorts.ts: the best copy by views + the rest in copies, by views descending. */
function sketches(list) {
  const byId = new Map(list.map((s) => [`${s.platform}:${s.id}`, s]));
  const input = list.map((s) => ({
    id: `${s.platform}:${s.id}`,
    net: s.platform,
    text: s.caption,
    tags: [],
    published: s.published,
    duration: null,
  }));
  const { groups } = clusterItems(input, platforms.merge, {});
  return groups
    .map((g) => {
      const members = g.ids.map((id) => ({ ...byId.get(id) }));
      const [best, ...rest] = members.sort((a, b) => b.views - a.views);
      return { ...best, copies: rest, also: [...new Set(rest.map((c) => c.platform))] };
    })
    .sort((a, b) => b.score - a.score);
}
const nets = (top) => new Set(top.map((t) => t.item.platform));

test("feed snapshot: the top has instagram, youtube and pinterest", () => {
  const top = pickTop(sketches(items), ["tiktok", "youtube", "instagram"], cfg, pins.boards);
  for (const p of ["instagram", "youtube", "pinterest"]) assert.ok(nets(top).has(p), `no ${p} in ${[...nets(top)]}`);
  const pin = top.find((t) => t.item.platform === "pinterest").item;
  assert.equal(pin.id, "1010354497683331321"); // the freshest video pin, its sketch is not in the top
  assert.equal(pin.embed, ""); // the page builds the widget address (pinEmbedUrl)
  assert.equal(pin.video, true); // a video pin — on Content it is the Pinterest pin widget (Player.astro)
  assert.equal(pin.cover, null); // the snapshot has no images; in the build — /images/pinterest/<id>.webp
  assert.equal(pin.views, 0); // pins have no views — the page does not show them
  assert.equal(top.at(-1).item.platform, "pinterest"); // last place
});

test("a pin merged into a top sketch: no separate place, the link is on the sketch", () => {
  const draco = { ...pins.boards[0], pins: pins.boards[0].pins.filter((p) => p.title.startsWith("Драко")) };
  const base = pickTop(sketches(items), ["tiktok", "youtube", "instagram"], cfg, []);
  const top = pickTop(sketches(items), ["tiktok", "youtube", "instagram"], cfg, [draco]);
  assert.equal(top.length, base.length);
  assert.ok(!nets(top).has("pinterest"));
  const host = top.find((t) => t.pin);
  assert.equal(host.pin, draco.pins[0].id);
  assert.equal(titleKey(host.item.title), titleKey(draco.pins[0].title));
});

test("the best pin is a copy of a top sketch and there is a pin of a sketch outside the top: it gets its own place, the sketch gets no link (№157)", () => {
  const draco = pins.boards[0].pins.filter((p) => p.title.startsWith("Драко"));
  const other = pins.boards[0].pins.find((p) => p.id === "1010354497683331321"); // its sketch is not in the top
  // the Draco pin is better by number; without the rule it would become a link at the sketch
  const board = {
    ...pins.boards[0],
    pins: [
      { ...draco[0], stats: { video_views: 10 ** 6 } },
      { ...other, stats: { video_views: 1 } },
    ],
  };
  const top = pickTop(sketches(items), ["tiktok", "youtube", "instagram"], cfg, [board]);
  assert.equal(top.find((t) => t.item.platform === "pinterest")?.item.id, other.id);
  assert.ok(!top.some((t) => t.pin), "Pinterest takes one place");
});

test("full top: a pin displaces the last place of a network with more than one place", () => {
  const tt = sketches(items.filter((s) => s.platform === "tiktok"));
  const top = pickTop(tt, ["tiktok"], { ...cfg, limit: 2 }, pins.boards);
  assert.deepEqual(
    top.map((t) => t.item.platform),
    ["tiktok", "pinterest"],
  );
  assert.equal(top[0].item.views, 40941); // the best TikTok stayed, the second was pushed out
});

test("without the Pinterest feed the top is unchanged; the pin pick is the freshest video pin, without video any pin", () => {
  const a = pickTop(sketches(items), ["tiktok", "youtube", "instagram"], cfg);
  assert.ok(!nets(a).has("pinterest"));
  assert.deepEqual([...nets(a)].sort(), ["instagram", "tiktok", "youtube"]);
  const still = pins.boards[0].pins.map((p) => ({ ...p, is_video: false }));
  assert.equal(choosePin([{ ...pins.boards[0], pins: still }]).id, "1010354497683331321");
  const mixed = still.map((p, i) => (i === 2 ? { ...p, is_video: true } : p));
  assert.equal(choosePin([{ ...pins.boards[0], pins: mixed }]).id, still[2].id);
});

test("pin pick by number: video views over 90 days, without them impressions; without numbers the freshest", () => {
  const base = pins.boards[0].pins.map((p) => ({ ...p, is_video: true, stats: null }));
  const fresh = choosePin([{ ...pins.boards[0], pins: base }]).id;
  const withNums = base.map((p, i) =>
    i === 1
      ? { ...p, stats: { impressions: 10, saves: 0, clicks: 0, outbound_clicks: 0, video_views: 900, days: 90 } }
      : i === 2
        ? { ...p, stats: { impressions: 5000, saves: 0, clicks: 0, outbound_clicks: 0, video_views: 100, days: 90 } }
        : p,
  );
  assert.equal(
    choosePin([{ ...pins.boards[0], pins: withNums }]).id,
    base[1].id,
    "more video views, not more impressions and not fresher",
  );
  const onlyImpr = base.map((p, i) =>
    i === 2
      ? {
          ...p,
          stats: { impressions: 70, saves: null, clicks: null, outbound_clicks: null, video_views: null, days: 90 },
        }
      : p,
  );
  assert.equal(
    choosePin([{ ...pins.boards[0], pins: onlyImpr }]).id,
    base[2].id,
    "without video views, by impressions",
  );
  assert.equal(choosePin([{ ...pins.boards[0], pins: base }]).id, fresh, "without numbers, as before, the freshest");
});

test("pin → sketch (the sketch field): title + time, as pinMatcher; without a match, a reason", () => {
  const pin = (id, title, created_at) => ({
    id,
    title,
    description: "",
    link: null,
    url: `https://www.pinterest.com/pin/${id}/`,
    created_at,
    image: null,
    is_video: true,
  });
  const boards = [
    {
      id: "b",
      name: "Скетчи",
      description: "",
      pin_count: 4,
      url: null,
      pins: [
        pin("1", "Бедный дракончик #shorts", "2025-03-15T09:00:00Z"),
        pin("2", "Злодей на кассе", "2026-11-01T10:00:00Z"),
        pin("3", "Злодей на кассе", "2026-01-01T10:00:00Z"),
        pin("4", "Ой", "2026-11-01T10:00:00Z"),
      ],
    },
  ];
  const sketches = [
    { key: titleKey("Бедный дракончик"), title: "Бедный дракончик", published: "2025-03-13T18:00:00Z" },
    { key: titleKey("Злодей на кассе"), title: "Злодей на кассе", published: "2026-10-30T17:00:00Z" },
  ];
  const m = pinSketches(boards, sketches, 14);
  assert.equal(m.get("1").sketch.title, "Бедный дракончик");
  assert.equal(m.get("1").sketch.delta_days, 2);
  assert.match(
    m.get("1").reason,
    /^название «бедный дракончик» \+ время: пин через 2 дн\. от публикации скетча \(окно ±14 дн\.\)$/,
  );
  assert.equal(m.get("2").sketch.title, "Злодей на кассе");
  assert.equal(m.get("3").sketch, null, "the same key, but the date is outside the window");
  assert.match(m.get("3").reason, /совпало, но время нет: пин 2026-01-01, скетч 2026-10-30/);
  assert.match(m.get("4").reason, /короче 4 знаков/);
});
