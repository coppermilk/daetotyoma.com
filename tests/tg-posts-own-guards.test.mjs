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

// One frame of an album in a post (draft_single): Telegram glues photos dropped together into an album, each may be meant for its own post.
const ALBUM = [msg(50, { grouped_id: "7" }), msg(51, { grouped_id: "7" }), msg(52, { grouped_id: "7" })];
const SINGLE = (msg_id) => ({ chat: "draft_tg", msg_id, single: true });
const picksOf = (env, id) => JSON.parse(env.DB.raw.prepare("SELECT picks FROM tg_posts WHERE id = ?").get(id).picks);
const edit = async (pages, input) => run("post_text", await as(pages, "audience-head"), input);

test(
  "draft_single: frames of one album go to different posts, the same frame twice is refused, and the feed says single",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file(ALBUM);
    await withGo(go, async () => {
      const a = await own(pages, { draft_msg_id: 50, draft_single: true });
      assert.equal(a.ok, true, a.error);
      assert.deepEqual(a.data.draft.draft, SINGLE(50));
      assert.equal(picksOf(env, a.data.draft.id).draft_single, true);
      state.now += 2 * DAY; // Friday: the daily limit and the video slot do not interfere
      const b = await own(pages, { draft_msg_id: 51, draft_single: true });
      assert.equal(b.ok, true, b.error);
      assert.deepEqual(b.data.draft.draft, SINGLE(51));
      state.now += 2 * DAY; // Sunday: a day after the second post
      const twice = await own(pages, { draft_msg_id: 50, draft_single: true });
      assert.equal(twice.code, "tgposts.draft_frame_taken");
      assert.equal(twice.params.status, 409);
      assert.deepEqual([twice.params.id, twice.params.post], [50, a.data.draft.id]);
      // the album whole is not possible any more: two of its frames go alone
      const whole = await own(pages, { draft_msg_id: 52 });
      assert.equal(whole.code, "tgposts.draft_frame_of_album_taken");
      assert.equal(whole.params.status, 409);
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 2, "refusals write nothing");
      const c = await own(pages, { draft_msg_id: 52, draft_single: true });
      assert.equal(c.ok, true, c.error);
      // post_drafts shows the mark, and the userbot's feed carries it once the post is approved
      const list = (await run("post_drafts", await as(pages, "admin"))).data;
      assert.deepEqual(
        list.drafts.map((d) => d.draft).sort((x, y) => x.msg_id - y.msg_id),
        [50, 51, 52].map(SINGLE),
      );
      const { id, rev } = c.data.draft;
      const yes = await run("post_approve", await as(pages, "audience-head"), {
        id,
        verdict: "yes",
        rev,
        publish_at: "2026-12-06T21:00", // Sunday, 20:00Z: a personal post is approved with its hour
      });
      assert.equal(yes.ok, true, yes.error);
      const ahead = await approvedFeed(env, state.now);
      assert.deepEqual(ahead.scheduled?.find((p) => p.id === id)?.draft, SINGLE(52), "queued in Telegram as one frame");
      const due = await approvedFeed(env, Date.parse("2026-12-06T20:00:01Z"));
      assert.deepEqual(due.posts.find((p) => p.id === id)?.draft, SINGLE(52));
    });
  },
);

test(
  "without draft_single an album frame is the whole album as before; its other frames cannot go alone until that post is declined",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file(ALBUM);
    await withGo(go, async () => {
      const whole = await own(pages, { draft_msg_id: 51 });
      assert.equal(whole.ok, true, whole.error);
      assert.deepEqual(
        whole.data.draft.draft,
        { chat: "draft_tg", msg_id: 51 },
        "no single: the userbot sends the album",
      );
      assert.equal("draft_single" in picksOf(env, whole.data.draft.id), false);
      state.now += 2 * DAY; // Friday
      const frame = await own(pages, { draft_msg_id: 50, draft_single: true });
      assert.equal(frame.code, "tgposts.draft_album_taken");
      assert.equal(frame.params.status, 409);
      assert.equal(frame.params.post, whole.data.draft.id);
      // a declined post goes nowhere and holds nothing
      env.DB.raw.prepare("UPDATE tg_posts SET status = 'no', reason = 'x' WHERE id = ?").run(whole.data.draft.id);
      const free = await own(pages, { draft_msg_id: 50, draft_single: true });
      assert.equal(free.ok, true, free.error);
    });
  },
);

