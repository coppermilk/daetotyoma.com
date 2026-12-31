// Channel autopost without ping-pong: the site builds the ready post (shared/tgpost.mjs), it waits for "yes" from audience-head
// or Tyoma (workers/go/src/tgposts.mjs), the userbot minion2 reads what was approved from the public /post-approvals.json. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTHOR_EMOJI_MAX,
  AUTHOR_LINES_MAX,
  AUTHOR_TEXT_LIMIT,
  POST_PLAIN_LIMIT,
  checkAuthorLine,
  checkBasis,
  expandTokens,
  normalizeAuthorText,
  splitAuthorText,
  checkDuration,
  durationIn,
} from "../shared/tgtext.mjs";
import { STYLE, composePost, drawPicks, plainOf, revOf } from "../shared/tgpost.mjs";
import {
  checkPoll,
  plainPoll,
  canonicalPoll,
  parsePoll,
  foldPoll,
  QUESTION_LIMIT,
  OPTIONS_MAX,
  OPTION_LIMIT,
  POLLS_PER_DAY,
  POLLS_PER_WEEK,
  DUPLICATE_DAYS,
} from "../shared/tgpoll.mjs";
import { addEdit } from "../workers/go/src/tgedits.mjs";
import {
  handleTgPosts,
  ARCHIVE_PER_DAY,
  TEXT_LIMIT,
  tgPostsTick,
  feedPost,
  POST_APPROVERS,
  POLL_CREATORS,
  TEXT_CREATORS,
  STUCK_MS,
  DECIDED_LIMIT,
  FEED_LIMIT,
  postsModel,
  decide,
  announcedByHand,
  shortHrefs,
} from "../workers/go/src/tgposts.mjs";
import { POST_APPROVERS as DRAFT_APPROVERS } from "../workers/go/src/postreview.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const H = 3_600_000,
  T0 = Date.parse("2026-12-02T16:30:00Z");
const OLD = {
  id: "old1111",
  title: "Старый ролик",
  cover: null,
  links: { tiktok: "https://tiktok.daetotyoma.com/staryy" },
};
const NEW = {
  id: "n23x885",
  title: "Кот & <пылесос>",
  cover: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  links: { tiktok: "https://tiktok.daetotyoma.com/kot", youtube: "https://youtube.daetotyoma.com/kot" },
};
const BASIS = "образец — пост 1170 канала; короче худших по просмотрам; транскрипта нет";
const first = () => 0; // the tests' "randomness": always the first free one

/** A pretend go worker: the site's post feed and the channel feed come from test variables. */
async function stack() {
  const env = await migratedEnv();
  const state = {
    posts: [OLD],
    channel: { fetched_at: new Date(T0).toISOString(), posts: [] },
    postsStatus: 200,
    now: T0 + H,
    channelStatus: 200,
  };
  const fetchFn = async (url) =>
    String(url).endsWith("/posts.json")
      ? new Response(JSON.stringify({ posts: state.posts }), { status: state.postsStatus })
      : new Response(JSON.stringify(state.channel), { status: state.channelStatus });
  const tick = (now) => tgPostsTick(env, { fetchFn, now, rng: first });
  const go = async (req) => {
    const url = new URL(req.url);
    return url.pathname === "/api/tg-posts"
      ? handleTgPosts(req, env, url, { fetchFn, now: state.now, rng: first })
      : new Response('{"error":"not found"}', { status: 404 });
  };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  return { env, state, tick, go, pages };
}

async function withGo(go, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const as = async (pages, role) => {
  const { context } = await import("../functions/_lib/commands.mjs");
  return context(pages, new Request("https://daetotyoma.com/mcp"), {
    actor: "mcp",
    role: { id: role, name: role, kind: role === "admin" ? "owner" : "lead" },
  });
};
const run = async (...a) => (await import("../functions/_lib/commands.mjs")).run(...a);
const feed = async (pages) => {
  const { onRequestGet } = await import("../functions/post-approvals.json.js");
  const r = await onRequestGet({ request: new Request("https://daetotyoma.com/post-approvals.json"), env: pages });
  return { status: r.status, cache: r.headers.get("cache-control"), body: await r.json() };
};
const notes = (env) =>
  env.DB.raw.prepare("SELECT text, tags, ref FROM board_notes WHERE ref LIKE 'tg-post%' ORDER BY id").all();

test("build: a title, under it a line of word links only to the networks the video is out on, without the old styling; special characters do not break the markup", () => {
  const picks = drawPicks([], first);
  const text = composePost(NEW, picks);
  const lines = text.split("\n");
  // the post's look follows the template; the channel's old style is not kept
  assert.equal(
    lines[0],
    "Кот &amp; &lt;пылесос&gt;",
    "while there is no author text, the title is the video title, escaped",
  );
  assert.equal(lines[1], "");
  assert.equal(
    lines[2],
    `Смотреть: <a href="${NEW.links.tiktok}">TikTok</a>${STYLE.separator}<a href="${NEW.links.youtube}">YouTube</a>`,
  );
  assert.equal(lines.length, 3, "without author text the post has only the title and the links line");
  assert.ok(
    !text.includes("instagram") && !text.includes("pinterest"),
    "networks the video is not out on are not in the line",
  );
  for (const old of [STYLE.author, "Посмотреть", "сотрудничество", "tg-emoji", "collabs", "|"])
    assert.ok(!text.includes(old), `no old styling: ${old}`);
  assert.equal(
    composePost({ ...NEW, links: { youtube: NEW.links.youtube } }, picks).split("\n")[2],
    `<a href="${NEW.links.youtube}">Смотреть видео</a>`,
    "one network — one word link",
  );
  assert.equal(
    plainOf(text),
    "Кот & <пылесос>\n\nСмотреть: TikTok · YouTube",
    "plain is the text as the reader sees it",
  );
  assert.equal(composePost(NEW, picks), text, "same data — same text");
  assert.notEqual(revOf(text), revOf(`${text} `));
});

test("no more random site phrases and emoji in the post: a new post has no author text", () => {
  assert.deepEqual(drawPicks([], Math.random), { announce: "" });
  assert.deepEqual(Object.keys(STYLE).sort(), ["author", "names", "networks", "separator", "watch_many", "watch_one"]);
});

test("feed post: only https links of known networks; without links or with a foreign id — not a post", () => {
  assert.deepEqual(
    feedPost({
      ...NEW,
      links: { ...NEW.links, vk: "https://vk.com/x", instagram: "http://insecure" },
      cover: "javascript:1",
    }),
    { ...NEW, cover: null },
  );
  assert.equal(feedPost({ ...NEW, links: {} }), null);
  assert.equal(feedPost({ ...NEW, id: "../x" }), null);
});

test(
  "first sweep is the baseline: the backfill is not built and does not go to the feed; a new video — the post waits for a decision, a note to the approver",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    assert.equal((await tick(T0)).sync.baseline, 1);
    await withGo(go, async () => {
      assert.deepEqual((await run("post_drafts", await as(pages, "audience-head"))).data.counts, {
        pending: 0,
        waiting: 0,
        stuck: 0,
      });
      assert.equal(
        (await run("post_approve", await as(pages, "admin"), { id: OLD.id, verdict: "yes", rev: revOf("") })).ok,
        false,
        "the baseline cannot be approved",
      );
      state.posts = [NEW, OLD];
      assert.deepEqual((await tick(T0 + H)).sync.created, [NEW.id]);
      assert.deepEqual(
        (await tick(T0 + 2 * H)).sync,
        { baseline: 0, created: [], updated: [] },
        "a repeated sweep creates nothing",
      );
      const d = (await run("post_drafts", await as(pages, "audience-head"))).data;
      assert.equal(d.drafts.length, 1);
      assert.equal(d.drafts[0].status, "pending");
      assert.equal(d.drafts[0].rev, revOf(d.drafts[0].text));
      assert.deepEqual((await feed(pages)).body.posts, [], "a pending post does not get into the public feed");
    });
    const n = notes(env);
    assert.equal(n.length, 1, "one note per post");
    assert.ok(
      n[0].tags.includes("для-audience-head") && n[0].text.includes(NEW.id) && n[0].ref === `tg-post:${NEW.id}`,
    );
  },
);

