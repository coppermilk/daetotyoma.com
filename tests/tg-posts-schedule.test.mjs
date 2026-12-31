// Channel post publish time: publish_at in post_own, post_approve and post_text, the userbot feed, the daily limit by Vienna,
// post_drafts with status scheduled, post_revoke of a scheduled one. The main set of channel posts — tg-posts.test.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PUBLISH_AHEAD_DAYS, parsePublishAt } from "../shared/schedule.mjs";
import { viennaDay } from "../shared/days.mjs";
import { refusalPhrase, say } from "../shared/phrases/refusals.mjs";
import { handleTgPosts, tgPostsTick, STUCK_MS, FEED_LIMIT, EDITED_MATCH_MS } from "../workers/go/src/tgposts.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const H = 3_600_000,
  DAY = 24 * H,
  T0 = Date.parse("2026-12-02T16:30:00Z"); // 17:30 in Vienna, winter (UTC+1)
const BASIS = "образец — пост 1170 канала; короче худших по просмотрам; транскрипта нет";
const OWN = "тёплый пост про съёмки {e3}\n\nсегодня снимали ночью, соседи не в восторге";
const NEW = {
  id: "n23x885",
  title: "Кот",
  cover: null,
  links: { tiktok: "https://tiktok.daetotyoma.com/kot", youtube: "https://youtube.daetotyoma.com/kot" },
};
const OLD = { id: "old1111", title: "Старый ролик", cover: null, links: { tiktok: "https://tiktok.daetotyoma.com/s" } };
const first = () => 0;

async function stack() {
  const env = await migratedEnv();
  const state = {
    posts: [OLD],
    channel: { fetched_at: new Date(T0).toISOString(), posts: [] },
    channelStatus: 200,
    now: T0 + H,
    drafts: null, // messages of the @draft_tg file as the site command sees them
  };
  const fetchFn = async (url) =>
    String(url).endsWith("/posts.json")
      ? new Response(JSON.stringify({ posts: state.posts }), { status: 200 })
      : new Response(JSON.stringify(state.channel), { status: state.channelStatus });
  const go = async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/inbox/tg-drafts")
      return new Response(
        JSON.stringify({
          history: state.drafts
            ? [{ received_at: new Date(T0).toISOString(), body: { generated_at: null, messages: state.drafts } }]
            : [],
        }),
        { status: 200 },
      );
    return url.pathname === "/api/tg-posts"
      ? handleTgPosts(req, env, url, { fetchFn, now: state.now, rng: first })
      : new Response('{"error":"not found"}', { status: 404 });
  };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const tick = (now) => tgPostsTick(env, { fetchFn, now, rng: first });
  return { env, state, go, pages, tick };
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
  return r.json();
};
const drafts = async (pages) => (await run("post_drafts", await as(pages, "admin"))).data;
const own = async (pages, publish_at) =>
  run("post_own", await as(pages, "audience-head"), { text: OWN, basis: BASIS, ...(publish_at ? { publish_at } : {}) });
/** A personal post: put it and approve it (with publish_at in post_approve if given there). */
async function approvedOwn(pages, at) {
  const made = await own(pages, at);
  assert.equal(made.ok, true, made.error);
  const { id, rev } = made.data.draft;
  const ok = await run("post_approve", await as(pages, "audience-head"), { id, verdict: "yes", rev });
  assert.equal(ok.ok, true, ok.error);
  return id;
}

/** A video post (kind post, no window rule): the site feed brings NEW, the sweep builds it, audience-head says "yes" (publish_at if given). */
async function approvedVideo({ state, tick, pages }, at) {
  await tick(state.now); // the first pass only records the baseline
  state.posts = [NEW, OLD];
  await tick(state.now);
  const [draft] = (await drafts(pages)).drafts;
  const ok = await run("post_approve", await as(pages, "audience-head"), {
    id: draft.id,
    verdict: "yes",
    rev: draft.rev,
    ...(at ? { publish_at: at } : {}),
  });
  assert.equal(ok.ok, true, ok.error);
  return draft.id;
}

// ---------- parsing publish_at ----------

test("publish_at: empty — no timed publication; Vienna time in winter (UTC+1) and summer (UTC+2) → UTC; with a zone — as is", () => {
  for (const empty of [undefined, null, ""]) assert.deepEqual(parsePublishAt(empty, T0), { at: null });
  assert.deepEqual(parsePublishAt("2026-12-20T18:00", T0), { at: "2026-12-20T17:00:00.000Z" });
  assert.deepEqual(parsePublishAt("2026-12-20 18:00", T0), { at: "2026-12-20T17:00:00.000Z" }, "a space instead of T");
  assert.deepEqual(parsePublishAt("  2026-12-20T18:00:30 ", T0), { at: "2026-12-20T17:00:30.000Z" }, "seconds");
  assert.deepEqual(parsePublishAt("2027-05-20T18:00", T0), { at: "2027-05-20T16:00:00.000Z" }, "summer time");
  assert.deepEqual(parsePublishAt("2026-12-20T17:00:00Z", T0), { at: "2026-12-20T17:00:00.000Z" });
  assert.deepEqual(parsePublishAt("2026-12-20T18:00:00+01:00", T0), { at: "2026-12-20T17:00:00.000Z" });
});

test("publish_at: not a date, a non-existent day, 25 o'clock, not a string — refused as invalid", () => {
  for (const bad of [
    "завтра",
    "2026-12-20",
    "2026-12-20T18",
    "2026-13-20T18:00",
    "2026-02-30T18:00",
    "2026-12-20T25:00",
    "2026-12-20T18:60",
    "2026-12-20T18:00+0100x",
    "20.12.2026 18:00",
    5,
    {},
  ])
    assert.deepEqual(parsePublishAt(bad, T0), { error: "posts.publish_at_invalid", params: {} }, String(bad));
});

test("publish_at: bounds — «now» is allowed, a millisecond earlier is not; 180 days is allowed, a millisecond more is not", () => {
  const now = Date.parse("2026-12-20T17:00:00.000Z");
  assert.equal(parsePublishAt("2026-12-20T17:00:00Z", now).at, "2026-12-20T17:00:00.000Z");
  assert.equal(parsePublishAt("2026-12-20T16:59:59.999Z", now).error, "posts.publish_at_past");
  // Vienna wall time at the same boundary: 18:00 in Vienna is 17:00Z
  assert.equal(parsePublishAt("2026-12-20T18:00", now).at, "2026-12-20T17:00:00.000Z");
  assert.equal(parsePublishAt("2026-12-20T17:59", now).error, "posts.publish_at_past", "17:59 in Vienna is 16:59Z");
  assert.equal(parsePublishAt("2026-12-20T18:00", now + 1).error, "posts.publish_at_past");
  const last = now + PUBLISH_AHEAD_DAYS * DAY;
  assert.equal(PUBLISH_AHEAD_DAYS, 180);
  assert.equal(parsePublishAt(new Date(last).toISOString(), now).at, new Date(last).toISOString());
  const far = parsePublishAt(new Date(last + 1).toISOString(), now);
  assert.equal(far.error, "posts.publish_at_far");
  assert.deepEqual(far.params, { days: 180, until: "2027-06-18" });
  // Vienna wall time at the same boundary: 180 days from 17:00Z 20.12.2026 is 18.06.2027 17:00Z, which is 19:00 in Vienna (summer)
  assert.equal(parsePublishAt("2027-06-18T19:00", now).at, "2027-06-18T17:00:00.000Z");
  assert.equal(parsePublishAt("2027-06-18T19:01", now).error, "posts.publish_at_far");
});

test("publish_at: clock changes — in autumn the hour that happens twice takes the first, the spring hour does not exist", () => {
  const now = Date.parse("2026-10-01T00:00:00Z");
  assert.equal(
    parsePublishAt("2026-10-25T02:30", now).at,
    "2026-10-25T00:30:00.000Z",
    "02:30 happened twice: the first is summer time",
  );
  assert.equal(parsePublishAt("2026-10-25T03:30", now).at, "2026-10-25T02:30:00.000Z");
  assert.deepEqual(parsePublishAt("2027-03-28T02:30", Date.parse("2027-03-01T00:00:00Z")), {
    error: "posts.publish_at_gap",
    params: { time: "2027-03-28T02:30" },
  });
  assert.equal(parsePublishAt("2027-03-28T03:30", Date.parse("2027-03-01T00:00:00Z")).at, "2027-03-28T01:30:00.000Z");
});

test("the publication day is by Vienna, not UTC: 00:30 Vienna is still yesterday in UTC, 23:30 Vienna is already today", () => {
  assert.equal(viennaDay("2026-12-09T23:30:00.000Z"), "2026-12-10");
  assert.equal(viennaDay("2026-12-10T22:30:00.000Z"), "2026-12-10");
  assert.equal(viennaDay("2026-12-10T23:30:00.000Z"), "2026-12-11");
  assert.equal(viennaDay("2027-06-18T21:59:00.000Z"), "2027-06-18", "in summer Vienna is +2");
  assert.equal(viennaDay("2027-06-18T22:00:00.000Z"), "2027-06-19");
});

