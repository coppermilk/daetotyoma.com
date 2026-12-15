// Readable names of short links to videos: tiktok.daetotyoma.com/chernyy-pidzhak.
// The name rule (shared/linknames.mjs) only suggests a name; the go worker pins an issued name in link_names (names.mjs) and never
// changes it: a caption edit, deleting an earlier video and an empty feed do not break the address from a post.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nameCandidates, assignNames, translit, NAME_RE } from "../shared/linknames.mjs";
import worker from "../workers/go/src/index.mjs";
import { LINK_DOMAIN } from "../shared/site.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import feeds from "./fixtures/feeds.json" with { type: "json" };
import golden from "./fixtures/linknames.json" with { type: "json" };

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";

test("name: transliteration of the first phrase without function words and opening verbs", () => {
  assert.deepEqual(nameCandidates("Продаю чёрный пиджак. Почти не ношенный"), [
    "chernyy-pidzhak",
    "chernyy-pidzhak-noshennyy",
  ]);
  assert.equal(nameCandidates("Драко всё ещё ходит на кружок #волдеморт #скетч")[0], "drako-khodit-kruzhok");
  assert.equal(translit("щука"), "shchuka");
  assert.equal(translit("ёжик"), "ezhik");
  assert.equal(translit("123"), null);
});

test("name: at most 24 characters for the base and 40 for the extension, no digits", () => {
  const c = nameCandidates("Невероятные приключения итальянцев в России 2 серия");
  assert.ok(c[0].length <= 24, c[0]);
  for (const n of c) {
    assert.ok(n.length <= 40, n);
    assert.match(n, NAME_RE);
    assert.doesNotMatch(n, /\d/);
  }
});

test("name: a caption of tags only takes the next title; nothing to take means no name", () => {
  assert.deepEqual(nameCandidates("#skit #fyp", "Маньяк ждёт галочку"), ["manyak-zhdet-galochku"]);
  assert.deepEqual(nameCandidates("#skit #fyp @da_eto_tyoma https://t.me/x"), []);
});

test("taken name: the earlier video gets the short one, the next adds the next word; no digits; networks do not collide", () => {
  const names = assignNames([
    { source: "tiktok:2", titles: ["Чёрный пиджак опять"], published: "2026-11-02" },
    { source: "tiktok:1", titles: ["Продаю чёрный пиджак. Почти"], published: "2026-11-01" },
    { source: "youtube:a", titles: ["Продаю чёрный пиджак"], published: "2026-11-03" },
    { source: "tiktok:3", titles: ["Чёрный пиджак"], published: "2026-11-04" },
  ]);
  assert.equal(names.get("tiktok:1"), "chernyy-pidzhak");
  assert.equal(names.get("tiktok:2"), "chernyy-pidzhak-opyat");
  assert.equal(names.get("youtube:a"), "chernyy-pidzhak");
  assert.equal(names.has("tiktok:3"), false, "no words for a new name: the hash code stays");
});

test("issued names never change and stay taken: a video missing from the feed does not pass its name on", () => {
  const fixed = new Map([
    ["tiktok:1", "chernyy-pidzhak"],
    ["tiktok:2", "chernyy-pidzhak-opyat"],
  ]);
  // tiktok:1 is deleted (not in items), tiktok:2's caption was edited, a new video came with the same beginning
  const names = assignNames(
    [
      { source: "tiktok:2", titles: ["Совсем другая подпись"], published: "2026-11-02" },
      { source: "tiktok:5", titles: ["Чёрный пиджак опять снова"], published: "2026-11-05" },
    ],
    fixed,
  );
  assert.equal(names.get("tiktok:1"), "chernyy-pidzhak");
  assert.equal(names.get("tiktok:2"), "chernyy-pidzhak-opyat");
  assert.equal(names.get("tiktok:5"), "chernyy-pidzhak-opyat-snova");
});