test(
  "decision: only audience-head and Tyoma, «yes» on the text read (rev), one and final; the feed gives the whole post",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const [draft] = (await run("post_drafts", await as(pages, "admin"))).data.drafts;
      assert.ok(POST_APPROVERS.includes("audience-head"));
      assert.equal(
        (await run("post_approve", await as(pages, "site-lead"), { id: NEW.id, verdict: "yes", rev: draft.rev })).code,
        "tgposts.approve_denied",
      );
      assert.match(
        (await run("post_approve", await as(pages, "audience-head"), { id: NEW.id, verdict: "no" })).error,
        /reason/,
      );
      assert.match(
        (await run("post_approve", await as(pages, "audience-head"), { id: NEW.id, verdict: "yes" })).error,
        /rev/,
      );
      assert.equal(
        (await run("post_approve", await as(pages, "audience-head"), { id: "nope", verdict: "yes", rev: draft.rev }))
          .code,
        "tgposts.not_pending",
      );
      // a network came out later, before the decision: the post is rebuilt with the same phrase and emoji, the old rev no longer works
      state.posts = [{ ...NEW, links: { ...NEW.links, instagram: "https://instagram.daetotyoma.com/kot" } }, OLD];
      assert.deepEqual((await tick(T0 + 2 * H)).sync.updated, [NEW.id]);
      assert.equal(
        (await run("post_approve", await as(pages, "audience-head"), { id: NEW.id, verdict: "yes", rev: draft.rev }))
          .code,
        "tgposts.rev_mismatch",
      );
      const [fresh] = (await run("post_drafts", await as(pages, "audience-head"))).data.drafts;
      assert.ok(fresh.text.includes("instagram.daetotyoma.com/kot"));
      assert.equal(fresh.text.split("\n")[0], draft.text.split("\n")[0], "the title is the same");
      const yes = await run("post_approve", await as(pages, "audience-head"), {
        id: NEW.id,
        verdict: "yes",
        rev: fresh.rev,
      });
      assert.equal(yes.ok, true, yes.error);
      assert.match(
        (await run("post_approve", await as(pages, "admin"), { id: NEW.id, verdict: "no", reason: "передумал" })).error,
        /уже решено: yes/,
      );
      // after "yes" the post is frozen: a new network does not change it (the userbot's grid engine adds it)
      state.posts = [
        {
          ...NEW,
          links: {
            ...NEW.links,
            instagram: "https://instagram.daetotyoma.com/kot",
            pinterest: "https://pinterest.daetotyoma.com/kot",
          },
        },
        OLD,
      ];
      assert.deepEqual((await tick(T0 + 3 * H)).sync.updated, []);
      const f = await feed(pages);
      assert.equal(f.status, 200);
      assert.equal(f.body.version, 2);
      assert.deepEqual(Object.keys(f.body.posts[0]).sort(), [
        "approved_at",
        "cover",
        "id",
        "links",
        "parse_mode",
        "text",
        "title",
      ]);
      assert.equal(f.body.posts[0].text, fresh.text, "the feed has exactly the approved text");
      assert.equal(f.body.posts[0].cover, NEW.cover);
      assert.ok(!JSON.stringify(f.body).includes("audience-head"), "who decided is not public");
    });
  },
);

test(
  "«no» with a reason: the post will not go out, neither it nor the reason is in the public feed",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const no = await run("post_approve", await as(pages, "audience-head"), {
        id: NEW.id,
        verdict: "no",
        reason: "название с опечаткой",
      });
      assert.equal(no.ok, true, no.error);
      const d = (await run("post_drafts", await as(pages, "admin"))).data;
      assert.deepEqual([d.drafts.length, d.decided[0].status, d.decided[0].reason], [0, "no", "название с опечаткой"]);
      const f = await feed(pages);
      assert.deepEqual(f.body.posts, []);
      assert.ok(!JSON.stringify(f.body).includes("опечаткой"));
    });
  },
);

/** Post NEW with "yes" from audience-head: the shared start of the revoke tests. */
async function approved() {
  const st = await stack();
  await st.tick(T0);
  st.state.posts = [NEW, OLD];
  await st.tick(T0 + H);
  await withGo(st.go, async () => {
    const [draft] = (await run("post_drafts", await as(st.pages, "admin"))).data.drafts;
    const yes = await run("post_approve", await as(st.pages, "audience-head"), {
      id: NEW.id,
      verdict: "yes",
      rev: draft.rev,
    });
    assert.equal(yes.ok, true, yes.error);
  });
  return st;
}

test(
  "post_revoke: «yes» is withdrawn before publication — the post gets no with a reason, leaves the public feed, the approver gets a «revoked» note (№555)",
  { skip },
  async () => {
    const { env, go, pages } = await approved();
    await withGo(go, async () => {
      assert.deepEqual(
        (await feed(pages)).body.posts.map((p) => p.id),
        [NEW.id],
        "before the revoke the post is in the feed",
      );
      assert.equal(
        (await run("post_revoke", await as(pages, "site-lead"), { id: NEW.id, reason: "ролик старый" })).code,
        "tgposts.revoke_denied",
      );
      assert.match((await run("post_revoke", await as(pages, "audience-head"), { id: NEW.id })).error, /reason/);
      assert.match(
        (await run("post_revoke", await as(pages, "audience-head"), { id: NEW.id, reason: "  \n " })).error,
        /reason/,
      );
      assert.equal(
        (await run("post_revoke", await as(pages, "audience-head"), { id: "nope", reason: "ролик старый" })).code,
        "tgposts.not_approved",
      );
      assert.equal(
        env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?").get(NEW.id).status,
        "yes",
        "refusals change nothing",
      );
      const r = await run("post_revoke", await as(pages, "audience-head"), {
        id: NEW.id,
        reason: "ролик вышел давно,\nпост не нужен",
      });
      assert.equal(r.ok, true, r.error);
      assert.deepEqual(
        [r.data.review.status, r.data.review.verdict, r.data.review.reason, r.data.review.by],
        ["no", "revoked", "ролик вышел давно, пост не нужен", "audience-head"],
      );
      assert.match(r.summary, /отозвано/);
      assert.deepEqual((await feed(pages)).body.posts, [], "it is no longer in /post-approvals.json");
      const d = (await run("post_drafts", await as(pages, "admin"))).data;
      assert.deepEqual(
        [d.decided[0].status, d.decided[0].reason, d.decided[0].by, d.counts.waiting],
        ["no", "ролик вышел давно, пост не нужен", "audience-head", 0],
      );
      const note = notes(env).find((n) => n.ref === `tg-post-revoked:${NEW.id}`);
      assert.ok(note && note.tags.includes("для-audience-head"), "a note to the approver");
      assert.match(note.text, /отозвано/);
      // "no" is final: neither a second revoke nor a new decision
      assert.match(
        (await run("post_revoke", await as(pages, "admin"), { id: NEW.id, reason: "ещё раз" })).error,
        /нет «да» \(статус no\)/,
      );
      assert.match(
        (await run("post_approve", await as(pages, "admin"), { id: NEW.id, verdict: "yes", rev: d.decided[0].rev }))
          .error,
        /уже решено: no/,
      );
    });
  },
);

test(
  "post_revoke: Tyoma (admin) revokes too; a pending post cannot be revoked — post_approve gives it «no»; and the post_approve refusal on «yes» points to post_revoke",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const [draft] = (await run("post_drafts", await as(pages, "admin"))).data.drafts;
      const early = await run("post_revoke", await as(pages, "admin"), { id: NEW.id, reason: "рано" });
      assert.match(early.error, /нет «да» \(статус pending\)/);
      assert.match(early.error, /post_approve/);
      await run("post_approve", await as(pages, "audience-head"), { id: NEW.id, verdict: "yes", rev: draft.rev });
      assert.match(
        (await run("post_approve", await as(pages, "admin"), { id: NEW.id, verdict: "no", reason: "передумал" })).error,
        /уже решено: yes.*post_revoke/,
      );
      assert.equal((await run("post_revoke", await as(pages, "admin"), { id: NEW.id, reason: "передумал" })).ok, true);
      assert.deepEqual((await feed(pages)).body.posts, []);
    });
  },
);

test(
  "post_revoke: the post is already out — a 409 refusal and «yes» stays; the channel snapshot is unavailable — 502; published_at is checked before the network",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await approved();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      // 1. the post is already in the channel snapshot, but the check (cron) has not marked it yet
      state.channel = {
        fetched_at: new Date(T0 + 2 * H).toISOString(),
        posts: [{ id: 1201, date: "2026-12-04T17:05:00Z", links: [{ href: NEW.links.youtube }] }],
      };
      const r = await run("post_revoke", ah, { id: NEW.id, reason: "ролик старый" });
      assert.match(r.error, /уже вышел в канал.*tgedit.*пост канала 1201/);
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?").get(NEW.id).status, "yes");
      assert.deepEqual(
        (await feed(pages)).body.posts.map((p) => p.id),
        [NEW.id],
        "nothing left the feed",
      );
      // 2. the check marked the publication: a refusal without asking the channel (published_at)
      assert.deepEqual((await tick(T0 + 3 * H)).channel.published, [NEW.id]);
      state.channelStatus = 500;
      assert.equal(
        (await run("post_revoke", ah, { id: NEW.id, reason: "ролик старый" })).code,
        "tgposts.already_published",
      );
      const done = (await run("post_drafts", ah)).data.decided[0];
      assert.deepEqual([done.status, done.posts], ["published", [1201]], "a published post stays published");
    });
    // 3. "yes" has not been published yet and there is no channel snapshot — no blind revoke
    const second = await approved();
    second.state.channelStatus = 500;
    await withGo(second.go, async () => {
      const r = await run("post_revoke", await as(second.pages, "audience-head"), {
        id: NEW.id,
        reason: "ролик старый",
      });
      assert.equal(r.code, "tgposts.channel_down_revoke_status");
      assert.equal(second.env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?").get(NEW.id).status, "yes");
      assert.equal((await feed(second.pages)).body.posts.length, 1);
    });
  },
);

