// Channel post publish time: publish_at in post_own, post_approve and post_text, the userbot feed, the daily limit by Vienna,
// post_drafts with status scheduled, post_revoke of a scheduled one. The main set of channel posts — tg-posts.test.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PUBLISH_AHEAD_DAYS, parsePublishAt, viennaDay } from "../shared/schedule.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";
import { handleTgPosts, tgPostsTick, STUCK_MS, FEED_LIMIT } from "../workers/go/src/tgposts.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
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

test("publish_at: пусто — выхода по времени нет; время по Вене зимой (UTC+1) и летом (UTC+2) → UTC; с поясом — как есть", () => {
  for (const empty of [undefined, null, ""]) assert.deepEqual(parsePublishAt(empty, T0), { at: null });
  assert.deepEqual(parsePublishAt("2026-12-20T18:00", T0), { at: "2026-12-20T17:00:00.000Z" });
  assert.deepEqual(parsePublishAt("2026-12-20 18:00", T0), { at: "2026-12-20T17:00:00.000Z" }, "пробел вместо T");
  assert.deepEqual(parsePublishAt("  2026-12-20T18:00:30 ", T0), { at: "2026-12-20T17:00:30.000Z" }, "секунды");
  assert.deepEqual(parsePublishAt("2027-05-20T18:00", T0), { at: "2027-05-20T16:00:00.000Z" }, "летнее время");
  assert.deepEqual(parsePublishAt("2026-12-20T17:00:00Z", T0), { at: "2026-12-20T17:00:00.000Z" });
  assert.deepEqual(parsePublishAt("2026-12-20T18:00:00+01:00", T0), { at: "2026-12-20T17:00:00.000Z" });
});

