import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildFeed, checkPackage, DROPPABLE_EMOJI, RULES } from "../shared/tgedit.mjs";

const dir = new URL("../data/tgedit/", import.meta.url);
const files = Object.fromEntries(
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => [f, JSON.parse(fs.readFileSync(new URL(f, dir), "utf8"))]),
);

test("editor feed: every package in data/tgedit is valid, the feed builds", () => {
  const feed = buildFeed(files);
  assert.equal(feed.version, 1);
  assert.equal(feed.packages.length, Object.keys(files).length);
  assert.deepEqual(feed.rules, RULES);
});

const ok = {
  id: "1-test",
  author: "audience-head",
  why: "проверка",
  edits: [{ post: 5, action: "edit", old: "а", new: "б" }],
};

test("editor feed: a valid package has no errors", () => {
  assert.deepEqual(checkPackage(ok, "1-test.json"), []);
});

test("editor feed: broken input does not pass", () => {
  const bad = (p, f = "1-test.json") => assert.ok(checkPackage(p, f).length, JSON.stringify(p));
  bad(ok, "other.json");
  bad({ ...ok, extra: 1 });
  bad({ ...ok, id: "cleanup" });
  bad({ ...ok, edits: [] });
  bad({ ...ok, edits: [{ post: 5, action: "rewrite", old: "а" }] });
  bad({ ...ok, edits: [{ post: 5, action: "edit", new: "б" }] });
  bad({ ...ok, edits: [{ post: 0, action: "edit", old: "а", new: "б" }] });
  bad({ ...ok, edits: [{ post: 3, action: "desc", new: "б" }] });
  bad({ ...ok, edits: [{ post: 5, action: "edit", old: "а", new: "б", by: "x" }] });
  bad({ ...ok, edits: Array.from({ length: RULES.max_deletes + 1 }, (_, i) => ({ post: i + 1, action: "delete" })) });
});

test("editor feed: drop_emoji (No.706) — a listed emoji id in old, no new, a post above zero; anything else does not pass", () => {
  const one = (e, post = 5) => checkPackage({ ...ok, edits: [{ post, action: "drop_emoji", ...e }] });
  assert.deepEqual(one({ old: DROPPABLE_EMOJI[0] }), []);
  assert.match(one({ old: "1" }).join(), /drop_emoji — old must be one of/);
  assert.ok(one({ new: "x" }).length, "old is required");
  assert.match(one({ old: DROPPABLE_EMOJI[0], new: "x" }).join(), /drop_emoji takes no new/);
  assert.match(one({ old: DROPPABLE_EMOJI[0] }, 0).join(), /post > 0/);
  assert.match(one({ old: DROPPABLE_EMOJI[0], link_to: "https://a.b/" }).join(), /link_to/);
  assert.ok(
    buildFeed({ "1-test.json": { ...ok, edits: [{ post: 5, action: "drop_emoji", old: DROPPABLE_EMOJI[0] }] } }),
  );
});

test("editor feed: link_to (No.672) — one https URL on an edit with a non-empty new, anything else does not pass", () => {
  const one = (e) => checkPackage({ ...ok, edits: [{ post: 5, action: "edit", ...e }] });
  const site = "https://tiktok.daetotyoma.com/devochke-tsvety";
  assert.deepEqual(one({ old: "а", new: "а", link_to: site }), []);
  for (const bad of ["x", "http://a.b/", "https://a.b/ <x>", 'https://a.b/"', "https://a.b/\n", 5, ""])
    assert.match(one({ old: "а", new: "б", link_to: bad }).join(), /link_to — один https-адрес/, String(bad));
  assert.match(one({ old: "а", link_to: site }).join(), /link_to — у edit с непустым new/);
  assert.match(
    checkPackage({ ...ok, edits: [{ post: 5, action: "link", old: "а", new: "б", link_to: site }] }).join(),
    /link_to — у edit/,
  );
});

test("editor feed: a repeated id fails the build", () => {
  assert.throws(() => buildFeed({ "1-test.json": ok, "1-test-copy.json": { ...ok } }));
});

// ---------- the engine's result: what is done leaves the feed ----------
import { readReports, splitFeed, UNREPORTED } from "../shared/tgedit.mjs";

/** An engine report in the version history (as the go worker serves it: details already parsed), newest first. */
const row = (packages, reported_at = "2026-11-26T12:00:05.000Z") => ({
  project: "minion2-tgedit",
  event: "heartbeat",
  reported_at,
  details: { v: 1, generated_at: "2026-11-26T12:00:00Z", packages },
});
const onPass = (pkg, status = () => ["applied"]) => ({
  id: pkg.id,
  mode: "on",
  at: "2026-11-26T11:46:00Z",
  items: pkg.edits.map((e, i) => [e.post, e.action, ...status(e, i)]),
});

