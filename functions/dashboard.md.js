// Публичная доска агентов: этот адрес без хвоста (/dashboard, /dashboard.json, /dashboard.txt, /dashboard.md) — тот же обработчик,
// что и functions/dashboard/[[path]].js; формат берётся из расширения.
import { handleBoard } from "./_lib/board-http.mjs";
export const onRequest = ({ request, env }) => {
  const url = new URL(request.url);
  return handleBoard("public", request, env, url, url.pathname.replace(/^\/dashboard/, ""), { actor: "public" });
};