test(
  "post_revoke: a race with publication — if the check marked published_at between the read and the write, the revoke overwrites nothing (WHERE status = yes AND published_at IS NULL)",
  { skip },
  async () => {
    const { env, state, go, pages } = await approved();
    // the post is "being published" exactly while the revoke reads the channel snapshot
    const channel = { fetched_at: new Date(T0 + 2 * H).toISOString() };
    Object.defineProperty(channel, "posts", {
      enumerable: true,
      get() {
        env.DB.raw
          .prepare("UPDATE tg_posts SET published_at = ?, channel_posts = ? WHERE id = ?")
          .run("2026-12-04T17:05:00Z", "[1201]", NEW.id);
        return [];
      },
    });
    state.channel = channel;
    await withGo(go, async () => {
      const r = await run("post_revoke", await as(pages, "audience-head"), { id: NEW.id, reason: "ролик старый" });
      assert.equal(r.code, "tgposts.changed_while_revoking");
    });
    const row = env.DB.raw.prepare("SELECT status, published_at, reason FROM tg_posts WHERE id = ?").get(NEW.id);
    assert.deepEqual(
      [row.status, row.published_at, row.reason],
      ["yes", "2026-12-04T17:05:00Z", null],
      "the race overwrote nothing",
    );
    assert.equal(notes(env).filter((n) => n.ref.startsWith("tg-post-revoked:")).length, 0, "no «revoked» note");
  },
);

test(
  "published or not is seen on the site: a channel post with its link — published; not in a channel snapshot later than 6 h after «yes» — stuck and a note to the approver",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const [draft] = (await run("post_drafts", await as(pages, "admin"))).data.drafts;
      await run("post_approve", await as(pages, "audience-head"), { id: NEW.id, verdict: "yes", rev: draft.rev });
    });
    const approvedAt = Date.parse(
      env.DB.raw.prepare("SELECT decided_at FROM tg_posts WHERE id = ?").get(NEW.id).decided_at,
    );
    const model = async () => withGo(go, async () => (await run("post_drafts", await as(pages, "admin"))).data);
    // the channel snapshot is less than 6 h newer than "yes" — too early to judge, however much clock time has passed
    state.channel = { fetched_at: new Date(approvedAt + H).toISOString(), posts: [] };
    assert.deepEqual((await tick(approvedAt + STUCK_MS + H)).channel, { published: [], stuck: [] });
    const early = await model();
    assert.deepEqual(
      [early.decided[0].status, early.counts.waiting, early.counts.stuck],
      ["yes", 1, 0],
      "«yes» 7 h ago, the snapshot is old — waiting for publication, not stuck",
    );
    // the snapshot is more than 6 h later, no post — a note, one per post
    state.channel = {
      fetched_at: new Date(approvedAt + STUCK_MS + H).toISOString(),
      posts: [{ id: 1200, date: "2026-12-03T10:00:00Z", links: [{ href: "https://tiktok.daetotyoma.com/drugoy" }] }],
    };
    assert.deepEqual((await tick(approvedAt + STUCK_MS + H)).channel.stuck, [`tg-post-stuck:${NEW.id}`]);
    await tick(approvedAt + STUCK_MS + 2 * H);
    assert.equal(notes(env).filter((n) => n.ref.startsWith("tg-post-stuck:")).length, 1);
    const late = await model();
    assert.deepEqual(
      [late.decided[0].status, late.counts.stuck, late.counts.waiting],
      ["stuck", 1, 0],
      "snapshot more than 6 h after «yes», no post — stuck",
    );
    // the post appeared in the channel
    state.channel.posts.push({
      id: 1201,
      date: "2026-12-04T17:05:00Z",
      links: [{ href: NEW.links.youtube, short: true }],
    });
    assert.deepEqual((await tick(approvedAt + STUCK_MS + 3 * H)).channel.published, [NEW.id]);
    const d = (await model()).decided[0];
    assert.deepEqual([d.status, d.posts, d.published_at], ["published", [1201], "2026-12-04T17:05:00Z"]);
    assert.deepEqual(
      (await tick(approvedAt + STUCK_MS + 4 * H)).channel,
      { published: [], stuck: [] },
      "a published one is no longer checked",
    );
  },
);

test(
  "the public feed holds only approved and not yet published posts, longest approved first (architect remark №1, #1960)",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    const at = (ms) => new Date(T0 + ms).toISOString();
    const ins = env.DB.raw.prepare(
      "INSERT INTO tg_posts (id, title, text, links, status, by, created_at, decided_at) VALUES (?, 't', 'x', ?, 'yes', 'admin', ?, ?)",
    );
    // built first of all, approved last of all; newer than it — more posts than the feed holds
    ins.run("late", JSON.stringify({ tiktok: "https://tiktok.daetotyoma.com/late" }), at(-H), at(2 * H));
    for (let i = 0; i < FEED_LIMIT; i++)
      ins.run(`p${i}`, JSON.stringify({ tiktok: `https://tiktok.daetotyoma.com/p${i}` }), at(i * 1000), at(i * 1000));
    await withGo(go, async () => {
      const before = (await feed(pages)).body.posts.map((p) => p.id);
      assert.deepEqual(
        [before.length, before[0], before.includes("late")],
        [FEED_LIMIT, "p0", false],
        "longest approved first",
      );
      // the first two were published in the channel: they leave the feed, the queue reaches the late-approved one
      state.channel = {
        fetched_at: at(3 * H),
        posts: [0, 1].map((i) => ({
          id: 1300 + i,
          date: at(H),
          links: [{ href: `https://tiktok.daetotyoma.com/p${i}` }],
        })),
      };
      assert.deepEqual((await tick(T0 + 3 * H)).channel.published.sort(), ["p0", "p1"]);
      const after = (await feed(pages)).body.posts.map((p) => p.id);
      assert.deepEqual(
        [after.includes("p0"), after.includes("p1"), after[0], after.at(-1)],
        [false, false, "p2", "late"],
        "published ones left, the late-approved old post is in the feed",
      );
    });
  },
);

test(
  "a decided post is not shown as pending, however many decisions came after it (architect remark №1 on №404)",
  { skip },
  async () => {
    const { env, tick, go, pages } = await stack();
    await tick(T0);
    const ins = env.DB.raw.prepare(
      "INSERT INTO tg_posts (id, title, text, links, status, by, created_at, decided_at) VALUES (?, 't', 'x', '{}', 'yes', 'admin', ?, ?)",
    );
    for (let i = 0; i <= DECIDED_LIMIT + 5; i++) {
      const at = new Date(T0 + i * 1000).toISOString();
      ins.run(`p${i}`, at, at);
    }
    await withGo(go, async () => {
      const d = (await run("post_drafts", await as(pages, "admin"))).data;
      assert.equal(d.decided.length, DECIDED_LIMIT);
      assert.deepEqual([d.drafts.length, d.counts.pending], [0, 0], "an old decision does not come up as pending");
      assert.equal(
        (await run("post_approve", await as(pages, "admin"), { id: "p0", verdict: "no", reason: "x" })).code,
        "tgposts.already_decided_yes",
      );
    });
  },
);

test(
  "the same video under a new id gives no second post; the site feed is unavailable — the sweep stays quiet and spoils nothing",
  { skip },
  async () => {
    const { env, state, tick } = await stack();
    await tick(T0);
    state.posts = [{ ...OLD, id: "renamed1" }, OLD];
    assert.deepEqual((await tick(T0 + H)).sync.created, []);
    const logged = [],
      orig = console.error;
    console.error = (...a) => logged.push(a.join(" "));
    try {
      state.postsStatus = 502;
      assert.equal((await tick(T0 + 2 * H)).sync, null);
    } finally {
      console.error = orig;
    }
    // the reason in the log is the refusal code and its params (the feed answered, but not 200)
    assert.ok(logged.some((l) => l.includes('автопост: фид постов: tgposts.posts_feed_status {"status":502}')));
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM tg_posts").get().n, 1);
  },
);

test("the worker did not answer: the feed answers 503, not an empty list — the userbot waits", async () => {
  const { onRequestGet } = await import("../functions/post-approvals.json.js");
  const pages = { DASHBOARD_PASSWORD: "p".repeat(24), GO_URL: "https://go.test" };
  const r = await withGo(
    async () => new Response("down", { status: 502 }),
    () => onRequestGet({ request: new Request("https://daetotyoma.com/post-approvals.json"), env: pages }),
  );
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test(
  "own text: only audience-head and Tyoma edit it, on the rev read; the line survives a rebuild, «yes» goes on the new rev",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const [draft] = (await run("post_drafts", await as(pages, "admin"))).data.drafts;
      const ah = await as(pages, "audience-head");
      assert.equal(
        (
          await run("post_text", await as(pages, "site-lead"), {
            id: NEW.id,
            rev: draft.rev,
            text: "чужой",
            basis: BASIS,
          })
        ).code,
        "tgposts.text_denied",
      );
      assert.match(
        (await run("post_text", ah, { id: NEW.id, rev: draft.rev, text: "  ", basis: BASIS })).error,
        /text/,
      );
      assert.equal(
        (
          await run("post_text", ah, {
            id: NEW.id,
            rev: draft.rev,
            text: "я".repeat(AUTHOR_TEXT_LIMIT + 1),
            basis: BASIS,
          })
        ).code,
        "tgposts.text_too_long",
      );
      assert.ok(TEXT_LIMIT < AUTHOR_TEXT_LIMIT, "the post text is longer than one edit line");
      assert.equal(
        (
          await run("post_text", ah, {
            id: NEW.id,
            rev: draft.rev,
            text: Array.from({ length: AUTHOR_LINES_MAX + 1 }, (_, i) => `строка ${i}`).join("\n"),
            basis: BASIS,
          })
        ).code,
        "tgposts.text_too_many_lines",
      );
      assert.equal(
        (await run("post_text", ah, { id: NEW.id, rev: "старый", text: "новый ролик", basis: BASIS })).code,
        "tgposts.rev_mismatch",
      );
      assert.equal(
        (await run("post_text", ah, { id: "nope", rev: draft.rev, text: "x", basis: BASIS })).code,
        "tgposts.not_pending",
      );
      const done = await run("post_text", ah, {
        id: NEW.id,
        rev: draft.rev,
        text: "вышло: <я> & кот\nвторая строка",
        basis: BASIS,
      });
      assert.equal(done.ok, true, done.error);
      const line = done.data.draft.text.split("\n")[0];
      // text in blocks: the first line is the title, the second the body; the site adds nothing
      assert.equal(line, "вышло: &lt;я&gt; &amp; кот", "the first line is the author title, markup escaped");
      assert.notEqual(done.data.draft.rev, draft.rev);
      assert.deepEqual(
        done.data.draft.text.split("\n"),
        ["вышло: &lt;я&gt; &amp; кот", "вторая строка"],
        "the post is exactly the author text, the site adds no links line",
      );
      // a late network: the author's text does not change — the site adds nothing to it, rev is the same
      state.posts = [{ ...NEW, links: { ...NEW.links, instagram: "https://instagram.daetotyoma.com/kot" } }, OLD];
      await tick(T0 + 2 * H);
      const [fresh] = (await run("post_drafts", ah)).data.drafts;
      assert.equal(fresh.text, done.data.draft.text);
      assert.equal(fresh.rev, done.data.draft.rev);
      assert.equal((await run("post_approve", ah, { id: NEW.id, verdict: "yes", rev: fresh.rev })).ok, true);
      assert.equal((await feed(pages)).body.posts[0].text, fresh.text, "the feed has exactly her text");
      assert.equal(
        (await run("post_text", ah, { id: NEW.id, rev: fresh.rev, text: "поздно", basis: BASIS })).code,
        "posts.edit_no_window",
      );
    });
  },
);