// ---------- the go worker: parsing the address ----------
/** The social worker's feeds from the fixture; feed.tiktok can be replaced in a test (caption edit, deletion), feed.down — social does not answer. */
function stubFeeds(feed = { tiktok: feeds.tiktok_raw, down: false }) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const m = String(input.url ?? input).match(/\/(tiktok|youtube|instagram|pinterest)\/feed\.json$/);
    if (!m || feed.down) return new Response("{}", { status: m ? 503 : 404 });
    const body =
      m[1] === "tiktok"
        ? feed.tiktok
        : m[1] === "pinterest" && feed.pinterest
          ? feed.pinterest
          : m[1] === "instagram"
            ? { ...feeds.instagram, items: feeds.instagram.items.map((i) => ({ type: "REELS", ...i })) }
            : feeds[m[1]];
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  return () => {
    globalThis.fetch = real;
  };
}
async function visit(env, href) {
  const pending = [];
  const res = await worker.fetch(new Request(href, { headers: { "user-agent": "Mozilla/5.0 (iPhone)" } }), env, {
    waitUntil: (p) => pending.push(p),
  });
  await Promise.all(pending.map((p) => p.catch(() => null)));
  return res;
}
const first = feeds.tiktok_raw.videos[0];
const auth = { Authorization: `Basic ${btoa("admin:pw")}`, "Content-Type": "application/json" };
const api = (env, path, init = {}) =>
  worker.fetch(new Request(`https://go.${LINK_DOMAIN}${path}`, { headers: auth, ...init }), env, { waitUntil() {} });
async function syncedEnv() {
  const env = await migratedEnv();
  env.DASHBOARD_PASSWORD = "pw";
  const r = await api(env, "/api/sync", { method: "POST" });
  assert.equal(r.status, 200, await r.clone().text());
  return env;
}
const pinned = (env) =>
  Object.fromEntries(
    env.DB.raw
      .prepare("SELECT source, name FROM link_names ORDER BY source")
      .all()
      .map((r) => [r.source, r.name]),
  );
const location = async (env, href) => {
  const r = await visit(env, href);
  return r.status === 302 ? r.headers.get("location") : r.status;
};

test(
  "golden: names of all fixture videos by network; a change of the name rule shows in this snapshot",
  { skip },
  async () => {
    const restore = stubFeeds();
    try {
      const got = pinned(await syncedEnv());
      if (process.env.UPDATE_GOLDEN)
        (await import("node:fs")).writeFileSync(
          new URL("./fixtures/linknames.json", import.meta.url),
          JSON.stringify(got, null, 1) + "\n",
        );
      assert.deepEqual(
        got,
        golden,
        "names differ from the snapshot tests/fixtures/linknames.json: names issued in production stay, new videos get names by the new rule",
      );
      assert.ok(
        new Set(Object.keys(got).map((s) => s.split(":")[0])).size >= 2,
        "the snapshot has more than one network",
      );
    } finally {
      restore();
    }
  },
);

test(
  "tiktok.daetotyoma.com/<name> and the old hash address lead to one video and one database row",
  { skip },
  async () => {
    const restore = stubFeeds();
    try {
      const env = await syncedEnv();
      const name = pinned(env)[`tiktok:${first.id}`];
      assert.ok(name, "the first fixture video has a name");
      const links = env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n;
      const byName = await visit(env, `https://tiktok.${LINK_DOMAIN}/${name}`);
      assert.equal(byName.status, 302);
      assert.match(byName.headers.get("location"), new RegExp(`/video/${first.id}`));
      const slug = env.DB.raw.prepare("SELECT slug FROM links WHERE source = ?").get(`tiktok:${first.id}`).slug;
      assert.equal(
        await location(env, `https://tiktok.${LINK_DOMAIN}/${slug.split("/")[1]}`),
        byName.headers.get("location"),
      );
      assert.equal(await location(env, `https://go.${LINK_DOMAIN}/tiktok/${name}`), byName.headers.get("location"));
      assert.equal(
        env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n,
        links,
        "the name adds no row: clicks are written to the hash name, one count",
      );
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM clicks WHERE slug = ?").get(slug).n, 3);
      assert.equal(await location(env, `https://tiktok.${LINK_DOMAIN}/takogo-imeni-net`), 404);

      const created = await api(env, "/api/links", {
        method: "POST",
        body: JSON.stringify({ url: `https://www.tiktok.com/@da_eto_tyoma/video/${first.id}` }),
      });
      assert.equal(
        (await created.json()).short,
        `https://tiktok.${LINK_DOMAIN}/${name}`,
        "create_link returns the readable address",
      );
      const list = await (await api(env, "/api/links")).json();
      assert.equal(list.names[`tiktok:${first.id}`], name, "the link list gives the build the issued names");
    } finally {
      restore();
    }
  },
);