test(
  "draft_single needs a message with a photo or file: no draft, or a text-only draft, is refused before anything is written",
  { skip },
  async () => {
    const { env, go, pages, file } = await stack();
    file([msg(41), msg(43, { media: false })]);
    await withGo(go, async () => {
      for (const input of [{ draft_single: true }, { draft_msg_id: 43, draft_single: true }]) {
        const r = await own(pages, input);
        assert.equal(r.code, "tgposts.draft_single_needs_media");
        assert.equal(r.params.status, 400);
      }
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0);
      // a loose message may carry the mark: it is sent alone either way
      const loose = await own(pages, { draft_msg_id: 41, draft_single: true });
      assert.equal(loose.ok, true, loose.error);
      assert.deepEqual(loose.data.draft.draft, SINGLE(41));
    });
  },
);

test(
  "post_text sets and clears draft_single, names it in changed, keeps it when the field is absent and drops it with the photo",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file([...ALBUM, msg(41)]);
    await withGo(go, async () => {
      const a = (await own(pages, { draft_msg_id: 50 })).data.draft;
      const set = await edit(pages, { id: a.id, rev: a.rev, draft_single: true });
      assert.equal(set.ok, true, set.error);
      assert.deepEqual(set.data.changed, ["draft_single"]);
      assert.deepEqual(set.data.draft.draft, SINGLE(50));
      assert.equal((await edit(pages, { id: a.id, rev: a.rev, draft_single: true })).code, "posts.edit_nothing");
      state.now += 2 * DAY; // Friday
      const b = (await own(pages, { draft_msg_id: 51, draft_single: true })).data.draft;
      // back to the whole album: frame 51 of it already goes alone with the other post
      const back = await edit(pages, { id: a.id, rev: a.rev, draft_single: false });
      assert.equal(back.code, "tgposts.draft_frame_of_album_taken");
      // another photo keeps the mark of the post: frame 50 is held by the first post
      const taken = await edit(pages, { id: b.id, rev: b.rev, draft_msg_id: 50 });
      assert.equal(taken.code, "tgposts.draft_frame_taken");
      const moved = await edit(pages, { id: b.id, rev: b.rev, draft_msg_id: 52 });
      assert.equal(moved.ok, true, moved.error);
      assert.deepEqual(moved.data.changed, ["draft_msg_id"]);
      assert.deepEqual(moved.data.draft.draft, SINGLE(52), "the field was absent: the mark stays");
      // the photo and the mark in one edit; then the photo removed takes the mark with it
      const both = await edit(pages, { id: b.id, rev: b.rev, draft_msg_id: 41, draft_single: false });
      assert.equal(both.ok, true, both.error);
      assert.deepEqual(both.data.changed, ["draft_msg_id", "draft_single"]);
      assert.deepEqual(both.data.draft.draft, { chat: "draft_tg", msg_id: 41 });
      const off = await edit(pages, { id: a.id, rev: a.rev, draft_msg_id: 0 });
      assert.equal(off.ok, true, off.error);
      assert.deepEqual(off.data.changed, ["draft_msg_id", "draft_single"]);
      assert.equal("draft_single" in picksOf(env, a.id), false);
      assert.equal(
        (await edit(pages, { id: a.id, rev: a.rev, draft_single: true })).code,
        "tgposts.draft_single_needs_media",
      );
    });
  },
);

test("refusal phrases of the single frame name the frame, the post that holds it and the way out", () => {
  assert.match(refusalPhrase("tgposts.draft_frame_taken", { id: 50, post: "own-1" }), /50.*own-1.*draft_msg_id: 0/);
  assert.match(refusalPhrase("tgposts.draft_album_taken", { id: 50, post: "own-1" }), /50.*own-1.*draft_single: true/);
  assert.match(
    refusalPhrase("tgposts.draft_frame_of_album_taken", { id: 52, frame: 50, post: "own-1" }),
    /52.*50.*own-1.*draft_single: true/,
  );
  assert.match(refusalPhrase("tgposts.draft_single_needs_media", {}), /draft_single.*draft_msg_id/);
});

