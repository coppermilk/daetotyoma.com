// Плагин сборки Netlify: перед `astro build` кладёт свежие ролики TikTok в src/data/tiktok.json
// и webp-обложки в public/images/tiktok/. Подключается в netlify.toml:
//
//   [[plugins]]
//     package = "./netlify/plugins/tiktok"
//
// Данные берёт из Netlify Blobs (их пишут функции tiktok-callback и tiktok-daily).
// Сборку никогда не валит: если TikTok недоступен, остаются прошлые данные.

import fs from "node:fs/promises";
import path from "node:path";
import { buildData } from "./lib.js";

export const onPreBuild = async ({ inputs, utils }) => {
  const log = (...a) => console.log("[tiktok]", ...a);
  const warn = (...a) => console.warn("[tiktok] ⚠️", ...a);

  const dataOut = path.resolve(inputs.dataFile);
  const coversDir = path.resolve(inputs.coversDir);
  const coversUrl = inputs.coversUrl.replace(/\/$/, "");

  const keepOld = async (reason) => {
    warn(`${reason} — оставляю прошлые данные`);
    try {
      await fs.access(dataOut);
    } catch {
      await fs.mkdir(path.dirname(dataOut), { recursive: true });
      await fs.writeFile(dataOut, JSON.stringify({ fetched_at: null, user: null, totals: { views: 0, likes: 0 }, collections: [], videos: [] }, null, 2));
    }
  };

  try {
    await utils.cache.restore(coversDir);

    const { store, fetchFeed } = await import("../../lib/tiktok.mjs");
    const s = store();
    let feed = await s.get("feed", { type: "json" });

    // Ролики ещё не сохранены (или старше суток), но есть живой access-токен — берём напрямую.
    const stale = !feed || Date.now() - Date.parse(feed.fetched_at) > 26 * 3600 * 1000;
    if (stale) {
      const tokens = await s.get("tokens", { type: "json" });
      if (tokens?.access_token && tokens.access_expires_at > Date.now() + 60_000) {
        try {
          feed = await fetchFeed(tokens.access_token);
          log("ролики получены напрямую из TikTok");
        } catch (err) {
          warn(`TikTok: ${err.message}`);
        }
      }
    }
    if (!feed) return keepOld("TikTok ещё не подключён (откройте /.netlify/functions/tiktok-login)");

    const rules = JSON.parse(await fs.readFile(path.resolve(inputs.rulesFile), "utf8"));
    const data = await buildData(feed, rules, { coversDir, coversUrl, width: inputs.coverWidth, quality: inputs.coverQuality, log, warn });
    await fs.mkdir(path.dirname(dataOut), { recursive: true });
    await fs.writeFile(dataOut, JSON.stringify(data, null, 2));
    await utils.cache.save(coversDir);
    log(`роликов ${data.videos.length}, данные от ${data.fetched_at}; подборки: ${data.collections.map((c) => `${c.id}=${c.videos.length}`).join(", ")}`);
  } catch (err) {
    await keepOld(err.message);
  }
};