test("publish_at refusal phrases: every code has a phrase with the same parameters", () => {
  assert.match(refusalPhrase("posts.publish_at_invalid"), /ГГГГ-ММ-ДД/);
  assert.match(refusalPhrase("posts.publish_at_past"), /уже прошло/);
  assert.match(refusalPhrase("posts.publish_at_far", { days: 180, until: "2027-06-18" }), /180 дней.*2027-06-18/);
  assert.match(refusalPhrase("posts.publish_at_gap", { time: "2027-03-28T02:30" }), /2027-03-28T02:30/);
  assert.match(
    refusalPhrase("posts.day_taken", { max: 1, day: "2026-12-20", id: "own-1" }),
    /1 текстового.*2026-12-20.*own-1/,
  );
});

// ---------- post_own and the daily limit ----------

test(
  "post_own with publish_at: UTC in the database, publish_at in post_drafts; broken, past and further than 180 days are refused in words; without the field — as before",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const made = await own(pages, "2026-12-20T18:00");
      assert.equal(made.ok, true, made.error);
      assert.equal(made.data.draft.publish_at, "2026-12-20T17:00:00.000Z");
      assert.equal(
        env.DB.raw.prepare("SELECT publish_at FROM tg_posts WHERE id = ?").get(made.data.draft.id).publish_at,
        "2026-12-20T17:00:00.000Z",
      );
      assert.match(made.summary, /не раньше 2026-12-20T17:00:00.000Z/);
      assert.equal((await drafts(pages)).drafts[0].publish_at, "2026-12-20T17:00:00.000Z");
      assert.equal((await own(pages, "послезавтра")).code, "posts.publish_at_invalid");
      assert.equal((await own(pages, "2026-12-02T10:00")).code, "posts.publish_at_past");
      assert.match(
        (await own(pages, "2027-12-20T18:00")).error,
        /не дальше 180 дней вперёд \(до 2027-0[56]-\d\d по Вене\)/,
      );
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 1, "refusals add nothing");
    });
    const plain = await stack();
    await withGo(plain.go, async () => {
      const r = await own(plain.pages);
      assert.equal(r.ok, true, r.error);
      assert.equal("publish_at" in r.data.draft, false, "without the field the answer is as before");
      assert.equal(plain.env.DB.raw.prepare("SELECT publish_at FROM tg_posts").get().publish_at, null);
    });
  },
);

test(
  "the «1 own post a day» limit by publication day: with the first in the queue a second for another day is added, for the same day — 429",
  { skip },
  async () => {
    const { go, pages } = await stack();
    await withGo(go, async () => {
      const a = await own(pages, "2026-12-20T18:00");
      assert.equal(a.ok, true, a.error);
      const b = await own(pages, "2026-12-23T18:00");
      assert.equal(b.ok, true, "the second for another day, with the first waiting");
      const c = await own(pages, "2026-12-20T09:00");
      assert.equal(c.ok, false);
      assert.match(c.error, /не больше 1 текстового поста в сутки: на 2026-12-20 \(по Вене\) уже стоит own-/);
      assert.equal((await drafts(pages)).counts.pending, 2);
      // a rejected post frees the day
      const rev = (await drafts(pages)).drafts.find((d) => d.publish_at.startsWith("2026-12-20")).rev;
      const id = (await drafts(pages)).drafts.find((d) => d.publish_at.startsWith("2026-12-20")).id;
      await run("post_approve", await as(pages, "admin"), { id, verdict: "no", reason: "changed our minds", rev });
      assert.equal((await own(pages, "2026-12-20T09:00")).ok, true);
    });
  },
);

test(
  "the limit is counted by Vienna, not UTC: 00:30 and 23:30 Vienna of one day are one place, 23:30 and 00:30 of neighbouring days are two",
  { skip },
  async () => {
    const { go, pages } = await stack();
    await withGo(go, async () => {
      // 11.12 00:30 Vienna = 10.12 23:30Z; 11.12 23:30 Vienna = 11.12 22:30Z — different UTC days, one Vienna day
      assert.equal((await own(pages, "2026-12-11T00:30")).ok, true);
      assert.equal((await own(pages, "2026-12-11T23:30")).status ?? (await own(pages, "2026-12-11T23:30")).ok, false);
      // 11.12 23:30 Vienna = 22:30Z and 12.12 00:30 Vienna = 23:30Z — one UTC day, two Vienna days
      assert.equal((await own(pages, "2026-12-12T00:30")).ok, true);
      assert.equal((await own(pages, "2026-12-11T23:30")).ok, false, "11.12 is taken by the first post");
      assert.equal((await own(pages, "2026-12-12T23:30")).ok, false, "12.12 is taken");
      assert.equal((await own(pages, "2026-12-13T00:00")).ok, true);
    });
  },
);

test(
  "without publish_at the limit is as before: a day from creation; a post scheduled for today takes today's «at once», one scheduled for another day does not",
  { skip },
  async () => {
    const { go, pages, state } = await stack();
    await withGo(go, async () => {
      assert.equal((await own(pages, "2026-12-20T18:00")).ok, true, "scheduled for another day");
      const now = await own(pages);
      assert.equal(now.ok, true, "«at once» is not taken by a plan for another day");
      const again = await own(pages);
      assert.equal(again.ok, false);
      assert.match(again.error, /не больше 1 текстового поста в сутки: сегодня уже own-/);
      // a day later "now" is allowed again (two days later: "now" is not allowed on a Vienna Thursday)
      state.now += 2 * DAY + H;
      assert.equal((await own(pages)).ok, true);
    });
    const today = await stack();
    await withGo(today.go, async () => {
      assert.equal((await own(today.pages, "2026-12-02T21:00")).ok, true, "this evening Vienna time");
      const r = await own(today.pages);
      assert.equal(r.ok, false, "a post scheduled for today takes «at once» too");
      assert.match(r.error, /сегодня уже own-/);
    });
  },
);

// ---------- the feed, status scheduled, the feed does not break ----------

test(
  "«yes» with publish_at: until the time comes — status scheduled, not in the feed; when it comes — in the feed with publish_at, the feed version is the same",
  { skip },
  async () => {
    const { go, pages, state } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00"); // 17:00Z
      assert.deepEqual((await feed(pages)).posts, [], "the time has not come");
      const d = await drafts(pages);
      assert.equal(d.decided[0].status, "scheduled");
      assert.equal(d.decided[0].publish_at, "2026-12-05T17:00:00.000Z");
      assert.deepEqual([d.counts.waiting, d.counts.scheduled, d.counts.stuck], [1, 1, 0]);
      assert.match((await run("post_drafts", await as(pages, "admin"))).summary, /ждут даты: 1/);
      assert.deepEqual((await run("post_drafts", await as(pages, "admin"), { feed: true })).data.posts, []);
      state.now = Date.parse("2026-12-05T16:59:59.999Z");
      assert.deepEqual((await feed(pages)).posts, [], "a millisecond before the time");
      state.now = Date.parse("2026-12-05T17:00:00.000Z");
      const f = await feed(pages);
      assert.equal(f.version, 2);
      assert.deepEqual(
        f.posts.map((p) => [p.id, p.publish_at, p.links, p.cover]),
        [[id, "2026-12-05T17:00:00.000Z", {}, null]],
        "exactly at the set moment the post is given out, with publish_at in the item",
      );
      assert.equal((await drafts(pages)).decided[0].status, "yes", "the time has come — an ordinary «yes»");
    });
  },
);

test(
  "the feed lists a post planned ahead under scheduled until its hour, then under posts; no plan — no key (task 784)",
  { skip },
  async () => {
    const { go, pages, state } = await stack();
    await withGo(go, async () => {
      assert.equal("scheduled" in (await feed(pages)), false, "nothing planned: the feed is as it was");
      const id = await approvedOwn(pages, "2026-12-05T18:00"); // 17:00Z
      const f = await feed(pages);
      assert.deepEqual(f.posts, []);
      assert.deepEqual(
        f.scheduled.map((p) => [p.id, p.publish_at]),
        [[id, "2026-12-05T17:00:00.000Z"]],
      );
      state.now = Date.parse("2026-12-05T17:00:00.000Z");
      const due = await feed(pages);
      assert.deepEqual(
        due.posts.map((p) => p.id),
        [id],
      );
      assert.equal("scheduled" in due, false, "the hour came: the post moved to posts");
    });
  },
);

test("a withdrawn post leaves the planned list at once (task 784)", { skip }, async () => {
  const { go, pages } = await stack();
  await withGo(go, async () => {
    const id = await approvedOwn(pages, "2026-12-05T18:00");
    assert.equal((await feed(pages)).scheduled.length, 1);
    await run("post_revoke", await as(pages, "admin"), { id, reason: "changed our minds" });
    assert.equal("scheduled" in (await feed(pages)), false);
  });
});

