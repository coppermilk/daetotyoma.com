// Tags must never reach readers as letters (task 693, defect 687: the 'Watch:' line of a channel post showed <a href> as text).
// One markup mode: the post text in /post-approvals.json is HTML (parse_mode), the author never types tags. Checks on every path:
// the author text (post_text, post_own), the last gate «yes», an edit of a published post (tgedit), the check after publication.
// The post of the defect is tests/fixtures/markup-687.json. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PARSE_MODE, tagsInAuthorText, visibleTagsInHtml, visibleTagsInPlain } from "../shared/tgmarkup.mjs";
import { checkAuthorLine, renderAuthorLine, visibleAuthorText, italicRanges } from "../shared/tgtext.mjs";
import { revOf } from "../shared/tgpost.mjs";
import { handleTgPosts, tgPostsTick, approvedFeed } from "../workers/go/src/tgposts.mjs";
import { checkEdit, cellsOf } from "../workers/go/src/tgedits.mjs";

const POST = JSON.parse(readFileSync(new URL("./fixtures/markup-687.json", import.meta.url), "utf8"));
const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const H = 3_600_000,
  NOW = Date.parse("2026-12-02T16:30:00Z");

test("the mode of the post text is stated once: html", () => {
  assert.equal(PARSE_MODE, "html");
});

test("tagsInAuthorText: the tags of the defect and HTML entities are found, the site's own emoji tags, '<3' and 'a < b' are not", () => {
  const found = tagsInAuthorText(POST.watch);
  assert.equal(found.tags.length, 5, "four <a href> and the closing tag, each distinct piece once");
  assert.ok(found.tags[0].startsWith('<a href="https://tiktok.daetotyoma.com'));
  assert.deepEqual(tagsInAuthorText("fine &lt;b&gt; text &amp; more").entities, ["&lt;", "&gt;", "&amp;"]);
  const own = '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>';
  for (const clean of [`ok ${own}`, "I <3 it", "a < b and b > c", "Tom & Jerry", POST.watchMarkdown])
    assert.deepEqual(tagsInAuthorText(clean), { tags: [], entities: [] }, clean);
});

test("author text: the line of the defect is refused with the reason, the markdown form of the same links goes through", () => {
  const bad = checkAuthorLine(POST.watch);
  assert.deepEqual(
    bad.errors.map((e) => e.error),
    ["tgtext.html_tag"],
  );
  assert.equal(bad.markup, null);
  assert.match(bad.errors[0].params.tag, /^<a href=/);
  assert.equal(checkAuthorLine(`${POST.title}\n${POST.watch.replace(/<[^>]+>/g, "")}`).errors.length, 0);
  assert.equal(checkAuthorLine("a &lt; b").errors[0].error, "tgtext.html_entity");
  const good = checkAuthorLine(POST.watchMarkdown);
  assert.equal(good.errors.length, 0);
  const html = renderAuthorLine(good.markup);
  assert.equal((html.match(/<a href=/g) || []).length, 4, "real links");
  assert.deepEqual(visibleTagsInHtml(html), [], "and no tag as letters");
});

test("what a reader would see as letters: escaped tags in the post HTML and tag pieces in the channel text", () => {
  // the old path: the line with tags went through the escaping of the post builder and came out as letters
  const escaped = POST.watch.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  assert.ok(visibleTagsInHtml(escaped).length > 0);
  assert.ok(visibleTagsInHtml(escaped)[0].startsWith("<a href"));
  assert.deepEqual(
    visibleTagsInHtml("a &lt;\u043f\u044b\u043b&gt; &amp; b &lt;3"),
    [],
    "angle brackets around words are not tags",
  );
  assert.ok(visibleTagsInPlain(POST.watch).length > 0);
  assert.deepEqual(visibleTagsInPlain("Watch: TikTok · YouTube"), []);
});

test("edit of a published post (tgedit): the 'new' of the defect and an HTML code are refused, plain text and the link go through", () => {
  const cells = cellsOf(`@da_eto_tyoma ${POST.title}\n\n${POST.watch}`);
  const seen = POST.watch.replace(/<[^>]+>/g, ""); // the line as readers see it: the engine matches the old piece against this
  const edit = (next, o = {}) => checkEdit(cells, seen, next, { anywhere: true, ...o });
  assert.equal(edit(seen).error, "tgedits.new_same", "the same line is nothing to edit");
  assert.equal(edit(POST.watch).error, "tgedits.new_angle_brackets", "the line of the defect as 'new'");
  assert.equal(edit("x <a href=y>z</a>").error, "tgedits.new_angle_brackets");
  assert.equal(edit("x &lt;b&gt;").error, "tgedits.new_entity");
  assert.equal(edit("x &amp; y").params.entity, "&amp;");
  assert.equal(edit(`${seen.slice(0, 9)} TikTok`).ok, true, "plain text goes through");
  assert.equal(
    edit("TikTok", { link: "https://tiktok.daetotyoma.com/devochke-tsvety" }).ok,
    true,
    "a link is link_to, not a tag",
  );
});

