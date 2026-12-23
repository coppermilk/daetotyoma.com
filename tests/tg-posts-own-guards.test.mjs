// A personal channel post does not go past Tyoma's drafts or into the video post slot: post_own answers 409 with a hint if
// the last @draft_tg file holds an unprocessed draft or the publish day is Monday or Thursday in Vienna; without a file — a warning
// in the answer, not a block. Main post rules — tg-posts.test.mjs, publish time — tg-posts-schedule.test.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isVideoSlotDay, weekdayOf, weekdayName } from "../shared/schedule.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";
import { handleTgPosts, approvedFeed, DRAFT_WATCH_DAYS } from "../workers/go/src/tgposts.mjs";
import { messageHistory } from "../workers/go/src/inbox.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const H = 3_600_000,
  DAY = 24 * H,
  WED = Date.parse("2026-12-02T16:30:00Z"), // Wednesday, 17:30 in Vienna
  THU = Date.parse("2026-12-03T16:30:00Z"), // Thursday
  MON = Date.parse("2026-12-07T16:30:00Z"); // Monday
const BASIS = "образец — пост 1170 канала; короче худших по просмотрам; транскрипта нет";
const OWN = "тёплый пост про съёмки {e3}\n\nсегодня снимали ночью, соседи не в восторге";
const msg = (msg_id, extra = {}) => ({
  msg_id,
  at: new Date(WED - H).toISOString(),
  text: `черновик ${msg_id}`,
  media: true,
  grouped_id: null,
  ...extra,
});

async function stack(now = WED) {
  const env = await migratedEnv();
  const state = { now };
  const go = async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/tg-posts") return handleTgPosts(req, env, url, { now: state.now, rng: () => 0 });
    // the drafts file for the command on the site side (findDraftMessage): the same answer as GET /api/inbox/tg-drafts
    if (url.pathname === "/api/inbox/tg-drafts")
      return new Response(JSON.stringify({ history: await messageHistory(env, "tg-drafts", 1) }), { status: 200 });
    return new Response('{"error":"not found"}', { status: 404 });
  };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  /** The @draft_tg file as the NAS puts it: messages in a tg-drafts kind body. */
  const file = (messages) =>
    env.DB.raw
      .prepare("INSERT INTO inbox (kind, project, host, body, sent_at, received_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(
        "tg-drafts",
        "minion2-nas",
        null,
        JSON.stringify({ v: 1, generated_at: new Date(state.now).toISOString(), messages }),
        null,
        new Date(state.now).toISOString(),
      );
  return { env, state, go, pages, file };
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
const own = async (pages, extra = {}) =>
  run("post_own", await as(pages, "audience-head"), { text: OWN, basis: BASIS, ...extra });

test("weekdays by Vienna: Mon and Thu are the video-post slot, the rest are personal", () => {
  assert.deepEqual(["2026-12-07", "2026-12-10"].map(isVideoSlotDay), [true, true]);
  assert.deepEqual(["2026-12-08", "2026-12-09", "2026-12-11", "2026-12-12", "2026-12-13"].map(isVideoSlotDay), [
    false,
    false,
    false,
    false,
    false,
  ]);
  assert.deepEqual([weekdayOf("2026-12-07"), weekdayOf("2026-12-13")], [1, 7], "Mon is 1, Sun is 7");
  assert.equal(weekdayName("2026-12-10"), "четверг");
});

test("refusal phrases: the slot names the date and the weekday, drafts give the count and message numbers, the warning names the file", () => {
  assert.match(
    refusalPhrase("posts.video_slot", { day: "2026-12-10", weekday: "четверг" }),
    /2026-12-10 \(четверг, по Вене\).*слот постов о роликах \(пн и чт\)/,
  );
  assert.match(refusalPhrase("posts.draft_pending", { count: 2, ids: "41, 42" }), /\(2: 41, 42\).*draft_msg_id/);
  assert.match(refusalPhrase("posts.drafts_unchecked"), /файла @draft_tg с NAS ещё не было/);
});

test(
  "post_own on Thursday and Monday without publish_at is 409 mentioning the slot; on Wednesday it is accepted",
  { skip },
  async () => {
    for (const [now, day] of [
      [THU, "2026-12-03 (четверг"],
      [MON, "2026-12-07 (понедельник"],
    ]) {
      const { env, go, pages, state } = await stack(now);
      await withGo(go, async () => {
        state.now = now;
        const r = await own(pages);
        assert.equal(r.ok, false);
        assert.equal(r.params.status, 409);
        assert.equal(r.code, "posts.video_slot");
        assert.ok(r.error.includes(day), r.error);
        assert.match(r.error, /другой день/);
        assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0, "a refusal stores nothing");
      });
    }
    const { go, pages } = await stack(WED);
    await withGo(go, async () => {
      const r = await own(pages);
      assert.equal(r.ok, true, r.error);
    });
  },
);

