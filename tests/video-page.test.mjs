// The sketch page (/admin/content/video/<id>/, functions/_lib/video.mjs) and merging with buttons (shared/sketch.mjs, the video_merge
// command, the open /merge-overrides.json, a build step): a question about a video is settled on one page, and
// data/merge_overrides.json is no longer edited by hand. Run: npm test.
import { test } from "node:test";
import { hasCode } from "./setup/source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import {
  sketchId,
  findSketch,
  cleanNames,
  cleanDecisions,
  changeDecision,
  mergeOverrides,
  decisionsFor,
  SKETCH_ID_ORDER,
} from "../shared/sketch.mjs";
import { sketchBody, sketchHref, sketchAction, sketchPage, yearMedianOf, TABS } from "../functions/_lib/video.mjs";
import { COMMANDS, run, context, MERGE_KEY } from "../functions/_lib/commands.mjs";
import { onRequestGet as mergeFeed } from "../functions/merge-overrides.json.js";
import { clusterItems } from "../src/lib/cluster.ts";
import { yearMedian } from "../shared/metrics.mjs";
import { href, moved, PAGES, SUBPAGES, SUBPAGE_NAMES } from "../functions/_lib/nav.mjs";
import { header } from "../functions/_lib/html.mjs";
import { withAdmin } from "./setup/admin.mjs";
import { t } from "../shared/phrases/admin.mjs";

const V = {
  key: "безопасность хогвартса",
  title: "безопасность <хогвартса>",
  kind: "short",
  series: "Хогвартс",
  tags: ["скетч", "хогвартс"],
  published: "2026-06-08T15:05:19.000Z",
  duration: 53,
  best: "tiktok",
  platforms: ["tiktok", "youtube"],
  views: 496607,
  likes: 73229,
  comments: 335,
  shares: 16080,
  by: {
    tiktok: {
      id: "7649040867092696342",
      url: "https://www.tiktok.com/@da_eto_tyoma/video/7649040867092696342",
      title: "безопасность хогвартса",
      views: 489326,
      likes: 72983,
      comments: 325,
      shares: 16080,
      published: "2026-06-08T15:05:19.000Z",
      short: "https://tiktok.daetotyoma.com/bezopasnost",
      short_clicks: 4,
    },
    youtube: {
      id: "XAPLiCPiHGQ",
      url: "https://www.youtube.com/shorts/XAPLiCPiHGQ",
      title: "безопасность хогвартса #скетч",
      views: 7281,
      likes: 246,
      comments: 10,
      shares: null,
      published: "2026-06-08T15:56:20Z",
    },
  },
  links: { tiktok: "tiktok/n23x885", youtube: "youtube/abc1234" },
  transcript: {
    source: "whisper",
    quality: "ok",
    words: 118,
    text: "Дамблдор: <script>",
    vtt: "/admin/subtitles/x.ru.vtt",
    srt: "/admin/subtitles/x.ru.srt",
    other: [],
  },
  manual: [
    { kind: "merge", names: ["abc1234", "n23x885"], from: "site", at: "2026-12-01T10:00:00Z" },
    { kind: "split", names: ["n23x885", "zzz9999"], from: "file", at: null },
  ],
};

test("sketch address: the id of the copy in the first network by order, independent of the title; a sketch is found by the id of any copy", () => {
  assert.deepEqual(SKETCH_ID_ORDER, ["tiktok", "youtube", "instagram", "pinterest"]);
  assert.equal(sketchId(V), "7649040867092696342");
  assert.equal(sketchId({ by: { instagram: { id: 18 }, pinterest: { id: "9" } } }), "18");
  assert.equal(sketchId({ by: {} }), null);
  assert.equal(sketchHref(V), "/admin/content/video/7649040867092696342/");
  assert.equal(sketchHref({ by: {} }), "/admin/content/video/", "a row without copies points to the library");
  assert.equal(href("content.video"), "/admin/content/video/");
  assert.equal(findSketch([{ key: "a", by: { youtube: { id: "q" } } }, V], "XAPLiCPiHGQ"), V);
  assert.equal(findSketch([V], "нет"), null);
});

