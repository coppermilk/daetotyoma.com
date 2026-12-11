// Обложка поста о ролике (№609): 1280×720 (maxresdefault), если она есть, иначе 640×480, иначе 480×360. hqdefault был «шакалом».
import { test } from "node:test";
import assert from "node:assert/strict";
import { youtubeCover } from "../shared/video-thumb.mjs";

const answer = (have) => async (url) => ({ ok: have.some((s) => url.endsWith(`/${s}.jpg`)) });

test("есть maxresdefault — берём его (1280 px)", async () => {
  assert.equal(
    await youtubeCover("abcdefghijk", answer(["maxresdefault", "sddefault", "hqdefault"])),
    "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg",
  );
});
test("maxresdefault нет — sddefault (640 px)", async () => {
  assert.equal(
    await youtubeCover("abcdefghijk", answer(["sddefault", "hqdefault"])),
    "https://i.ytimg.com/vi/abcdefghijk/sddefault.jpg",
  );
});
test("нет обоих или сеть упала — hqdefault, он есть у каждого ролика", async () => {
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