test(
  "the slot is counted by the PUBLISH DAY: on Thursday one may schedule for Friday, on Wednesday not for Thursday or Monday; Vienna sets the day boundary",
  { skip },
  async () => {
    const thu = await stack(THU);
    await withGo(thu.go, async () => {
      const r = await own(thu.pages, { publish_at: "2026-12-04T18:00" });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.draft.publish_at, "2026-12-04T17:00:00.000Z");
    });
    const wed = await stack(WED);
    await withGo(wed.go, async () => {
      for (const at of ["2026-12-03T18:00", "2026-12-07T09:00"]) {
        const r = await own(wed.pages, { publish_at: at });
        assert.equal(r.params.status, 409, `${at}: video slot`);
        assert.equal(r.code, "posts.video_slot");
      }
      // 23:30 Wednesday in Vienna is still Wednesday (22:30Z), 00:30 Thursday in Vienna is already Thursday (23:30Z Wednesday UTC)
      assert.equal((await own(wed.pages, { publish_at: "2026-12-02T23:30" })).ok, true, "Wednesday 23:30 Vienna");
      const next = await stack(WED);
      await withGo(next.go, async () => {
        const r = await own(next.pages, { publish_at: "2026-12-03T00:30" });
        assert.equal(r.params.status, 409, "Thursday 00:30 Vienna is the slot, though in UTC it is still Wednesday");
      });
    });
  },
);

test(
  "Tyoma's unprocessed draft: post_own without draft_msg_id is 409 with the count and numbers; with draft_msg_id accepted; then the next one without draft_msg_id waits for the rest again",
  { skip },
  async () => {
    const { env, go, pages, file } = await stack();
    file([msg(41), msg(42), msg(43, { media: false })]);
    await withGo(go, async () => {
      const r = await own(pages);
      assert.equal(r.ok, false);
      assert.equal(r.params.status, 409);
      assert.equal(r.code, "posts.draft_pending");
      assert.match(r.error, /\(3: 41, 42, 43\)/);
      assert.match(r.error, /draft_msg_id/);
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0);
      // a post from a draft is its processing: accepted, the other drafts do not block it
      const byDraft = await own(pages, { draft_msg_id: 41 });
      assert.equal(byDraft.ok, true, byDraft.error);
      assert.equal(byDraft.data.warning, undefined, "the file exists: no warning");
    });
  },
);

test(
  "a draft that already has a post (pending or decided) and an album with a taken frame do not count; all processed means plain success",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file([msg(41), msg(50, { grouped_id: "7" }), msg(51, { grouped_id: "7" })]);
    await withGo(go, async () => {
      const first = await own(pages, { draft_msg_id: 41 });
      assert.equal(first.ok, true, first.error);
      // 41 is taken (waiting for "yes"), album 50+51 — one unprocessed draft, named by its first frame
      state.now += 2 * DAY; // Friday: the daily limit and the slot do not interfere
      const blocked = await own(pages);
      assert.equal(blocked.params.status, 409);
      assert.match(blocked.error, /\(1: 50\)/, "an album is one draft");
      // taking the album's second frame — the whole album is processed
      const album = await own(pages, { draft_msg_id: 51 });
      assert.equal(album.ok, true, album.error);
      state.now += 2 * DAY; // Sunday
      // a decided post also "processed" the draft: "no" for 41 does not bring it back
      const row = env.DB.raw.prepare("SELECT id FROM tg_posts ORDER BY created_at LIMIT 1").get();
      env.DB.raw.prepare("UPDATE tg_posts SET status = 'no', reason = 'не то' WHERE id = ?").run(row.id);
      const done = await own(pages);
      assert.equal(done.ok, true, done.error);
      assert.equal(done.data.warning, undefined);
    });
  },
);

test(
  `a draft older than ${DRAFT_WATCH_DAYS} days does not block: a forgotten note does not stop all personal posts`,
  { skip },
  async () => {
    const { go, pages, file } = await stack();
    file([msg(41, { at: new Date(WED - (DRAFT_WATCH_DAYS + 1) * DAY).toISOString() })]);
    await withGo(go, async () => {
      const r = await own(pages);
      assert.equal(r.ok, true, r.error);
    });
    const fresh = await stack();
    fresh.file([msg(41, { at: new Date(WED - (DRAFT_WATCH_DAYS - 1) * DAY).toISOString() })]);
    await withGo(fresh.go, async () => assert.equal((await own(fresh.pages)).params.status, 409));
    const noTime = await stack();
    noTime.file([msg(41, { at: null })]);
    await withGo(noTime.go, async () =>
      assert.equal((await own(noTime.pages)).params.status, 409, "without a time it counts"),
    );
  },
);