test("merge decisions: names are link codes; add, remove, combine with the file without repeats; foreign garbage is rejected", () => {
  assert.deepEqual(cleanNames(" N23X885, abc1234 abc1234 ../etc <b> "), ["abc1234", "n23x885"]);
  let { decisions, changed } = changeDecision(null, "merge", ["n23x885", "abc1234"], true, "2026-12-01T10:00:00Z");
  assert.ok(changed);
  assert.deepEqual(decisions, { merge: [{ names: ["abc1234", "n23x885"], at: "2026-12-01T10:00:00Z" }], split: [] });
  assert.equal(
    changeDecision(decisions, "merge", ["abc1234", "n23x885"], true).changed,
    false,
    "the same decision is not written twice",
  );
  assert.equal(changeDecision(decisions, "merge", ["abc1234"], true).changed, false, "one copy is not enough");
  assert.equal(changeDecision(decisions, "glue", ["abc1234", "n23x885"], true).changed, false);
  ({ decisions, changed } = changeDecision(decisions, "merge", ["n23x885", "abc1234"], false));
  assert.ok(changed && decisions.merge.length === 0, "removal goes by the same set of names in any order");
  assert.deepEqual(cleanDecisions({ merge: [{ names: ["x"] }, ["abc1234", "n23x885"], "мусор"], split: null }), {
    merge: [{ names: ["abc1234", "n23x885"], at: null }],
    split: [],
  });
  const both = mergeOverrides(
    { merge: [["n23x885", "abc1234"]], split: [] },
    {
      merge: [{ names: ["abc1234", "n23x885"] }, { names: ["qqq1111", "www2222"] }],
      split: [{ names: ["abc1234", "zzz9999"] }],
    },
  );
  assert.deepEqual(
    both,
    {
      merge: [
        ["abc1234", "n23x885"],
        ["qqq1111", "www2222"],
      ],
      split: [["abc1234", "zzz9999"]],
    },
    "file and site in one list, equal decisions once",
  );
  assert.deepEqual(
    decisionsFor(
      ["n23x885"],
      { merge: [["n23x885", "abc1234"]] },
      { split: [{ names: ["n23x885", "zzz9999"], at: "t" }, { names: ["aaa1111", "bbb2222"] }] },
    ),
    [
      { kind: "merge", names: ["abc1234", "n23x885"], from: "file", at: null },
      { kind: "split", names: ["n23x885", "zzz9999"], from: "site", at: "t" },
    ],
  );
});

test("merging takes the site's decisions like the file's: merge joins different titles, split separates equal ones", () => {
  const item = (id, net, text, published) => ({ id, net, text, tags: [], published, duration: 50 });
  const items = [
    item("aaa1111", "tiktok", "поттер как ты посмел", "2026-09-24T14:00:00Z"),
    item("bbb2222", "youtube", "совсем другое название", "2026-09-24T15:00:00Z"),
    item("ccc3333", "tiktok", "одинаковый ролик", "2026-10-01T10:00:00Z"),
    item("ddd4444", "youtube", "одинаковый ролик", "2026-10-01T11:00:00Z"),
  ];
  const plain = clusterItems(items, {}, {}).groups.map((g) => [...g.ids].sort());
  assert.ok(
    plain.some((g) => g.join() === "ccc3333,ddd4444") &&
      !plain.some((g) => g.includes("aaa1111") && g.includes("bbb2222")),
    "without overrides: equal titles merged, different ones not",
  );
  const fixed = clusterItems(
    items,
    {},
    mergeOverrides({}, { merge: [{ names: ["aaa1111", "bbb2222"] }], split: [{ names: ["ccc3333", "ddd4444"] }] }),
  ).groups.map((g) => [...g.ids].sort());
  assert.ok(
    fixed.some((g) => g.join() === "aaa1111,bbb2222"),
    "the site's merge decision works",
  );
  assert.ok(!fixed.some((g) => g.includes("ccc3333") && g.includes("ddd4444")), "the site's split decision works");
  const src = fs.readFileSync(new URL("../src/lib/shorts.ts", import.meta.url), "utf8");
  assert.ok(
    src.includes("mergeOverrides(overridesJson, loadSiteOverrides())"),
    "the build combines the repository file and the site's decisions",
  );
  assert.ok(
    fs.readFileSync(new URL("../scripts/fetch-feeds.mjs", import.meta.url), "utf8").includes("/merge-overrides.json"),
    "the build step fetches the decisions from the site",
  );
});

const kvOf = (store = new Map()) => ({
  store,
  get: async (k, type) => (store.has(k) ? (type === "json" ? JSON.parse(store.get(k)) : store.get(k)) : null),
  put: async (k, v) => {
    store.set(k, v);
  },
});

