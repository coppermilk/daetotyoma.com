import type { APIRoute } from 'astro';
import { announceFeed } from '../../lib/announce';

/**
 * Лента готовых постов о новых роликах (docs/ANNOUNCE.md): один элемент — один скетч, новые сверху, только готовые
 * (все сети собраны или вышло окно ожидания). Поля: id (ключ для дедупа у постера), title, cover, links по сетям —
 * адреса daetotyoma.com/<сеть>/<хеш>, чистая функция от id ролика. Ничего про оформление поста здесь нет: как красить,
 * знает тот, кто отправляет. Отдаётся только через функцию админки (пароль). Пересобирается при каждой сборке сайта.
 */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify(await announceFeed(), null, 1), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