test("a post without publish_at is in the feed as before: an item without the publish_at field", { skip }, async () => {
  const st = await stack();
  const { go, pages } = st;
  await withGo(go, async () => {
    const id = await approvedVideo(st);
    const f = await feed(pages);
    assert.deepEqual(
      f.posts.map((p) => [p.id, "publish_at" in p]),
      [[id, false]],
    );
    assert.equal((await drafts(pages)).counts.scheduled, undefined);
  });
});

test(
  "scheduled posts do not take the feed window: FEED_LIMIT posts with a future time do not block an ordinary «yes»",
  { skip },
  async () => {
    const st = await stack();
    const { env, go, pages } = st;
    await withGo(go, async () => {
      for (let i = 0; i < FEED_LIMIT + 5; i++)
        env.DB.raw
          .prepare(
            "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at, decided_at, kind, publish_at) VALUES (?1, 't', 't', '{}', NULL, '{}', 'yes', ?2, ?2, 'text', ?3)",
          )
          .run(`own-p${i}`, new Date(T0).toISOString(), new Date(T0 + (i + 2) * DAY).toISOString());
      const now = await approvedVideo(st);
      assert.deepEqual(
        (await feed(pages)).posts.map((p) => p.id),
        [now],
      );
      const d = await drafts(pages);
      assert.equal(
        d.counts.scheduled,
        FEED_LIMIT + 5,
        "all scheduled posts are visible in post_drafts, not only the latest decisions",
      );
    });
  },
);

// ---------- post_approve and post_text ----------

test(
  "post_approve: publish_at only with yes; overrides the one set at post_own; broken — 400 and the post keeps waiting",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const made = await own(pages, "2026-12-20T18:00");
      const { id, rev } = made.data.draft;
      const ah = await as(pages, "audience-head");
      const no = await run("post_approve", ah, { id, verdict: "no", reason: "нет", publish_at: "2026-12-23T18:00" });
      assert.equal(no.code, "posts.publish_at_needs_yes");
      assert.equal(
        (await run("post_approve", ah, { id, verdict: "yes", rev, publish_at: "вчера" })).code,
        "posts.publish_at_invalid",
      );
      assert.equal(
        (await run("post_approve", ah, { id, verdict: "yes", rev, publish_at: "2026-12-02T10:00" })).code,
        "posts.publish_at_past",
      );
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?").get(id).status, "pending");
      const ok = await run("post_approve", ah, { id, verdict: "yes", rev, publish_at: "2026-12-22T09:30" });
      assert.equal(ok.ok, true, ok.error);
      assert.equal(ok.data.review.publish_at, "2026-12-22T08:30:00.000Z", "overrode 20.12");
      assert.equal(ok.data.review.status, "scheduled");
      assert.match(ok.summary, /не раньше 2026-12-22T08:30:00.000Z/);
      // "yes" without the field takes what was set at post_own
      const second = await approvedOwn(pages, "2026-12-30T10:00");
      assert.equal(
        env.DB.raw.prepare("SELECT publish_at FROM tg_posts WHERE id = ?").get(second).publish_at,
        "2026-12-30T09:00:00.000Z",
      );
    });
  },
);

test(
  "post_approve of a video post without publish_at and none set before — «yes» as before: status yes, the post is in the feed at once",
  { skip },
  async () => {
    const st = await stack();
    await withGo(st.go, async () => {
      const id = await approvedVideo(st);
      assert.equal((await drafts(st.pages)).decided.find((d) => d.id === id).status, "yes");
      assert.deepEqual(
        (await feed(st.pages)).posts.map((p) => p.id),
        [id],
      );
    });
  },
);

test(
  "post_text of a video post: publish_at goes into the row, an empty field leaves it alone, broken — 400; «yes» gives the post out not earlier",
  { skip },
  async () => {
    const { env, state, go, pages, tick } = await stack();
    await tick(T0);
    state.posts = [NEW, OLD];
    await tick(T0 + H);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const [draft] = (await drafts(pages)).drafts;
      const text = `новый скетч про кота\n\nСмотреть: [TikTok](${NEW.links.tiktok})`;
      assert.equal(
        (await run("post_text", ah, { id: NEW.id, rev: draft.rev, text, basis: BASIS, publish_at: "2027-12-20T18:00" }))
          .code,
        "posts.publish_at_far",
      );
      const set = await run("post_text", ah, {
        id: NEW.id,
        rev: draft.rev,
        text,
        basis: BASIS,
        publish_at: "2026-12-08T17:00",
      });
      assert.equal(set.ok, true, set.error);
      assert.equal(set.data.draft.publish_at, "2026-12-08T16:00:00.000Z");
      const again = await run("post_text", ah, {
        id: NEW.id,
        rev: set.data.draft.rev,
        text: `${text}\nещё`,
        basis: BASIS,
      });
      assert.equal(again.ok, true, again.error);
      assert.equal(again.data.draft.publish_at, "2026-12-08T16:00:00.000Z", "without the field the time is kept");
      await run("post_approve", ah, { id: NEW.id, verdict: "yes", rev: again.data.draft.rev });
      assert.deepEqual((await feed(pages)).posts, []);
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?").get(NEW.id).status, "yes");
      state.now = Date.parse("2026-12-08T16:00:00Z");
      const f = await feed(pages);
      assert.deepEqual(
        f.posts.map((p) => [p.id, p.publish_at, p.links]),
        [[NEW.id, "2026-12-08T16:00:00.000Z", NEW.links]],
      );
    });
  },
);

// ---------- post_revoke ----------

test(
  "post_revoke of a scheduled post: no channel snapshot needed, the post goes to «no» and will not be published; after the time — by the old rules",
  { skip },
  async () => {
    const { go, pages, state } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-20T18:00");
      state.channelStatus = 500; // the channel snapshot is unavailable — this used to be 502
      const r = await run("post_revoke", await as(pages, "audience-head"), { id, reason: "план сменился" });
      assert.equal(r.ok, true, r.error);
      assert.deepEqual([r.data.review.status, r.data.review.verdict], ["no", "revoked"]);
      assert.deepEqual((await feed(pages)).posts, []);
      state.now = Date.parse("2026-12-20T17:00:00Z");
      assert.deepEqual((await feed(pages)).posts, [], "the time has come, but «yes» was withdrawn");
      // a post whose time has come needs the snapshot as before
      state.now = T0 + H;
      const id2 = await approvedOwn(pages, "2026-12-23T18:00");
      state.now = Date.parse("2026-12-23T17:30:00Z");
      assert.equal(
        (await run("post_revoke", await as(pages, "audience-head"), { id: id2, reason: "поздно" })).code,
        "tgposts.channel_down_revoke_status",
      );
    });
  },
);

// ---------- checking against the channel ----------

test(
  "«not published» counts from the publication time, not from «yes»: a post scheduled weeks ahead is not a failure",
  { skip },
  async () => {
    const { env, go, pages, tick } = await stack();
    await tick(T0);
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-11T18:00"); // 17:00Z, "yes" on 02.12
      const at = Date.parse("2026-12-11T17:00:00Z");
      // the channel snapshot was taken a week after "yes" but before the publish time — the post waits for its date, it is not "not published"
      const early = { fetched_at: new Date(at - H).toISOString(), posts: [] };
      const fetchFn = async () => new Response(JSON.stringify(early));
      await tgPostsTick(env, { fetchFn, now: at - H, rng: first });
      assert.equal(env.DB.raw.prepare("SELECT stuck_at FROM tg_posts WHERE id = ?").get(id).stuck_at, null);
      // after the publish time the userbot is silent longer than STUCK_MS — now it is "not published"
      const late = { fetched_at: new Date(at + STUCK_MS + 60_000).toISOString(), posts: [] };
      await tgPostsTick(env, {
        fetchFn: async () => new Response(JSON.stringify(late)),
        now: at + STUCK_MS + 2 * 60_000,
        rng: first,
      });
      assert.equal(env.DB.raw.prepare("SELECT stuck_at FROM tg_posts WHERE id = ?").get(id).stuck_at, late.fetched_at);
      assert.equal((await drafts(pages)).decided[0].status, "stuck");
    });
  },
);

test(
  "a scheduled post is not checked against the channel as unpublished: a published text before the publication time does not count",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-20T18:00");
      const channel = {
        fetched_at: new Date(T0 + 2 * H).toISOString(),
        posts: [{ id: 7, date: "2026-12-03T18:00:00Z", text: OWN }],
      };
      await tgPostsTick(env, {
        fetchFn: async () => new Response(JSON.stringify(channel)),
        now: T0 + 2 * H,
        rng: first,
      });
      assert.equal(env.DB.raw.prepare("SELECT published_at FROM tg_posts WHERE id = ?").get(id).published_at, null);
    });
  },
);