test("video_merge command: Tyoma only; writes the decision to the site's storage; the open feed gives it to the build", async () => {
  const c = COMMANDS.find((x) => x.name === "video_merge");
  assert.ok(c && c.scope === "admin", "writing: admin and owner only");
  const env = { DASHBOARD_PASSWORD: "x", ADMIN_KV: kvOf() },
    req = new Request("https://daetotyoma.com/admin/");
  const owner = context(env, req),
    agent = context(env, req, { actor: "mcp", role: { id: "analyst", kind: "worker" } });
  assert.equal(
    (await run("video_merge", agent, { action: "merge", names: ["abc1234", "n23x885"] })).ok,
    false,
    "a role does not edit merging",
  );
  const r = await run("video_merge", owner, { action: "merge", names: ["n23x885", "abc1234"] });
  assert.ok(r.ok && r.data.changed && /применится при следующей сборке/.test(r.summary));
  assert.deepEqual(JSON.parse(env.ADMIN_KV.store.get(MERGE_KEY)).merge[0].names, ["abc1234", "n23x885"]);
  assert.equal(
    (await run("video_merge", owner, { action: "merge", names: ["n23x885"] })).ok,
    false,
    "one copy is not enough",
  );
  assert.equal(
    (await run("video_merge", owner, { action: "split", names: ["abc1234", "zzz9999"] })).data.split.length,
    1,
  );
  const feed = await (await mergeFeed({ env })).json();
  assert.deepEqual(
    [feed.merge, feed.split, feed.storage],
    [[["abc1234", "n23x885"]], [["abc1234", "zzz9999"]], true],
    "the feed is in the repository file's format",
  );
  const gone = await run("video_merge", owner, { action: "remove", kind: "merge", names: ["abc1234", "n23x885"] });
  assert.ok(gone.ok && gone.data.changed && gone.data.merge.length === 0);
  assert.equal(
    (
      await run("video_merge", context({ DASHBOARD_PASSWORD: "x" }, req), {
        action: "merge",
        names: ["abc1234", "n23x885"],
      })
    ).ok,
    false,
    "without storage: a refusal in words",
  );
  assert.deepEqual(
    (await (await mergeFeed({ env: {} })).json()).merge,
    [],
    "without storage the feed is empty and does not crash",
  );
});