test("engine result: a package applied with on leaves the feed, the edits go to the archive with old and new", () => {
  const feed = buildFeed(files);
  const total = feed.packages.reduce((n, p) => n + p.edits.length, 0);
  const t = splitFeed(feed, readReports([row(feed.packages.map((p) => onPass(p)))]));
  assert.equal(t.feed.packages.length, 0);
  assert.equal(t.archive.length, total);
  assert.equal(t.skipped.length, 0);
  const pin = t.archive.find((r) => r.package === "576-viewer-pin");
  assert.equal(pin.new, files["576-viewer-pin.json"].edits[0].new);
  assert.equal(pin.at, "2026-11-26T11:46:00Z");
  assert.equal(t.feed.version, 1);
  assert.deepEqual(t.feed.rules, RULES);
});

test("engine result: what was skipped stays visible with a reason, in the feed without texts, the package leaves the feed", () => {
  const pkg = {
    ...ok,
    edits: [
      { post: 5, action: "edit", old: "а", new: "б" },
      { post: 5, action: "edit", old: "в", new: "г" },
    ],
  };
  const feed = buildFeed({ "1-test.json": pkg });
  const t = splitFeed(feed, readReports([row([onPass(pkg, (e, i) => (i ? ["skipped", "not_found"] : ["applied"]))])]));
  assert.equal(t.feed.packages.length, 0);
  assert.deepEqual(
    t.archive.map((r) => r.old),
    ["а"],
    "two edits of one post are matched by order",
  );
  assert.deepEqual(
    t.skipped.map((r) => [r.old, r.reason]),
    [["в", "not_found"]],
  );
  assert.deepEqual(t.feed.skipped, [
    { package: "1-test", at: "2026-11-26T11:46:00Z", post: 5, action: "edit", status: "skipped", reason: "not_found" },
  ]);
});

test("engine result: a dry run and a package without a result stay in the feed", () => {
  const other = { ...ok, id: "2-new" };
  const feed = buildFeed({ "1-test.json": ok, "2-new.json": other });
  const t = splitFeed(feed, readReports([row([{ ...onPass(ok), mode: "dry" }])]));
  assert.deepEqual(
    t.feed.packages.map((p) => p.id),
    ["1-test", "2-new"],
  );
  assert.deepEqual(
    t.dry.map((d) => d.package),
    ["1-test"],
  );
  assert.equal(t.archive.length, 0);
});

test("engine result: a rejected package — all edits skipped with a reason; an edit without a result is not lost", () => {
  const two = { ...ok, edits: [...ok.edits, { post: 6, action: "delete" }] };
  const refused = splitFeed(
    buildFeed({ "1-test.json": two }),
    readReports([row([{ id: "1-test", mode: "on", at: "2026-11-26T11:46:00Z", items: [], refused: "удалений 16" }])]),
  );
  assert.deepEqual(
    refused.skipped.map((r) => r.reason),
    ["удалений 16", "удалений 16"],
  );
  const partial = splitFeed(
    buildFeed({ "1-test.json": two }),
    readReports([row([{ id: "1-test", mode: "on", at: null, items: [[5, "edit", "applied"]] }])]),
  );
  assert.deepEqual(
    partial.skipped.map((r) => [r.post, r.reason]),
    [[6, UNREPORTED]],
  );
});

test("engine result: a fresh report wins over an old one, the old one remembers dropped packages, foreign ones are discarded", () => {
  const other = { ...ok, id: "2-new" };
  const feed = buildFeed({ "1-test.json": ok, "2-new.json": other });
  const history = [
    row(
      [
        { ...onPass(other) },
        { id: "ЧУЖОЕ", mode: "on", items: [] },
        { ...onPass(ok), mode: "on", items: [[5, "edit", "error", "failed"]] },
      ],
      "2026-11-26T13:00:00.000Z",
    ),
    { details: "обрезанный отчёт {" },
    { details: { emoji_catalog: {} } },
    row([onPass(ok)], "2026-11-26T12:00:00.000Z"),
  ];
  const t = splitFeed(feed, readReports(history));
  assert.equal(t.reported_at, "2026-11-26T13:00:00.000Z");
  assert.equal(t.feed.packages.length, 0);
  assert.deepEqual(
    t.skipped.map((r) => r.status),
    ["error"],
    "the fresh report on the package is taken",
  );
  assert.deepEqual(splitFeed(feed, readReports([])).feed.packages.length, 2, "no result — the feed as it was");
  const bad = readReports([
    row([
      {
        id: "1-test",
        mode: "on",
        items: [
          [5, "rewrite", "applied"],
          ["5", "edit", "applied"],
          [5, "edit", "won"],
        ],
      },
    ]),
  ]);
  assert.deepEqual(bad.packages.get("1-test").items, []);
});

