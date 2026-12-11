import type { APIRoute } from "astro";
import { allShortLinks } from "../../lib/golinks";

/**
 * Снимок всех коротких ссылок go.daetotyoma.com на момент сборки (имя → адрес, заметка, источник, дата): резервная копия,
 * которая остаётся в каждом деплое сайта. Восстановить базу сокращателя: POST /api/import с этим JSON (см. /developers/).
 * Отдаётся только через функцию админки (пароль). Пустой список — если при сборке не было пароля или сервис не ответил.
 */
export const GET: APIRoute = async () => {
  const links = (await allShortLinks()).map(({ slug, url, note, source, created_at }) => ({
    slug,
    url,
    note,
    source,
    created_at,
  }));
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), count: links.length, links }, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
