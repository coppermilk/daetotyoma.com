// /links/ на основном домене → link.daetotyoma.com (решение Тёмы: одна версия страницы «Ссылки», на сайте только переход туда).
// На самом поддомене link. корень отдаёт эту страницу (functions/index.js), а этот путь — ту же сборку как есть.
import { LINKS_URL } from "../../shared/site.mjs";
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  if (/^link\./i.test(url.hostname)) return env.ASSETS.fetch(request);
  return Response.redirect(LINKS_URL, 301);
}
