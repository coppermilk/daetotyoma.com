// Сюда TikTok возвращает Тёму после «Разрешить» (адрес зарегистрирован в Login Kit → Web).
// Меняет код на токены, кладёт их в Netlify Blobs, сразу забирает ролики и запускает пересборку.

import { exchangeCode, fetchFeed, saveFeed, setStatus, store, triggerBuild } from "../lib/tiktok.mjs";

const page = (status, title, text) =>
  new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><body style="font:18px/1.55 system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 20px;color:#18181b">
<h1 style="font-size:28px">${title}</h1><p>${text}</p><p><a href="/">На сайт</a></p></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Set-Cookie": "tiktok_state=; Path=/.netlify/functions/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
      },
    },
  );

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export default async (req) => {
  const url = new URL(req.url);
  const params = url.searchParams;

  if (params.get("error")) {
    return page(400, "Доступ не выдан", `TikTok ответил: ${esc(params.get("error_description") || params.get("error"))}. Можно попробовать ещё раз: <a href="/.netlify/functions/tiktok-login">войти через TikTok</a>.`);
  }

  const cookieState = (req.headers.get("cookie") || "").match(/(?:^|;\s*)tiktok_state=([^;]+)/)?.[1];
  if (!params.get("code") || !cookieState || cookieState !== params.get("state")) {
    return page(400, "Ссылка устарела", `Начните заново: <a href="/.netlify/functions/tiktok-login">войти через TikTok</a>.`);
  }

  const s = store();
  let tokens;
  try {
    tokens = await exchangeCode(params.get("code"));
  } catch (err) {
    console.error(err);
    return page(500, "Не получилось", esc(err.message));
  }

  // Сайт привязывается к первому аккаунту, который дал доступ, — чужой вход его не перезапишет.
  const owner = await s.get("owner", { type: "json", consistency: "strong" });
  if (owner && owner.open_id !== tokens.open_id) {
    return page(403, "Это другой аккаунт", "Сайт уже подключён к аккаунту Тёмы. Чтобы сменить аккаунт, удалите ключ owner в Netlify Blobs → tiktok.");
  }
  if (!owner) await s.setJSON("owner", { open_id: tokens.open_id, at: new Date().toISOString() });
  await s.setJSON("tokens", tokens);

  if (!tokens.scope.includes("video.list")) {
    return page(400, "Не хватает разрешения", `TikTok не выдал доступ к списку видео (video.list). <a href="/.netlify/functions/tiktok-login">Войдите ещё раз</a> и оставьте все галочки.`);
  }

  // Ролики забираем сразу, чтобы первая сборка уже была с данными. Если не успеем —
  // плагин сборки заберёт их сам по свежему access-токену.
  let count = null;
  try {
    const feed = await fetchFeed(tokens.access_token);
    await saveFeed(s, feed);
    count = feed.videos.length;
    await setStatus(s, { ok: true, source: "login", videos: count });
  } catch (err) {
    console.error(err);
    await setStatus(s, { ok: false, source: "login", error: err.message });
  }
  const building = await triggerBuild("TikTok connected").catch(() => false);

  return page(
    200,
    "Готово ✅",
    `Сайт подключён к TikTok${count !== null ? `, роликов: ${count}` : ""}. ${building ? "Сайт уже пересобирается — через пару минут цифры появятся на страницах." : "Цифры появятся после ближайшей сборки."} Дальше всё обновляется само каждое утро.`,
  );
};