test("№641: the descriptions of post_own, post_text, post_approve, post_drafts and post_revoke teach how to set publish_at", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  for (const name of ["post_own", "post_text", "post_approve", "post_drafts", "post_revoke"]) {
    const d = COMMANDS.find((c) => c.name === name)?.description ?? "";
    assert.match(d, /publish_at/, `${name}: no publish_at`);
    assert.match(d, /2026-12-18T18:00/, `${name}: no Vienna example`);
    assert.match(d, /180 дней/, `${name}: no bound`);
    assert.match(d, /scheduled/, `${name}: no scheduled status`);
    assert.match(d, /post_revoke/, `${name}: no rescheduling`);
    assert.match(d, /по дню publish_at/, `${name}: no per-day limit`);
  }
});

// ---------- №705: the edit window before the post goes out, the minimum window of a personal post ----------

const OUT = "2026-12-20T18:00"; // Sunday, 17:00Z
const OUT_MS = Date.parse("2026-12-20T17:00:00Z");
const row = (env, id) => env.DB.raw.prepare("SELECT * FROM tg_posts WHERE id = ?").get(id);

test(
  "№705: post_text edits an approved scheduled personal post: text and rev change, back to pending with the same publish_at, off the feed; a new «yes» on the new rev",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedOwn(pages, OUT);
      const before = row(env, id);
      assert.equal(before.status, "yes");
      assert.equal((await drafts(pages)).decided.find((d) => d.id === id).status, "scheduled");
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      const edited = await run("post_text", ah, {
        id,
        rev,
        text: "edited title\n\nedited body",
        basis: BASIS,
      });
      assert.equal(edited.ok, true, edited.error);
      assert.equal(edited.data.reopened, true);
      assert.notEqual(edited.data.draft.rev, rev);
      const after = row(env, id);
      assert.deepEqual(
        [after.status, after.publish_at, after.by, after.decided_at, after.published_at, after.title],
        ["pending", before.publish_at, null, null, null, "edited title"],
      );
      assert.equal(JSON.parse(after.picks).basis, BASIS);
      assert.deepEqual((await feed(pages)).posts, [], "a pending post is not in the feed");
      const d = await drafts(pages);
      assert.equal(d.drafts[0].id, id);
      assert.equal(d.drafts[0].publish_at, before.publish_at, "the publish time is kept");
      // the old «yes» (old rev) does not apply to the new text
      assert.equal((await run("post_approve", ah, { id, verdict: "yes", rev })).code, "tgposts.rev_mismatch");
      const again = await run("post_approve", ah, { id, verdict: "yes", rev: edited.data.draft.rev });
      assert.equal(again.ok, true, again.error);
      assert.equal(again.data.review.status, "scheduled");
      assert.equal(again.data.review.publish_at, before.publish_at);
      assert.match(edited.summary, /post_approve/);
    });
  },
);

test(
  "№705: the edit window closes 10 minutes before publish_at (exactly 10 — closed, a millisecond more — open); a published post and a «yes» without publish_at are refused with codes",
  { skip },
  async () => {
    const { env, state, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedOwn(pages, OUT);
      const rev = (await drafts(pages)).decided.find((d) => d.id === id).rev;
      const edit = (text = "edit\n\nbody") => run("post_text", ah, { id, rev, text, basis: BASIS });
      state.now = OUT_MS - 10 * 60_000;
      const closed = await edit();
      assert.equal(closed.code, "posts.edit_window_closed");
      assert.equal(row(env, id).status, "yes", "a refusal changes nothing");
      state.now = OUT_MS + 1;
      assert.equal((await edit()).code, "posts.edit_window_closed", "the time has passed, the post may be on its way");
      state.now = OUT_MS - 10 * 60_000 - 1;
      const open = await edit();
      assert.equal(open.ok, true, open.error);
      assert.equal(row(env, id).status, "pending");
      // published: the mark of the channel check — a refusal even when the window is far
      const done = await approvedOwn(pages, "2026-12-25T18:00");
      env.DB.raw.prepare("UPDATE tg_posts SET published_at = ? WHERE id = ?").run("2026-12-02T10:00:00.000Z", done);
      state.now = T0 + H;
      const r2 = (await drafts(pages)).decided.find((d) => d.id === done).rev;
      assert.equal(
        (await run("post_text", ah, { id: done, rev: r2, text: "edit\n\nbody", basis: BASIS })).code,
        "posts.edit_published",
      );
    });
  },
);

test(
  "№705: «yes» of a video post without publish_at cannot be edited (code), with publish_at it can: the video post returns to pending with the same time",
  { skip },
  async () => {
    const st = await stack();
    const { env, go, pages } = st;
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedVideo(st, OUT);
      const before = row(env, id);
      assert.equal(before.kind, "post");
      const rev = (await drafts(pages)).decided.find((d) => d.id === id).rev;
      const edited = await run("post_text", ah, { id, rev, text: "cat is out\n\nwatch in the profile", basis: BASIS });
      assert.equal(edited.ok, true, edited.error);
      const after = row(env, id);
      assert.deepEqual([after.status, after.publish_at, after.title], ["pending", before.publish_at, before.title]);
      assert.equal(edited.data.reopened, true);
      // without a window: out at once, nothing to edit
      const st2 = await stack();
      await withGo(st2.go, async () => {
        const id2 = await approvedVideo(st2);
        const rev2 = (await drafts(st2.pages)).decided.find((d) => d.id === id2).rev;
        assert.equal(
          (
            await run("post_text", await as(st2.pages, "audience-head"), {
              id: id2,
              rev: rev2,
              text: "late\n\nbody",
              basis: BASIS,
            })
          ).code,
          "posts.edit_no_window",
        );
        assert.equal(row(st2.env, id2).status, "yes");
      });
    });
  },
);

test(
  "№705: an edit of a waiting personal post keeps its publish time unless a new one is given; an edit of a waiting personal post and the rules of post_own (video links are not a thing, length of the whole post)",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const made = await own(pages, OUT);
      const { id, rev } = made.data.draft;
      const same = (extra) => run("post_text", ah, { id, rev, text: "title\n\nbody", basis: BASIS, ...extra });
      assert.equal(
        (await run("post_text", ah, { id, rev, text: "x".repeat(1001), basis: BASIS })).code,
        "tgposts.own_too_long",
      );
      assert.equal(
        (await run("post_text", ah, { id, rev, text: "post\n⬇️ below", basis: BASIS })).code,
        "tgposts.text_rules",
      );
      assert.equal(row(env, id).status, "pending");
      const ok = await same({ publish_at: OUT });
      assert.equal(ok.ok, true, ok.error);
      assert.equal(row(env, id).publish_at, "2026-12-20T17:00:00.000Z");
      assert.equal(ok.data.reopened, undefined);
    });
  },
);

test(
  "№705: «yes» of a personal post needs publish_at at least 2 hours from now (exactly 2 h passes, a millisecond less — posts.window_required); a post about a video and a poll need no window",
  { skip },
  async () => {
    const { env, state, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const { id, rev } = (await own(pages)).data.draft;
      const yes = (extra) => run("post_approve", ah, { id, verdict: "yes", rev, ...extra });
      const none = await yes();
      assert.equal(none.code, "posts.window_required");
      assert.match(none.error, /\b2\b/);
      const soon = new Date(state.now + 2 * H - 1).toISOString();
      assert.equal((await yes({ publish_at: soon })).code, "posts.window_required");
      assert.equal(row(env, id).status, "pending", "a refusal changes nothing");
      const exact = await yes({ publish_at: new Date(state.now + 2 * H).toISOString() });
      assert.equal(exact.ok, true, exact.error);
      assert.equal(exact.data.review.status, "scheduled");
      // publish_at set at post_own counts too: a post put 1 h ahead cannot be approved without a new time
      const own2 = await run("post_own", await as(pages, "admin"), {
        text: "one more\n\npost",
        basis: BASIS,
        publish_at: new Date(state.now + 30 * H).toISOString(),
      });
      assert.equal(own2.ok, true, own2.error);
      state.now += 29 * H; // 1 h left before its publish_at
      assert.equal(
        (await run("post_approve", ah, { id: own2.data.draft.id, verdict: "yes", rev: own2.data.draft.rev })).code,
        "posts.window_required",
      );
      // a poll without a window goes out at once, as before
      const poll = await run("poll", ah, { question: "cat or dog?", options: ["cat", "dog"], basis: BASIS });
      assert.equal(poll.ok, true, poll.error);
      const py = await run("post_approve", ah, { id: poll.data.draft.id, verdict: "yes", rev: poll.data.draft.rev });
      assert.equal(py.ok, true, py.error);
      assert.equal(py.data.review.status, "yes");
    });
  },
);