test("the whole post fits in the cover caption: the longest author text and all four networks", () => {
  const links = {
    tiktok: "https://tiktok.daetotyoma.com/ochen-dlinnyy-adres",
    youtube: "https://youtube.daetotyoma.com/ochen-dlinnyy-adres",
    instagram: "https://instagram.daetotyoma.com/ochen-dlinnyy-adres",
    pinterest: "https://pinterest.daetotyoma.com/ochen-dlinnyy-adres",
  };
  const longest = `ЗАГОЛОВОК\n\n${"я".repeat(AUTHOR_TEXT_LIMIT - "ЗАГОЛОВОК\n\n".length)}`;
  assert.equal(longest.length, AUTHOR_TEXT_LIMIT);
  assert.ok(
    plainOf(composePost({ title: "т".repeat(300), links }, { announce: longest })).length <= POST_PLAIN_LIMIT,
    "the title does not go into a post with author text, addresses are hidden in words",
  );
});

const PREMIUM = '<tg-emoji emoji-id="5413397065008981625">🤭</tg-emoji>';

test("author line: emoji only from the set, no ⬇️ and no malformed tags", () => {
  // a rule refusal is a code and params (shared/refusal.mjs); the site builds the phrase from them
  const hint = { token: "{eN}", example: "{e3}" };
  assert.deepEqual(checkAuthorLine(`${PREMIUM} новый скетч, смотри где удобно`).errors, []);
  assert.deepEqual(checkAuthorLine("🤭 новый скетч").errors[0], {
    error: "tgtext.plain_emoji",
    params: { emoji: "🤭", ...hint },
  });
  assert.equal(checkAuthorLine("смотри ⬇️").errors[0].error, "tgtext.arrow_down");
  assert.deepEqual(checkAuthorLine('смотри <tg-emoji emoji-id="1">🤭</tg-emoji>').errors[0], {
    error: "tgtext.emoji_not_in_set",
    params: { id: "1", ...hint },
  });
  assert.deepEqual(checkAuthorLine('<tg-emoji emoji-id="5411491272055627986">⬇️</tg-emoji>').errors[0], {
    error: "tgtext.emoji_is_arrow_down",
    params: { id: "5411491272055627986" },
  });
  assert.ok(
    checkAuthorLine("<tg-emoji emoji-id=5413397065008981625>🤭</tg-emoji>").errors.some(
      (e) => e.error === "tgtext.emoji_tag_malformed",
    ),
  );
  assert.deepEqual(
    checkAuthorLine(PREMIUM.repeat(AUTHOR_EMOJI_MAX)).errors,
    [],
    "a long post by the personal-channel-style skill — up to 12 emoji",
  );
  assert.deepEqual(checkAuthorLine(PREMIUM.repeat(AUTHOR_EMOJI_MAX + 1)).errors[0], {
    error: "tgtext.too_many_emoji",
    params: { max: 12, now: 13 },
  });
  assert.deepEqual(
    checkAuthorLine(PREMIUM.repeat(4), 3).errors[0],
    { error: "tgtext.too_many_emoji", params: { max: 3, now: 4 } },
    "editing one line of a published post — the old limit",
  );
  assert.deepEqual(checkAuthorLine("я <я> & ты").errors, [], "plain < > & characters are not markup");
});

test("author text in blocks: line breaks are kept, extra blank lines and spaces removed; title and body", () => {
  assert.equal(
    normalizeAuthorText("  ЗАГОЛОВОК  \r\n\r\n\r\n\r\nпункт   один \n пункт два\t\n\n"),
    "ЗАГОЛОВОК\n\nпункт один\nпункт два",
  );
  assert.deepEqual(splitAuthorText("ЗАГОЛОВОК\n\nпункт один\nпункт два"), {
    head: "ЗАГОЛОВОК",
    body: "пункт один\nпункт два",
  });
  assert.deepEqual(splitAuthorText("одна строка"), { head: "одна строка", body: "" });
  const picks = drawPicks([], () => 0);
  const short = composePost(NEW, { ...picks, announce: "одна строка" });
  const long = composePost(NEW, { ...picks, announce: "ЗАГОЛОВОК\n\nпункт один\nпункт два\n\nвопрос?" });
  assert.equal(
    long.replace("\n\nпункт один\nпункт два\n\nвопрос?", "").replace("ЗАГОЛОВОК", "одна строка"),
    short,
    "a post with a body = the short post + the body under the links line",
  );
  assert.ok(plainOf(long).length < POST_PLAIN_LIMIT);
});

test("{eN} tokens: built into a set tag, an unknown number is an error, a plain emoji gets an {eN} hint", () => {
  assert.equal(expandTokens("{e3} новый скетч").text, `${PREMIUM} новый скетч`);
  assert.deepEqual(expandTokens("{e3} {e3}").errors, []);
  assert.deepEqual(expandTokens("{e999} х").errors[0], { error: "tgtext.card_unknown", params: { n: "999" } });
  const plain = checkAuthorLine("🤭 х").errors[0];
  assert.deepEqual([plain.error, plain.params.token], ["tgtext.plain_emoji", "{eN}"]);
});

test("basis: empty and generic are refused, a proper one is accepted", () => {
  assert.deepEqual(checkBasis("  "), { error: "tgtext.basis_required", params: {} });
  assert.deepEqual(checkBasis("по правилам"), { error: "tgtext.basis_too_short", params: { length: 11, min: 20 } });
  assert.deepEqual(checkBasis("я".repeat(1001)), { error: "tgtext.basis_too_long", params: { max: 1000 } });
  assert.equal(checkBasis(BASIS).basis, BASIS);
});

test("running time in a text about the video: «60 секунд», «минутное», «три минуты» are refused; title words and ordinary lines pass (№599)", () => {
  assert.deepEqual(durationIn("НОВЫЙ СКЕТЧ, 60 СЕКУНД"), ["60 секунд"]);
  assert.deepEqual(durationIn("шестьдесят секунд счастья"), ["шестьдесят секунд"]);
  assert.deepEqual(durationIn("всего 45 сек."), ["45 сек"]);
  assert.deepEqual(durationIn("три минуты чистого вайба"), ["три минуты"]);
  assert.deepEqual(durationIn("минутное видео"), ["минутное"]);
  for (const ok of [
    "НОВЫЙ СКЕТЧ УЖЕ ТУТ! Смотрите, где удобно",
    "Гарри теперь ходит в туалет на втором этаже",
    "я всё ещё бегаю от любви",
    "минимум и максимум",
    "24 часа спустя",
    "ждал минуту",
  ])
    assert.deepEqual(durationIn(ok), [], ok);
  assert.deepEqual(checkDuration("60 секунд"), [{ error: "tgtext.duration", params: { found: "60 секунд" } }]);
  assert.deepEqual(checkDuration("новый скетч"), []);
});

