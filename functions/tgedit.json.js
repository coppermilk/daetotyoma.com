// /tgedit.json — фид редактора канала, который читает движок minion2. Сборка кладёт сюда все одобренные пакеты
// (src/pages/tgedit.json.ts); эта функция убирает те, что движок уже прошёл (команда tgedit реестра: итог движка из отчётов
// версий), и добавляет skipped — пропущенное с причиной. Итог не получен — отдаётся фид сборки как есть: движок всё равно не
// применит пакет дважды (apply_once), а новый пакет не застрянет из-за сбоя отчётов.
import { context, run } from "./_lib/commands.mjs";

// 5 минут: движок опрашивает фид по таймеру, а новый пакет появляется только с деплоем — свежее не нужно
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "public, max-age=300",
};

export async function onRequestGet({ request, env }) {
  const r = await run("tgedit", context(env, request, { actor: "public" }));
  if (r.ok) return new Response(JSON.stringify(r.data.feed, null, 1), { headers: HEADERS });
  const built = await env.ASSETS.fetch(request);
  return new Response(built.body, { status: built.status, headers: { ...HEADERS, "X-Tgedit-Report": "unavailable" } });
}