// Several frames in one post (draft_more): two photos of one subject out of an album of many go out together, the rest stay in the drafts.
const FRAMES = (msg_id, more) => ({ chat: "draft_tg", msg_id, single: true, more });
const SET = [...ALBUM, msg(41), msg(60, { grouped_id: "8" }), msg(61, { grouped_id: "8" })];

test(
  "draft_more: the named frames go out as one album with one post, each of them is held, the other frames stay free",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file(SET);
    await withGo(go, async () => {
      const a = await own(pages, { draft_msg_id: 50, draft_more: [51] });
      assert.equal(a.ok, true, a.error);
      assert.deepEqual(a.data.draft.draft, FRAMES(50, [51]), "naming further frames says: only these frames");
      assert.deepEqual(picksOf(env, a.data.draft.id).draft_more, [51]);
      state.now += 2 * DAY; // Friday
      const b = await own(pages, { draft_msg_id: 52, draft_single: true });
      assert.equal(b.ok, true, "the third frame of the album is free for its own post");
      state.now += 2 * DAY; // Sunday
      // a frame of the set cannot go anywhere else: alone, or as a further frame of another post
      const alone = await own(pages, { draft_msg_id: 51, draft_single: true });
      assert.equal(alone.code, "tgposts.draft_frame_taken");
      assert.deepEqual([alone.params.id, alone.params.post, alone.params.status], [51, a.data.draft.id, 409]);
      const again = await own(pages, { draft_msg_id: 41, draft_more: [61, 51] });
      assert.equal(again.code, "tgposts.draft_frame_taken");
      assert.equal(again.params.id, 51);
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 2, "refusals write nothing");
      // frames need not share an album: a loose message and a frame of another album, in the order named
      const c = await own(pages, { draft_msg_id: 41, draft_more: [60] });
      assert.equal(c.ok, true, c.error);
      assert.deepEqual(c.data.draft.draft, FRAMES(41, [60]));
      const { id, rev } = c.data.draft;
      const yes = await run("post_approve", await as(pages, "audience-head"), {
        id,
        verdict: "yes",
        rev,
        publish_at: "2026-12-06T21:00",
      });
      assert.equal(yes.ok, true, yes.error);
      const ahead = await approvedFeed(env, state.now);
      assert.deepEqual(ahead.scheduled?.find((p) => p.id === id)?.draft, FRAMES(41, [60]), "the feed names the frames");
      state.now += 2 * DAY; // Tuesday
      // the album of frame 60 whole is not possible any more: 60 goes with another post
      const whole = await own(pages, { draft_msg_id: 61 });
      assert.equal(whole.code, "tgposts.draft_frame_of_album_taken");
      assert.deepEqual([whole.params.frame, whole.params.post], [60, id]);
    });
  },
);

test(
  "draft_more is a list of other messages with media: the post's own frame, a repeat, a text-only message or no photo are refused",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file([msg(41), msg(42), msg(43, { media: false })]);
    await withGo(go, async () => {
      for (const more of [[41], [42, 42]]) {
        const r = await own(pages, { draft_msg_id: 41, draft_more: more });
        assert.equal(r.code, "tgposts.draft_more_invalid");
        assert.deepEqual([r.params.status, r.params.max], [400, 9]);
      }
      assert.equal((await own(pages, { draft_msg_id: 41, draft_more: [43] })).code, "draft_msg_no_media");
      assert.equal((await own(pages, { draft_msg_id: 41, draft_more: [99] })).code, "draft_msg_missing");
      for (const input of [{ draft_more: [42] }, { draft_msg_id: 43, draft_more: [42] }])
        assert.equal((await own(pages, input)).code, "tgposts.draft_single_needs_media");
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0);
      // both loose messages went into one post: neither is an unprocessed draft any more
      const two = await own(pages, { draft_msg_id: 41, draft_more: [42] });
      assert.equal(two.ok, true, two.error);
      state.now += 2 * DAY; // Friday
      env.DB.raw
        .prepare("INSERT INTO tg_draft_skips (msg_id, reason, by, created_at) VALUES (43, 'x', 'admin', ?)")
        .run(new Date(state.now).toISOString());
      const free = await own(pages);
      assert.equal(free.ok, true, free.error);
    });
  },
);