async function stack() {
  const env = await migratedEnv();
  const state = { channel: { fetched_at: new Date(NOW).toISOString(), posts: [] } };
  const fetchFn = async (url) =>
    new Response(JSON.stringify(String(url).endsWith("/posts.json") ? { posts: [] } : state.channel), { status: 200 });
  const go = async (req) => {
    const url = new URL(req.url);
    return url.pathname === "/api/tg-posts"
      ? handleTgPosts(req, env, url, { fetchFn, now: state.now ?? NOW, rng: () => 0 })
      : new Response('{"error":"not found"}', { status: 404 });
  };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const withGo = async (fn) => {
    const real = globalThis.fetch;
    globalThis.fetch = (input, init) => go(new Request(input, init));
    try {
      return await fn();
    } finally {
      globalThis.fetch = real;
    }
  };
  const as = async (role) => {
    const { context } = await import("../functions/_lib/commands.mjs");
    return context(pages, new Request("https://daetotyoma.com/mcp"), {
      actor: "mcp",
      role: { id: role, name: role, kind: role === "admin" ? "owner" : "lead" },
    });
  };
  const run = async (...a) => (await import("../functions/_lib/commands.mjs")).run(...a);
  const tick = (now) => tgPostsTick(env, { fetchFn, now, rng: () => 0 });
  return { env, state, withGo, as, run, tick };
}

// A pending post as an older path left it: the text holds an escaped tag (it would show as letters), the clean twin differs by nothing else.
const row = (env, id, text, links = '{"tiktok":"https://tiktok.daetotyoma.com/vaza"}') =>
  env.DB.raw
    .prepare(
      "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at, kind) VALUES (?, 'title', ?, ?, NULL, '{}', 'pending', ?, 'post')",
    )
    .run(id, text, links, new Date(NOW).toISOString());

test(
  "post_own with the line of the defect is refused before anything is stored; the markdown line is accepted",
  { skip },
  async () => {
    const { env, withGo, as, run } = await stack();
    await withGo(async () => {
      const ah = await as("audience-head");
      const basis = "model post 1170 of the channel; the live detail is the vase, no transcript here";
      const bad = await run("post_own", ah, {
        text: `${POST.title}\n\n${POST.watch}`,
        basis,
        publish_at: "2026-12-05T18:00",
      });
      assert.equal(bad.ok, false);
      assert.equal(bad.params.status, 400);
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0);
      const good = await run("post_own", ah, {
        text: `${POST.title}\n\n${POST.watchMarkdown}`,
        basis,
        publish_at: "2026-12-05T18:00",
      });
      assert.equal(good.ok, true, good.error);
      assert.equal(visibleTagsInHtml(good.data.author_html).length, 0);
    });
  },
);

test(
  "«yes» on a post whose HTML holds an escaped tag is 409 (nothing reaches the feed); the clean text gets its «yes»; the feed states the mode",
  { skip },
  async () => {
    const { env, withGo, as, run } = await stack();
    const escaped = `${POST.title}\n&lt;a href=&quot;https://tiktok.daetotyoma.com/vaza&quot;&gt;TikTok&lt;/a&gt;`;
    row(env, "broken1", escaped);
    row(
      env,
      "clean01",
      `${POST.title}\n<a href="https://tiktok.daetotyoma.com/other">TikTok</a>`,
      '{"tiktok":"https://tiktok.daetotyoma.com/other"}',
    );
    await withGo(async () => {
      const ah = await as("audience-head");
      const no = await run("post_approve", ah, { id: "broken1", verdict: "yes", rev: revOf(escaped) });
      assert.equal(no.params.status, 409);
      assert.equal(no.code, "tgposts.markup_visible");
      assert.match(no.error, /<a href/);
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = 'broken1'").get().status, "pending");
      const cleanText = env.DB.raw.prepare("SELECT text FROM tg_posts WHERE id = 'clean01'").get().text;
      const yes = await run("post_approve", ah, { id: "clean01", verdict: "yes", rev: revOf(cleanText) });
      assert.equal(yes.ok, true, yes.error);
    });
    const feed = await approvedFeed(env, NOW + H);
    assert.deepEqual(
      feed.posts.map((p) => [p.id, p.parse_mode]),
      [["clean01", "html"]],
    );
  },
);

