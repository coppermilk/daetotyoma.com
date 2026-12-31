// A personal post without words: a photo of @draft_tg goes out with no caption. How it is put (post_own without text), how the words are
// taken off (post_text with no_text), what the userbot reads in the feed, and how the site sees that it went out: such a post has no words
// to look for, so it is the channel post without words standing at its hour. Main post rules — tg-posts.test.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handleTgPosts,
  tgPostsTick,
  markPublishedNow,
  STUCK_MS,
  EDITED_MATCH_MS,
  WORDLESS_LATE_MS,
} from "../workers/go/src/tgposts.mjs";
import { say } from "../shared/phrases/refusals.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const MIN = 60_000,
  H = 60 * MIN,
  T0 = Date.parse("2026-12-02T16:30:00Z"), // Wednesday, 17:30 in Vienna
  AT = "2026-12-05T18:00", // Saturday
  HOUR = Date.parse("2026-12-05T17:00:00Z");
const BASIS = "modelled on post 1170 of the channel, shorter than the worst by views";
const TITLE = say("tgposts.photo_title");

async function stack() {
  const env = await migratedEnv();
  const state = {
    now: T0,
    channel: { fetched_at: new Date(T0).toISOString(), posts: [] },
    messages: [
      { msg_id: 41, media: true, text: "", grouped_id: null },
      { msg_id: 42, media: true, text: "", grouped_id: null },
      { msg_id: 43, media: false, text: "words only", grouped_id: null },
    ],
  };
  const fetchFn = async (url) =>
    new Response(JSON.stringify(String(url).endsWith("/posts.json") ? { posts: [] } : state.channel), { status: 200 });
  const go = async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/inbox/tg-drafts")
      return new Response(
        JSON.stringify({
          history: [
            { received_at: new Date(T0).toISOString(), body: { generated_at: null, messages: state.messages } },
          ],
        }),
        { status: 200 },
      );
    if (url.pathname === "/api/tg-posts")
      return handleTgPosts(req, env, url, { fetchFn, now: state.now, rng: () => 0 });
    return new Response('{"error":"not found"}', { status: 404 });
  };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const { run: runCommand, context } = await import("../functions/_lib/commands.mjs");
  const ctx = context(pages, new Request("https://daetotyoma.com/mcp"), {
    actor: "mcp",
    role: { id: "audience-head", name: "audience-head", kind: "lead" },
  });
  const run = async (name, input) => {
    const real = globalThis.fetch;
    globalThis.fetch = (i, init) => go(new Request(i, init));
    try {
      return await runCommand(name, ctx, input);
    } finally {
      globalThis.fetch = real;
    }
  };
  const row = (id) => env.DB.raw.prepare("SELECT * FROM tg_posts WHERE id = ?").get(id);
  const feed = async () => (await run("post_drafts", { feed: true })).data;
  /** Put a post and say "yes" to it. */
  const approved = async (input) => {
    const made = await run("post_own", { basis: BASIS, publish_at: AT, ...input });
    assert.equal(made.ok, true, made.error);
    const { id, rev } = made.data.draft;
    const yes = await run("post_approve", { id, verdict: "yes", rev });
    assert.equal(yes.ok, true, yes.error);
    return id;
  };
  /** The channel snapshot: posts as [id, date, text], and the pass over it. */
  const pass = (now, posts) => {
    state.now = now;
    state.channel = {
      fetched_at: new Date(now).toISOString(),
      posts: posts.map(([id, date, text = "", extra = {}]) => ({
        id,
        date: new Date(date).toISOString(),
        text,
        links: [],
        ...extra,
      })),
    };
    return tgPostsTick(env, { fetchFn, now, rng: () => 0 }).then((r) => r.channel);
  };
  return { env, state, run, row, feed, approved, pass, fetchFn };
}

test("post_own: a photo without text is a post; without a photo the text is required", { skip }, async () => {
  const { run, row, feed, approved } = await stack();
  for (const input of [{}, { text: " " }, { draft_msg_id: 43 }]) {
    const refused = await run("post_own", { basis: BASIS, publish_at: AT, ...input });
    assert.equal(refused.code, "tgposts.own_text_required", JSON.stringify(input));
  }
  const id = await approved({ draft_msg_id: 41, draft_more: [42] });
  assert.deepEqual([row(id).text, row(id).title], ["", TITLE]);
  const [item] = (await feed()).scheduled;
  assert.deepEqual([item.id, item.text], [id, ""]);
  assert.deepEqual(item.draft, { chat: "draft_tg", msg_id: 41, single: true, more: [42] });
});