test("sketch page: header, five tabs with state in the address, actions, merging; foreign text is escaped", () => {
  assert.deepEqual(
    TABS.map(([, name]) => name),
    [t("video.tabNets"), t("video.tabLinks"), t("video.tabTelegram"), t("video.tabText"), t("video.tabQueue")],
  );
  const nets = sketchBody({ v: V, yearMedian: 25400 });
  assert.ok(nets.includes("безопасность &lt;хогвартса&gt;") && !nets.includes("<хогвартса>"));
  assert.ok(
    nets.includes(`← ${t("video.back")}`) &&
      nets.includes("08.06.2026") &&
      nets.includes("0:53") &&
      nets.includes(t("video.series", { series: "Хогвартс" })) &&
      nets.includes("#хогвартс"),
  );
  assert.ok(nets.includes(t("video.timesMedian", { ratio: "19,6" })), "views against the year's median");
  assert.ok(
    nets.includes(`>${t("video.enqueue")}</a>`) &&
      nets.includes(`>${t("video.createLink")}</a>`) &&
      nets.includes(t("video.mergeWith")) &&
      nets.includes(`>${t("video.splitAction")}</summary>`),
  );
  assert.ok(
    nets.includes('href="/admin/content/video/7649040867092696342/?tab=links"') &&
      /<a href="\/admin\/content\/video\/7649040867092696342\/" class="cur" aria-current="page">Сети</.test(nets),
    "the tab is in the address",
  );
  assert.deepEqual(
    TABS.map(([id]) =>
      id === "nets"
        ? 'href="/admin/content/video/7649040867092696342/"'
        : `href="/admin/content/video/7649040867092696342/?tab=${id}"`,
    ).filter((a) => !nets.includes(a)),
    [],
    "all five tab addresses are under /admin/content/video/<id>/",
  );
  assert.ok(
    nets.includes(`<a class="back" href="/admin/content/video/">← ${t("video.back")}</a>`),
    "the way back leads to the library at the new address",
  );
  assert.ok(
    nets.includes(`<a class="btn" href="/admin/content/queue/#new">${t("video.enqueue")}</a>`) &&
      nets.includes(
        '<a class="chip" href="/admin/content/video/?q=%23%D1%85%D0%BE%D0%B3%D0%B2%D0%B0%D1%80%D1%82%D1%81">#хогвартс</a>',
      ),
    "actions and hashtags lead to the new addresses",
  );
  assert.ok(!/(href|action)="\/admin\/(video|publish|system)\//.test(nets), "no old addresses in the markup");
  assert.ok(
    nets.includes(t("video.original")) && nets.includes(t("video.noCopy")),
    "per network: whether there is a copy, numbers, a link to the original",
  );
  assert.ok(
    nets.includes('action="/admin/content/video/7649040867092696342/merge"') &&
      nets.includes('action="/admin/content/video/7649040867092696342/split"') &&
      nets.includes('action="/admin/content/video/7649040867092696342/unmerge"'),
  );
  assert.ok(
    nets.includes('в <a href="/admin/settings/connections/sources/">Источниках данных</a>'),
    "the Refresh button lives in the data chains of Connections",
  );
  assert.ok(
    nets.includes(t("video.fromRepo")) &&
      nets.includes(t("video.decidedAt", { date: "01.12.2026" })) &&
      nets.split(t("video.unmerge")).length - 1 === 1,
    "the file's decision is shown, but only the site's decision can be removed",
  );
  const links = sketchBody({
    v: V,
    tab: "links",
    links: [
      {
        slug: "tiktok/n23x885",
        short: "https://tiktok.daetotyoma.com/bezopasnost",
        source: "tiktok:7649040867092696342",
        clicks: 12,
        week: 3,
        today: 1,
        last: "2026-12-01T10:00:00Z",
      },
    ],
  });
  assert.ok(
    links.includes('href="/admin/analytics/links/tiktok/n23x885"') &&
      links.includes("<b>12</b>") &&
      links.includes("ещё не заведена"),
    "live clicks; a link not yet in the database is called so",
  );
  const tg = sketchBody({
    v: V,
    tab: "telegram",
    posts: [
      { id: "p1", title: "Безопасность <Хогвартса>", links: { tiktok: "https://tiktok.daetotyoma.com/bezopasnost" } },
    ],
    drafts: { drafts: [{ id: "d1", title: "безопасность <хогвартса>", text: "t", status: "pending" }], decided: [] },
  });
  assert.ok(tg.includes(t("video.readyPost")) && tg.includes("ждёт согласования"));
  assert.ok(
    tg.includes(`<a href="/admin/content/queue/?status=approval">${t("video.openQueue")}</a>`) &&
      tg.includes(t("video.allPostsHtml", { href: "/admin/content/video/posts/" })) &&
      !tg.includes("/admin/publish/"),
    "approval lives in Queue, all posts in Channel posts (formerly Telegram)",
  );
  assert.ok(sketchBody({ v: V, tab: "telegram", posts: [] }).includes(t("video.noPost")));
  const text = sketchBody({ v: V, tab: "text" });
  assert.ok(
    text.includes("Дамблдор: &lt;script&gt;") &&
      !text.includes("<script>") &&
      text.includes(".vtt") &&
      text.includes(t("video.words", { count: 118 })),
  );
  assert.ok(sketchBody({ v: { ...V, transcript: null }, tab: "text" }).includes(t("video.noText")));
  const queue = sketchBody({
    v: V,
    tab: "queue",
    autopost: {
      items: [
        {
          id: "a1",
          status: "ready",
          name: "Безопасность хогвартса.mp4",
          at: "2026-12-03T16:00:00Z",
          networks: ["youtube"],
        },
        { id: "a2", status: "ready", name: "другое.mp4", at: "2026-12-03T16:00:00Z", networks: ["x"] },
      ],
    },
  });
  assert.ok(
    queue.includes("Безопасность хогвартса.mp4") && !queue.includes("другое.mp4"),
    "the queue holds only this sketch's publications",
  );
  assert.ok(
    queue.includes('<td class="mono">03.12.2026, 17:00</td>') &&
      queue.includes(t("video.wholeQueueHtml", { href: "/admin/content/queue/" })),
    "time is DD.MM.YYYY, HH:MM Vienna time; the whole queue is at the new address",
  );
  const noQueue = sketchBody({ v: V, tab: "queue", autopost: { items: [] } });
  assert.ok(noQueue.includes(t("video.noQueue")) && noQueue.includes('href="/admin/content/queue/#new"'));
  assert.ok(sketchBody({ v: V, tab: "<x>" }).includes(t("video.original")), "an unknown tab means Networks");
  // the year's median has one definition with Today and the library (shared/metrics.mjs): short videos over 365 days before the data build moment
  const year = [
    { kind: "short", published: "2026-11-01T00:00:00Z", views: 10 },
    { kind: "short", published: "2026-10-01T00:00:00Z", views: 30 },
    { kind: "short", published: "2020-01-01T00:00:00Z", views: 999 },
    { kind: "long", published: "2026-11-15T00:00:00Z", views: 5000 },
    { published: "2026-11-16T00:00:00Z", views: 7000 },
  ];
  const asOf = Date.parse("2026-12-01T00:00:00Z");
  assert.equal(
    yearMedianOf(year, asOf),
    20,
    "an old video, a long video and a row without a kind stay out of the median",
  );
  assert.deepEqual(yearMedian(year, asOf), { median: 20, count: 2 });
  assert.equal(
    yearMedianOf(year, asOf),
    yearMedian(year, asOf).median,
    "the sketch page takes the shared definition, it has none of its own",
  );
  assert.equal(
    yearMedianOf(
      year.filter((r) => r.kind !== "short"),
      asOf,
    ),
    null,
    "no shorts in the year, no median",
  );
  assert.deepEqual(
    [yearMedianOf(year, Date.parse("2027-10-15T00:00:00Z")), yearMedianOf(year, Date.parse("2028-01-01T00:00:00Z"))],
    [10, null],
    "the reference point is asOf: a year later one video stays in the window (01.11.2026), later still none",
  );
});

test("merge actions: merge-with finds another sketch, split separates a copy from each of the others, errors in words", async () => {
  const other = { key: "другой", title: "Другой скетч", links: { tiktok: "tiktok/qqq1111" }, by: {} };
  const calls = [];
  const fakeRun = async (name, ctx, input) => {
    calls.push([name, input]);
    if (name === "video")
      return input.id === "другой"
        ? { ok: true, data: other }
        : input.id === V.by.tiktok.id
          ? { ok: true, data: V }
          : input.id === "тот же"
            ? { ok: true, data: V }
            : { ok: false, error: "Нет такого ролика" };
    return { ok: true, data: { changed: true }, summary: "Склеено: abc — применится при следующей сборке сайта" };
  };
  const f = (o) => {
    const x = new FormData();
    for (const [k, v] of Object.entries(o)) x.set(k, v);
    return x;
  };
  const id = V.by.tiktok.id;
  assert.match(
    await sketchAction({ id, what: "merge", form: f({ other: "другой" }), ctx: {}, run: fakeRun }),
    /«безопасность <хогвартса>» и «Другой скетч»: Склеено/,
  );
  assert.deepEqual(calls.at(-1), ["video_merge", { action: "merge", names: ["n23x885", "qqq1111"] }]);
  assert.match(
    await sketchAction({ id, what: "merge", form: f({ other: "тот же" }), ctx: {}, run: fakeRun }),
    /тот же скетч/,
  );
  assert.match(
    await sketchAction({ id, what: "merge", form: f({ other: "нет такого" }), ctx: {}, run: fakeRun }),
    /не нашёлся/,
  );
  assert.match(
    await sketchAction({ id, what: "merge", form: f({ other: "" }), ctx: {}, run: fakeRun }),
    /Укажите другой скетч/,
  );
  calls.length = 0;
  assert.match(
    await sketchAction({ id, what: "split", form: f({ copy: "youtube" }), ctx: {}, run: fakeRun }),
    /Копия YouTube отделена/,
  );
  assert.deepEqual(
    calls.filter(([n]) => n === "video_merge").map(([, i]) => i),
    [{ action: "split", names: ["abc1234", "n23x885"] }],
  );
  assert.match(
    await sketchAction({ id, what: "split", form: f({ copy: "x" }), ctx: {}, run: fakeRun }),
    /Разделять нечего/,
  );
  await sketchAction({
    id,
    what: "unmerge",
    form: f({ kind: "merge", names: "abc1234,n23x885" }),
    ctx: {},
    run: fakeRun,
  });
  assert.deepEqual(calls.at(-1), ["video_merge", { action: "remove", kind: "merge", names: ["abc1234", "n23x885"] }]);
  assert.equal(
    await sketchAction({ id: "zzz", what: "merge", form: f({ other: "x" }), ctx: {}, run: fakeRun }),
    t("video.notFound"),
  );
});

test("routes: /admin/content/video/<id>/ is a live page (unknown id: 404 with a way to the library), the library and its parts are static; writing is by form; old addresses redirect", async () => {
  await withAdmin(async ({ hit }) => {
    const none = await hit("/admin/content/video/7649040867092696342/");
    assert.equal(none.status, 404, "the stub build has no sketches");
    const html = await none.text();
    assert.ok(
      html.includes(t("video.notFound")) &&
        html.includes('href="/admin/content/video/"') &&
        !html.includes('href="/admin/video/"'),
    );
    assert.ok(
      html.includes(
        `<a href="/admin/content/plan/" data-i="content" class="cur" aria-current="page">${t("nav.content")}</a>`,
      ) &&
        html.includes(`<a href="/admin/content/video/" class="cur" aria-current="page">${t("nav.content.video")}</a>`),
      "the menu shows Content → Video",
    );
    for (const path of [
      "/admin/content/video/",
      "/admin/content/video/posts/",
      "/admin/content/video/part/rows-2/",
      "/admin/content/video/part/charts/",
      "/admin/content/video/posts/part/rows-2/",
    ]) {
      const res = await hit(path);
      assert.deepEqual(
        [res.status, await res.text()],
        [200, "// build file"],
        `${path} is static from the build (behind the password)`,
      );
    }
    assert.equal((await hit("/admin/more.js")).status, 200, "the chunk script is served");
    const merge = await hit("/admin/content/video/7649040867092696342/merge", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "other=x",
    });
    assert.equal(merge.status, 303);
    assert.ok(merge.headers.get("location").startsWith("/admin/content/video/7649040867092696342/?msg="));
    assert.equal(
      (
        await hit("/admin/content/video/7649040867092696342/merge", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site" },
          body: "other=x",
        })
      ).status,
      403,
    );
    // old addresses answer with a redirect to the new ones (nav.mjs, moved()), the query is kept
    for (const [old, to] of [
      ["/admin/video/", "/admin/content/video/"],
      ["/admin/video/7649040867092696342/", "/admin/content/video/7649040867092696342/"],
      ["/admin/video/7649040867092696342/?tab=text", "/admin/content/video/7649040867092696342/?tab=text"],
      ["/admin/analytics/videos/", "/admin/content/video/"],
      ["/admin/publish/telegram/", "/admin/content/video/posts/"],
      ["/admin/feeds/posts", "/admin/content/video/posts/"],
      ["/admin/video/?q=%23хогвартс", "/admin/content/video/?q=%23%D1%85%D0%BE%D0%B3%D0%B2%D0%B0%D1%80%D1%82%D1%81"],
    ]) {
      const res = await hit(old);
      assert.deepEqual([res.status, res.headers.get("location")], [302, to], old);
    }
  });
  assert.equal(
    moved("/video/7649040867092696342", new URLSearchParams("tab=links")),
    "/admin/content/video/7649040867092696342/?tab=links",
  );
  assert.equal(moved("/content/video"), null, "the new address does not move anywhere");
});

