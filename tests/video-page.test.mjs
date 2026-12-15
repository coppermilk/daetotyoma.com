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

test("адрес скетча: id копии в первой из сетей по порядку — не зависит от названия; поиск скетча по id любой копии", () => {
  assert.deepEqual(SKETCH_ID_ORDER, ["tiktok", "youtube", "instagram", "pinterest"]);
  assert.equal(sketchId(V), "7649040867092696342");
  assert.equal(sketchId({ by: { instagram: { id: 18 }, pinterest: { id: "9" } } }), "18");
  assert.equal(sketchId({ by: {} }), null);
  assert.equal(sketchHref(V), "/admin/content/video/7649040867092696342/");
  assert.equal(sketchHref({ by: {} }), "/admin/content/video/", "у строки без копий — библиотека");
  assert.equal(href("content.video"), "/admin/content/video/");
  assert.equal(findSketch([{ key: "a", by: { youtube: { id: "q" } } }, V], "XAPLiCPiHGQ"), V);
  assert.equal(findSketch([V], "нет"), null);
});

test("решения по склейке: имена — коды ссылок; добавить, убрать, сложить с файлом без повторов; чужой мусор не проходит", () => {
  assert.deepEqual(cleanNames(" N23X885, abc1234 abc1234 ../etc <b> "), ["abc1234", "n23x885"]);
  let { decisions, changed } = changeDecision(null, "merge", ["n23x885", "abc1234"], true, "2026-12-01T10:00:00Z");
  assert.ok(changed);
  assert.deepEqual(decisions, { merge: [{ names: ["abc1234", "n23x885"], at: "2026-12-01T10:00:00Z" }], split: [] });
  assert.equal(
    changeDecision(decisions, "merge", ["abc1234", "n23x885"], true).changed,
    false,
    "то же решение второй раз не пишется",
  );
  assert.equal(changeDecision(decisions, "merge", ["abc1234"], true).changed, false, "одной копии мало");
  assert.equal(changeDecision(decisions, "glue", ["abc1234", "n23x885"], true).changed, false);
  ({ decisions, changed } = changeDecision(decisions, "merge", ["n23x885", "abc1234"], false));
  assert.ok(changed && decisions.merge.length === 0, "убрать — по тому же набору имён в любом порядке");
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
    "файл и сайт — одним списком, одинаковые решения один раз",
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

test("склейка учитывает решения сайта так же, как файл: merge клеит разные названия, split разводит одинаковые", () => {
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
    "без правок: одинаковые склеены, разные — нет",
  );
  const fixed = clusterItems(
    items,
    {},
    mergeOverrides({}, { merge: [{ names: ["aaa1111", "bbb2222"] }], split: [{ names: ["ccc3333", "ddd4444"] }] }),
  ).groups.map((g) => [...g.ids].sort());
  assert.ok(
    fixed.some((g) => g.join() === "aaa1111,bbb2222"),
    "решение сайта «склеить» работает",
  );
  assert.ok(!fixed.some((g) => g.includes("ccc3333") && g.includes("ddd4444")), "решение сайта «разделить» работает");
  const src = fs.readFileSync(new URL("../src/lib/shorts.ts", import.meta.url), "utf8");
  assert.ok(
    src.includes("mergeOverrides(overridesJson, loadSiteOverrides())"),
    "сборка складывает файл репозитория и решения сайта",
  );
  assert.ok(
    fs.readFileSync(new URL("../scripts/fetch-feeds.mjs", import.meta.url), "utf8").includes("/merge-overrides.json"),
    "шаг сборки забирает решения с сайта",
  );
});

const kvOf = (store = new Map()) => ({
  store,
  get: async (k, type) => (store.has(k) ? (type === "json" ? JSON.parse(store.get(k)) : store.get(k)) : null),
  put: async (k, v) => {
    store.set(k, v);
  },
});

test("команда video_merge: только Тёма; пишет решение в хранилище сайта; открытый фид отдаёт его сборке", async () => {
  const c = COMMANDS.find((x) => x.name === "video_merge");
  assert.ok(c && c.scope === "admin", "запись — только админке и владельцу");
  const env = { DASHBOARD_PASSWORD: "x", ADMIN_KV: kvOf() },
    req = new Request("https://daetotyoma.com/admin/");
  const owner = context(env, req),
    agent = context(env, req, { actor: "mcp", role: { id: "analyst", kind: "worker" } });
  assert.equal(
    (await run("video_merge", agent, { action: "merge", names: ["abc1234", "n23x885"] })).ok,
    false,
    "роль не правит склейку",
  );
  const r = await run("video_merge", owner, { action: "merge", names: ["n23x885", "abc1234"] });
  assert.ok(r.ok && r.data.changed && /применится при следующей сборке/.test(r.summary));
  assert.deepEqual(JSON.parse(env.ADMIN_KV.store.get(MERGE_KEY)).merge[0].names, ["abc1234", "n23x885"]);
  assert.equal(
    (await run("video_merge", owner, { action: "merge", names: ["n23x885"] })).ok,
    false,
    "одной копии мало",
  );
  assert.equal(
    (await run("video_merge", owner, { action: "split", names: ["abc1234", "zzz9999"] })).data.split.length,
    1,
  );
  const feed = await (await mergeFeed({ env })).json();
  assert.deepEqual(
    [feed.merge, feed.split, feed.storage],
    [[["abc1234", "n23x885"]], [["abc1234", "zzz9999"]], true],
    "фид — в формате файла репозитория",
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
    "без хранилища — отказ словами",
  );
  assert.deepEqual((await (await mergeFeed({ env: {} })).json()).merge, [], "без хранилища фид пуст, а не падает");
});

test("страница скетча: шапка, пять вкладок с состоянием в адресе, действия, склейка; чужой текст экранирован", () => {
  assert.deepEqual(
    TABS.map(([, name]) => name),
    ["Сети", "Ссылки", "Telegram", "Текст", "Очередь"],
  );
  const nets = sketchBody({ v: V, yearMedian: 25400 });
  assert.ok(nets.includes("безопасность &lt;хогвартса&gt;") && !nets.includes("<хогвартса>"));
  assert.ok(
    nets.includes("← Видео") &&
      nets.includes("08.06.2026") &&
      nets.includes("0:53") &&
      nets.includes("рубрика «Хогвартс»") &&
      nets.includes("#хогвартс"),
  );
  assert.ok(nets.includes("×19,6 медианы года"), "просмотры против медианы года");
  assert.ok(
    nets.includes(">Поставить в очередь</a>") &&
      nets.includes(">Создать ссылку</a>") &&
      nets.includes("Склеить с…") &&
      nets.includes(">Разделить</summary>"),
  );
  assert.ok(
    nets.includes('href="/admin/content/video/7649040867092696342/?tab=links"') &&
      /<a href="\/admin\/content\/video\/7649040867092696342\/" class="cur" aria-current="page">Сети</.test(nets),
    "вкладка — в адресе",
  );
  assert.deepEqual(
    TABS.map(([id]) =>
      id === "nets"
        ? 'href="/admin/content/video/7649040867092696342/"'
        : `href="/admin/content/video/7649040867092696342/?tab=${id}"`,
    ).filter((a) => !nets.includes(a)),
    [],
    "адреса всех пяти вкладок — под /admin/content/video/<id>/",
  );
  assert.ok(
    nets.includes('<a class="back" href="/admin/content/video/">← Видео</a>'),
    "выход — в библиотеку на новом адресе",
  );
  assert.ok(
    nets.includes('<a class="btn" href="/admin/content/queue/#new">Поставить в очередь</a>') &&
      nets.includes(
        '<a class="chip" href="/admin/content/video/?q=%23%D1%85%D0%BE%D0%B3%D0%B2%D0%B0%D1%80%D1%82%D1%81">#хогвартс</a>',
      ),
    "действия и хештеги ведут на новые адреса",
  );
  assert.ok(!/(href|action)="\/admin\/(video|publish|system)\//.test(nets), "прежних адресов в разметке нет");
  assert.ok(
    nets.includes("оригинал") && nets.includes("копии нет"),
    "по каждой сети: есть ли копия, цифры, ссылка на оригинал",
  );
  assert.ok(
    nets.includes('action="/admin/content/video/7649040867092696342/merge"') &&
      nets.includes('action="/admin/content/video/7649040867092696342/split"') &&
      nets.includes('action="/admin/content/video/7649040867092696342/unmerge"'),
  );
  assert.ok(
    nets.includes('в <a href="/admin/settings/connections/sources/">Источниках данных</a>'),
    "кнопка «Обновить» — в цепочках данных «Подключений»",
  );
  assert.ok(
    nets.includes("из файла репозитория") &&
      nets.includes("решено на сайте 01.12.2026") &&
      nets.split("убрать решение").length - 1 === 1,
    "решение файла видно, но убрать можно только решение сайта",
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
    "живые переходы; ссылка, которой ещё нет в базе, так и названа",
  );
  const tg = sketchBody({
    v: V,
    tab: "telegram",
    posts: [
      { id: "p1", title: "Безопасность <Хогвартса>", links: { tiktok: "https://tiktok.daetotyoma.com/bezopasnost" } },
    ],
    drafts: { drafts: [{ id: "d1", title: "безопасность <хогвартса>", text: "t", status: "pending" }], decided: [] },
  });
  assert.ok(tg.includes("Готовый пост для канала") && tg.includes("ждёт согласования"));
  assert.ok(
    tg.includes('<a href="/admin/content/queue/?status=approval">Открыть очередь</a>') &&
      tg.includes('Все посты канала — <a href="/admin/content/video/posts/">Посты канала</a>.') &&
      !tg.includes("/admin/publish/"),
    "согласование — в «Очереди», все посты — «Посты канала» (бывш. «Telegram»)",
  );
  assert.ok(sketchBody({ v: V, tab: "telegram", posts: [] }).includes("Готового поста для канала пока нет"));
  const text = sketchBody({ v: V, tab: "text" });
  assert.ok(
    text.includes("Дамблдор: &lt;script&gt;") &&
      !text.includes("<script>") &&
      text.includes(".vtt") &&
      text.includes("118 слов"),
  );
  assert.ok(sketchBody({ v: { ...V, transcript: null }, tab: "text" }).includes("Текста у ролика нет"));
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
    "в очереди — только публикации этого скетча",
  );
  assert.ok(
    queue.includes('<td class="mono">03.12.2026, 17:00</td>') &&
      queue.includes('Вся очередь и неделя — <a href="/admin/content/queue/">Контент → Очередь</a>.'),
    "время — ДД.ММ.ГГГГ, ЧЧ:ММ по Вене; вся очередь — на новом адресе",
  );
  const noQueue = sketchBody({ v: V, tab: "queue", autopost: { items: [] } });
  assert.ok(
    noQueue.includes("В очереди нет публикаций этого скетча") && noQueue.includes('href="/admin/content/queue/#new"'),
  );
  assert.ok(sketchBody({ v: V, tab: "<x>" }).includes("оригинал"), "незнакомая вкладка — «Сети»");
  // the year's median has one definition with Today and the library (shared/metrics.mjs): short videos over 365 days before the data build moment
  const year = [
    { kind: "short", published: "2026-11-01T00:00:00Z", views: 10 },
    { kind: "short", published: "2026-10-01T00:00:00Z", views: 30 },
    { kind: "short", published: "2020-01-01T00:00:00Z", views: 999 },
    { kind: "long", published: "2026-11-15T00:00:00Z", views: 5000 },
    { published: "2026-11-16T00:00:00Z", views: 7000 },
  ];
  const asOf = Date.parse("2026-12-01T00:00:00Z");
  assert.equal(yearMedianOf(year, asOf), 20, "старый ролик, длинное видео и строка без вида в медиану не входят");
  assert.deepEqual(yearMedian(year, asOf), { median: 20, count: 2 });
  assert.equal(
    yearMedianOf(year, asOf),
    yearMedian(year, asOf).median,
    "страница скетча берёт общее определение, своего нет",
  );
  assert.equal(
    yearMedianOf(
      year.filter((r) => r.kind !== "short"),
      asOf,
    ),
    null,
    "коротких за год нет — медианы нет",
  );
  assert.deepEqual(
    [yearMedianOf(year, Date.parse("2027-10-15T00:00:00Z")), yearMedianOf(year, Date.parse("2028-01-01T00:00:00Z"))],
    [10, null],
    "момент отсчёта — asOf: через год в окне остаётся один ролик (01.11.2026), ещё позже — ни одного",
  );
});

test("действия склейки: «Склеить с…» находит другой скетч, «Разделить» разводит копию с каждой из остальных, ошибки — словами", async () => {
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
    "Такого скетча нет",
  );
});