test(
  "after publication: a channel post that shows a tag as letters marks the post and notes the approver once; a clean one does not",
  { skip },
  async () => {
    const { env, state, withGo, as, run, tick } = await stack();
    for (const id of ["bad0001", "ok00001"]) {
      const links = JSON.stringify({ tiktok: `https://tiktok.daetotyoma.com/${id}` });
      const text = `${POST.title}\n<a href="https://tiktok.daetotyoma.com/${id}">TikTok</a>`;
      row(env, id, text, links);
      await withGo(async () => {
        const r = await run("post_approve", await as("audience-head"), { id, verdict: "yes", rev: revOf(text) });
        assert.equal(r.ok, true, r.error);
      });
    }
    state.channel = {
      fetched_at: new Date(NOW + H).toISOString(),
      posts: [
        {
          id: 1189,
          date: new Date(NOW + 1000).toISOString(),
          text: `${POST.title}\n${POST.watch}`,
          links: [{ href: "https://tiktok.daetotyoma.com/bad0001" }],
        },
        {
          id: 1190,
          date: new Date(NOW + 2000).toISOString(),
          text: `${POST.title}\nWatch: TikTok`,
          links: [{ href: "https://tiktok.daetotyoma.com/ok00001" }],
        },
      ],
    };
    const r = await tick(NOW + 2 * H);
    assert.deepEqual(r.channel.published.sort(), ["bad0001", "ok00001"]);
    assert.deepEqual(r.channel.broken, ["tg-post-markup:bad0001"]);
    const mark = (id) =>
      JSON.parse(env.DB.raw.prepare("SELECT picks FROM tg_posts WHERE id = ?").get(id).picks).markup_error;
    assert.deepEqual(mark("bad0001").posts, [1189]);
    assert.match(mark("bad0001").tag, /^<a href=/);
    assert.equal(mark("ok00001"), undefined);
    const notes = env.DB.raw.prepare("SELECT ref FROM board_notes WHERE ref LIKE 'tg-post-markup:%'").all();
    assert.deepEqual(
      notes.map((n) => n.ref),
      ["tg-post-markup:bad0001"],
    );
    await tick(NOW + 3 * H);
    assert.equal(
      env.DB.raw.prepare("SELECT COUNT(*) n FROM board_notes WHERE ref LIKE 'tg-post-markup:%'").get().n,
      1,
      "once",
    );
    // the model shows the mark to the approver
    await withGo(async () => {
      const model = (await run("post_drafts", await as("admin"))).data;
      const bad = model.decided.find((d) => d.id === "bad0001");
      assert.equal(bad.markup_error.posts[0], 1189);
    });
  },
);

test("a build package cannot carry tags in new: the path of defect 687 is closed, the applied package is the one named exception", async () => {
  const { checkPackage, LEGACY_TAG_PACKAGES } = await import("../shared/tgedit.mjs");
  const { readFileSync, readdirSync } = await import("node:fs");
  const pkg = (edit) => ({
    id: "900-test",
    author: "site-lead",
    why: "test",
    edits: [{ post: 5, action: "edit", old: "a", ...edit }],
  });
  const refused = (edit) => checkPackage(pkg(edit)).filter((e) => e.includes("markup that would show as text"));
  assert.equal(refused({ new: 'Watch: <a href="https://tiktok.daetotyoma.com/x">TikTok</a>' }).length, 1);
  assert.equal(refused({ new: "a &lt;b&gt; c" }).length, 1);
  assert.equal(refused({ new: "<b>bold</b>" }).length, 1);
  assert.deepEqual(refused({ new: 'plain <tg-emoji emoji-id="5224181713848019823">✨</tg-emoji> text, 2 < 3' }), []);
  assert.deepEqual(refused({ new: "TikTok", link_to: "https://tiktok.daetotyoma.com/x" }), []);
  // every package in the repository passes, and only the named legacy one holds a tag
  assert.deepEqual([...LEGACY_TAG_PACKAGES], ["655-1189-vaza"]);
  const dir = new URL("../data/tgedit/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const p = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    assert.deepEqual(checkPackage(p, file), [], file);
    const tagged = p.edits.some((e) => typeof e.new === "string" && e.action !== "link" && /<a\s|&lt;/.test(e.new));
    assert.equal(tagged, LEGACY_TAG_PACKAGES.includes(p.id), `${file}: tags in new`);
  }
});

test("italic marks: a pair becomes <i>, unpaired or nested marks and a typed <i> are refused, marks do not count toward the limit", () => {
  const ok = checkAuthorLine("{i}quiet{/i} in, loud out");
  assert.equal(ok.errors.length, 0);
  assert.equal(renderAuthorLine(ok.markup), "<i>quiet</i> in, loud out");
  assert.equal(renderAuthorLine("a < b {i}x & y{/i}"), "a &lt; b <i>x &amp; y</i>", "words inside stay escaped");
  assert.equal(
    renderAuthorLine("{i}one{/i} and {i}two{/i} [link](https://tiktok.daetotyoma.com/x)"),
    '<i>one</i> and <i>two</i> <a href="https://tiktok.daetotyoma.com/x">link</a>',
  );
  for (const bad of ["{i}no end", "no start{/i}", "{i}a {i}b{/i}{/i}", "{i}{/i}", "{/i}a{i}"])
    assert.deepEqual(
      checkAuthorLine(bad).errors.map((e) => e.error),
      ["tgtext.italic_unpaired"],
      bad,
    );
  assert.deepEqual(
    checkAuthorLine("<i>by hand</i>").errors.map((e) => e.error),
    ["tgtext.html_tag"],
    "a hand-typed tag is still refused",
  );
  assert.equal(visibleAuthorText("{i}ab{/i} [cd](https://x.daetotyoma.com/y)"), "ab cd");
});

