// Каждое утро: продлевает доступ к TikTok, забирает свежие цифры и запускает пересборку сайта.
// Пересборка заодно обновляет и ленту YouTube.
//
// 03:00 UTC = 04:00 по Вене зимой, 05:00 летом.
// Запустить вручную: Netlify → Logs & metrics → Functions → tiktok-daily → Run now.

import { fetchFeed, refreshAndSave, saveFeed, setStatus, store, triggerBuild } from "../lib/tiktok.mjs";

export default async () => {
  const s = store();
  try {
    const tokens = await refreshAndSave(s);
    const feed = await fetchFeed(tokens.access_token);
    await saveFeed(s, feed);
    await setStatus(s, { ok: true, source: "daily", videos: feed.videos.length });
    console.log(`TikTok: ${feed.videos.length} роликов`);
  } catch (err) {
    console.error(err);
    await setStatus(s, { ok: false, source: "daily", error: err.message });
    // Сайт всё равно пересобираем: YouTube обновится, TikTok останется со вчерашними цифрами.
  }
  console.log("build hook:", await triggerBuild("daily TikTok/YouTube refresh"));
};

export const config = {
  schedule: "0 3 * * *",
};