test(
  "post_text: the basis is required and visible in post_drafts; set emoji are drawn as a tag, others are refused",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const [draft] = (await run("post_drafts", ah)).data.drafts;
      assert.equal(draft.basis, null);
      const base = { id: NEW.id, rev: draft.rev };
      assert.equal((await run("post_text", ah, { ...base, text: "новый скетч" })).code, "tgtext.basis_required");
      assert.match(
        (await run("post_text", ah, { ...base, text: "🤭 новый скетч", basis: BASIS })).error,
        /обычный эмодзи 🤭/,
      );
      assert.match((await run("post_text", ah, { ...base, text: "смотри ⬇️", basis: BASIS })).error, /стрелки вниз/);
      const done = await run("post_text", ah, { ...base, text: `${PREMIUM} новый скетч`, basis: BASIS });
      assert.equal(done.ok, true, done.error);
      assert.equal(done.data.draft.text, `${PREMIUM} новый скетч`, "the set tag stayed a tag, the site added nothing");
      assert.equal(done.data.draft.basis, BASIS);
      const viaToken = await run("post_text", ah, {
        ...base,
        rev: done.data.draft.rev,
        text: "{e3} новый скетч",
        basis: BASIS,
      });
      assert.equal(viaToken.ok, true, viaToken.error);
      assert.equal(viaToken.data.author_html, `${PREMIUM} новый скетч`, "the answer shows the final line");
      assert.match(
        (await run("post_text", ah, { ...base, rev: viaToken.data.draft.rev, text: "{e999} х", basis: BASIS })).error,
        /нет карточки 999/,
      );
      done.data.draft.rev = viaToken.data.draft.rev;
      assert.equal((await run("post_drafts", ah)).data.drafts[0].basis, BASIS, "the basis is visible in post_drafts");
      assert.equal(plainOf(done.data.draft.text), "🤭 новый скетч", "the glyph is visible to clients without premium");
    });
  },
);

// ---------- polls ----------
const Q = {
  question: "Какой скетч снять следующим?",
  options: ["Про соседа", "Про курьера", "Про отпуск"],
  basis: BASIS,
};
const D = 86_400_000;

test("poll, rules in code: a question of 1–255 characters on one line, 2–10 options of 1–100 without repeats, no emoji, no quiz and no multiple choice", () => {
  const ok = checkPoll(Q);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.poll, { question: Q.question, options: Q.options });
  assert.equal(ok.basis, BASIS);
  // refusals are codes with params (shared/refusal.mjs), each with its own reason; the site builds the phrases from them
  const bad = (patch) => checkPoll({ ...Q, ...patch }).errors;
  const one = (error, params = {}) => [{ error, params }];
  assert.deepEqual(bad({ question: "  " }), one("tgpoll.question_required"));
  assert.deepEqual(
    bad({ question: "я".repeat(QUESTION_LIMIT + 1) }),
    one("tgpoll.question_too_long", { max: 255, now: 256 }),
  );
  assert.equal(checkPoll({ ...Q, question: "я".repeat(QUESTION_LIMIT) }).errors.length, 0, "255 characters is allowed");
  assert.deepEqual(bad({ question: "раз\nдва" }), one("tgpoll.question_multiline"));
  assert.deepEqual(bad({ question: "Снять скетч? 🤭" }), one("tgpoll.emoji", { field: "question" }));
  assert.deepEqual(bad({ question: "{e3} снять скетч?" }), one("tgpoll.emoji", { field: "question" }));
  assert.deepEqual(
    bad({ question: '<tg-emoji emoji-id="5413397065008981625">🤭</tg-emoji> да?' }),
    one("tgpoll.emoji", { field: "question" }),
  );
  assert.deepEqual(bad({ options: ["один"] }), one("tgpoll.options_count", { min: 2, max: 10, now: 1 }));
  assert.deepEqual(
    bad({ options: Array.from({ length: OPTIONS_MAX + 1 }, (_, i) => `в${i}`) }),
    one("tgpoll.options_count", { min: 2, max: 10, now: 11 }),
  );
  assert.equal(
    checkPoll({ ...Q, options: Array.from({ length: OPTIONS_MAX }, (_, i) => `в${i}`) }).errors.length,
    0,
    "10 options is allowed",
  );
  assert.deepEqual(bad({ options: "да, нет" }), one("tgpoll.options_required", { min: 2, max: 10 }));
  assert.deepEqual(bad({ options: ["да", " "] }), one("tgpoll.option_empty", { index: 2 }));
  assert.deepEqual(
    bad({ options: ["да", "я".repeat(OPTION_LIMIT + 1)] }),
    one("tgpoll.option_too_long", { index: 2, max: 100, now: 101 }),
  );
  assert.deepEqual(
    bad({ options: ["Да", "нет", " ДА "] }),
    one("tgpoll.option_repeated", { index: 3, first: 1, text: "ДА" }),
  );
  assert.deepEqual(
    bad({ options: ["ёжик", "ЕЖИК"] }),
    one("tgpoll.option_repeated", { index: 2, first: 1, text: "ЕЖИК" }),
    "ё and е are the same",
  );
  assert.deepEqual(bad({ options: ["да", "нет 👍"] }), one("tgpoll.emoji", { field: "options[2]" }));
  assert.deepEqual(bad({ options: ["да", 42] }), one("tgpoll.option_empty", { index: 2 }));
  assert.deepEqual(bad({ quiz: true }), one("tgpoll.quiz"));
  assert.deepEqual(bad({ multiple_choice: true }), one("tgpoll.multiple_choice"));
  assert.equal(checkPoll({ ...Q, quiz: false, multiple_choice: false }).errors.length, 0);
  assert.deepEqual(bad({ basis: "коротко" }), one("tgtext.basis_too_short", { length: 7, min: 20 }));
  assert.deepEqual(bad({ basis: "" }), one("tgtext.basis_required"));
  assert.equal(checkPoll({ question: "", options: [], basis: "" }).poll, null, "with errors there is no poll");
});

test("poll: canonical form and parsing — the same question and options, rev depends on both; plain is the question and numbered options", () => {
  const poll = checkPoll({ ...Q, question: "  Какой   скетч снять следующим?  " }).poll;
  assert.equal(canonicalPoll(poll), canonicalPoll(Q), "spaces collapsed");
  assert.deepEqual(parsePoll(canonicalPoll(poll)), { question: Q.question, options: Q.options });
  assert.equal(parsePoll("не json"), null);
  assert.equal(parsePoll('{"question":1}'), null);
  assert.notEqual(revOf(canonicalPoll(poll)), revOf(canonicalPoll({ ...poll, options: [...poll.options].reverse() })));
  assert.equal(plainPoll(poll), "Какой скетч снять следующим?\n1. Про соседа\n2. Про курьера\n3. Про отпуск");
  assert.equal(foldPoll(" ЁЖ  и  Ёлка "), "еж и елка");
});

test(
  "poll: only audience-head and Tyoma set it; the poll waits for «yes», a note to the approver; into the public feed only after «yes», {id, kind, question, options, approved_at}",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      assert.equal((await run("poll", await as(pages, "site-lead"), Q)).code, "tgposts.poll_denied");
      assert.match(
        (await run("poll", await as(pages, "admin"), { ...Q, basis: "нет" })).error,
        /basis: слишком коротко/,
      );
      assert.equal(
        env.DB.raw.prepare("SELECT COUNT(*) AS n FROM tg_posts WHERE kind = 'poll'").get().n,
        0,
        "refusals wrote nothing",
      );
      const made = await run("poll", await as(pages, "admin"), Q);
      assert.equal(made.ok, true, made.error);
      const draft = made.data.draft;
      assert.match(draft.id, /^poll-[0-9a-f]{8}$/);
      assert.deepEqual(
        [draft.kind, draft.status, draft.question, draft.options, draft.basis],
        ["poll", "pending", Q.question, Q.options, BASIS],
      );
      assert.equal(draft.rev, revOf(canonicalPoll(Q)));
      assert.match(made.summary ?? "", /./);
      // in post_drafts a poll and a video post sit side by side; the counters are shared
      const d = (await run("post_drafts", await as(pages, "audience-head"))).data;
      assert.deepEqual(
        d.drafts.map((x) => [x.kind, x.title]).sort(),
        [
          ["poll", Q.question],
          ["post", NEW.title],
        ].sort(),
      );
      assert.equal(d.counts.pending, 2);
      assert.deepEqual((await feed(pages)).body.posts, [], "a pending poll does not get into the public feed");
      // a note to the approver (Tyoma created it — the wake goes)
      const n = notes(env).filter((x) => x.ref === `tg-post:${draft.id}`);
      assert.equal(n.length, 1);
      assert.ok(
        n[0].tags.includes("для-audience-head") && n[0].text.includes(draft.id) && n[0].text.includes(Q.question),
      );
      // the decision follows the same rules as for a post: only one's own, "yes" on rev, one and final
      assert.equal(
        (await run("post_approve", await as(pages, "site-lead"), { id: draft.id, verdict: "yes", rev: draft.rev }))
          .code,
        "tgposts.approve_denied",
      );
      assert.equal(
        (await run("post_approve", await as(pages, "audience-head"), { id: draft.id, verdict: "yes", rev: "старый" }))
          .code,
        "tgposts.rev_mismatch",
      );
      const yes = await run("post_approve", await as(pages, "audience-head"), {
        id: draft.id,
        verdict: "yes",
        rev: draft.rev,
      });
      assert.equal(yes.ok, true, yes.error);
      assert.equal(yes.data.review.kind, "poll");
      assert.match(
        (await run("post_approve", await as(pages, "admin"), { id: draft.id, verdict: "no", reason: "передумал" }))
          .error,
        /уже решено: yes/,
      );
      const f = await feed(pages);
      assert.equal(f.body.version, 2, "the feed version is the same");
      const [item] = f.body.posts;
      assert.deepEqual(Object.keys(item).sort(), ["approved_at", "id", "kind", "options", "question"]);
      assert.deepEqual([item.id, item.kind, item.question, item.options], [draft.id, "poll", Q.question, Q.options]);
      assert.ok(
        !JSON.stringify(f.body).includes("audience-head") && !JSON.stringify(f.body).includes(BASIS),
        "who decided and the basis are not public",
      );
    });
  },
);

