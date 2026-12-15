// Channel post links: a video's link is created in advance, not by the first click; a click from a post link
// without a source is written as telegram; the link is found by the address from the post; the "post links × database" check.
// The go worker on real SQLite (node:sqlite; without it the database tests are skipped). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { linksUpkeep } from "../workers/go/src/index.mjs";
import {
  postPlacement,
  postHrefs,
  checkLine,
  syncPostLinks,
  POST_LABEL,
  RESOLVE_AT_ONCE,
} from "../workers/go/src/postlinks.mjs";
import { linkMatches } from "../shared/linksearch.mjs";
import { command } from "../functions/_lib/commands.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
// the Cloudflare data-center cache (click rate counter) — in memory
const store = new Map();
globalThis.caches = {
  default: {
    match: async (k) => store.get(k.url)?.clone() ?? null,
    put: async (k, r) => {
      store.set(k.url, r);
    },
  },
};

const VIDEO_ID = "7712511986944298262",
  PUBLISHED = 1795000000;
const FEEDS = {
  "/tiktok/feed.json": { videos: [{ id: VIDEO_ID, title: "Продаю чёрный пиджак", create_time: PUBLISHED }] },
  "/youtube/feed.json": { items: [] },
  "/instagram/feed.json": { items: [] },
  "/pinterest/feed.json": { boards: [] },
};
const AUTH = { authorization: "Basic " + btoa("admin:secret") };
const PHONE = {
  "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) Safari/604.1",
  "accept-language": "ru",
};

/** A database with a foreign link youtube-ajjd and a telegram profile; fetch serves video feeds and a channel feed with posts posts(video code). */
async function setup(posts) {
  const env = await migratedEnv();
  env.DASHBOARD_PASSWORD = "secret";
  const add = env.DB.raw.prepare("INSERT INTO links (slug, url, note, created_at, source) VALUES (?,?,?,?,?)");
  add.run(
    "youtube-ajjd",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x",
    "Telegram, пост 1160",
    "2026-11-20T10:00:00.000Z",
    null,
  );
  add.run("telegram", "https://t.me/da_eto_tyoma", "Профиль: telegram", "2026-11-20T10:00:00.000Z", null);
  let tg = { fetched_at: "2026-12-02T03:00:00.000Z", posts: [] };
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(typeof input === "string" ? input : input.url).pathname;
    const body = path === "/telegram/feed.json" ? tg : FEEDS[path];
    return body ? new Response(JSON.stringify(body)) : new Response("нет", { status: 404 });
  };
  const call = async (href, headers = {}) => {
    const pending = [];
    const res = await worker.fetch(new Request(href, { headers }), env, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
    return res;
  };
  const setPosts = (list) => {
    tg = { ...tg, posts: list.map(([id, ...hrefs]) => ({ id, links: hrefs.map((href) => ({ href, short: true })) })) };
  };
  setPosts(posts);
  return {
    env,
    call,
    setPosts,
    done: () => {
      globalThis.fetch = real;
    },
  };
}
const lastClick = (env) =>
  env.DB.raw.prepare("SELECT slug, app, campaign, bot FROM clicks ORDER BY id DESC LIMIT 1").get();
const videoRow = (env) =>
  env.DB.raw.prepare("SELECT slug, created_at FROM links WHERE source = ?").get(`tiktok:${VIDEO_ID}`);

test("postPlacement: меняется только переход без источника — по метке tg-… или по ссылке из поста", () => {
  assert.deepEqual(postPlacement({ app: "direct", campaign: null }, true), { app: "telegram", campaign: POST_LABEL });
  assert.deepEqual(postPlacement({ app: "direct", campaign: null }, false), { app: "direct", campaign: null });
  assert.deepEqual(postPlacement({ app: "direct", campaign: "tg-pin" }, false), {
    app: "telegram",
    campaign: "tg-pin",
  });
  assert.deepEqual(postPlacement({ app: "direct", campaign: "source=x tg-desc" }, false), {
    app: "telegram",
    campaign: "source=x tg-desc",
  });
  assert.deepEqual(
    postPlacement({ app: "direct", campaign: "ig-bio" }, true),
    { app: "direct", campaign: "ig-bio" },
    "чужая метка главнее догадки",
  );
  assert.deepEqual(
    postPlacement({ app: "tiktok", campaign: null }, true),
    { app: "tiktok", campaign: null },
    "известный источник не трогаем",
  );
});

