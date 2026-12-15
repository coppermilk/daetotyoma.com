// Channel post publish time: publish_at in post_own, post_approve and post_text, the userbot feed, the daily limit by Vienna,
// post_drafts with status scheduled, post_revoke of a scheduled one. The main set of channel posts — tg-posts.test.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PUBLISH_AHEAD_DAYS, parsePublishAt, viennaDay } from "../shared/schedule.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";
import { handleTgPosts, tgPostsTick, STUCK_MS, FEED_LIMIT } from "../workers/go/src/tgposts.mjs";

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
  };
  const fetchFn = async (url) =>
    String(url).endsWith("/posts.json")
      ? new Response(JSON.stringify({ posts: state.posts }), { status: 200 })
      : new Response(JSON.stringify(state.channel), { status: state.channelStatus });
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
      await run("post_approve", await as(pages, "admin"), { id, verdict: "no", reason: "передумали", rev });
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

test("a post without publish_at is in the feed as before: an item without the publish_at field", { skip }, async () => {
  const { go, pages } = await stack();
  await withGo(go, async () => {
    const id = await approvedOwn(pages);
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
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      for (let i = 0; i < FEED_LIMIT + 5; i++)
        env.DB.raw
          .prepare(
            "INSERT INTO tg_posts (id, title, text, links, cover, picks, status, created_at, decided_at, kind, publish_at) VALUES (?1, 't', 't', '{}', NULL, '{}', 'yes', ?2, ?2, 'text', ?3)",
          )
          .run(`own-p${i}`, new Date(T0).toISOString(), new Date(T0 + (i + 2) * DAY).toISOString());
      const now = await approvedOwn(pages);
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
  "post_approve without publish_at and none set before — «yes» as before: status yes, the post is in the feed at once",
  { skip },
  async () => {
    const { go, pages } = await stack();
    await withGo(go, async () => {
      const { id, rev } = (await own(pages)).data.draft;
      const ok = await run("post_approve", await as(pages, "audience-head"), { id, verdict: "yes", rev });
      assert.equal(ok.data.review.status, "yes");
      assert.deepEqual(
        (await feed(pages)).posts.map((p) => p.id),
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