test("маршруты: /admin/content/video/<id>/ — живая страница (нет такого — 404 с выходом в библиотеку), библиотека и её части — статика; запись — формой; прежние адреса — редиректом", async () => {
  await withAdmin(async ({ hit }) => {
    const none = await hit("/admin/content/video/7649040867092696342/");
    assert.equal(none.status, 404, "в подставной сборке скетчей нет");
    const html = await none.text();
    assert.ok(
      html.includes("Такого скетча нет") &&
        html.includes('href="/admin/content/video/"') &&
        !html.includes('href="/admin/video/"'),
    );
    assert.ok(
      html.includes('<a href="/admin/content/plan/" data-i="content" class="cur" aria-current="page">Контент</a>') &&
        html.includes('<a href="/admin/content/video/" class="cur" aria-current="page">Видео</a>'),
      "в меню — «Контент» → «Видео»",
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
        [200, "// файл сборки"],
        `${path} — статика сборки (под паролем)`,
      );
    }
    assert.equal((await hit("/admin/more.js")).status, 200, "скрипт порций отдаётся");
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
  assert.equal(moved("/content/video"), null, "новый адрес никуда не переезжает");
});

test("библиотека «Видео» и «Посты канала»: статические страницы на новых адресах, длинные таблицы — порциями по 50", async () => {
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
    assert.ok(!fs.existsSync(new URL(gone, import.meta.url)), `прежней страницы нет: ${gone}`);
  // the menu map: Video is an item of the Content section, Channel posts is a page inside it
  assert.deepEqual(
    PAGES.filter((p) => p.section === "content").map((p) => [p.id, p.name, p.href]),
    [
      ["content.plan", "Контент-план", "/admin/content/plan/"],
      ["content.video", "Видео", "/admin/content/video/"],
      ["content.queue", "Очередь", "/admin/content/queue/"],
    ],
  );
  assert.deepEqual(
    [SUBPAGES["content.video.posts"], SUBPAGE_NAMES["content.video.posts"], href("content.video.posts")],
    ["/admin/content/video/posts/", "Посты канала", "/admin/content/video/posts/"],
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
      '<nav class="sub" aria-label="Страницы раздела «Контент»"><a href="/admin/content/plan/">Контент-план</a><a href="/admin/content/video/" class="cur" aria-current="page">Видео</a><a href="/admin/content/queue/">Очередь</a></nav>',
    ),
    "«Посты канала» — страница внутри «Видео»: своего пункта нет, в меню подсвечено «Видео»",
  );
  // portions: the size is one constant; the page serves the first portion, the rest — in parts next to it
  // the data module itself pulls the build's feeds, so the portion rule is taken from its text: three definition lines without types — as a module
  const rule = data.split("\n").filter((l) => /^export const (STEP|partsOf|partRows) = /.test(l));
  assert.equal(rule.length, 3, "STEP, partsOf и partRows объявлены по одному разу");
  const { STEP, partsOf, partRows } = await import(
    `data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(rule.join("\n")))}`
  );
  assert.equal(STEP, 50, "размер порции — 50, одна константа");
  assert.deepEqual(
    [partsOf(0), partsOf(1), partsOf(50), partsOf(51), partsOf(100), partsOf(188)],
    [1, 1, 1, 2, 2, 4],
    "первая часть — сама страница; 188 скетчей — четыре части",
  );
  const list = Array.from({ length: 120 }, (_, i) => i);
  assert.deepEqual(
    [partRows(list, 1), partRows(list, 2), partRows(list, 3), partRows(list, 4)],
    [list.slice(0, 50), list.slice(50, 100), list.slice(100), []],
    "части не пересекаются и вместе дают весь список",
  );
  assert.ok(
    hasCode(data, "import { yearMedian } from '../../shared/metrics.mjs';") &&
      hasCode(data, "const year = yearMedian(rows, builtAt);") &&
      hasCode(data, "yearMedian: year.median ?? 0, yearCount: year.count"),
    "медиана года библиотеки — то же определение, что у «Сегодня» и страницы скетча",
  );
  assert.ok(
    lib.includes("import { videoData, partsOf, partRows, STEP } from '../../../../lib/admin-video';") &&
      lib.includes("<VideoRows rows={partRows(rows, 1)} />"),
    "на странице — первая порция строк",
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
    "догрузка — внешним скриптом (CSP)",
  );
  assert.ok(
    lib.includes('data-src="/admin/content/video/part/charts/"') &&
      lib.includes('data-src="/admin/content/video/part/pins/"'),
    "графики и блок Pinterest приходят отдельными частями",
  );
  assert.equal(
    Number(lib.match(/^\s*const STEP = (\d+);$/m)?.[1]),
    50,
    "скрипт фильтров показывает по столько же, сколько отдаёт часть",
  );
  assert.ok(
    lib.includes("{formatViews(yearMedian, intl)}</b><span>{t('videos.kpiMedian')}</span>") &&
      lib.includes("{t('videos.kpiMedianOf', { n: yearCount })}"),
    "медиана и число скетчей — из общего расчёта",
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
      `${name}: прежних адресов админки нет`,
    );
    assert.ok(
      !src.includes("is:inline") && !/\son[a-z]+=["{]/.test(src),
      `${name}: без встроенных скриптов и обработчиков в атрибутах`,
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
    "два нажатия подряд не тянут одну часть дважды",
  );
  assert.ok(more.includes('credentials: "same-origin"') && !/\beval\(|new Function\(/.test(more));
});

test("страница скетча собирается целиком, когда скетч найден: каждая вкладка отвечает 200 (08.12.2026 лишняя переменная в sketchPage роняла все страницы)", async () => {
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
    assert.equal(res.status, 200, `вкладка ${tab}`);
    const text = await res.text();
    assert.ok(text.includes("безопасность &lt;хогвартса&gt;"), `вкладка ${tab}: заголовок скетча на месте`);
    assert.ok(
      text.includes(
        `<a href="/admin/content/video/7649040867092696342/${tab === "nets" ? "" : `?tab=${tab}`}" class="cur" aria-current="page">`,
      ) && text.includes('<a href="/admin/content/video/" class="cur" aria-current="page">Видео</a>'),
      `вкладка ${tab}: открыта она, в меню — «Видео»`,
    );
  }
});