test("postHrefs: только короткие ссылки, у повторной — самый свежий пост", () => {
  const feed = {
    posts: [
      {
        id: 5,
        links: [
          { href: "https://a.daetotyoma.com/x", short: true },
          { href: "https://t.me/x", short: false },
        ],
      },
      { id: 9, links: [{ href: "https://a.daetotyoma.com/x", short: true }] },
      { links: [{ href: "https://b", short: true }] },
    ],
  };
  assert.deepEqual([...postHrefs(feed)], [["https://a.daetotyoma.com/x", 9]]);
  assert.deepEqual([...postHrefs(null)], []);
});

test("поиск ссылки: адрес из поста находит имя, которого в запросе нет", () => {
  const l = {
    slug: "youtube-ajjd",
    note: "Telegram, пост 1160",
    url: "https://www.youtube.com/watch?v=x",
    short: "https://youtube.daetotyoma.com/ajjd",
  };
  for (const q of [
    "youtube.daetotyoma.com/ajjd",
    "https://youtube.daetotyoma.com/ajjd/",
    "AJJD",
    "пост 1160",
    "watch?v=x",
    "",
  ])
    assert.ok(linkMatches(l, q), q);
  assert.ok(!linkMatches(l, "amazon.daetotyoma.com/ajjd"));
  assert.ok(!linkMatches({ slug: "a", note: "", url: "https://x", short: null }, "нет"));
});

test("checkLine: числа обхода; без фида канала — так и сказано", () => {
  const c = {
    at: "2026-12-02T03:45:00.000Z",
    links: 202,
    broken: [],
    feed: true,
    posts: 200,
    post_links: 124,
    missing: [{ post: 1, href: "x" }],
  };
  // the summary is coded words with the numbers of the check; the edge (call() of the site) says the line under `line`
  assert.deepEqual(
    checkLine(c),
    refuse("postlinks.check_line", {
      at: "2026-12-02T03:45:00.000Z",
      links: 202,
      broken: 0,
      posts: 200,
      post_links: 124,
      missing: 1,
    }),
  );
  assert.equal(
    spoken({ line: checkLine(c) }).line,
    "Сверка ссылок 2026-12-02T03:45:00.000Z: ссылок в базе 202, с неверным адресом — 0; в постах канала (200 постов фида) коротких ссылок 124, без записи в базе — 1",
  );
  assert.deepEqual(
    checkLine({ ...c, feed: false }),
    refuse("postlinks.check_line_no_feed", { at: "2026-12-02T03:45:00.000Z", links: 202, broken: 0 }),
  );
  assert.match(
    spoken({ line: checkLine({ ...c, feed: false }) }).line,
    /фид канала не ответил — ссылки постов не сверены$/,
  );
});

test("дефект №418: ссылка ролика из поста есть в базе до первого перехода, с датой ролика", { skip }, async () => {
  const t = await setup([]);
  try {
    assert.equal(videoRow(t.env), undefined, "до обхода записи нет — раньше её заводил только первый переход");
    const first = await linksUpkeep(t.env);
    const row = videoRow(t.env);
    assert.match(row.slug, /^tiktok\/[a-z0-9]{7}$/);
    assert.equal(row.created_at, new Date(PUBLISHED * 1000).toISOString());
    assert.equal(first.created, 1);
    assert.equal(t.env.DB.raw.prepare("SELECT COUNT(*) n FROM clicks").get().n, 0, "обход переходов не пишет");
    assert.equal((await linksUpkeep(t.env)).created, 0, "повторный обход ничего не плодит");
  } finally {
    t.done();
  }
});