test(
  "poll: created by audience-head itself — there is a note, no wake to itself; a poll is not edited by post_text and does not get into announcement edits",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const made = (await run("poll", ah, Q)).data.draft;
      assert.equal(notes(env).filter((x) => x.ref === `tg-post:${made.id}`).length, 1);
      assert.equal(
        (await run("post_text", ah, { id: made.id, rev: made.rev, text: "новый", basis: BASIS })).code,
        "tgposts.text_of_poll",
      );
      await run("post_approve", ah, { id: made.id, verdict: "yes", rev: made.rev });
      const approvedAt = Date.parse(
        env.DB.raw.prepare("SELECT decided_at FROM tg_posts WHERE id = ?").get(made.id).decided_at,
      );
      state.channel = {
        fetched_at: new Date(approvedAt + 2 * H).toISOString(),
        posts: [{ id: 1500, date: new Date(approvedAt + H).toISOString(), text: made.question, links: [] }],
      };
      assert.deepEqual((await tick(approvedAt + 2 * H)).channel.published, [made.id]);
      const edit = await addEdit(env, { id: made.id, old: "скетч", new: "ролик", basis: BASIS, actor_id: "admin" });
      assert.deepEqual([edit.status, edit.error, edit.params], [400, "tgedits.is_poll", { id: made.id }]);
    });
  },
);

test(
  "poll: a repeated question within 30 days — 409 with the earlier id; more than 1 a day or 3 a week — 429; a rejected poll does not count",
  { skip },
  async () => {
    const { env, tick, go, pages } = await stack();
    await tick(T0);
    const ah = await as(pages, "audience-head");
    const make = (n, extra = {}) => run("poll", ah, { ...Q, question: `Вопрос номер ${n}?`, ...extra });
    const at = async (days, fn) => {
      const real = Date.now;
      Date.now = () => T0 + days * D;
      try {
        return await fn();
      } finally {
        Date.now = real;
      }
    };
    await withGo(go, async () => {
      const first = await at(0, () => make(1));
      assert.equal(first.ok, true, first.error);
      const dup = await at(0.5, () => make(1, { question: "  ВОПРОС номер 1?  " }));
      assert.equal(dup.ok, false);
      assert.equal(dup.code, "tgposts.poll_duplicate");
      assert.equal(dup.data.duplicate_of, first.data.draft.id, "409 with the earlier id");
      assert.match((await at(0.5, () => make(2))).error, /не больше 1 опроса в сутки/);
      assert.equal(POLLS_PER_DAY, 1);
      assert.equal((await at(1.5, () => make(2))).ok, true, "a day later it is allowed");
      assert.equal((await at(3, () => make(3))).ok, true);
      assert.match((await at(4.5, () => make(4))).error, /не больше 3 опросов за семь дней/);
      assert.equal(POLLS_PER_WEEK, 3);
      assert.equal((await at(8.5, () => make(4))).ok, true, "the first poll left the week");
      // a rejected poll is neither a repeat nor counted in the limit: a corrected question is set at once
      const last = env.DB.raw.prepare("SELECT id FROM tg_posts WHERE kind = 'poll' ORDER BY created_at DESC").get().id;
      await run("post_approve", ah, { id: last, verdict: "no", reason: "вопрос с опечаткой" });
      const again = await at(8.6, () => make(4, { question: "Вопрос номер 4, поправленный?" }));
      assert.equal(again.ok, true, again.error);
      // after 30 days the question is forgotten
      assert.equal((await at(40, () => make(1))).ok, true, "a question from last month can be repeated");
      assert.equal(DUPLICATE_DAYS, 30);
    });
  },
);

test(
  "a poll does not get in the way of videos: the video feed does not count it as a post, the first run with a poll in the database stays the baseline, phrases are not thrown off",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await withGo(go, async () => {
      assert.equal((await run("poll", await as(pages, "admin"), Q)).ok, true);
      assert.equal(
        (await tick(T0)).sync.baseline,
        1,
        "a poll in an empty table does not cancel the baseline: the backfill does not go to the channel",
      );
      state.posts = [NEW, OLD];
      assert.deepEqual((await tick(T0 + H)).sync.created, [NEW.id]);
      assert.deepEqual((await tick(T0 + 2 * H)).sync, { baseline: 0, created: [], updated: [] });
      const post = env.DB.raw.prepare("SELECT picks FROM tg_posts WHERE id = ?").get(NEW.id);
      assert.equal(JSON.parse(post.picks).announce, "", "a new post has no author text, the poll does not affect that");
    });
  },
);

test(
  "poll: published — by the question text in the channel snapshot (not before «yes»), missing later than 6 h — stuck and a note to the approver",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    const ah = await as(pages, "audience-head");
    await withGo(go, async () => {
      const made = (await run("poll", await as(pages, "admin"), Q)).data.draft;
      await run("post_approve", ah, { id: made.id, verdict: "yes", rev: made.rev });
      const approvedAt = Date.parse(
        env.DB.raw.prepare("SELECT decided_at FROM tg_posts WHERE id = ?").get(made.id).decided_at,
      );
      const model = async () => (await run("post_drafts", ah)).data;
      // the channel snapshot is more than 6 h later, and the poll is not in it (another post with different text)
      state.channel = {
        fetched_at: new Date(approvedAt + STUCK_MS + H).toISOString(),
        posts: [{ id: 1, date: new Date(approvedAt + H).toISOString(), text: "другой пост", links: [] }],
      };
      assert.deepEqual((await tick(approvedAt + STUCK_MS + H)).channel.stuck, [`tg-post-stuck:${made.id}`]);
      assert.equal((await model()).decided[0].status, "stuck");
      assert.ok(notes(env).some((n) => n.ref === `tg-post-stuck:${made.id}` && n.text.includes(Q.question)));
      // a channel post with the same question but published BEFORE "yes" — not it
      state.channel.posts.push({
        id: 2,
        date: new Date(approvedAt - 10 * D).toISOString(),
        poll: { question: Q.question },
        links: [],
      });
      assert.deepEqual((await tick(approvedAt + STUCK_MS + 2 * H)).channel.published, []);
      // a poll block (poll.question) after "yes" — published
      state.channel.posts.push({
        id: 1501,
        date: new Date(approvedAt + 2 * H).toISOString(),
        poll: { question: ` ${Q.question.toUpperCase()} ` },
        links: [],
      });
      assert.deepEqual((await tick(approvedAt + STUCK_MS + 3 * H)).channel.published, [made.id]);
      const d = (await model()).decided[0];
      assert.deepEqual([d.status, d.posts], ["published", [1501]]);
      assert.deepEqual((await feed(pages)).body.posts, [], "a published poll leaves the feed");
    });
  },
);

test(
  "old tg_posts rows after the migration are kind post; the video feed is as before (title, text, links, cover)",
  { skip },
  async () => {
    const { env, tick, go, pages } = await stack();
    await tick(T0);
    env.DB.raw
      .prepare(
        "INSERT INTO tg_posts (id, title, text, links, status, by, created_at, decided_at) VALUES ('legacy', 't', 'x', '{}', 'yes', 'admin', ?, ?)",
      )
      .run(new Date(T0).toISOString(), new Date(T0).toISOString());
    assert.equal(env.DB.raw.prepare("SELECT kind FROM tg_posts WHERE id = 'legacy'").get().kind, "post");
    await withGo(go, async () => {
      assert.deepEqual(Object.keys((await feed(pages)).body.posts[0]).sort(), [
        "approved_at",
        "cover",
        "id",
        "links",
        "parse_mode",
        "text",
        "title",
      ]);
    });
  },
);

const OLD2 = {
  id: "old2222",
  title: "Второй старый",
  cover: null,
  links: { tiktok: "https://tiktok.daetotyoma.com/vtoroy", youtube: "https://youtube.daetotyoma.com/vtoroy" },
};
const ARCHIVE_BASIS = "ролик давно не выходил, пауза в канале 55 часов, просмотры выше среднего";