test("Video library and Channel posts: static pages at new addresses, long tables in chunks of 50", async () => {
  const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
  const lib = read("../src/pages/admin/content/video/index.astro"),
    part = read("../src/pages/admin/content/video/part/[part].astro");
  const posts = read("../src/pages/admin/content/video/posts.astro"),
    postsPart = read("../src/pages/admin/content/video/posts/part/[part].astro");
  const rows = read("../src/components/admin/VideoRows.astro"),
    pinRows = read("../src/components/admin/PinRows.astro"),
    postRows = read("../src/components/admin/PostRows.astro");
  const data = read("../src/lib/admin-video.ts"),
    more = read("../public/admin/more.js");
  for (const gone of ["../src/pages/admin/video/index.astro", "../src/pages/admin/publish/telegram.astro"])
    assert.ok(!fs.existsSync(new URL(gone, import.meta.url)), `the old page is gone: ${gone}`);
  // the menu map: Video is an item of the Content section, Channel posts is a page inside it
  assert.deepEqual(
    PAGES.filter((p) => p.section === "content").map((p) => [p.id, p.name, p.href]),
    [
      ["content.plan", t("nav.content.plan"), "/admin/content/plan/"],
      ["content.video", t("nav.content.video"), "/admin/content/video/"],
      ["content.queue", t("nav.content.queue"), "/admin/content/queue/"],
    ],
  );
  assert.deepEqual(
    [SUBPAGES["content.video.posts"], SUBPAGE_NAMES["content.video.posts"], href("content.video.posts")],
    ["/admin/content/video/posts/", t("nav.content.video.posts"), "/admin/content/video/posts/"],
  );
  assert.ok(
    lib.includes("header('content.video')") &&
      lib.includes("bottomNav('content.video')") &&
      lib.includes("<title>{t('videos.title')} — {t('shell.titleSuffix')}</title>"),
  );
  assert.ok(
    posts.includes("<title>{t('videos.postsTitle')} — {t('shell.titleSuffix')}</title>") &&
      posts.includes("header('content.video.posts')") &&
      posts.includes("bottomNav('content.video.posts')"),
  );
  assert.ok(
    header("content.video.posts").includes(
      `<nav class="sub" aria-label="${t("shell.sectionPages", { section: t("nav.content") })}"><a href="/admin/content/plan/">${t("nav.content.plan")}</a><a href="/admin/content/video/" class="cur" aria-current="page">${t("nav.content.video")}</a><a href="/admin/content/queue/">${t("nav.content.queue")}</a></nav>`,
    ),
    "Channel posts is a page inside Video: no menu item of its own, the menu highlights Video",
  );
  // portions: the size is one constant; the page serves the first portion, the rest — in parts next to it
  // the data module itself pulls the build's feeds, so the portion rule is taken from its text: three definition lines without types — as a module
  const rule = data.split("\n").filter((l) => /^export const (STEP|partsOf|partRows) = /.test(l));
  assert.equal(rule.length, 3, "STEP, partsOf and partRows are declared once each");
  const { STEP, partsOf, partRows } = await import(
    `data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(rule.join("\n")))}`
  );
  assert.equal(STEP, 50, "the chunk size is 50, one constant");
  assert.deepEqual(
    [partsOf(0), partsOf(1), partsOf(50), partsOf(51), partsOf(100), partsOf(188)],
    [1, 1, 1, 2, 2, 4],
    "the first part is the page itself; 188 sketches make four parts",
  );
  const list = Array.from({ length: 120 }, (_, i) => i);
  assert.deepEqual(
    [partRows(list, 1), partRows(list, 2), partRows(list, 3), partRows(list, 4)],
    [list.slice(0, 50), list.slice(50, 100), list.slice(100), []],
    "parts do not overlap and together give the whole list",
  );
  assert.ok(
    hasCode(data, "import { yearMedian } from '../../shared/metrics.mjs';") &&
      hasCode(data, "const year = yearMedian(rows, builtAt);") &&
      hasCode(data, "yearMedian: year.median ?? 0, yearCount: year.count"),
    "the library's year median is the same definition as Today's and the sketch page's",
  );
  assert.ok(
    lib.includes("import { videoData, partsOf, partRows, STEP } from '../../../../lib/admin-video';") &&
      lib.includes("<VideoRows rows={partRows(rows, 1)} />"),
    "the page holds the first chunk of rows",
  );
  assert.ok(
    lib.includes(
      '<tbody id="videos-body" data-more="/admin/content/video/part/rows-" data-parts={parts} data-total={rows.length}',
    ) &&
      lib.includes("const parts = partsOf(rows.length);") &&
      lib.includes(">{t('videos.showMore', { count: STEP })}</button>"),
  );
  assert.ok(
    lib.includes('<script src="/admin/more.js" defer></script>') &&
      posts.includes('<script src="/admin/more.js" defer></script>'),
    "loading more is done by an external script (CSP)",
  );
  assert.ok(
    lib.includes('data-src="/admin/content/video/part/charts/"') &&
      lib.includes('data-src="/admin/content/video/part/pins/"'),
    "charts and the Pinterest block come as separate parts",
  );
  assert.equal(
    Number(lib.match(/^\s*const STEP = (\d+);$/m)?.[1]),
    50,
    "the filter script shows as many rows as a part gives",
  );
  assert.ok(
    lib.includes("{formatViews(yearMedian, intl)}</b><span>{t('videos.kpiMedian')}</span>") &&
      lib.includes("{t('videos.kpiMedianOf', { n: yearCount })}"),
    "the median and the sketch count come from the shared calculation",
  );
  // parts: rows-N and pins-N — rows without a header; row numbers continue
  assert.ok(
    part.includes("export const partial = true;") &&
      part.includes(
        "const many = (name: string, total: number) => Array.from({ length: partsOf(total) - 1 }, (_, i) => ({ params: { part: `${name}-${i + 2}` } }));",
      ),
  );
  assert.ok(
    part.includes(
      "return [{ params: { part: 'charts' } }, { params: { part: 'pins' } }, ...many('rows', rows.length), ...many('pins', pins.length)];",
    ),
  );
  assert.ok(
    part.includes("{kind === 'rows' && <VideoRows rows={partRows(rows, k)} from={(k - 1) * STEP} />}") &&
      part.includes("{kind === 'pins' && <PinRows pins={partRows(pins, k)} from={(k - 1) * STEP} />}"),
  );
  assert.ok(
    part.includes(
      '<tbody id="pins-body" data-more="/admin/content/video/part/pins-" data-parts={partsOf(pins.length)} data-total={pins.length}>',
    ) &&
      part.includes("<PinRows pins={partRows(pins, 1)} />") &&
      part.includes("data-more-btn=\"pins-body\" hidden>{t('videos.showMore', { count: STEP })}</button>"),
  );
  assert.ok(
    posts.includes(
      '<tbody id="posts-body" data-more="/admin/content/video/posts/part/rows-" data-parts={partsOf(posts.length)} data-total={posts.length}>',
    ) &&
      posts.includes("<PostRows posts={partRows(posts, 1)} />") &&
      posts.includes("data-more-btn=\"posts-body\" hidden>{t('videos.showMore', { count: STEP })}</button>"),
  );
  assert.ok(
    postsPart.includes("export const partial = true;") &&
      postsPart.includes(
        "Array.from({ length: partsOf(posts.length) - 1 }, (_, i) => ({ params: { part: `rows-${i + 2}` } }))",
      ) &&
      postsPart.includes("<PostRows posts={partRows(posts, k)} />"),
  );
  // rows: the link to the sketch page is the new address; the row number counts from the start of the list
  assert.ok(
    rows.includes("return id ? `/admin/content/video/${encodeURIComponent(id)}/` : '/admin/content/video/';") &&
      rows.includes('<td class="n">{from + i + 1}</td>') &&
      rows.includes("<a href={sketchHref(r)}>{r.title}</a>"),
  );
  assert.ok(
    pinRows.includes("const { pins, from = 0 } = Astro.props;") &&
      pinRows.includes('<td class="n">{from + i + 1}</td>') &&
      postRows.includes("{posts.map((p) => ("),
  );
  for (const [name, src] of Object.entries({ lib, part, posts, postsPart, rows, pinRows, postRows })) {
    assert.ok(
      !/\/admin\/(video|publish|system)\//.test(src.replace(/\/admin\/content\/video\//g, "")),
      `${name}: no old admin addresses`,
    );
    assert.ok(
      !src.includes("is:inline") && !/\son[a-z]+=["{]/.test(src),
      `${name}: no inline scripts and no handlers in attributes`,
    );
  }
  // the portion client: a part's address — data-more + number; the button hides when everything is on the page; for filters — window.adminMore
  assert.ok(
    more.includes("html(`${tb.dataset.more}${k}/`)") &&
      more.includes("const partsOf = (tb) => Number(tb.dataset.parts) || 1;") &&
      more.includes("const done = (tb) => (loaded.get(tb) || 1) >= partsOf(tb);"),
  );
  assert.ok(
    more.includes("window.adminMore = { next, all, done, left };") &&
      more.includes("btn.hidden = done(tb)") &&
      more.includes("if (busy.has(tb)) return busy.get(tb);"),
    "two clicks in a row do not fetch one part twice",
  );
  assert.ok(more.includes('credentials: "same-origin"') && !/\beval\(|new Function\(/.test(more));
});

test("the sketch page renders fully when the sketch is found: every tab answers 200 (on 08.12.2026 a stray variable in sketchPage crashed all pages)", async () => {
  const run = async (name) =>
    name === "video"
      ? { ok: true, data: V }
      : name === "links"
        ? { ok: true, data: { links: [] } }
        : name === "post_drafts"
          ? { ok: true, data: { drafts: [], decided: [] } }
          : { ok: true, data: { items: [] } };
  const ctx = { assets: async (path) => (path === "/admin/videos.json" ? { videos: [V] } : { posts: [] }) };
  for (const [tab] of TABS) {
    const res = await sketchPage({
      id: "7649040867092696342",
      ctx,
      run,
      url: new URL(`https://daetotyoma.com/admin/content/video/7649040867092696342/?tab=${tab}`),
    });
    assert.equal(res.status, 200, `tab ${tab}`);
    const text = await res.text();
    assert.ok(text.includes("безопасность &lt;хогвартса&gt;"), `tab ${tab}: the sketch title is in place`);
    assert.ok(
      text.includes(
        `<a href="/admin/content/video/7649040867092696342/${tab === "nets" ? "" : `?tab=${tab}`}" class="cur" aria-current="page">`,
      ) &&
        text.includes(`<a href="/admin/content/video/" class="cur" aria-current="page">${t("nav.content.video")}</a>`),
      `tab ${tab}: it is the open one, the menu shows Video`,
    );
  }
});