test(
  "сверка «ссылки постов × база»: 0 отсутствующих после обхода; неизвестный код и неверный адрес названы",
  { skip },
  async () => {
    const t = await setup([]);
    try {
      await linksUpkeep(t.env);
      const code = videoRow(t.env).slug.split("/")[1];
      t.setPosts([
        [
          1160,
          "https://youtube.daetotyoma.com/ajjd",
          `https://tiktok.daetotyoma.com/${code}`,
          "https://daetotyoma.com/collabs/",
          "https://link.daetotyoma.com/",
        ],
        [1161, "https://telegram.daetotyoma.com/"],
      ]);
      const { check } = await linksUpkeep(t.env, { now: Date.parse("2026-12-02T03:45:00Z") });
      assert.deepEqual(check.missing, []);
      assert.deepEqual(check.broken, []);
      assert.equal(check.post_links, 3, "страницы сайта — не короткие ссылки");
      assert.equal(check.ok, true);
      assert.deepEqual(
        t.env.DB.raw
          .prepare("SELECT slug, post FROM post_links ORDER BY slug")
          .all()
          .map((r) => ({ ...r })),
        [
          { slug: "telegram", post: 1161 },
          { slug: `tiktok/${code}`, post: 1160 },
          { slug: "youtube-ajjd", post: 1160 },
        ],
      );

      t.setPosts([[1162, "https://tiktok.daetotyoma.com/zzzzzz9"]]);
      t.env.DB.raw
        .prepare("UPDATE links SET url = ? WHERE slug = ?")
        .run("https://www.tiktok.com/@da_eto_tyoma/video/1111111111", `tiktok/${code}`);
      t.env.DB.raw
        .prepare("INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)")
        .run("bitaya", "не адрес", "", "2026-11-20T10:00:00.000Z");
      const bad = await worker
        .fetch(new Request("https://go.daetotyoma.com/api/sync", { method: "POST", headers: AUTH }), t.env, {})
        .then((r) => r.json());
      // syncing by the feed itself gives the video's link the right address back, so only «bitaya» stays wrong
      // why is a refusal with a code (shared/refusal.mjs); the site puts the phrase together
      assert.deepEqual(bad.check.broken, [{ slug: "bitaya", why: refuse("go.link_unparsable") }]);
      assert.deepEqual(bad.check.missing, [{ post: 1162, href: "https://tiktok.daetotyoma.com/zzzzzz9" }]);
      assert.equal(bad.check.ok, false);
      assert.equal(
        t.env.DB.raw.prepare("SELECT COUNT(*) n FROM post_links").get().n,
        3,
        "ссылка старого поста остаётся ссылкой поста",
      );
      const list = await t.call("https://go.daetotyoma.com/api/links", AUTH).then((r) => r.json());
      assert.deepEqual(list.check.line, bad.check.line, "последняя сверка — в списке ссылок, оттуда её берёт MCP");
    } finally {
      t.done();
    }
  },
);

test(
  "фид канала не ответил: посты не сверены, сверка не «в порядке», прежние ссылки постов на месте",
  { skip },
  async () => {
    const t = await setup([[1160, "https://youtube.daetotyoma.com/ajjd"]]);
    try {
      await linksUpkeep(t.env);
      const { check } = await linksUpkeep(t.env, { fetchFn: async () => new Response("x", { status: 502 }) });
      assert.equal(check.feed, false);
      assert.equal(check.ok, false);
      assert.equal(t.env.DB.raw.prepare("SELECT COUNT(*) n FROM post_links").get().n, 1);
    } finally {
      t.done();
    }
  },
);

test(
  "переход по ссылке из поста без источника — telegram с меткой tg-post; профиль, метка и известный источник — как были",
  { skip },
  async () => {
    const t = await setup([
      [1160, "https://youtube.daetotyoma.com/ajjd"],
      [1161, "https://telegram.daetotyoma.com/"],
    ]);
    try {
      assert.equal((await t.call("https://youtube.daetotyoma.com/ajjd", PHONE)).status, 302);
      assert.deepEqual(
        { ...lastClick(t.env) },
        { slug: "youtube-ajjd", app: "direct", campaign: null, bot: 0 },
        "до обхода воркер не знает, что ссылка из поста",
      );
      await linksUpkeep(t.env);
      await t.call("https://youtube.daetotyoma.com/ajjd", PHONE);
      assert.deepEqual({ ...lastClick(t.env) }, { slug: "youtube-ajjd", app: "telegram", campaign: "tg-post", bot: 0 });
      await t.call("https://youtube.daetotyoma.com/ajjd", { ...PHONE, referer: "https://www.youtube.com/watch?v=1" });
      assert.deepEqual({ ...lastClick(t.env) }, { slug: "youtube-ajjd", app: "youtube", campaign: null, bot: 0 });
      await t.call("https://youtube.daetotyoma.com/ajjd?s=ig-bio", PHONE);
      assert.deepEqual({ ...lastClick(t.env) }, { slug: "youtube-ajjd", app: "direct", campaign: "ig-bio", bot: 0 });
      await t.call("https://telegram.daetotyoma.com/", PHONE);
      assert.deepEqual(
        { ...lastClick(t.env) },
        { slug: "telegram", app: "direct", campaign: null, bot: 0 },
        "профиль стоит и в шапках сетей: по посту не судим",
      );
      await t.call("https://telegram.daetotyoma.com/?s=tg-pin", PHONE);
      assert.deepEqual({ ...lastClick(t.env) }, { slug: "telegram", app: "telegram", campaign: "tg-pin", bot: 0 });
    } finally {
      t.done();
    }
  },
);