test(
  "post_archive: a baseline video from the archive becomes a pending draft, like a new one; a note to the approver; post_text and post_approve now see it",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    state.posts = [OLD2, OLD];
    await tick(T0);
    await withGo(go, async () => {
      assert.equal((await run("post_drafts", await as(pages, "audience-head"))).data.counts.pending, 0);
      const a = await run("post_archive", await as(pages, "site-lead"), { id: OLD.id, basis: ARCHIVE_BASIS });
      assert.equal(a.code, "tgposts.archive_denied");
      assert.match(
        (await run("post_archive", await as(pages, "audience-head"), { id: OLD.id, basis: "коротко" })).error,
        /basis/,
      );
      assert.equal(
        (await run("post_archive", await as(pages, "audience-head"), { id: "nope", basis: ARCHIVE_BASIS })).code,
        "tgposts.archive_not_recorded",
      );
      const r = await run("post_archive", await as(pages, "admin"), { id: OLD.id, basis: ARCHIVE_BASIS });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.draft.status, "pending");
      assert.equal(r.data.draft.basis, ARCHIVE_BASIS);
      assert.equal(r.data.draft.rev, revOf(r.data.draft.text));
      assert.equal(r.data.draft.text, composePost(OLD, drawPicks([], first)), "the same post as for a new video");
      const d = (await run("post_drafts", await as(pages, "audience-head"))).data;
      assert.deepEqual(
        d.drafts.map((x) => x.id),
        [OLD.id],
      );
      assert.match(
        (await run("post_archive", await as(pages, "admin"), { id: OLD.id, basis: ARCHIVE_BASIS })).error,
        /статус pending/,
      );
      // the normal path: its own line and "yes" on the new rev; into the public feed — only after "yes"
      const t = await run("post_text", await as(pages, "audience-head"), {
        id: OLD.id,
        rev: d.drafts[0].rev,
        text: "новый скетч, смотри где удобно",
        basis: BASIS,
      });
      assert.equal(t.ok, true, t.error);
      assert.deepEqual((await feed(pages)).body.posts, []);
      assert.equal(
        (
          await run("post_approve", await as(pages, "audience-head"), {
            id: OLD.id,
            verdict: "yes",
            rev: t.data.draft.rev,
          })
        ).ok,
        true,
      );
      assert.equal((await feed(pages)).body.posts[0].id, OLD.id);
    });
    const n = notes(env);
    assert.equal(n.length, 1);
    assert.ok(
      n[0].tags.includes("для-audience-head") && n[0].text.includes(OLD.id) && n[0].ref === `tg-post:${OLD.id}`,
    );
    assert.equal(ARCHIVE_PER_DAY, 1);
  },
);

test(
  "post_archive: refusals — the video is not in the feed, the link is already in the channel or in another post, a second one in a day, feeds unavailable; a rejected one does not count",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    state.posts = [OLD2, OLD];
    await tick(T0);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      // the video left the feed — nothing to build
      state.posts = [OLD2];
      assert.equal(
        (await run("post_archive", ah, { id: OLD.id, basis: ARCHIVE_BASIS })).code,
        "tgposts.archive_not_in_feed",
      );
      state.posts = [OLD2, OLD];
      // the link is already in a channel post — the video was published
      state.channel = {
        fetched_at: new Date(T0).toISOString(),
        posts: [{ id: 77, date: new Date(T0).toISOString(), links: [{ href: OLD.links.tiktok }] }],
      };
      assert.match(
        (await run("post_archive", ah, { id: OLD.id, basis: ARCHIVE_BASIS })).error,
        /уже в посте канала 77/,
      );
      // the channel snapshot is unavailable — no blind build
      state.channelStatus = 503;
      assert.equal(
        (await run("post_archive", ah, { id: OLD.id, basis: ARCHIVE_BASIS })).code,
        "tgposts.channel_down_archive_status",
      );
      state.channelStatus = 200;
      state.channel = { fetched_at: new Date(T0).toISOString(), posts: [] };
      state.postsStatus = 500;
      assert.equal(
        (await run("post_archive", ah, { id: OLD.id, basis: ARCHIVE_BASIS })).code,
        "tgposts.posts_feed_down_status",
      );
      state.postsStatus = 200;
      // the first from the archive passes, a second the same day — 429; a rejected first lifts the limit
      assert.equal((await run("post_archive", ah, { id: OLD.id, basis: ARCHIVE_BASIS })).ok, true);
      assert.match(
        (await run("post_archive", ah, { id: OLD2.id, basis: ARCHIVE_BASIS })).error,
        /не больше 1 черновика из архива в сутки/,
      );
      const [draft] = (await run("post_drafts", ah)).data.drafts;
      assert.equal(
        (await run("post_approve", ah, { id: OLD.id, verdict: "no", reason: "не подходит", rev: draft.rev })).ok,
        true,
      );
      assert.equal((await run("post_archive", ah, { id: OLD2.id, basis: ARCHIVE_BASIS })).ok, true);
      // "yes" the same day holds the limit: there is nothing to build a second baseline from, and a video built by the sweep is not from the archive
      const [d2] = (await run("post_drafts", ah)).data.drafts;
      assert.equal((await run("post_approve", ah, { id: OLD2.id, verdict: "yes", rev: d2.rev })).ok, true);
      state.posts = [NEW, OLD2, OLD];
      await tick(T0 + 2 * H);
      assert.match(
        (await run("post_archive", ah, { id: NEW.id, basis: ARCHIVE_BASIS })).error,
        /уже не из архива: статус pending/,
        "the sweep built the fresh video, it is not from the archive",
      );
      assert.match(
        (await run("post_archive", ah, { id: OLD.id, basis: ARCHIVE_BASIS })).error,
        /уже не из архива: статус no/,
      );
    });
  },
);

test(
  "post_archive: the video link is already in another pending post — refused (the same video under another id)",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    state.posts = [OLD];
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    env.DB.raw.prepare("UPDATE tg_posts SET links = ?1 WHERE id = ?2").run(JSON.stringify(NEW.links), OLD.id);
    state.posts = [NEW, { ...OLD, links: NEW.links }];
    await withGo(go, async () => {
      assert.match(
        (await run("post_archive", await as(pages, "admin"), { id: OLD.id, basis: ARCHIVE_BASIS })).error,
        new RegExp(`уже в посте ${NEW.id}`),
      );
    });
  },
);

// ---------- a text post without a video ----------
const OWN = "тёплый пост про съёмки {e3}\n\nсегодня снимали ночью, соседи не в восторге";

test(
  "post_own: audience-head and Tyoma add it; text rules as for post_text; a post without links and cover waits for «yes», goes to the feed after «yes»; the site learns of publication by the text",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    await withGo(go, async () => {
      assert.equal(
        (await run("post_own", await as(pages, "site-lead"), { text: OWN, basis: BASIS })).code,
        "tgposts.own_denied",
      );
      assert.equal(
        (await run("post_own", await as(pages, "admin"), { text: OWN, basis: "нет" })).code,
        "tgtext.basis_too_short",
      );
      assert.match(
        (await run("post_own", await as(pages, "admin"), { text: "пост 🤭", basis: BASIS })).error,
        /эмодзи/,
      );
      assert.match(
        (await run("post_own", await as(pages, "admin"), { text: "я".repeat(POST_PLAIN_LIMIT + 1), basis: BASIS }))
          .error,
        /не длиннее 1000/,
      );
      assert.match(
        (await run("post_own", await as(pages, "admin"), { text: "пост\n⬇️ ниже", basis: BASIS })).error,
        /стрелки вниз/,
      );
      assert.equal(
        env.DB.raw.prepare("SELECT COUNT(*) AS n FROM tg_posts WHERE kind = 'text'").get().n,
        0,
        "refusals wrote nothing",
      );
      const made = await run("post_own", await as(pages, "admin"), { text: OWN, basis: BASIS });
      assert.equal(made.ok, true, made.error);
      const draft = made.data.draft;
      assert.match(draft.id, /^own-[0-9a-f]{8}$/);
      assert.deepEqual(
        [draft.kind, draft.status, draft.title, draft.links, draft.cover],
        ["text", "pending", draft.title, {}, null],
      );
      assert.ok(draft.text.includes("<tg-emoji") && draft.plain.includes("соседи не в восторге"));
      assert.deepEqual((await feed(pages)).body.posts, [], "a pending post does not get into the feed");
      assert.equal(notes(env).filter((x) => x.ref === `tg-post:${draft.id}`).length, 1, "a note to the approver");
      // №705: a waiting personal post is editable by the same rules as post_own, on the rev read
      const edited = await run("post_text", await as(pages, "audience-head"), {
        id: draft.id,
        rev: draft.rev,
        text: "new title\n\nnew body",
        basis: BASIS,
      });
      assert.equal(edited.ok, true, edited.error);
      assert.notEqual(edited.data.draft.rev, draft.rev);
      assert.equal(edited.data.draft.title, "new title");
      assert.equal(edited.data.reopened, undefined, "a pending post is not reopened");
      Object.assign(draft, edited.data.draft);
      assert.match(
        (await run("post_own", await as(pages, "audience-head"), { text: "ещё один", basis: BASIS })).error,
        /не больше 1 текстового поста в сутки/,
      );
      const early = await run("post_approve", await as(pages, "audience-head"), {
        id: draft.id,
        verdict: "yes",
        rev: draft.rev,
      });
      assert.equal(early.code, "posts.window_required", "№705: a personal post needs a publish_at at least 2 h ahead");
      const yes = await run("post_approve", await as(pages, "audience-head"), {
        id: draft.id,
        verdict: "yes",
        rev: draft.rev,
        publish_at: "2026-12-02T20:00:00Z",
      });
      assert.equal(yes.ok, true, yes.error);
      state.now = T0 + 5 * H; // the time has come: the post goes into the feed
      const [item] = (await feed(pages)).body.posts;
      assert.deepEqual([item.id, item.text, item.links, item.cover], [draft.id, draft.text, {}, null]);
      // the check: a channel post with the same text (emoji and spaces differ in the snapshot) — published
      state.channel = {
        fetched_at: new Date(T0 + 5 * H).toISOString(),
        posts: [
          {
            id: 77,
            date: new Date(Date.now() + H).toISOString(),
            text: "New title 🫠\n\nNew body",
            links: [],
          },
        ],
      };
      await tick(T0 + 5 * H);
      const row = env.DB.raw.prepare("SELECT published_at, channel_posts FROM tg_posts WHERE id = ?").get(draft.id);
      assert.ok(row.published_at);
      assert.equal(row.channel_posts, "[77]");
      assert.deepEqual((await feed(pages)).body.posts, [], "the published post left the feed");
    });
  },
);