test(
  "post_text sets, changes and clears draft_more, names it in changed, and drops it with another photo or with the whole album",
  { skip },
  async () => {
    const { env, go, pages, state, file } = await stack();
    file(SET);
    await withGo(go, async () => {
      // a post that took its album whole takes two named frames instead
      const a = (await own(pages, { draft_msg_id: 50 })).data.draft;
      const set = await edit(pages, { id: a.id, rev: a.rev, draft_more: [52] });
      assert.equal(set.ok, true, set.error);
      assert.deepEqual(set.data.changed, ["draft_single", "draft_more"]);
      assert.deepEqual(set.data.draft.draft, FRAMES(50, [52]));
      assert.equal((await edit(pages, { id: a.id, rev: a.rev, draft_more: [52] })).code, "posts.edit_nothing");
      state.now += 2 * DAY; // Friday
      const b = (await own(pages, { draft_msg_id: 51, draft_single: true })).data.draft;
      // frame 52 is held by the first post; the post's own frame is not a further one
      assert.equal((await edit(pages, { id: b.id, rev: b.rev, draft_more: [52] })).code, "tgposts.draft_frame_taken");
      assert.equal((await edit(pages, { id: b.id, rev: b.rev, draft_more: [51] })).code, "tgposts.draft_more_invalid");
      const other = await edit(pages, { id: b.id, rev: b.rev, draft_more: [41, 60] });
      assert.equal(other.ok, true, other.error);
      assert.deepEqual(other.data.changed, ["draft_more"]);
      assert.deepEqual(other.data.draft.draft, FRAMES(51, [41, 60]));
      // an edit of something else keeps the frames
      const timed = await edit(pages, { id: b.id, rev: b.rev, comment: "first" });
      assert.deepEqual(timed.data.draft.draft, FRAMES(51, [41, 60]));
      // [] removes the further frames, the post keeps its one frame
      const none = await edit(pages, { id: b.id, rev: b.rev, draft_more: [] });
      assert.deepEqual(none.data.changed, ["draft_more"]);
      assert.deepEqual(none.data.draft.draft, SINGLE(51));
      assert.equal("draft_more" in picksOf(env, b.id), false);
      // another photo, or the whole album again, drops the frames named for the old one
      const moved = await edit(pages, { id: a.id, rev: a.rev, draft_msg_id: 61 });
      assert.equal(moved.ok, true, moved.error);
      assert.deepEqual(moved.data.changed, ["draft_msg_id", "draft_more"]);
      assert.deepEqual(moved.data.draft.draft, SINGLE(61));
      const again = await edit(pages, { id: a.id, rev: a.rev, draft_more: [60] });
      assert.deepEqual(again.data.draft.draft, FRAMES(61, [60]));
      const whole = await edit(pages, { id: a.id, rev: a.rev, draft_single: false });
      assert.equal(whole.ok, true, whole.error);
      assert.deepEqual(whole.data.changed, ["draft_single", "draft_more"]);
      assert.deepEqual(whole.data.draft.draft, { chat: "draft_tg", msg_id: 61 });
      // without a photo there is nothing to add frames to
      const off = await edit(pages, { id: a.id, rev: a.rev, draft_msg_id: 0 });
      assert.equal(off.ok, true, off.error);
      assert.equal(
        (await edit(pages, { id: a.id, rev: a.rev, draft_more: [60] })).code,
        "tgposts.draft_single_needs_media",
      );
    });
  },
);

test("the refusal phrase of draft_more says what the list holds and how many", () => {
  assert.match(refusalPhrase("tgposts.draft_more_invalid", { max: 9 }), /draft_more.*9.*draft_msg_id/);
  assert.match(refusalPhrase("tgposts.draft_single_needs_media", {}), /draft_more/);
});

test(
  "draft_more sent as a string by a client with an older schema is read as the same list; words in it are refused",
  { skip },
  async () => {
    const { go, pages, file } = await stack();
    file(SET);
    await withGo(go, async () => {
      const a = (await own(pages, { draft_msg_id: 50 })).data.draft;
      const send = (draft_more) => edit(pages, { id: a.id, rev: a.rev, draft_more });
      assert.deepEqual((await send("[52]")).data.draft.draft, FRAMES(50, [52]));
      assert.deepEqual((await send("41, 60")).data.draft.draft, FRAMES(50, [41, 60]));
      assert.deepEqual((await send("[]")).data.draft.draft, SINGLE(50));
      assert.equal((await send("[photo]")).ok, false);
    });
  },
);