test("caption edit: the old readable address leads to the same video, the name does not change", { skip }, async () => {
  const feed = { tiktok: feeds.tiktok_raw, down: false };
  const restore = stubFeeds(feed);
  try {
    const env = await syncedEnv();
    const name = pinned(env)[`tiktok:${first.id}`];
    feed.tiktok = {
      ...feeds.tiktok_raw,
      videos: feeds.tiktok_raw.videos.map((v) =>
        v.id === first.id ? { ...v, title: "Совсем другая подпись", video_description: "Совсем другая подпись" } : v,
      ),
    };
    await api(env, "/api/sync", { method: "POST" });
    assert.equal(pinned(env)[`tiktok:${first.id}`], name);
    assert.match(
      String(await location(env, `https://tiktok.${LINK_DOMAIN}/${name}`)),
      new RegExp(`/video/${first.id}`),
    );
  } finally {
    restore();
  }
});

test(
  "an earlier video is deleted: its name does not pass on, both old addresses lead where they did",
  { skip },
  async () => {
    const earlier = {
      ...first,
      share_url: undefined,
      id: "7000000000000000001",
      title: "Продаю чёрный пиджак",
      video_description: "",
      create_time: 1700000000,
    };
    const later = {
      ...first,
      share_url: undefined,
      id: "7000000000000000002",
      title: "Чёрный пиджак опять",
      video_description: "",
      create_time: 1700100000,
    };
    const feed = { tiktok: { ...feeds.tiktok_raw, videos: [earlier, later] }, down: false };
    const restore = stubFeeds(feed);
    try {
      const env = await syncedEnv();
      assert.equal(pinned(env)[`tiktok:${earlier.id}`], "chernyy-pidzhak");
      assert.equal(pinned(env)[`tiktok:${later.id}`], "chernyy-pidzhak-opyat");
      feed.tiktok = { ...feeds.tiktok_raw, videos: [later] };
      await api(env, "/api/sync", { method: "POST" });
      assert.equal(pinned(env)[`tiktok:${later.id}`], "chernyy-pidzhak-opyat");
      assert.match(
        String(await location(env, `https://tiktok.${LINK_DOMAIN}/chernyy-pidzhak`)),
        new RegExp(`/video/${earlier.id}`),
        "the deleted video's name did not go to another",
      );
      assert.match(
        String(await location(env, `https://tiktok.${LINK_DOMAIN}/chernyy-pidzhak-opyat`)),
        new RegExp(`/video/${later.id}`),
      );
    } finally {
      restore();
    }
  },
);

test("empty feed (social does not answer): readable addresses work, names are not lost", { skip }, async () => {
  const feed = { tiktok: feeds.tiktok_raw, down: false };
  const restore = stubFeeds(feed);
  try {
    const env = await syncedEnv();
    const before = pinned(env);
    const name = before[`tiktok:${first.id}`];
    env.DB.raw.prepare("DELETE FROM links").run(); // worst case: no link row either — the name holds the video's address by itself
    feed.down = true;
    await api(env, "/api/sync", { method: "POST" });
    assert.deepEqual(pinned(env), before);
    assert.match(
      String(await location(env, `https://tiktok.${LINK_DOMAIN}/${name}`)),
      new RegExp(`/video/${first.id}`),
    );
  } finally {
    restore();
  }
});

test("a title of function words only still gets a name, and better words in another title are preferred (№539)", () => {
  assert.deepEqual(nameCandidates("я ещё думаю #пожерательсмерти #скетч"), ["eshche-dumayu"]);
  assert.deepEqual(nameCandidates("я ещё думаю", "Маньяк ждёт галочку"), ["manyak-zhdet-galochku"]);
  assert.deepEqual(nameCandidates("#skit #fyp"), []);
});

test(
  "a pin of function words only gets its own name, not the board name, which another pin holds (№542)",
  { skip },
  async () => {
    const pin = (id, title, created_at) => ({
      id,
      title,
      description: title,
      url: `https://www.pinterest.com/pin/${id}/`,
      created_at,
    });
    const pinterest = {
      boards: [
        {
          name: "Скетчи",
          pins: [
            pin("1010354497000000011", "#скетч", "2026-10-01T10:00:00"),
            pin("1010354497000000012", "я ещё думаю #скетч", "2026-10-26T14:12:33"),
          ],
        },
      ],
    };
    const restore = stubFeeds({ tiktok: feeds.tiktok_raw, pinterest, down: false });
    try {
      const got = pinned(await syncedEnv());
      assert.equal(got["pinterest:1010354497000000012"], "eshche-dumayu");
      assert.equal(
        got["pinterest:1010354497000000011"],
        undefined,
        "a pin without a title has no readable name: the board name does not name the video",
      );
    } finally {
      restore();
    }
  },
);