test(
  "post_own with draft_msg_id: the @draft_tg message id reaches the feed as draft { chat, msg_id } (№627); without the id there is no field",
  { skip },
  async () => {
    const { env, state, tick, go, pages } = await stack();
    await tick(T0);
    const { createTextPost } = await import("../workers/go/src/tgposts.mjs");
    const bad = await createTextPost(
      env,
      { actor_id: "admin", text: OWN, basis: BASIS, draft_msg_id: "x" },
      { now: T0 },
    );
    assert.equal(bad.error, "tgposts.draft_msg_invalid");
    const made = await createTextPost(
      env,
      { actor_id: "admin", text: OWN, basis: BASIS, draft_msg_id: 41 },
      { now: T0 },
    );
    assert.equal(made.status, 201, made.error);
    assert.deepEqual(made.draft.draft, { chat: "draft_tg", msg_id: 41 });
    await withGo(go, async () => {
      const yes = await run("post_approve", await as(pages, "audience-head"), {
        id: made.draft.id,
        verdict: "yes",
        rev: made.draft.rev,
        publish_at: "2026-12-02T20:00:00Z",
      });
      assert.equal(yes.ok, true, yes.error);
      state.now = T0 + 5 * H;
      assert.deepEqual((await feed(pages)).body.posts[0].draft, { chat: "draft_tg", msg_id: 41 });
    });
  },
);

test(
  "post_text: running time is refused, words of the video title pass — even without a transcript (№599, Tyoma's decision 10.12)",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const [draft] = (await run("post_drafts", ah)).data.drafts;
      const bad = await run("post_text", ah, {
        id: NEW.id,
        rev: draft.rev,
        text: "НОВЫЙ СКЕТЧ, 60 СЕКУНД",
        basis: BASIS,
      });
      assert.equal(bad.ok, false);
      assert.match(bad.error, /длину ролика в тексте не пишем \(60 секунд\)/);
      // words of the title («Кот», «пылесос») are allowed: Tyoma himself named the video, this is not a retelling
      const good = await run("post_text", ah, {
        id: NEW.id,
        rev: draft.rev,
        text: "КОТ И ПЫЛЕСОС УЖЕ ТУТ\nСмотрите, где удобно",
        basis: BASIS,
      });
      assert.equal(good.ok, true, good.error);
    });
  },
);

test(
  "markPublishedNow: an approved post in the channel snapshot is marked published at once, without a sweep; not in the snapshot — the row stays as it was",
  { skip },
  async () => {
    const { markPublishedNow } = await import("../workers/go/src/tgposts.mjs");
    const { env } = await stack();
    const row = {
      id: "p1",
      status: "yes",
      kind: "post",
      published_at: null,
      decided_at: new Date(T0).toISOString(),
      links: JSON.stringify({ tiktok: "https://tiktok.daetotyoma.com/kot" }),
    };
    await env.DB.prepare(
      "INSERT INTO tg_posts (id, title, text, links, status, created_at, decided_at, kind) VALUES (?1, 'Кот', 'Кот', ?2, 'yes', ?3, ?3, 'post')",
    )
      .bind(row.id, row.links, row.decided_at)
      .run();
    const snap = (posts) => async () =>
      new Response(JSON.stringify({ fetched_at: new Date(T0 + H).toISOString(), posts }));
    const miss = await markPublishedNow(env, row, { fetchFn: snap([]) });
    assert.equal(miss.published_at, null, "the post is not in the snapshot — not published");
    const hit = await markPublishedNow(env, row, {
      fetchFn: snap([
        { id: 1186, date: "2026-12-10T18:09:00Z", text: "x", links: [{ href: "https://tiktok.daetotyoma.com/kot" }] },
      ]),
    });
    assert.equal(hit.published_at, "2026-12-10T18:09:00Z");
    assert.deepEqual(JSON.parse(hit.channel_posts), [1186]);
    const saved = await env.DB.prepare("SELECT published_at, channel_posts FROM tg_posts WHERE id = ?1")
      .bind(row.id)
      .first();
    assert.equal(saved.published_at, "2026-12-10T18:09:00Z", "the mark is written to the database");
    assert.equal(
      (
        await markPublishedNow(env, row, {
          fetchFn: async () => {
            throw new Error("network");
          },
        })
      ).published_at,
      null,
      "snapshot unavailable — the row stays as it was",
    );
  },
);

test(
  "post_text: the role places the links itself — «[label](address)»; only short links of this video, foreign and raw addresses are refused (Tyoma's decision 10.12)",
  { skip },
  async () => {
    const { state, tick, go, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const [draft] = (await run("post_drafts", ah)).data.drafts;
      const { tiktok, youtube } = NEW.links;
      const text = `КОТ УЖЕ ТУТ\n\nСмотреть: [TikTok](${tiktok}) · [YouTube](${youtube})\n\nкто так же?`;
      const done = await run("post_text", ah, { id: NEW.id, rev: draft.rev, text, basis: BASIS });
      assert.equal(done.ok, true, done.error);
      assert.equal(
        done.data.draft.text,
        `КОТ УЖЕ ТУТ\n\nСмотреть: <a href="${tiktok}">TikTok</a> · <a href="${youtube}">YouTube</a>\n\nкто так же?`,
        "the label is words, the address hidden; the site added nothing extra",
      );
      assert.match(done.data.draft.plain, /Смотреть: TikTok · YouTube/);
      const bad = await run("post_text", ah, {
        id: NEW.id,
        rev: done.data.draft.rev,
        text: "КОТ\n[тут](https://evil.example/x) и https://t.me/other",
        basis: BASIS,
      });
      assert.equal(bad.ok, false);
      assert.match(bad.error, /https:\/\/evil\.example\/x — не из ссылок этого ролика/);
      assert.match(bad.error, /https:\/\/t\.me\/other — не из ссылок этого ролика/);
      // link addresses do not count toward the character limit: the reader sees the captions
      const wide = `${"я".repeat(AUTHOR_TEXT_LIMIT - 20)}\n[TikTok](${tiktok}) [YouTube](${youtube})`;
      assert.equal(
        (await run("post_text", ah, { id: NEW.id, rev: done.data.draft.rev, text: wide, basis: BASIS })).ok,
        true,
      );
    });
  },
);

test("composePost: no author text — a template from the title and the links line; with it — exactly that text", () => {
  const links = { tiktok: "https://tiktok.daetotyoma.com/kot" };
  assert.equal(
    composePost({ title: "Кот", links }, { announce: "" }),
    'Кот\n\n<a href="https://tiktok.daetotyoma.com/kot">Смотреть видео</a>',
  );
  assert.equal(composePost({ title: "Кот", links }, { announce: "КОТ\nтело" }), "КОТ\nтело");
});

test("the refusal «only {first} or {second}»: every list of deciders has exactly two roles — the catalog phrase is for two", () => {
  for (const list of [POST_APPROVERS, POLL_CREATORS, TEXT_CREATORS, DRAFT_APPROVERS])
    assert.equal(list.length, 2, list.join());
});

test(
  "approval gate: a video Tyoma already announced in the channel an hour ago is refused with «yes» by its own link record, not by text; an unreadable page does not block",
  { skip },
  async () => {
    const { env, state, tick, pages } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    const draft = (await postsModel(env, T0 + 2 * H)).drafts.find((p) => p.id === NEW.id);
    // two link names of one video: the issued one (in the draft) and a hash alias (in Tyoma's own post)
    const sources = { kot: "youtube:abc", hpm4ehm: "youtube:abc", staryy: "youtube:old" };
    const sourceOf = async (href) => sources[new URL(href).pathname.slice(1)] ?? null;
    const page = (hrefs) => hrefs.map((h) => `<a href="${h}">x</a>`).join("");
    const reply =
      (body, status = 200) =>
      async () =>
        new Response(body, { status });
    const approve = (fetchFn) =>
      decide(env, { actor_id: "admin", id: NEW.id, verdict: "yes", rev: draft.rev }, T0 + 2 * H, { sourceOf, fetchFn });

    const same = await approve(reply(page(["https://youtube.daetotyoma.com/hpm4ehm"])));
    assert.equal(same.status, 409);
    assert.equal(same.error, "tgposts.duplicate_in_channel");
    assert.equal(same.params.source, "youtube:abc");
    assert.equal(
      (await approve(reply(page(["https://youtube.daetotyoma.com/staryy", "https://example.com/kot"])))).status,
      201,
      "another video and a foreign host are no duplicate",
    );
    void pages;
  },
);

test("approval gate: an unreadable channel page leaves the decision to the draft", { skip }, async () => {
  const env = await migratedEnv();
  assert.equal(
    await announcedByHand('<a href="https://youtube.daetotyoma.com/kot">x</a>', {
      sourceOf: async () => "youtube:abc",
      fetchFn: async () => new Response("", { status: 503 }),
    }),
    null,
  );
  assert.equal(
    await announcedByHand("", {
      sourceOf: async () => null,
      fetchFn: async () => {
        throw new Error("must not be called");
      },
    }),
    null,
  );
  assert.deepEqual(
    shortHrefs('<a href="https://x.test/a">a</a><a href="https://tiktok.daetotyoma.com/q?a=1&amp;b=2">b</a>'),
    ["https://tiktok.daetotyoma.com/q?a=1&b=2"],
  );
});
