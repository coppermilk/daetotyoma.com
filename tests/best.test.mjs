// Which copy of a sketch to show: one function src/lib/best.ts → bestCopy for Content (merge shorts.ts →
// cluster, then top pickTop) and for Collaborations (data/videos.json → collabs, findSketch, truth.ts). The fixture is the sketch
// «Бедный дракончик» (TikTok + YouTube Shorts, ids and publish times as in the feeds) among the videos of the snapshot
// tests/fixtures/feeds.json; the merge is the shared module cluster.ts, as in the build.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { clusterItems } from "../src/lib/cluster.ts";
import { pickTop, titleKey } from "../src/lib/top.ts";
import { bestCopy, findSketch, sketchRef } from "../src/lib/best.ts";

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), "utf8"));
const feeds = read("./fixtures/feeds.json");
const platforms = read("../data/platforms.json");
const collabs = read("../data/videos.json").collabs;

const short = (platform, id, title, views, likes, published) => ({
  platform,
  kind: "short",
  id,
  title,
  caption: title,
  key: titleKey(title),
  tags: [],
  views,
  likes,
  comments: null,
  shares: null,
  saved: null,
  published,
  duration: null,
  url: `https://example.com/${platform}/${id}`,
  embed: `https://example.com/embed/${platform}/${id}`,
  score: views,
  also: [],
  copies: [],
});

/** Like shorts.ts → cluster: the sketch's representative is bestCopy, the rest go to copies. */
function sketchesOf(list) {
  const byId = new Map(list.map((s) => [`${s.platform}:${s.id}`, s]));
  const input = list.map((s) => ({
    id: `${s.platform}:${s.id}`,
    net: s.platform,
    text: s.caption,
    tags: [],
    published: s.published,
    duration: null,
  }));
  return clusterItems(input, platforms.merge, {}).groups.map((g) => {
    const members = g.ids.map((id) => ({ ...byId.get(id) }));
    const best = bestCopy(members);
    return { ...best, copies: members.filter((m) => m.platform !== best.platform || m.id !== best.id), also: [] };
  });
}

const tt = {
  id: "7541047676293434646",
  title: "Бедный дракончик",
  likes: 19584,
  created_at: "2025-08-21T15:06:00.000Z",
};
const yt = {
  id: "g1uZuHOQ1W4",
  title: "Бедный дракончик #гарриПоттер #скетч #комедия",
  likes: 400,
  published_at: "2025-08-21T16:01:13Z",
};
// The other videos of the snapshot have small view counts, so the Content top is real and the sketch's place is first
const others = [
  ...feeds.tiktok.videos.map((v) => short("tiktok", v.id, v.title, 1, null, v.created_at)),
  ...feeds.youtube.items.filter((v) => v.short).map((v) => short("youtube", v.id, v.title, 1, null, v.published_at)),
];
/** Two copies of one sketch with the given views (TikTok, YouTube) + the snapshot's videos. */
const fixture = (ttViews, ytViews, ttLikes = tt.likes, ytLikes = yt.likes) => [
  short("tiktok", tt.id, tt.title, ttViews, ttLikes, tt.created_at),
  short("youtube", yt.id, yt.title, ytViews, ytLikes, yt.published_at),
];
const withOthers = (list) => [...list, ...others];
const REF = collabs.find((c) => c.title === "Бедный дракончик").sketch;
/** The sketch's network on Content (a top of one sketch) and on Collaborations (the sketch by key from data/videos.json). */
function picked(list) {
  const sketches = sketchesOf(withOthers(list));
  const top = pickTop(sketches, ["tiktok", "youtube"], { ...platforms.shorts, limit: 10 }, []);
  const content = top.find((t) => t.item.key === titleKey(tt.title))?.item.platform;
  const collab = findSketch(sketches, REF)?.platform;
  return { content, collab };
}

test("фикстура: «Бедный дракончик» — одна склейка TikTok + YouTube, ключ совпадает с data/videos.json", () => {
  const sketches = sketchesOf(withOthers(fixture(146660, 25918)));
  const s = findSketch(sketches, REF);
  assert.ok(s, `скетч ${REF} найден`);
  assert.equal(sketchRef(s), REF);
  assert.equal(s.copies.length, 1);
});

test("меняются просмотры → меняется выбранная сеть и на «Контенте», и на «Коллаборациях»", () => {
  assert.deepEqual(picked(fixture(1000, 100)), { content: "tiktok", collab: "tiktok" });
  assert.deepEqual(picked(fixture(100, 1000)), { content: "youtube", collab: "youtube" });
});

test("bestCopy: при равных просмотрах — больше лайков; без просмотров — только если цифр нет ни у кого", () => {
  assert.equal(bestCopy(fixture(500, 500, 10, 20)).platform, "youtube");
  assert.equal(bestCopy(fixture(500, 500, 20, 10)).platform, "tiktok");
  const noViews = [
    { platform: "instagram", views: 0, likes: 9999, published: null },
    { platform: "tiktok", views: 5, likes: 0, published: null },
  ];
  assert.equal(bestCopy(noViews).platform, "tiktok");
  const none = [
    { platform: "instagram", views: 0, likes: 5, published: null },
    { platform: "youtube", views: null, likes: 9, published: null },
  ];
  assert.equal(bestCopy(none).platform, "youtube");
  assert.equal(bestCopy([]), undefined);
});

test("data/videos.json → collabs: ключ скетча «название|ГГГГ-ММ-ДД», без id сетей", () => {
  assert.ok(collabs.length >= 3);
  for (const c of collabs) {
    assert.match(c.sketch, /^.+\|\d{4}-\d{2}-\d{2}$/, c.title);
    assert.deepEqual(Object.keys(c).sort(), ["sketch", "title"], c.title);
  }
});