test("post_text: no_text takes the words off a post with a photo; an empty text leaves them", { skip }, async () => {
  const { run, row, approved } = await stack();
  const id = await approved({ text: "rainbow over the house", draft_msg_id: 41 });
  const rev = async () => (await run("post_drafts", {})).data;
  const now = await rev();
  const before = [...now.drafts, ...now.decided].find((p) => p.id === id).rev;
  const same = await run("post_text", { id, rev: before, text: "", publish_at: "2026-12-06T18:00" });
  assert.equal(same.ok, true, same.error);
  assert.equal(row(id).text, "rainbow over the house", "an empty text is not a wish to remove it");
  const both = await run("post_text", { id, rev: before, text: "more words", basis: BASIS, no_text: true });
  assert.equal(both.code, "tgposts.no_text_with_text");
  const alone = await run("post_text", { id, rev: before, no_text: true, draft_msg_id: 0 });
  assert.equal(alone.code, "tgposts.no_text_needs_photo", "neither words nor a photo is no post");
  const off = await run("post_text", { id, rev: before, no_text: true });
  assert.equal(off.ok, true, off.error);
  assert.deepEqual(off.data.changed, ["text"]);
  assert.notEqual(off.data.draft.rev, before);
  assert.deepEqual([row(id).text, row(id).title, row(id).status], ["", TITLE, "pending"]);
  const wordless = off.data.draft.rev;
  assert.equal((await run("post_text", { id, rev: wordless, no_text: true })).code, "posts.edit_nothing");
  const bare = await run("post_text", { id, rev: wordless, draft_msg_id: 0 });
  assert.equal(bare.code, "tgposts.no_text_needs_photo", "the photo of a post without words stays");
  const words = await run("post_text", { id, rev: wordless, text: "words again", basis: BASIS, draft_msg_id: 0 });
  assert.equal(words.ok, true, words.error);
  assert.deepEqual([row(id).text, row(id).title], ["words again", "words again"]);
});

test(
  "post_text: no_text on a personal post without a photo or on a post about a video is refused",
  { skip },
  async () => {
    const { env, run, approved } = await stack();
    const id = await approved({ text: "just words", draft_msg_id: 43 });
    const { rev } = (await run("post_drafts", {})).data.decided.find((p) => p.id === id);
    assert.equal((await run("post_text", { id, rev, no_text: true })).code, "tgposts.no_text_needs_photo");
    env.DB.raw
      .prepare(
        "INSERT INTO tg_posts (id, title, text, links, picks, status, created_at) VALUES ('vid1', 'Cat', 'Cat', '{}', '{\"draft_msg_id\":41}', 'pending', ?)",
      )
      .run(new Date(T0).toISOString());
    const video = (await run("post_drafts", {})).data.drafts.find((p) => p.id === "vid1");
    const refused = await run("post_text", { id: "vid1", rev: video.rev, no_text: true });
    assert.equal(refused.code, "tgposts.no_text_needs_photo");
  },
);

test("a post without words went out: the channel post without words nearest to its hour", { skip }, async () => {
  const { row, approved, pass } = await stack();
  const id = await approved({ draft_msg_id: 41 });
  const r = await pass(HOUR + 2 * H, [
    [1300, HOUR - EDITED_MATCH_MS - MIN], // a photo of his own before the hour
    [1301, HOUR, "this post has words"],
    [1302, HOUR, "", { poll: { question: "?" } }],
    [1303, HOUR + MIN],
    [1304, HOUR + 20 * MIN],
  ]);
  assert.deepEqual(r.published, [id]);
  assert.equal(row(id).channel_posts, "[1303]");
});

test("a post of an emoji alone is found by its hour too", { skip }, async () => {
  const { row, approved, pass } = await stack();
  const id = await approved({ text: "{e3}", draft_msg_id: 41 });
  assert.deepEqual((await pass(HOUR + H, [[1303, HOUR + 5 * MIN, "✨"]])).published, [id]);
  assert.equal(row(id).channel_posts, "[1303]");
});

test("nothing without words at its hour: the post is stuck, a later photo is not taken for it", { skip }, async () => {
  const { row, approved, pass } = await stack();
  const id = await approved({ draft_msg_id: 41 });
  const r = await pass(HOUR + STUCK_MS + H, [[1303, HOUR + WORDLESS_LATE_MS + MIN]]);
  assert.deepEqual(r.published, []);
  assert.equal(r.stuck.length, 1);
  assert.equal(row(id).published_at, null);
});

test("a channel post that already belongs to another post is not taken", { skip }, async () => {
  const { env, row, approved, pass } = await stack();
  const id = await approved({ draft_msg_id: 41 });
  env.DB.raw
    .prepare(
      "INSERT INTO tg_posts (id, title, text, links, status, created_at, published_at, channel_posts, kind) VALUES ('own-other', 't', 'x', '{}', 'yes', ?1, ?1, '[1303]', 'text')",
    )
    .run(new Date(HOUR).toISOString());
  assert.deepEqual((await pass(HOUR + H, [[1303, HOUR]])).published, []);
  assert.equal(row(id).published_at, null);
});

test("post_revoke and markPublishedNow see a post without words that is already out", { skip }, async () => {
  const { env, state, run, row, approved, fetchFn } = await stack();
  const id = await approved({ draft_msg_id: 41 });
  state.now = HOUR + H;
  state.channel = {
    fetched_at: new Date(state.now).toISOString(),
    posts: [{ id: 1303, date: new Date(HOUR).toISOString(), text: "", links: [] }],
  };
  const refused = await run("post_revoke", { id, reason: "changed my mind" });
  assert.equal(refused.code, "tgposts.already_published_as");
  const marked = await markPublishedNow(env, row(id), { fetchFn, now: state.now });
  assert.equal(marked.channel_posts, "[1303]");
  assert.equal(row(id).published_at, new Date(HOUR).toISOString());
});
