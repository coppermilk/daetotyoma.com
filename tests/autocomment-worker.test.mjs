// The autocomment's own text, the worker whole (task 746): POST /autocomment/text, and the hourly check that waits for an own
// text, posts it, or falls back to the bank after 30 minutes. KV and the networks are stubs. Run: npm test.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { allowJsonImports } from "./setup/json-imports.mjs";

allowJsonImports();
const { default: social, internalFetch: internal } = await import("../workers/social/src/index.mjs");
const { COMMENT_SCOPES, HOLD_MINUTES, QUEUE_MAX, TEXT_MAX } = await import("../workers/social/src/autocomment.mjs");

const SOCIAL = "https://social.daetotyoma.com";
const ctx = { waitUntil: () => {} };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const kv = (seed = {}) => {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, String(v)),
    delete: async (k) => void data.delete(k),
    list: async () => ({ keys: [...data.keys()].map((name) => ({ name })), list_complete: true }),
  };
};
const stored = (e, key) => JSON.parse(e.SOCIAL.data.get(key) ?? "null");
const TOKENS = {
  access_token: "t",
  refresh_token: "r",
  expires_at: Date.now() + 3600_000,
  scope: COMMENT_SCOPES.youtube,
};
const post = (e, body, path = "/autocomment/text") =>
  internal(
    new Request(`${SOCIAL}${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
    e,
    ctx,
  );

test("/autocomment/text: a text goes to the queue or to a video; the answer says where; the journal gets a line", async () => {
  const e = { SOCIAL: kv({ "youtube:tokens": TOKENS }) };
  const q = await post(e, { network: "youtube", text: "  own text 1  " });
  assert.equal(q.status, 200);
  assert.deepEqual(await q.json(), {
    ok: true,
    network: "youtube",
    where: "queue",
    video_id: null,
    queued: 1,
    max: QUEUE_MAX,
    text: "own text 1",
  });
  const v = await post(e, { network: "youtube", text: "for abc", video_id: "abc123" });
  assert.equal((await v.json()).where, "video");
  const state = stored(e, "autocomment:youtube");
  assert.deepEqual([state.queue.map((x) => x.text), state.custom.abc123.text], [["own text 1"], "for abc"]);
  const log = stored(e, "sync:log");
  assert.equal(log.filter((x) => x.platform === "autocomment" && x.source === "text").length, 2);
});

test("/autocomment/text: refusals are codes, nothing is stored", async () => {
  const e = { SOCIAL: kv({ "youtube:tokens": TOKENS }) };
  const bad = [
    [{ network: "youtube", text: "a\nb" }, 400, "socialcomment.text_chars"],
    [{ network: "youtube", text: "" }, 400, "socialcomment.text_empty"],
    [{ network: "youtube", text: "x".repeat(TEXT_MAX + 1) }, 400, "socialcomment.text_too_long"],
    [{ network: "youtube", text: "ok", video_id: "no/slash" }, 400, "socialcomment.text_video_id"],
    [{ network: "tiktok", text: "ok" }, 400, "socialcomment.network_unsupported"],
    [{ network: "instagram", text: "ok" }, 409, "socialcomment.text_not_connected"],
    ["not json", 400, "socialcomment.text_bad_body"],
  ];
  for (const [body, status, code] of bad) {
    const r = await post(e, body);
    assert.equal(r.status, status, code);
    assert.equal((await r.json()).error, code);
  }
  assert.equal(stored(e, "autocomment:youtube"), null);
  const get = await internal(new Request(`${SOCIAL}/autocomment/text`), e, ctx);
  assert.equal(get.status, 405);
  // from the internet without the password: the gate answers, the memory stays empty
  const open = await social.fetch(
    new Request(`${SOCIAL}/autocomment/text`, {
      method: "POST",
      body: JSON.stringify({ network: "youtube", text: "x" }),
    }),
    { ...e, DASHBOARD_PASSWORD: "secret" },
    ctx,
  );
  assert.equal(open.status, 401);
  assert.equal(stored(e, "autocomment:youtube"), null);
});

/** The hourly check with a known YouTube video published `minutes` ago and the network's memory `seed`. */
async function hourly({ minutes, seed = {} }) {
  const published = new Date(Date.now() - minutes * 60_000).toISOString();
  const e = {
    DASHBOARD_PASSWORD: "secret",
    SOCIAL: kv({
      "youtube:tokens": TOKENS,
      "youtube:feed": { items: [{ id: "vid1", published_at: published, url: "https://www.youtube.com/shorts/vid1" }] },
      "autocomment:youtube": seed,
    }),
  };
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/channels"))
      return Response.json({ items: [{ contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] });
    if (u.pathname.endsWith("/playlistItems"))
      return Response.json({ items: [{ contentDetails: { videoId: "vid1" } }] });
    if (u.pathname.endsWith("/commentThreads")) {
      sent.push(JSON.parse(init.body).snippet.topLevelComment.snippet.textOriginal);
      return Response.json({ id: "comment1" });
    }
    return new Response("{}", { status: 404 });
  };
  await new Promise((resolve) => {
    const pending = [];
    social.scheduled({ cron: "0 * * * *" }, e, { waitUntil: (p) => pending.push(p) });
    Promise.all(pending).then(resolve);
  });
  return { e, sent };
}

test("hourly check: a waiting video 5 minutes old gets nothing posted, stays marked, and the repeated wait is not journaled", async () => {
  // the first decision (and its mark) comes with the fresh video; here the video is already marked, as an hour or five minutes later
  const marked = new Date(Date.now() - 4 * 60_000).toISOString();
  const { e, sent } = await hourly({ minutes: 5, seed: { waiting: { vid1: marked } } });
  assert.deepEqual(sent, []);
  const state = stored(e, "autocomment:youtube");
  assert.deepEqual(state.waiting, { vid1: marked }, "the first moment stays");
  assert.equal(state.done, undefined);
  const lines = (stored(e, "sync:log") || []).filter((x) => x.platform === "autocomment");
  assert.equal(lines.length, 0, "the repeated wait is silent");
});

test("hourly check: an own text put in while the video waits is posted at once and leaves the queue", async () => {
  const seed = {
    waiting: { vid1: new Date().toISOString() },
    queue: [
      { text: "own text A", at: new Date().toISOString() },
      { text: "own text B", at: new Date().toISOString() },
    ],
  };
  const { e, sent } = await hourly({ minutes: 10, seed });
  assert.deepEqual(sent, ["own text A"]);
  const state = stored(e, "autocomment:youtube");
  assert.deepEqual(
    state.queue.map((x) => x.text),
    ["own text B"],
  );
  assert.equal(state.done.vid1.source, "queue");
  assert.equal(state.done.vid1.comment_id, "comment1");
  assert.deepEqual(state.waiting, {});
  assert.deepEqual(state.used ?? {}, {}, "an own text uses up no bank question");
});

test("hourly check: after the hold the bank's comment goes out with a frame, and no frame twice in a row", async () => {
  const waitedLongEnough = HOLD_MINUTES + 5;
  const seed = { waiting: { vid1: new Date().toISOString() } };
  const first = await hourly({ minutes: waitedLongEnough, seed });
  assert.equal(first.sent.length, 1);
  const state = stored(first.e, "autocomment:youtube");
  assert.equal(state.done.vid1.source, "bank");
  assert.equal(state.last_frame, 0);
  assert.deepEqual(state.waiting, {});
  // a second video on the same memory takes the next frame
  const next = await hourly({
    minutes: waitedLongEnough,
    seed: { ...state, done: {}, used: {}, waiting: { vid1: new Date().toISOString() } },
  });
  assert.notEqual(next.sent[0], first.sent[0]);
  assert.equal(stored(next.e, "autocomment:youtube").last_frame, 1);
});

/** The hourly check with an Instagram reel already in the feed (a manual sync put it there) published `hours` ago. */
async function instagramHourly({ hours, seed = {}, canComment = true }) {
  const published = new Date(Date.now() - hours * 3600_000).toISOString();
  const e = {
    DASHBOARD_PASSWORD: "secret",
    INSTAGRAM_APP_ID: "app",
    INSTAGRAM_APP_SECRET: "secret",
    SOCIAL: kv({
      "instagram:tokens": { access_token: "ig", expires_at: Date.now() + 86400_000 * 30 },
      "instagram:feed": {
        items: [{ id: "reel1", type: "REELS", timestamp: published, permalink: "https://www.instagram.com/reel/r1/" }],
      },
      "autocomment:instagram": seed,
    }),
  };
  const sent = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/debug_token"))
      return Response.json({ data: { scopes: canComment ? [COMMENT_SCOPES.instagram] : [] } });
    if (u.pathname.endsWith("/comments") && init.method === "POST") {
      sent.push(u.searchParams.get("message"));
      return Response.json({ id: "c1" });
    }
    if (u.pathname.endsWith("/media")) return Response.json({ data: [{ id: "reel1" }] });
    return Response.json({});
  };
  await new Promise((resolve) => {
    const pending = [];
    social.scheduled({ cron: "0 * * * *" }, e, { waitUntil: (p) => pending.push(p) });
    Promise.all(pending).then(resolve);
  });
  return { e, sent };
}
const journal = (e) => (stored(e, "sync:log") || []).filter((x) => x.platform === "autocomment");
// own text in the queue, so the decision is "post" at once and does not wait for the hold
const OWN = { queue: [{ text: "own text", at: new Date().toISOString() }] };

test("hourly check: a reel that reached the feed by a manual sync gets its comment once (21.12 case)", async () => {
  const first = await instagramHourly({ hours: 0.2, seed: OWN });
  assert.deepEqual(first.sent, ["own text"]);
  const state = stored(first.e, "autocomment:instagram");
  assert.equal(state.done.reel1.source, "queue");
  assert.equal(journal(first.e)[0].source, "catchup");
  const again = await instagramHourly({ hours: 0.2, seed: { ...state, queue: OWN.queue } });
  assert.deepEqual(again.sent, [], "a repeated check posts nothing");
});

test("hourly check: a reel older than 24 hours gets no catch-up comment", async () => {
  const { sent, e } = await instagramHourly({ hours: 25, seed: OWN });
  assert.deepEqual(sent, []);
  assert.equal(journal(e).length, 0);
});

test("hourly check: without the comment right the catch-up writes nothing to the journal", async () => {
  const { sent, e } = await instagramHourly({ hours: 0.2, seed: OWN, canComment: false });
  assert.deepEqual(sent, []);
  assert.equal(journal(e).length, 0, "dry-run is not journaled by the sweep");
  assert.equal(stored(e, "autocomment:instagram").done, undefined);
});