test("№705: refusal phrases of the edit window and the minimum window carry their parameters", () => {
  const at = "2026-12-20T17:00:00.000Z";
  assert.ok(refusalPhrase("posts.window_required", { hours: 2 }).includes("2"));
  const closed = refusalPhrase("posts.edit_window_closed", { id: "own-1", at, minutes: 10 });
  assert.ok(closed.includes("own-1") && closed.includes("10") && closed.includes(at));
  for (const code of ["posts.edit_no_window", "posts.edit_published", "posts.edit_nothing"])
    assert.ok(refusalPhrase(code, { id: "own-1" }).includes("own-1"), code);
});

test("№705: the descriptions of post_approve, post_text, post_own and post_drafts teach the edit window and the 2-hour window", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  for (const name of ["post_approve", "post_text", "post_own", "post_drafts"]) {
    const d = COMMANDS.find((c) => c.name === name)?.description ?? "";
    assert.match(d, /posts\.edit_window_closed/, `${name}: no edit window`);
    assert.match(d, /posts\.window_required/, `${name}: no minimum window`);
  }
});

// ---------- №707: time and photo of an approved post are editable in the same window as the text ----------

const MOVED = "2026-12-23T18:00"; // Wednesday, 17:00Z
const MOVED_UTC = "2026-12-23T17:00:00.000Z";

test(
  "№707: post_text with only publish_at moves a scheduled personal post: text and rev stay, «yes» is cleared, the same rev is approved again for the new time",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedOwn(pages, OUT);
      const before = row(env, id);
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      const moved = await run("post_text", ah, { id, rev, publish_at: MOVED });
      assert.equal(moved.ok, true, moved.error);
      assert.deepEqual(moved.data.changed, ["publish_at"]);
      assert.equal(moved.data.reopened, true);
      assert.equal(moved.data.draft.rev, rev, "the text did not change — neither did rev");
      const after = row(env, id);
      assert.deepEqual(
        [after.status, after.publish_at, after.text, after.title, after.by, after.decided_at],
        ["pending", MOVED_UTC, before.text, before.title, null, null],
      );
      assert.deepEqual((await feed(pages)).posts, [], "a pending post is not in the feed");
      const again = await run("post_approve", await as(pages, "audience-head"), { id, verdict: "yes", rev });
      assert.equal(again.ok, true, again.error);
      assert.equal(again.data.review.status, "scheduled");
      assert.equal(again.data.review.publish_at, MOVED_UTC);
      assert.match(moved.summary, /publish_at/);
    });
  },
);

test(
  "№707: a personal post moves by the rules of its creation: exactly 2 h ahead passes, a millisecond less — window_required; Mon and Thu — video_slot; a day with another personal post — day_taken (its own day does not count)",
  { skip },
  async () => {
    const { env, state, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedOwn(pages, OUT);
      const other = await own(pages, "2026-12-25T18:00");
      assert.equal(other.ok, true, other.error);
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      const move = (publish_at) => run("post_text", ah, { id, rev, publish_at });
      state.now = T0 + H;
      const lead = state.now + 2 * H;
      assert.equal((await move(new Date(lead - 1).toISOString())).code, "posts.window_required");
      assert.equal((await move("2026-12-24T18:00")).code, "posts.video_slot", "Thursday");
      assert.equal((await move("2026-12-21T18:00")).code, "posts.video_slot", "Monday");
      const taken = await move("2026-12-25T10:00");
      assert.equal(taken.code, "posts.day_taken");
      assert.equal(row(env, id).status, "yes", "refusals change nothing");
      assert.equal(row(env, id).publish_at, "2026-12-20T17:00:00.000Z");
      // another time on the same day: nothing to change when it is the very same instant, the same day does not count itself
      assert.equal((await move("2026-12-20T17:00:00Z")).code, "posts.edit_nothing");
      const sameDay = await move("2026-12-20T20:30");
      assert.equal(sameDay.ok, true, sameDay.error);
      assert.equal(row(env, id).publish_at, "2026-12-20T19:30:00.000Z");
      // exactly two hours ahead passes (a free Wednesday far enough before the window closes)
      state.now = Date.parse("2026-12-23T15:00:00Z");
      const exact = await run("post_text", ah, { id, rev, publish_at: "2026-12-23T17:00:00Z" });
      assert.equal(exact.ok, true, exact.error);
      assert.equal(row(env, id).publish_at, MOVED_UTC);
    });
  },
);

test(
  "№707: a time move follows the edit window (the last 10 minutes, a published post, a «yes» without publish_at — coded 409) and a nothing-to-change call is a coded 400",
  { skip },
  async () => {
    const { env, state, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedOwn(pages, OUT);
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      state.now = OUT_MS - 10 * 60_000;
      assert.equal(
        (await run("post_text", ah, { id, rev, publish_at: "2026-12-30T18:00" })).code,
        "posts.edit_window_closed",
      );
      state.now = T0 + H;
      env.DB.raw.prepare("UPDATE tg_posts SET published_at = ? WHERE id = ?").run("2026-12-02T10:00:00.000Z", id);
      assert.equal(
        (await run("post_text", ah, { id, rev, publish_at: "2026-12-30T18:00" })).code,
        "posts.edit_published",
      );
      // nothing to edit: no text, no time, no photo — the old code; same time — posts.edit_nothing
      const made = await own(pages, "2026-12-27T18:00");
      const post = made.data.draft;
      assert.equal((await run("post_text", ah, { id: post.id, rev: post.rev })).code, "tgposts.text_required");
      assert.equal(
        (await run("post_text", ah, { id: post.id, rev: post.rev, publish_at: "2026-12-27T18:00" })).code,
        "posts.edit_nothing",
      );
    });
  },
);

test(
  "№707: a video post moves in the window without the 2 h rule; a waiting personal post gets a publish time by the same rules",
  { skip },
  async () => {
    const st = await stack();
    const { env, go, pages } = st;
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedVideo(st, OUT);
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      const soon = new Date(st.state.now + 30 * 60_000).toISOString();
      const moved = await run("post_text", ah, { id, rev, publish_at: soon });
      assert.equal(moved.ok, true, moved.error);
      assert.equal(row(env, id).publish_at, soon);
      assert.equal(row(env, id).status, "pending");
      // a waiting personal post without a time gets one: the same lead, slot and limit rules
      const st2 = await stack();
      await withGo(st2.go, async () => {
        const made = await own(st2.pages);
        const post = made.data.draft;
        const a2 = await as(st2.pages, "audience-head");
        const soon2 = new Date(st2.state.now + H).toISOString();
        assert.equal(
          (await run("post_text", a2, { id: post.id, rev: post.rev, publish_at: soon2 })).code,
          "posts.window_required",
        );
        const ok = await run("post_text", a2, { id: post.id, rev: post.rev, publish_at: OUT });
        assert.equal(ok.ok, true, ok.error);
        assert.equal(ok.data.reopened, undefined, "the post was waiting: nothing to reopen");
        assert.equal(row(st2.env, post.id).publish_at, "2026-12-20T17:00:00.000Z");
      });
    });
  },
);

test(
  "№707: draft_msg_id in post_text sets, replaces and (0) removes the photo; the feed carries draft { chat, msg_id } at the moment the time comes; a message without media or a file that is not there is refused by the site command",
  { skip },
  async () => {
    const { env, state, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const id = await approvedOwn(pages, OUT);
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      const photo = (draft_msg_id) => run("post_text", ah, { id, rev, draft_msg_id });
      // no @draft_tg file yet: the command refuses before the worker is called
      assert.equal((await photo(41)).code, "tg_drafts_missing");
      state.drafts = [
        { msg_id: 41, media: true, at: new Date(T0).toISOString() },
        { msg_id: 42, media: false, at: new Date(T0).toISOString() },
      ];
      assert.equal((await photo(42)).code, "draft_msg_no_media");
      assert.equal((await photo(99)).code, "draft_msg_missing");
      assert.equal(row(env, id).status, "yes", "refusals change nothing");
      const set = await photo(41);
      assert.equal(set.ok, true, set.error);
      assert.deepEqual(set.data.changed, ["draft_msg_id"]);
      assert.equal(set.data.draft.draft.msg_id, 41);
      assert.equal(set.data.reopened, true);
      assert.equal(JSON.parse(row(env, id).picks).draft_msg_id, 41);
      assert.equal(
        row(env, id).text,
        OWN.replace("{e3}", row(env, id).text.match(/<tg-emoji[^>]*>[^<]*<\/tg-emoji>/)?.[0] ?? "{e3}"),
      );
      // the same photo again: nothing to change
      assert.equal((await photo(41)).code, "posts.edit_nothing");
      // approve again and look at the feed when the time has come
      const yes = await run("post_approve", ah, { id, verdict: "yes", rev });
      assert.equal(yes.ok, true, yes.error);
      state.now = OUT_MS + 1;
      assert.deepEqual((await feed(pages)).posts.find((p) => p.id === id)?.draft, { chat: "draft_tg", msg_id: 41 });
    });
    // replaced and removed
    const st2 = await stack();
    await withGo(st2.go, async () => {
      st2.state.drafts = [
        { msg_id: 41, media: true, at: new Date(T0).toISOString() },
        { msg_id: 43, media: true, at: new Date(T0).toISOString() },
      ];
      const ah = await as(st2.pages, "audience-head");
      const made = await run("post_own", ah, { text: OWN, basis: BASIS, draft_msg_id: 41, publish_at: OUT });
      assert.equal(made.ok, true, made.error);
      const { id, rev } = made.data.draft;
      await run("post_approve", ah, { id, verdict: "yes", rev });
      const swap = await run("post_text", ah, { id, rev, draft_msg_id: 43 });
      assert.equal(swap.ok, true, swap.error);
      assert.equal(swap.data.draft.draft.msg_id, 43);
      await run("post_approve", ah, { id, verdict: "yes", rev });
      const off = await run("post_text", ah, { id, rev, draft_msg_id: 0 });
      assert.equal(off.ok, true, off.error);
      assert.equal(off.data.draft.draft, undefined, "no photo field in the answer");
      assert.equal("draft_msg_id" in JSON.parse(row(st2.env, id).picks), false);
    });
  },
);

