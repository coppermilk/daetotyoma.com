// /post-approvals.json — согласованные черновики автопоста для юзербота minion2 (задача №404): он читает фид без токена и
// публикует свой черновик, только если id и текст совпали знак в знак, один раз. Данные — команда post_drafts реестра
// (решения в воркере go, workers/go/src/postreview.mjs); фид — их публичная часть без причин отказа и ждущих черновиков.
// Решения не прочитаны — 503: юзербот ждёт следующего опроса, а не считает, что «да» нет.
import { context, run } from "./_lib/commands.mjs";

/** Публичная часть решений: согласованные тексты (копия на миг решения) и id отклонённых, без причин, авторов и ждущих черновиков. */
export function approvalsFeed(decided, now = new Date().toISOString()) {
  return {
    version: 1, generated_at: now,
    approved: decided.filter((d) => d.verdict === "yes").map((d) => ({ id: d.id, text: d.text, at: d.at })),
    declined: decided.filter((d) => d.verdict === "no").map((d) => d.id),
  };
}

// минута: юзербот опрашивает фид по таймеру, а «да» ждёт человек — дольше держать незачем
const HEADERS = { "Content-Type": "application/json; charset=utf-8", "X-Robots-Tag": "noindex", "Cache-Control": "public, max-age=60" };

export async function onRequestGet({ request, env }) {
  const r = await run("post_drafts", context(env, request, { actor: "public" }));
  if (!r.ok) return new Response(JSON.stringify({ error: "решения не прочитаны" }), { status: 503, headers: { ...HEADERS, "Cache-Control": "no-store" } });
  return new Response(JSON.stringify(approvalsFeed(r.data.decided || []), null, 1), { headers: HEADERS });
}
