// The video post cover: 1280×720 (maxresdefault) if it exists, otherwise 640×480, otherwise 480×360. hqdefault was too blurry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { youtubeCover } from "../shared/video-thumb.mjs";

const answer = (have) => async (url) => ({ ok: have.some((s) => url.endsWith(`/${s}.jpg`)) });

test("maxresdefault exists: take it (1280 px)", async () => {
  assert.equal(
    await youtubeCover("abcdefghijk", answer(["maxresdefault", "sddefault", "hqdefault"])),
    "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg",
  );
});
test("no maxresdefault: sddefault (640 px)", async () => {
  assert.equal(
    await youtubeCover("abcdefghijk", answer(["sddefault", "hqdefault"])),
    "https://i.ytimg.com/vi/abcdefghijk/sddefault.jpg",
  );
});
test("neither exists or the network failed: hqdefault, every video has it", async () => {
  assert.equal(
    await youtubeCover("abcdefghijk", answer(["hqdefault"])),
    "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
  );
  assert.equal(
    await youtubeCover("abcdefghijk", async () => {
      throw new Error("offline");
    }),
    "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
  );
});