test(
  "№707: the worker refuses a wrong draft_msg_id of an edit (not a whole number, negative) and a poll cannot be edited at all",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, OUT);
      const { rev } = (await drafts(pages)).decided.find((d) => d.id === id);
      const post = (body) =>
        go(
          new Request("https://go.test/api/tg-posts", {
            method: "POST",
            body: JSON.stringify({ id, rev, text: "", actor_id: "audience-head", ...body }),
          }),
        ).then((r) => r.json());
      for (const bad of ["x", -1, 1.5])
        assert.equal(
          (await post({ draft_msg_id: bad })).code ?? (await post({ draft_msg_id: bad })).error,
          "tgposts.draft_msg_invalid",
        );
      assert.equal(row(env, id).status, "yes");
    });
  },
);

test("№707: the descriptions of post_text teach moving the time and the photo; the refusal phrase of nothing-to-change carries the id", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  const d = COMMANDS.find((c) => c.name === "post_text")?.description ?? "";
  for (const word of ["draft_msg_id", "posts.edit_nothing", "posts.video_slot", "posts.day_taken", "changed"])
    assert.ok(d.includes(word), `post_text: ${word}`);
  assert.ok(refusalPhrase("posts.edit_nothing", { id: "own-1" }).includes("own-1"));
});

test(
  "№711: comment in post_own reaches post_drafts and the feed as comment; without it there is no field; post_text sets, replaces, removes it in the window and refuses a bad one",
  { skip },
  async () => {
    const CLEAN = "clean sheet\nsecond line";
    const { env, state, go, pages } = await stack();
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      // no comment: the answer, the draft and the feed carry no field (the feed stays as before)
      const plain = await approvedOwn(pages, OUT);
      assert.equal(JSON.parse(row(env, plain).picks).comment, undefined);
      assert.equal((await drafts(pages)).decided.find((d) => d.id === plain).comment, undefined);
      // wrong type and too long: refused by the worker before any write
      const bad = await run("post_own", ah, { text: OWN, basis: BASIS, publish_at: OUT, comment: "x".repeat(1001) });
      assert.equal(bad.ok, false);
      assert.equal(bad.code, "tgposts.comment_too_long");
      // with a comment: stored trimmed, shown in post_drafts, sent to the feed at publish time
      const made = await run("post_own", ah, {
        text: OWN,
        basis: BASIS,
        publish_at: "2026-12-22T17:00",
        comment: `  ${CLEAN}\r\n `,
      });
      assert.equal(made.ok, true, made.error);
      assert.equal(made.data.draft.comment, CLEAN);
      const { id, rev } = made.data.draft;
      assert.equal((await drafts(pages)).drafts.find((d) => d.id === id).comment, CLEAN);
      assert.equal(JSON.parse(row(env, id).picks).comment, CLEAN);
      const yes = await run("post_approve", ah, { id, verdict: "yes", rev });
      assert.equal(yes.ok, true, yes.error);
      assert.equal(
        (await feed(pages)).posts.find((p) => p.id === id),
        undefined,
        "not yet: the time has not come",
      );
      // an edit in the window: only the comment — rev stays, the old "yes" is cleared, the change is named
      const next = await run("post_text", ah, { id, rev, comment: "new sheet" });
      assert.equal(next.ok, true, next.error);
      assert.deepEqual(next.data.changed, ["comment"]);
      assert.equal(next.data.draft.rev, rev);
      assert.equal(next.data.draft.comment, "new sheet");
      assert.equal(next.data.reopened, true);
      // the same comment again: nothing to change; no field leaves it as it is
      assert.equal((await run("post_text", ah, { id, rev, comment: "new sheet" })).code, "posts.edit_nothing");
      await run("post_approve", ah, { id, verdict: "yes", rev });
      state.now = Date.parse("2026-12-22T17:00:00+01:00") + 1;
      const out = (await feed(pages)).posts.find((p) => p.id === id);
      assert.equal(out.comment, "new sheet");
      // the feed element of a post without comment has no such key at all
      assert.equal("comment" in ((await feed(pages)).posts.find((p) => p.id === plain) ?? {}), false);
    });
    // a comment that is not a string is refused by the worker; an empty string drops the field
    const st2 = await stack();
    await withGo(st2.go, async () => {
      const ah = await as(st2.pages, "audience-head");
      const made = await run("post_own", ah, { text: OWN, basis: BASIS, publish_at: OUT, comment: CLEAN });
      const { id, rev } = made.data.draft;
      const wrong = await st2.go(
        new Request("https://go.test/api/tg-posts", {
          method: "POST",
          body: JSON.stringify({ id, rev, text: "", comment: 5, actor_id: "audience-head" }),
        }),
      );
      assert.equal((await wrong.json()).error, "tgposts.comment_invalid");
      const off = await run("post_text", ah, { id, rev, comment: "" });
      assert.equal(off.ok, true, off.error);
      assert.deepEqual(off.data.changed, ["comment"]);
      assert.equal(off.data.draft.comment, undefined);
      assert.equal("comment" in JSON.parse(row(st2.env, id).picks), false);
    });
  },
);

test(
  "№732: comment_draft_msg_id (a @draft_tg media message) reaches post_drafts and the feed beside comment; a message without media or a foreign id is refused; post_text sets and removes it",
  { skip },
  async () => {
    const { env, state, go, pages } = await stack();
    state.drafts = [
      { msg_id: 20, at: null, text: "", media: true, grouped_id: null },
      { msg_id: 21, at: null, text: "only words", media: false, grouped_id: null },
    ];
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const base = { text: OWN, basis: BASIS, publish_at: "2026-12-22T17:00", draft_msg_id: 21 };
      assert.equal((await run("post_own", ah, { ...base, comment_draft_msg_id: 99 })).code, "draft_msg_missing");
      assert.equal((await run("post_own", ah, { ...base, comment_draft_msg_id: 21 })).code, "draft_msg_no_media");
      const made = await run("post_own", ah, { ...base, comment: "caption", comment_draft_msg_id: 20 });
      assert.equal(made.ok, true, made.error);
      assert.equal(made.data.draft.comment_draft_msg_id, 20);
      const { id, rev } = made.data.draft;
      assert.equal((await drafts(pages)).drafts.find((d) => d.id === id).comment_draft_msg_id, 20);
      assert.equal(JSON.parse(row(env, id).picks).comment_draft_msg_id, 20);
      // the same id again: nothing to change; 0 removes the picture, the text comment stays
      assert.equal((await run("post_text", ah, { id, rev, comment_draft_msg_id: 20 })).code, "posts.edit_nothing");
      const off = await run("post_text", ah, { id, rev, comment_draft_msg_id: 0 });
      assert.equal(off.ok, true, off.error);
      assert.deepEqual(off.data.changed, ["comment_draft_msg_id"]);
      assert.equal(off.data.draft.comment_draft_msg_id, undefined);
      assert.equal(off.data.draft.comment, "caption");
      const back = await run("post_text", ah, { id, rev, comment_draft_msg_id: 20 });
      assert.deepEqual(back.data.changed, ["comment_draft_msg_id"]);
      await run("post_approve", ah, { id, verdict: "yes", rev });
      state.now = Date.parse("2026-12-22T17:00:00+01:00") + 1;
      const out = (await feed(pages)).posts.find((p) => p.id === id);
      assert.equal(out.comment_draft_msg_id, 20);
      assert.equal(out.comment, "caption");
      assert.equal(out.draft, undefined, "the post itself is text only: the picture goes only into the comment");
    });
  },
);

