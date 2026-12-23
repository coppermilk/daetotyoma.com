// The channel rule "judge a video's content by its speech transcript" (team rules, «Сайт и Telegram»): the video and videos
// commands return no_text: true for a sketch without a transcript (functions/_lib/commands.mjs). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { command } from "../functions/_lib/commands.mjs";

const VIDEOS = {
  generated_at: "2026-11-27T00:00:00Z",
  count: 2,
  videos: [
    { key: "a", title: "С текстом", views: 10, by: { tiktok: { id: "111" } }, subtitles: { id: "sub-a" } },
    { key: "b", title: "Без текста", views: 5, by: { tiktok: { id: "222" } }, subtitles: null },
  ],
};
const SUBS = { entries: [{ id: "sub-a", source: "nas", text: "привет", cues: [], tracks: [] }] };
const ctx = {
  assets: async (p) => (p === "/admin/videos.json" ? VIDEOS : p === "/admin/subtitles.json" ? SUBS : null),
};

test("videos: no_text for a sketch without a transcript", async () => {
  const r = await command("videos").run(ctx, {});
  assert.equal(r.ok, true);
  assert.deepEqual(Object.fromEntries(r.data.videos.map((v) => [v.key, v.no_text])), { a: false, b: true });
});

test("video: transcript null → no_text true, text present → false", async () => {
  const none = await command("video").run(ctx, { id: "222" });
  assert.equal(none.data.transcript, null);
  assert.equal(none.data.no_text, true);
  const some = await command("video").run(ctx, { id: "111" });
  assert.equal(some.data.transcript.text, "привет");
  assert.equal(some.data.no_text, false);
});