test(
  "no @draft_tg file: the post is accepted with a warning in the answer (not a block); an empty file gives no warning",
  { skip },
  async () => {
    const { go, pages } = await stack();
    await withGo(go, async () => {
      const r = await own(pages);
      assert.equal(r.ok, true, r.error);
      assert.match(r.data.warning, /черновики Тёмы не проверены.*файла @draft_tg с NAS ещё не было/);
      assert.equal(r.data.warning_code, "posts.drafts_unchecked");
    });
    const empty = await stack();
    empty.file([]);
    await withGo(empty.go, async () => {
      const r = await own(empty.pages);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.warning, undefined);
    });
    // a post from a draft without a file: the site checks draft_msg_id itself (tg_drafts_missing), the worker assumes nothing
    const byDraft = await stack();
    await withGo(byDraft.go, async () => {
      const r = await own(byDraft.pages, { draft_msg_id: 41 });
      assert.equal(r.ok, false, "without the drafts file there is nothing to take");
    });
  },
);

test(
  "task 662: a text-only draft (no media) is taken by post_own — the message counts as processed, the feed carries no draft field; a media draft keeps it",
  { skip },
  async () => {
    const { env, go, pages, file, state } = await stack();
    file([msg(41, { media: false, text: "plain text" }), msg(42)]);
    await withGo(go, async () => {
      assert.equal((await own(pages)).params.status, 409, "both drafts block a post without draft_msg_id");
      const r = await own(pages, { draft_msg_id: 41, publish_at: "2026-12-04T18:00" });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.draft.draft, undefined, "no attachment for the userbot");
      assert.equal(r.data.draft.draft_msg_id, 41, "the model still knows which message was taken");
      assert.equal(JSON.parse(env.DB.raw.prepare("SELECT picks FROM tg_posts").get().picks).draft_media, false);
      // 41 is processed, 42 still blocks
      state.now += 2 * DAY;
      const blocked = await own(pages);
      assert.match(blocked.error, /\(1: 42\)/);
      // the post goes to the userbot feed without a draft field
      const ah = await as(pages, "audience-head");
      const approve = await run("post_approve", ah, {
        id: r.data.draft.id,
        verdict: "yes",
        rev: r.data.draft.rev,
        publish_at: "2026-12-05T18:00",
      });
      assert.equal(approve.ok, true, approve.error);
      const feed = await approvedFeed(env, Date.parse("2026-12-05T17:30:00Z"));
      assert.equal(feed.posts.length, 1);
      assert.equal(feed.posts[0].draft, undefined);
    });
  },
);

test(
  "task 662: tg_draft_skip marks a draft processed with a reason: it no longer blocks, tg_drafts shows the reason; a foreign id, a taken or skipped draft and an empty reason are refused",
  { skip },
  async () => {
    const { env, go, pages, file } = await stack();
    file([msg(41), msg(42, { media: false })]);
    await withGo(go, async () => {
      const ah = await as(pages, "audience-head");
      const skip = (extra) => run("tg_draft_skip", ah, { msg_id: 41, reason: "duplicate of post 1170", ...extra });
      assert.equal((await skip({ msg_id: 99 })).code, "tgposts.skip_msg_missing", "not in the last file");
      assert.equal((await skip({ reason: "  " })).code, "tgposts.skip_reason_required");
      assert.equal((await skip({ reason: "x".repeat(201) })).code, "tgposts.skip_reason_long");
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_draft_skips").get().n, 0, "a refusal stores nothing");
      assert.equal((await own(pages)).params.status, 409, "41 and 42 block");
      const done = await skip();
      assert.equal(done.ok, true, done.error);
      assert.equal(done.data.skipped.by, "audience-head");
      assert.equal((await skip()).params.status, 409, "the second skip of the same message");
      assert.match((await own(pages)).error, /\(1: 42\)/, "41 no longer blocks");
      const shown = (await run("tg_drafts", ah, {})).data.messages;
      assert.deepEqual(
        shown.map((m) => [m.msg_id, m.used, m.skipped]),
        [
          [41, true, "duplicate of post 1170"],
          [42, false, undefined],
        ],
      );
      // a draft that already has a post cannot be skipped
      assert.equal((await own(pages, { draft_msg_id: 42 })).ok, true);
      const taken = await skip({ msg_id: 42 });
      assert.equal(taken.params.status, 409);
      assert.equal(taken.code, "tgposts.skip_taken");
      // after skipping all of them, a personal post goes without draft_msg_id
      const later = await stack();
      later.file([msg(7)]);
      await withGo(later.go, async () => {
        const l = await as(later.pages, "audience-head");
        assert.equal((await run("tg_draft_skip", l, { msg_id: 7, reason: "not needed" })).ok, true);
        assert.equal((await own(later.pages)).ok, true);
        // a role without the right gets a refusal from the worker
        const other = await as(later.pages, "marketer");
        assert.equal((await run("tg_draft_skip", other, { msg_id: 7, reason: "x" })).params.status, 403);
      });
    });
  },
);