test(
  "task 844: a post edited in Telegram is marked, shown in the feed and drafts, and closed to site edits until Tyoma releases it",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00");
      const draft = () => drafts(pages).then((d) => d.drafts.concat(d.decided ?? []).find((p) => p.id === id));
      const body = async (extra) => ({ id, rev: (await draft()).rev, ...extra });
      const { markEditedInTelegram } = await import("../workers/go/src/inbox.mjs");
      const report = [{ key: id, kind: "media", detail: "", label: "edited_in_telegram" }];
      await markEditedInTelegram(env, report, "2026-12-03T10:00:00.000Z");
      await markEditedInTelegram(env, report, "2026-12-03T11:00:00.000Z"); // a later report never moves the mark
      assert.equal((await feed(pages)).scheduled[0].edited_in_telegram, true);
      assert.equal((await draft()).edited_in_telegram, "2026-12-03T10:00:00.000Z");
      const edit = await run("post_text", await as(pages, "audience-head"), {
        ...(await body({ text: "new text\n\nsecond line", basis: BASIS })),
      });
      assert.equal(edit.code, "tgposts.edited_in_telegram");
      const post = (extra) =>
        handleTgPosts(
          new Request("https://go.test/api/tg-posts", {
            method: "POST",
            body: JSON.stringify({ release_tg_edit: true, id, ...extra }),
          }),
          env,
          new URL("https://go.test/api/tg-posts"),
        ).then((r) => r.json());
      assert.equal((await post({ actor_id: "audience-head" })).error, "tgposts.release_denied");
      assert.equal((await post({ actor_id: "admin" })).ok, true);
      assert.equal((await post({ actor_id: "admin" })).error, "tgposts.not_edited_in_telegram");
      assert.equal("edited_in_telegram" in (await feed(pages)).scheduled[0], false);
      const again = await run("post_text", await as(pages, "audience-head"), {
        ...(await body({ text: "new text\n\nsecond line", basis: BASIS })),
      });
      assert.equal(again.ok, true, again.error);
    });
  },
);

test(
  "post_release: Tyoma releases the mark with a registry command; a role, the ceo included, is refused; a post without the mark answers 409",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00");
      const draft = () => drafts(pages).then((d) => d.decided.find((p) => p.id === id));
      const { markEditedInTelegram } = await import("../workers/go/src/inbox.mjs");
      await markEditedInTelegram(
        env,
        [{ key: id, kind: "text", detail: "", label: "edited_in_telegram" }],
        "2026-12-03T10:00:00.000Z",
      );
      const { context } = await import("../functions/_lib/commands.mjs");
      const { problem } = await import("../functions/_lib/commands/errors.mjs");
      const ceo = context(pages, new Request("https://daetotyoma.com/mcp"), {
        actor: "mcp",
        role: { id: "ceo", name: "ceo", kind: "ceo", state: "active" },
      });
      for (const who of [await as(pages, "audience-head"), ceo]) {
        const refused = await run("post_release", who, { id });
        assert.equal(refused.ok, false);
        assert.equal(refused.error, problem("post_release_owner_only").error);
      }
      assert.equal((await draft()).edited_in_telegram, "2026-12-03T10:00:00.000Z", "a refusal changes nothing");
      const released = await run("post_release", await as(pages, "admin"), { id });
      assert.equal(released.ok, true, released.error);
      assert.equal("edited_in_telegram" in released.data.draft, false);
      assert.equal("edited_in_telegram" in (await draft()), false);
      const again = await run("post_release", await as(pages, "admin"), { id });
      assert.equal(again.code, "tgposts.not_edited_in_telegram");
      const edit = await run("post_text", await as(pages, "audience-head"), {
        id,
        rev: (await draft()).rev,
        text: "new text\n\nsecond line",
        basis: BASIS,
      });
      assert.equal(edit.ok, true, edit.error);
    });
  },
);

test(
  "post_revoke of a post Tyoma edited in Telegram: the answer warns and the note says the message stays in the queue; the report keeps the sign",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00");
      const row = () => drafts(pages).then((d) => d.decided.find((p) => p.id === id));
      const { markEditedInTelegram, markLeftInTelegram } = await import("../workers/go/src/inbox.mjs");
      const drift = { key: id, kind: "text", detail: "", label: "edited_in_telegram" };
      await markEditedInTelegram(env, [drift], "2026-12-03T10:00:00.000Z");
      const approvedAt = (await row()).at;
      const r = await run("post_revoke", await as(pages, "audience-head"), { id, reason: "plan changed" });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.warning_code, "tgposts.revoked_left_in_telegram");
      assert.equal(r.data.warning, refusalPhrase("tgposts.revoked_left_in_telegram", { id }));
      assert.equal(r.data.review.left_in_telegram, new Date(T0 + H).toISOString());
      const note = env.DB.raw.prepare("SELECT text FROM board_notes WHERE ref = ?").get(`tg-post-revoked:${id}`);
      assert.equal(
        note.text,
        say("tgposts.note_revoked_left", {
          title: r.data.review.title,
          id,
          by: "audience-head",
          reason: "plan changed",
          decided_at: approvedAt,
        }),
      );
      // the userbot reports the message still queued: the row learns which message it is, the first moment stays
      const report = (entry) => ({ items: [{ key: id, msg_id: 816 }], drift: [entry] });
      await markLeftInTelegram(env, report({ ...drift, withdrawn: true }), "2026-12-03T12:00:00.000Z");
      assert.deepEqual(
        [(await row()).left_in_telegram, (await row()).telegram_msg],
        [new Date(T0 + H).toISOString(), 816],
      );
      // Tyoma removed the message: the next report has the post without "withdrawn", the sign goes
      await markLeftInTelegram(env, report({ key: id, kind: "missing", detail: "" }), "2026-12-03T13:00:00.000Z");
      assert.equal("left_in_telegram" in (await row()), false);
    });
  },
);

test(
  "a mark that was the userbot's own edit: the userbot takes the withdrawn message out, and a later report that does not name the post clears the sign",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00");
      const row = () => drafts(pages).then((d) => d.decided.find((p) => p.id === id));
      const { markEditedInTelegram, markLeftInTelegram, LEFT_SETTLE_MS } = await import("../workers/go/src/inbox.mjs");
      await markEditedInTelegram(
        env,
        [{ key: id, kind: "text", detail: "", label: "edited_in_telegram" }],
        "2026-12-02T17:00:00.000Z",
      );
      await run("post_revoke", await as(pages, "audience-head"), { id, reason: "plan changed" });
      const revoked = T0 + H;
      const silent = (made) => ({ generated_at: new Date(made).toISOString(), items: [], drift: [] });
      const pass = (made) => markLeftInTelegram(env, silent(made), new Date(made + 1000).toISOString());
      await pass(revoked + 60_000);
      assert.ok(
        (await row()).left_in_telegram,
        "a report made before the userbot could see the withdrawal proves nothing",
      );
      await pass(revoked + LEFT_SETTLE_MS + 60_000);
      assert.equal("left_in_telegram" in (await row()), false, "the userbot removed the message: nothing is left");
    });
  },
);

test(
  "post_revoke without Tyoma's edit has no warning; a report may still say the message was left, and never marks a post with «yes»",
  { skip },
  async () => {
    const { env, go, pages, state } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00");
      const row = () => drafts(pages).then((d) => d.decided.find((p) => p.id === id));
      const { markLeftInTelegram } = await import("../workers/go/src/inbox.mjs");
      const report = {
        items: [{ key: id, msg_id: 807 }],
        drift: [{ key: id, kind: "text", detail: "", withdrawn: true }],
      };
      await markLeftInTelegram(env, report, "2026-12-03T09:00:00.000Z");
      assert.equal("left_in_telegram" in (await row()), false, "the post still has «yes»: its message is in place");
      const r = await run("post_revoke", await as(pages, "audience-head"), { id, reason: "plan changed" });
      assert.equal(r.ok, true, r.error);
      assert.equal("warning" in r.data, false);
      assert.equal("left_in_telegram" in r.data.review, false);
      await markLeftInTelegram(env, report, "2026-12-03T12:00:00.000Z");
      assert.deepEqual([(await row()).left_in_telegram, (await row()).telegram_msg], ["2026-12-03T12:00:00.000Z", 807]);
      state.now = Date.parse("2026-12-05T18:00:00Z"); // past its hour the message is out or gone: nothing to warn about
      assert.equal("left_in_telegram" in (await row()), false);
    });
  },
);

const LABEL = "edited_in_telegram";
const stuckNotes = (env) =>
  env.DB.raw.prepare("SELECT ref, text FROM board_notes WHERE ref LIKE 'tg-post-stuck:%' ORDER BY id").all();