test("bold marks: a pair becomes <b> by the italic rules, a style inside the other or a crossed pair is refused", () => {
  const ok = checkAuthorLine("{b}loud{/b} in, {i}quiet{/i} out");
  assert.equal(ok.errors.length, 0);
  assert.equal(renderAuthorLine(ok.markup), "<b>loud</b> in, <i>quiet</i> out");
  assert.equal(renderAuthorLine("a < b {b}x & y{/b}"), "a &lt; b <b>x &amp; y</b>", "words inside stay escaped");
  for (const bad of ["{b}no end", "no start{/b}", "{b}a {b}b{/b}{/b}", "{b}{/b}", "{/b}a{b}"])
    assert.deepEqual(
      checkAuthorLine(bad).errors.map((e) => e.error),
      ["tgtext.bold_unpaired"],
      bad,
    );
  for (const mixed of ["{b}a {i}b{/i}{/b}", "{i}a {b}b{/b}{/i}", "{b}a{/i}"])
    assert.equal(checkAuthorLine(mixed).errors.length, 1, mixed);
  assert.deepEqual(
    checkAuthorLine("<b>by hand</b>").errors.map((e) => e.error),
    ["tgtext.html_tag"],
  );
  assert.equal(visibleAuthorText("{b}ab{/b} {i}cd{/i}"), "ab cd", "marks do not count toward the limit");
});

test("quote marks: a pair becomes <blockquote> by the same rules, inside or around italic and bold it is refused", () => {
  const ok = checkAuthorLine("{q}said once{/q} and {b}more{/b}");
  assert.equal(ok.errors.length, 0);
  assert.equal(renderAuthorLine(ok.markup), "<blockquote>said once</blockquote> and <b>more</b>");
  assert.equal(
    renderAuthorLine("{q}a < b\nnext{/q}"),
    "<blockquote>a &lt; b\nnext</blockquote>",
    "words stay escaped, lines stay",
  );
  for (const bad of ["{q}no end", "no start{/q}", "{q}a {q}b{/q}{/q}", "{q}{/q}", "{/q}a{q}"])
    assert.deepEqual(
      checkAuthorLine(bad).errors.map((e) => e.error),
      ["tgtext.quote_unpaired"],
      bad,
    );
  for (const mixed of ["{q}a {i}b{/i}{/q}", "{b}a {q}b{/q}{/b}", "{i}a {q}b{/q}{/i}", "{q}a{/b}"])
    assert.equal(checkAuthorLine(mixed).errors.length, 1, mixed);
  assert.deepEqual(
    checkAuthorLine("<blockquote>by hand</blockquote>").errors.map((e) => e.error),
    ["tgtext.html_tag"],
  );
  assert.equal(visibleAuthorText("{q}ab{/q} cd"), "ab cd", "marks do not count toward the limit");
});

test("italicRanges: plain words and UTF-16 ranges, emoji before the pair shift the offset by two units", () => {
  assert.deepEqual(italicRanges("a {i}bc{/i} d {i}e{/i}"), {
    text: "a bc d e",
    ranges: [
      [2, 2],
      [7, 1],
    ],
  });
  assert.deepEqual(italicRanges("😀{i}x{/i}"), { text: "😀x", ranges: [[2, 1]] });
  assert.deepEqual(italicRanges("no marks"), { text: "no marks", ranges: [] });
});

test("checkEdit: an italic pair in new is allowed alone, refused with a link or a premium emoji; the cells ignore the marks", () => {
  const c = cellsOf("heading line", false);
  assert.equal(checkEdit(c, "heading", "{i}heading{/i}", { anywhere: true }).ok, true);
  assert.equal(checkEdit(c, "heading", "{i}heading", { anywhere: true }).error, "tgedits.new_rules");
  const link = "https://tiktok.daetotyoma.com/x";
  assert.equal(checkEdit(c, "heading", "{i}heading{/i}", { anywhere: true, link }).error, "tgedits.italic_combined");
  const emoji = '<tg-emoji emoji-id="5413511100685658345">x</tg-emoji>';
  assert.equal(checkEdit(c, "heading", `{i}heading{/i} ${emoji}`, { anywhere: true }).error, "tgedits.italic_combined");
});