test("engine result: a package dropped from all 50 reports of the history counts as lost", () => {
  const old = { ...ok, id: "1-old" },
    fresh = { ...ok, id: "2-fresh" };
  const feed = buildFeed({ "1-old.json": old, "2-fresh.json": fresh });
  // the engine pushed an old package out of the fresh result (dropped: 1), and the report that had it is already past the 50 history rows
  const lost = splitFeed(
    feed,
    readReports(
      [row([{ ...onPass(fresh) }]), row([{ ...onPass(fresh) }])].map((r) => ({
        ...r,
        details: { ...r.details, dropped: 1 },
      })),
    ),
  );
  assert.equal(lost.lost, 1);
  assert.equal(lost.feed.lost, 1, "visible in the public feed too");
  assert.deepEqual(
    lost.feed.packages.map((p) => p.id),
    ["1-old"],
    "the package came back to the feed — and the number shows it",
  );
  // while the old report with the package is in the history, the result is not lost
  const kept = readReports([
    { ...row([onPass(fresh)]), details: { ...row([onPass(fresh)]).details, dropped: 1 } },
    row([onPass(old)], "2026-11-26T11:00:00.000Z"),
  ]);
  assert.equal(kept.lost, 0);
  assert.equal(readReports([row([onPass(fresh)])]).lost, 0, "without dropped there are no losses");
  assert.equal(
    readReports([{ ...row([]), details: { ...row([]).details, dropped: "много" } }]).lost,
    0,
    "a foreign dropped is discarded",
  );
});

// ---------- package V3: a line from the video and a question under the autopost title ----------
import { checkQuotePackage, quoteOf } from "../shared/tgedit.mjs";

const TAG = '<tg-emoji emoji-id="5413595874750148652">💬</tg-emoji>';
const v3 = (edit = {}, why = "В3 · ролик yt-abc · проверка") => ({
  id: "9-v3",
  author: "audience-head",
  why,
  edits: [
    {
      post: 9,
      action: "edit",
      old: "Название ролика",
      new: `Название ролика\n\n«в шортах, а не в чёртах»\n${TAG} вы бы поверили? да / нет`,
      ...edit,
    },
  ],
});
const ASR = "В каких чёртах? Я сказал: в шортах, а не\nв чёртах. Я молча.";

test("V3: a package by the template passes, the line is checked through the line boundary", () => {
  assert.deepEqual(quoteOf(v3()), {
    video: "yt-abc",
    quote: "в шортах, а не в чёртах",
    question: `${TAG} вы бы поверили? да / нет`,
  });
  assert.deepEqual(checkQuotePackage(v3(), ASR), []);
  assert.deepEqual(checkPackage(v3(), "9-v3.json"), []);
});

test("V3: the line is not verbatim in the transcript — an error", () => {
  assert.match(checkQuotePackage(v3(), "В шортах, а не в чертах.").join(), /нет в расшифровке ролика yt-abc/);
});

test("V3: without a premium emoji in the question the package does not pass and does not get into the feed", () => {
  const bare = v3({ new: "Название ролика\n\n«в шортах, а не в чёртах»\n💬 вы бы поверили? да / нет" });
  assert.equal(quoteOf(bare), null);
  assert.ok(checkPackage(bare, "9-v3.json").length);
  assert.throws(() => buildFeed({ "9-v3.json": bare }));
});

test("V3: old with an autopost emoji does not pass — the engine would skip the edit as protected", () => {
  const p = v3({
    old: "👁‍🗨 Название ролика ⬇️",
    new: `👁‍🗨 Название ролика ⬇️\n\n«в шортах, а не в чёртах»\n${TAG} вы бы поверили? да / нет`,
  });
  assert.match(checkPackage(p, "9-v3.json").join(), /без эмодзи/);
});

test('V3: the "Watch" buttons and the collaboration line are not touched', () => {
  const p = v3({ old: "Посмотреть", new: `Посмотреть\n\n«в шортах, а не в чёртах»\n${TAG} вы бы поверили? да / нет` });
  assert.match(checkPackage(p, "9-v3.json").join(), /Посмотреть/);
});

test('V3: the template is strict — only what is added after the title changes, a question with "?", the video in why', () => {
  const bad = (p) => assert.ok(checkPackage(p, "9-v3.json").length, JSON.stringify(p));
  bad(v3({ new: `Другое название\n\n«в шортах, а не в чёртах»\n${TAG} вы бы поверили? да / нет` }));
  bad(v3({ new: `Название ролика\n\n«в шортах, а не в чёртах»\n${TAG} вы бы поверили` }));
  bad(v3({ new: `Название ролика\n\nв шортах, а не в чёртах\n${TAG} вы бы поверили? да / нет` }));
  bad(v3({}, "реплика из ролика"));
  bad({ ...v3(), edits: [...v3().edits, { post: 9, action: "delete" }] });
  assert.deepEqual(
    checkPackage({ ...v3(), id: "9-reply" }, "9-reply.json"),
    [],
    "the V3 template only for -v3 packages",
  );
});

test("editor feed: italic — [offset, length] ranges inside new on an edit without link_to, anything else does not pass", () => {
  const one = (edit) => checkPackage({ ...ok, edits: [{ post: 5, action: "edit", old: "a", ...edit }] });
  assert.deepEqual(one({ new: "abcd", italic: [[1, 2]] }), []);
  for (const bad of [[], [[0, 0]], [[3, 2]], [[-1, 1]], [[0.5, 1]], [[0]], "x"])
    assert.match(one({ new: "abcd", italic: bad }).join(), /italic must be a list/, JSON.stringify(bad));
  assert.match(one({ new: "abcd", italic: [[0, 1]], link_to: "https://a.b/" }).join(), /italic goes with an edit/);
});