test(
  "task 841: what Tyoma changed in Telegram follows the userbot's latest report, the first moment of the mark stays",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00");
      const draft = () => drafts(pages).then((d) => d.decided.find((p) => p.id === id));
      const { markEditedInTelegram } = await import("../workers/go/src/inbox.mjs");
      await markEditedInTelegram(env, [{ key: id, kind: "text", detail: "" }], "2026-12-03T09:00:00.000Z");
      assert.equal("edited_in_telegram" in (await draft()), false, "a drift without the label is not Tyoma's edit");
      const moved = Date.parse("2026-12-06T19:30:00Z") / 1000;
      await markEditedInTelegram(
        env,
        [{ key: id, kind: "time", detail: String(moved), label: LABEL }],
        "2026-12-03T10:00:00.000Z",
      );
      let d = await draft();
      assert.deepEqual(
        [d.edited_in_telegram, d.telegram_change, d.telegram_at],
        ["2026-12-03T10:00:00.000Z", "time", "2026-12-06T19:30:00.000Z"],
      );
      await markEditedInTelegram(
        env,
        [{ key: id, kind: "missing", detail: "", label: LABEL }],
        "2026-12-04T10:00:00.000Z",
      );
      d = await draft();
      assert.deepEqual([d.edited_in_telegram, d.telegram_change], ["2026-12-03T10:00:00.000Z", "missing"]);
      assert.equal("telegram_at" in d, false, "a deleted message has no hour");
      const released = await handleTgPosts(
        new Request("https://go.test/api/tg-posts", {
          method: "POST",
          body: JSON.stringify({ release_tg_edit: true, id, actor_id: "admin" }),
        }),
        env,
        new URL("https://go.test/api/tg-posts"),
      ).then((r) => r.json());
      assert.equal(released.ok, true);
      assert.equal("telegram_change" in (await draft()), false);
    });
  },
);

test(
  "task 841: a post Tyoma rewrote in Telegram is found in the channel by its hour; the same snapshot leaves an untouched post «not published»",
  { skip },
  async () => {
    const at = Date.parse("2026-12-11T17:00:00Z");
    const late = {
      fetched_at: new Date(at + STUCK_MS + 60_000).toISOString(),
      posts: [
        { id: 900, date: new Date(at + 20_000).toISOString(), text: "Tyoma's own words, nothing of the site's text" },
        { id: 901, date: new Date(at + EDITED_MATCH_MS + 60_000).toISOString(), text: "another post, later" },
      ],
    };
    const pass = (env) =>
      tgPostsTick(env, {
        fetchFn: async () => new Response(JSON.stringify(late)),
        now: at + STUCK_MS + 2 * 60_000,
        rng: first,
      });
    const { markEditedInTelegram } = await import("../workers/go/src/inbox.mjs");
    const edited = await stack();
    await edited.tick(T0);
    await withGo(edited.go, async () => {
      const id = await approvedOwn(edited.pages, "2026-12-11T18:00");
      await markEditedInTelegram(
        edited.env,
        [{ key: id, kind: "text", detail: "", label: LABEL }],
        "2026-12-05T10:00:00.000Z",
      );
      await pass(edited.env);
      const row = edited.env.DB.raw
        .prepare("SELECT published_at, channel_posts, stuck_at FROM tg_posts WHERE id = ?")
        .get(id);
      assert.deepEqual([row.published_at, row.channel_posts, row.stuck_at], [late.posts[0].date, "[900]", null]);
      assert.equal((await drafts(edited.pages)).decided[0].status, "published");
      assert.equal(stuckNotes(edited.env).length, 0);
    });
    // a channel post that already belongs to another site post is never taken by the hour
    const busy = await stack();
    await busy.tick(T0);
    await withGo(busy.go, async () => {
      const id = await approvedOwn(busy.pages, "2026-12-11T18:00");
      await markEditedInTelegram(
        busy.env,
        [{ key: id, kind: "text", detail: "", label: LABEL }],
        "2026-12-05T10:00:00.000Z",
      );
      busy.env.DB.raw
        .prepare(
          "INSERT INTO tg_posts (id, title, text, links, status, created_at, decided_at, published_at, channel_posts) VALUES ('other', 't', 'x', '{}', 'yes', ?1, ?1, ?1, '[900]')",
        )
        .run(late.posts[0].date);
      await pass(busy.env);
      assert.equal(
        busy.env.DB.raw.prepare("SELECT published_at FROM tg_posts WHERE id = ?").get(id).published_at,
        null,
      );
    });
    const plain = await stack();
    await plain.tick(T0);
    await withGo(plain.go, async () => {
      const id = await approvedOwn(plain.pages, "2026-12-11T18:00");
      await pass(plain.env);
      assert.equal(
        plain.env.DB.raw.prepare("SELECT published_at FROM tg_posts WHERE id = ?").get(id).published_at,
        null,
      );
      const [note] = stuckNotes(plain.env);
      const row = plain.env.DB.raw.prepare("SELECT title, decided_at FROM tg_posts WHERE id = ?").get(id);
      assert.equal(
        note.text,
        say("tgposts.note_stuck", { title: row.title, id, decided_at: row.decided_at, fetched_at: late.fetched_at }),
      );
    });
  },
);

test(
  "task 841: a post Tyoma deleted from Telegram's queue is not a userbot failure, and a post he moved waits for his hour",
  { skip },
  async () => {
    const at = Date.parse("2026-12-11T17:00:00Z");
    const snapshot = (when, posts) => ({ fetched_at: new Date(when).toISOString(), posts });
    const pass = (env, shot, now) =>
      tgPostsTick(env, { fetchFn: async () => new Response(JSON.stringify(shot)), now, rng: first });
    const { markEditedInTelegram } = await import("../workers/go/src/inbox.mjs");
    const gone = await stack();
    await gone.tick(T0);
    await withGo(gone.go, async () => {
      const id = await approvedOwn(gone.pages, "2026-12-11T18:00");
      await markEditedInTelegram(
        gone.env,
        [{ key: id, kind: "missing", detail: "", label: LABEL }],
        "2026-12-05T10:00:00.000Z",
      );
      // somebody's post stands at that very minute: it is not taken for the deleted one
      const shot = snapshot(at + STUCK_MS + 60_000, [{ id: 900, date: new Date(at).toISOString(), text: "not ours" }]);
      await pass(gone.env, shot, at + STUCK_MS + 2 * 60_000);
      assert.equal(
        gone.env.DB.raw.prepare("SELECT published_at FROM tg_posts WHERE id = ?").get(id).published_at,
        null,
      );
      assert.equal((await drafts(gone.pages)).decided[0].status, "stuck");
      const [note] = stuckNotes(gone.env);
      const { title } = gone.env.DB.raw.prepare("SELECT title FROM tg_posts WHERE id = ?").get(id);
      const said = { title, id, edited_at: "2026-12-05T10:00:00.000Z", fetched_at: shot.fetched_at };
      assert.equal(note.text, say("tgposts.note_stuck_removed", said), "its own words, not the userbot-failure note");
    });
    const moved = await stack();
    await moved.tick(T0);
    await withGo(moved.go, async () => {
      const id = await approvedOwn(moved.pages, "2026-12-11T18:00");
      const hour = at + 2 * DAY; // Tyoma moved it two days later
      await markEditedInTelegram(
        moved.env,
        [{ key: id, kind: "time", detail: String(hour / 1000), label: LABEL }],
        "2026-12-05T10:00:00.000Z",
      );
      const row = () => moved.env.DB.raw.prepare("SELECT published_at, stuck_at FROM tg_posts WHERE id = ?").get(id);
      await pass(moved.env, snapshot(at + STUCK_MS + 60_000, []), at + STUCK_MS + 2 * 60_000);
      assert.deepEqual([row().published_at, row().stuck_at], [null, null], "the site's own hour passed, his has not");
      const out = [{ id: 910, date: new Date(hour + 5_000).toISOString(), text: OWN.split("\n")[0] }];
      await pass(moved.env, snapshot(hour + H, out), hour + H + 60_000);
      assert.equal(row().published_at, out[0].date);
      // silent past his hour — now it is said, in the words of an edited post
      const silent = await stack();
      await silent.tick(T0);
      await withGo(silent.go, async () => {
        const other = await approvedOwn(silent.pages, "2026-12-11T18:00");
        await markEditedInTelegram(
          silent.env,
          [{ key: other, kind: "time", detail: String(hour / 1000), label: LABEL }],
          "2026-12-05T10:00:00.000Z",
        );
        await pass(silent.env, snapshot(hour + STUCK_MS + 60_000, []), hour + STUCK_MS + 2 * 60_000);
        const { title } = silent.env.DB.raw.prepare("SELECT title FROM tg_posts WHERE id = ?").get(other);
        assert.equal(
          stuckNotes(silent.env)[0].text,
          say("tgposts.note_stuck_edited", {
            title,
            id: other,
            edited_at: "2026-12-05T10:00:00.000Z",
            fetched_at: new Date(hour + STUCK_MS + 60_000).toISOString(),
            hour: new Date(hour).toISOString(),
          }),
        );
      });
    });
  },
);