test("publish_at: не дата, несуществующий день, 25 часов, не строка — отказ invalid", () => {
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

test("publish_at: границы — «сейчас» можно, на миллисекунду раньше нельзя; 180 дней можно, на миллисекунду больше нельзя", () => {
  const now = Date.parse("2026-12-20T17:00:00.000Z");
  assert.equal(parsePublishAt("2026-12-20T17:00:00Z", now).at, "2026-12-20T17:00:00.000Z");
  assert.equal(parsePublishAt("2026-12-20T16:59:59.999Z", now).error, "posts.publish_at_past");
  // Vienna wall time at the same boundary: 18:00 in Vienna is 17:00Z
  assert.equal(parsePublishAt("2026-12-20T18:00", now).at, "2026-12-20T17:00:00.000Z");
  assert.equal(parsePublishAt("2026-12-20T17:59", now).error, "posts.publish_at_past", "17:59 в Вене — это 16:59Z");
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

test("publish_at: перевод часов — осенью дважды бывший час берётся первый, весеннего часа нет", () => {
  const now = Date.parse("2026-10-01T00:00:00Z");
  assert.equal(
    parsePublishAt("2026-10-25T02:30", now).at,
    "2026-10-25T00:30:00.000Z",
    "02:30 было дважды: первое — летнее",
  );
  assert.equal(parsePublishAt("2026-10-25T03:30", now).at, "2026-10-25T02:30:00.000Z");
  assert.deepEqual(parsePublishAt("2027-03-28T02:30", Date.parse("2027-03-01T00:00:00Z")), {
    error: "posts.publish_at_gap",
    params: { time: "2027-03-28T02:30" },
  });
  assert.equal(parsePublishAt("2027-03-28T03:30", Date.parse("2027-03-01T00:00:00Z")).at, "2027-03-28T01:30:00.000Z");
});

test("день выхода — по Вене, а не по UTC: 00:30 Вены ещё вчера по UTC, 23:30 Вены уже сегодня", () => {
  assert.equal(viennaDay("2026-12-09T23:30:00.000Z"), "2026-12-10");
  assert.equal(viennaDay("2026-12-10T22:30:00.000Z"), "2026-12-10");
  assert.equal(viennaDay("2026-12-10T23:30:00.000Z"), "2026-12-11");
  assert.equal(viennaDay("2027-06-18T21:59:00.000Z"), "2027-06-18", "летом Вена +2");
  assert.equal(viennaDay("2027-06-18T22:00:00.000Z"), "2027-06-19");
});

test("фразы отказов publish_at: у каждого кода есть фраза с теми же параметрами", () => {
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
  "post_own с publish_at: в базе UTC, в post_drafts publish_at; битое, прошедшее и дальше 180 дней — отказ словами; без поля — как раньше",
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
      assert.match((await own(pages, "послезавтра")).error, /publish_at: дата и время выхода по Вене/);
      assert.match((await own(pages, "2026-12-02T10:00")).error, /уже прошло/);
      assert.match(
        (await own(pages, "2027-12-20T18:00")).error,
        /не дальше 180 дней вперёд \(до 2027-0[56]-\d\d по Вене\)/,
      );
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 1, "отказы ничего не кладут");
    });
    const plain = await stack();
    await withGo(plain.go, async () => {
      const r = await own(plain.pages);
      assert.equal(r.ok, true, r.error);
      assert.equal("publish_at" in r.data.draft, false, "без поля ответ прежний");
      assert.equal(plain.env.DB.raw.prepare("SELECT publish_at FROM tg_posts").get().publish_at, null);
    });
  },
);

test(
  "лимит «1 личный пост в сутки» по дню выхода: при лежащем в очереди первом второй на другой день кладётся, на тот же — 429",
  { skip },
  async () => {
    const { go, pages } = await stack();
    await withGo(go, async () => {
      const a = await own(pages, "2026-12-20T18:00");
      assert.equal(a.ok, true, a.error);
      const b = await own(pages, "2026-12-23T18:00");
      assert.equal(b.ok, true, "второй — на другой день, при лежащем первом");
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
  "лимит считается по Вене, не по UTC: 00:30 и 23:30 Вены одного дня — одно место, 23:30 и 00:30 соседних дней — два",
  { skip },
  async () => {
    const { go, pages } = await stack();
    await withGo(go, async () => {
      // 11.12 00:30 Vienna = 10.12 23:30Z; 11.12 23:30 Vienna = 11.12 22:30Z — different UTC days, one Vienna day
      assert.equal((await own(pages, "2026-12-11T00:30")).ok, true);
      assert.equal((await own(pages, "2026-12-11T23:30")).status ?? (await own(pages, "2026-12-11T23:30")).ok, false);
      // 11.12 23:30 Vienna = 22:30Z and 12.12 00:30 Vienna = 23:30Z — one UTC day, two Vienna days
      assert.equal((await own(pages, "2026-12-12T00:30")).ok, true);
      assert.equal((await own(pages, "2026-12-11T23:30")).ok, false, "11.12 занято первым постом");
      assert.equal((await own(pages, "2026-12-12T23:30")).ok, false, "12.12 занято");
      assert.equal((await own(pages, "2026-12-13T00:00")).ok, true);
    });
  },
);

test(
  "без publish_at лимит прежний: сутки от создания; пост, назначенный на сегодня, занимает сегодняшнее «сразу», назначенный на другой день — нет",
  { skip },
  async () => {
    const { go, pages, state } = await stack();
    await withGo(go, async () => {
      assert.equal((await own(pages, "2026-12-20T18:00")).ok, true, "запланирован на другой день");
      const now = await own(pages);
      assert.equal(now.ok, true, "«сразу» не занят планом на другой день");
      const again = await own(pages);
      assert.equal(again.ok, false);
      assert.match(again.error, /не больше 1 текстового поста в сутки: сегодня уже own-/);
      // a day later "now" is allowed again (two days later: "now" is not allowed on a Vienna Thursday)
      state.now += 2 * DAY + H;
      assert.equal((await own(pages)).ok, true);
    });
    const today = await stack();
    await withGo(today.go, async () => {
      assert.equal((await own(today.pages, "2026-12-02T21:00")).ok, true, "сегодня вечером по Вене");
      const r = await own(today.pages);
      assert.equal(r.ok, false, "стоящий на сегодня пост занимает и «сразу»");
      assert.match(r.error, /сегодня уже own-/);
    });
  },
);

// ---------- the feed, status scheduled, the feed does not break ----------

test(
  "«да» с publish_at: пока время не пришло — статус scheduled, в фид не идёт; пришло — идёт с publish_at, версия фида та же",
  { skip },
  async () => {
    const { go, pages, state } = await stack();
    await withGo(go, async () => {
      const id = await approvedOwn(pages, "2026-12-05T18:00"); // 17:00Z
      assert.deepEqual((await feed(pages)).posts, [], "время не пришло");
      const d = await drafts(pages);
      assert.equal(d.decided[0].status, "scheduled");
      assert.equal(d.decided[0].publish_at, "2026-12-05T17:00:00.000Z");
      assert.deepEqual([d.counts.waiting, d.counts.scheduled, d.counts.stuck], [1, 1, 0]);
      assert.match((await run("post_drafts", await as(pages, "admin"))).summary, /ждут даты: 1/);
      assert.deepEqual((await run("post_drafts", await as(pages, "admin"), { feed: true })).data.posts, []);
      state.now = Date.parse("2026-12-05T16:59:59.999Z");
      assert.deepEqual((await feed(pages)).posts, [], "за миллисекунду до времени");
      state.now = Date.parse("2026-12-05T17:00:00.000Z");
      const f = await feed(pages);
      assert.equal(f.version, 2);
      assert.deepEqual(
        f.posts.map((p) => [p.id, p.publish_at, p.links, p.cover]),
        [[id, "2026-12-05T17:00:00.000Z", {}, null]],
        "ровно в назначенный момент пост отдаётся, в элементе publish_at",
      );
      assert.equal((await drafts(pages)).decided[0].status, "yes", "время пришло — обычный «да»");
    });
  },
);

test("пост без publish_at в фиде как раньше: элемент без поля publish_at", { skip }, async () => {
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
  "запланированные не занимают окно фида: FEED_LIMIT постов с будущим временем не мешают обычному «да»",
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
        "все запланированные видны в post_drafts, не только последние решения",
      );
    });
  },
);

// ---------- post_approve and post_text ----------

test(
  "post_approve: publish_at только с yes; перекрывает заданное при post_own; битое — 400 и пост остаётся ждать",
  { skip },
  async () => {
    const { env, go, pages } = await stack();
    await withGo(go, async () => {
      const made = await own(pages, "2026-12-20T18:00");
      const { id, rev } = made.data.draft;
      const ah = await as(pages, "audience-head");
      const no = await run("post_approve", ah, { id, verdict: "no", reason: "нет", publish_at: "2026-12-23T18:00" });
      assert.match(no.error, /назначается только вместе с verdict yes/);
      assert.match(
        (await run("post_approve", ah, { id, verdict: "yes", rev, publish_at: "вчера" })).error,
        /publish_at: дата и время/,
      );
      assert.match(
        (await run("post_approve", ah, { id, verdict: "yes", rev, publish_at: "2026-12-02T10:00" })).error,
        /уже прошло/,
      );
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?").get(id).status, "pending");
      const ok = await run("post_approve", ah, { id, verdict: "yes", rev, publish_at: "2026-12-22T09:30" });
      assert.equal(ok.ok, true, ok.error);
      assert.equal(ok.data.review.publish_at, "2026-12-22T08:30:00.000Z", "перекрыло 20.12");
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
  "post_approve без publish_at и без заданного ранее — «да» как раньше: статус yes, пост в фиде сразу",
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
  "post_text поста о ролике: publish_at ложится в строку, пустое поле его не трогает, битое — 400; «да» отдаёт пост не раньше",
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
      assert.match(
        (await run("post_text", ah, { id: NEW.id, rev: draft.rev, text, basis: BASIS, publish_at: "2027-12-20T18:00" }))
          .error,
        /не дальше 180 дней/,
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
      assert.equal(again.data.draft.publish_at, "2026-12-08T16:00:00.000Z", "без поля время сохранилось");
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
  "post_revoke запланированного поста: снимок канала не нужен, пост уходит в «нет» и не выйдет; после времени — по прежним правилам",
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
      assert.deepEqual((await feed(pages)).posts, [], "время пришло, но «да» снято");
      // a post whose time has come needs the snapshot as before
      state.now = T0 + H;
      const id2 = await approvedOwn(pages, "2026-12-23T18:00");
      state.now = Date.parse("2026-12-23T17:30:00Z");
      assert.match(
        (await run("post_revoke", await as(pages, "audience-head"), { id: id2, reason: "поздно" })).error,
        /снимок канала недоступен/,
      );
    });
  },
);

// ---------- checking against the channel ----------

test(
  "«не вышел» считается от времени выхода, а не от «да»: запланированный пост за недели вперёд не числится сбоем",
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
  "запланированный пост ещё не вышедшим не проверяется по каналу: опубликованный текст до времени выхода не засчитывается",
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

test("№641: описания post_own, post_text, post_approve, post_drafts и post_revoke учат ставить publish_at", async () => {
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  for (const name of ["post_own", "post_text", "post_approve", "post_drafts", "post_revoke"]) {
    const d = COMMANDS.find((c) => c.name === name)?.description ?? "";
    assert.match(d, /publish_at/, `${name}: нет publish_at`);
    assert.match(d, /2026-12-18T18:00/, `${name}: нет примера по Вене`);
    assert.match(d, /180 дней/, `${name}: нет границы`);
    assert.match(d, /scheduled/, `${name}: нет статуса scheduled`);
    assert.match(d, /post_revoke/, `${name}: нет переноса`);
    assert.match(d, /по дню publish_at/, `${name}: нет лимита по дню`);
  }
});