test(
  "сбой чтения post_links не роняет запись перехода: редирект 302, переход записан как direct",
  { skip },
  async () => {
    const t = await setup([[1160, "https://youtube.daetotyoma.com/ajjd"]]);
    const logged = console.error;
    console.error = () => {};
    try {
      await linksUpkeep(t.env);
      const prepare = t.env.DB.prepare.bind(t.env.DB);
      t.env.DB.prepare = (sql) => {
        if (/FROM post_links/.test(sql)) throw new Error("D1 недоступна");
        return prepare(sql);
      };
      assert.equal((await t.call("https://youtube.daetotyoma.com/ajjd", PHONE)).status, 302);
      assert.deepEqual({ ...lastClick(t.env) }, { slug: "youtube-ajjd", app: "direct", campaign: null, bot: 0 });
    } finally {
      console.error = logged;
      t.done();
    }
  },
);

test(
  "ссылка находится по адресу из поста: youtube/ajjd и youtube.daetotyoma.com/ajjd → youtube-ajjd; ролик — по коду",
  { skip },
  async () => {
    const t = await setup([]);
    try {
      await linksUpkeep(t.env);
      const code = videoRow(t.env).slug.split("/")[1];
      const get = (path) =>
        t.call(`https://go.daetotyoma.com${path}`, AUTH).then(async (r) => ({ status: r.status, ...(await r.json()) }));
      assert.equal((await get("/api/links/youtube/ajjd")).slug, "youtube-ajjd");
      assert.equal((await get("/api/links/youtube-ajjd")).slug, "youtube-ajjd");
      for (const q of [
        "https://youtube.daetotyoma.com/ajjd",
        "youtube.daetotyoma.com/ajjd/",
        "https://go.daetotyoma.com/youtube/ajjd",
      ]) {
        const r = await get(`/api/links?url=${encodeURIComponent(q)}`);
        assert.equal(r.slug, "youtube-ajjd", q);
        assert.equal(r.short, null, "имя без сети и без страницы сайта — публичного адреса нет: ни go., ни telegram.");
      }
      assert.equal(
        (await get(`/api/links?url=${encodeURIComponent(`https://tiktok.daetotyoma.com/${code}`)}`)).slug,
        `tiktok/${code}`,
      );
      assert.equal((await get("/api/links/youtube/zzzz")).status, 404);
      assert.equal(
        (await get(`/api/links?url=${encodeURIComponent("https://youtube.daetotyoma.com/zzzz")}`)).status,
        404,
      );
      // search creates nothing: an unknown video code from the feed is created only by a real click
      assert.equal(t.env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 3);
      // a foreign address is looked up, as before, by where the link leads
      assert.equal(
        (await get(`/api/links?url=${encodeURIComponent(`https://www.tiktok.com/@da_eto_tyoma/video/${VIDEO_ID}`)}`))
          .slug,
        `tiktok/${code}`,
      );
    } finally {
      t.done();
    }
  },
);

test("крон: обход ссылок — в запуск на 45-й минуте, в остальные его нет", { skip }, async () => {
  const t = await setup([]);
  try {
    const run = async (iso) => {
      const pending = [];
      await worker.scheduled({ scheduledTime: Date.parse(iso) }, t.env, { waitUntil: (p) => pending.push(p) });
      await Promise.all(pending);
    };
    await run("2026-12-02T10:30:00Z");
    assert.equal(videoRow(t.env), undefined);
    await run("2026-12-02T10:45:00Z");
    assert.ok(videoRow(t.env), "ссылка ролика заведена кроном");
    assert.ok(t.env.DB.raw.prepare("SELECT at FROM link_check WHERE id = 1").get());
  } finally {
    t.done();
  }
});

test(
  "срез «устройство · ОС» ссылки: воркер отдаёт ключ устройства, команда link называет его словами для страницы и агентов",
  { skip },
  async () => {
    const t = await setup([]);
    try {
      assert.equal((await t.call("https://youtube.daetotyoma.com/ajjd", PHONE)).status, 302);
      const d = await t.call("https://go.daetotyoma.com/api/links/youtube-ajjd", AUTH).then((r) => r.json());
      assert.match(d.by_device_os[0].key, /^phone · /, "в ответе воркера — ключ устройства");
      const { linkDetail } = await import("../functions/_lib/links.mjs");
      const named = await command("link").run(
        { callGo: async () => ({ ok: true, status: 200, data: d }) },
        { name: "youtube-ajjd" },
      );
      const html = await linkDetail({ d: named.data }).text();
      assert.ok(
        html.includes(`<td>${d.by_device_os[0].key.replace(/^phone/, "телефон")}</td>`),
        "на странице — словами",
      );
    } finally {
      t.done();
    }
  },
);

test("команда link: имя — как раньше, адрес из поста — через поиск воркера; links и sync_links несут строку сверки", async () => {
  const calls = [];
  const ctx = {
    callGo: async (path) => {
      calls.push(path);
      return path.startsWith("/api/links?url=")
        ? { ok: true, status: 200, data: { slug: "youtube-ajjd" } }
        : { ok: true, status: 200, data: { slug: "youtube-ajjd", clicks: 3 } };
    },
  };
  assert.equal((await command("link").run(ctx, { name: "https://YouTube.daetotyoma.com/ajjd" })).data.clicks, 3);
  assert.deepEqual(calls, [
    `/api/links?url=${encodeURIComponent("https://youtube.daetotyoma.com/ajjd")}`,
    "/api/links/youtube-ajjd",
  ]);
  calls.length = 0;
  await command("link").run(ctx, { name: "youtube/ajjd" });
  assert.deepEqual(calls, ["/api/links/youtube/ajjd"], "имя без домена разбирает сам воркер");
  calls.length = 0;
  assert.equal((await command("link").run(ctx, { name: "https://example.com/ajjd" })).ok, false);
  assert.deepEqual(calls, [], "чужой адрес — не имя и не короткая ссылка");
  const miss = await command("link").run(
    { callGo: async () => ({ ok: false, status: 404, data: { error: "not found" } }) },
    { name: "youtube.daetotyoma.com/zzzz" },
  );
  assert.equal(miss.ok, false);

  const check = { line: "Сверка ссылок …: без записи в базе — 0" };
  const row = {
    slug: "youtube-ajjd",
    note: "",
    url: "https://www.youtube.com/watch?v=x",
    short: "https://youtube.daetotyoma.com/ajjd",
  };
  const list = await command("links").run(
    {
      callGo: async () => ({
        ok: true,
        status: 200,
        data: {
          generated_at: "x",
          links: [row, { slug: "b", note: "", url: "https://b", short: "https://go.daetotyoma.com/b" }],
          check,
        },
      }),
    },
    { q: "youtube.daetotyoma.com/ajjd" },
  );
  assert.deepEqual(
    list.data.links.map((l) => l.slug),
    ["youtube-ajjd"],
  );
  assert.equal(command("links").summary(list.data), `Ссылок: 1. ${check.line}`);
  assert.equal(command("links").summary({ total: 0, check: null }), "Ссылок: 0. Сверки ссылок ещё не было");
  assert.ok(
    command("sync_links").summary({ videos: 1, created: 0, updated: 0, feeds: {}, check }).endsWith(check.line),
  );
});

test("адреса постов разбираются пачками, а не по одному: итог тот же, порядок — как в фиде", async () => {
  const n = RESOLVE_AT_ONCE * 2 + 5;
  const feed = {
    fetched_at: "x",
    posts: Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      links: [{ href: `https://a.daetotyoma.com/${i}`, short: true }],
    })),
  };
  let running = 0,
    peak = 0;
  const resolve = async (href) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 1));
    running--;
    const i = Number(href.split("/").pop());
    return i % 10 === 0 ? null : i % 10 === 1 ? undefined : `s${i}`;
  };
  const written = [];
  const env = {
    DB: {
      prepare: () => ({ bind: (...a) => a }),
      batch: async (list) => {
        written.push(...list);
      },
    },
  };
  const r = await syncPostLinks(env, resolve, { fetchFn: async () => new Response(JSON.stringify(feed)) });
  assert.equal(peak, RESOLVE_AT_ONCE, "одновременно — ровно пачка");
  assert.deepEqual(
    r.missing.map((m) => m.post),
    [1, 11, 21, 31, 41],
  );
  assert.equal(written.length, n - 5 - 5);
  assert.equal(r.post_links, n - 5, "страницы сайта (undefined) в счёт не идут");
});
