// /post-approvals.json — согласованные готовые посты канала для юзербота minion2 (задача №421): он читает фид без токена и
// публикует каждый пост один раз по id — ровно присланный текст с разметкой, сам ничего не собирает. Данные — команда
// post_drafts реестра (воркер go, workers/go/src/tgposts.mjs); здесь только согласованные: ждущих, отклонённых и причин нет.
// Посты не прочитаны — 503: юзербот ждёт следующего опроса, а не считает, что согласованных нет.
import { context, run } from "./_lib/commands.mjs";

// минута: юзербот опрашивает фид по таймеру, а «да» ждёт человек — дольше держать незачем
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "public, max-age=60",
};

export async function onRequestGet({ request, env }) {
  const r = await run("post_drafts", context(env, request, { actor: "public" }), { feed: true });
  if (!r.ok)
    return new Response(JSON.stringify({ error: "посты не прочитаны" }), {
      status: 503,
      headers: { ...HEADERS, "Cache-Control": "no-store" },
    });
  return new Response(JSON.stringify(r.data, null, 1), { headers: HEADERS });
}
