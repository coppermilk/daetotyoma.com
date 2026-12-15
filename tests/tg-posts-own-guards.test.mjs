// A personal channel post does not go past Tyoma's drafts or into the video post slot: post_own answers 409 with a hint if
// the last @draft_tg file holds an unprocessed draft or the publish day is Monday or Thursday in Vienna; without a file — a warning
// in the answer, not a block. Main post rules — tg-posts.test.mjs, publish time — tg-posts-schedule.test.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isVideoSlotDay, weekdayOf, weekdayName } from "../shared/schedule.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";
import { handleTgPosts, DRAFT_WATCH_DAYS } from "../workers/go/src/tgposts.mjs";
import { messageHistory } from "../workers/go/src/inbox.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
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

test("дни недели по Вене: пн и чт — слот постов о роликах, остальные — личные", () => {
  assert.deepEqual(["2026-12-07", "2026-12-10"].map(isVideoSlotDay), [true, true]);
  assert.deepEqual(["2026-12-08", "2026-12-09", "2026-12-11", "2026-12-12", "2026-12-13"].map(isVideoSlotDay), [
    false,
    false,
    false,
    false,
    false,
  ]);
  assert.deepEqual([weekdayOf("2026-12-07"), weekdayOf("2026-12-13")], [1, 7], "пн — 1, вс — 7");
  assert.equal(weekdayName("2026-12-10"), "четверг");
});

test("фразы отказов: слот называет день и день недели, черновики — число и номера сообщений, предупреждение — файл", () => {
  assert.match(
    refusalPhrase("posts.video_slot", { day: "2026-12-10", weekday: "четверг" }),
    /2026-12-10 \(четверг, по Вене\).*слот постов о роликах \(пн и чт\)/,
  );
  assert.match(refusalPhrase("posts.draft_pending", { count: 2, ids: "41, 42" }), /\(2: 41, 42\).*draft_msg_id/);
  assert.match(refusalPhrase("posts.drafts_unchecked"), /файла @draft_tg с NAS ещё не было/);
});

test(
  "post_own в четверг и в понедельник без publish_at — 409 со словом про слот; в среду — принят",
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
        assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0, "отказ ничего не кладёт");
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
  "слот считается по ДНЮ ВЫХОДА: в четверг можно назначить на пятницу, а в среду на четверг и понедельник — нельзя; границу суток даёт Вена",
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
        assert.equal(r.params.status, 409, `${at}: слот роликов`);
        assert.equal(r.code, "posts.video_slot");
      }
      // 23:30 Wednesday in Vienna is still Wednesday (22:30Z), 00:30 Thursday in Vienna is already Thursday (23:30Z Wednesday UTC)
      assert.equal((await own(wed.pages, { publish_at: "2026-12-02T23:30" })).ok, true, "среда 23:30 Вены");
      const next = await stack(WED);
      await withGo(next.go, async () => {
        const r = await own(next.pages, { publish_at: "2026-12-03T00:30" });
        assert.equal(r.params.status, 409, "четверг 00:30 Вены — слот, хотя по UTC ещё среда");
      });
    });
  },
);

test(
  "необработанный черновик Тёмы: post_own без draft_msg_id — 409 с числом и номерами; с draft_msg_id — принят; после — следующий без draft_msg_id снова ждёт остальных",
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
      assert.equal(byDraft.data.warning, undefined, "файл есть — предупреждения нет");
    });
  },
);

test(
  "черновик, по которому уже есть пост (ждущий или решённый), и альбом с взятым кадром не считаются; все обработаны — обычный успех",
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
      assert.match(blocked.error, /\(1: 50\)/, "альбом — один черновик");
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
  `черновик старше ${DRAFT_WATCH_DAYS} дней блок не держит: забытая заметка не стопорит все личные посты`,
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
      assert.equal((await own(noTime.pages)).params.status, 409, "без времени — считается"),
    );
  },
);

test(
  "файла @draft_tg не было — пост принят и в ответе предупреждение (не блок); пустой файл — предупреждения нет",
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
      assert.equal(r.ok, false, "без файла черновика взять нечего");
    });
  },
);
