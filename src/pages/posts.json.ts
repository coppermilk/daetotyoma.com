import type { APIRoute } from "astro";
import { announceFeed } from "../lib/announce";

/** /posts.json — тот же фид готовых постов, что /admin/posts.json (docs/ANNOUNCE.md), открыто, без пароля: его читает юзербот
 *  на NAS (minion2, движок grid) и дописывает в пост сети, вышедшие после публикации. В нём только то, что и так в канале:
 *  название, обложка YouTube, короткие ссылки. Ключ юзерботу не нужен — как и для /tgedit.json. Сайт статический, поэтому
 *  noindex — строкой в public/_headers, а не заголовком ответа (его сборка теряет). */
export const GET: APIRoute = async () =>
  new Response(JSON.stringify(await announceFeed(), null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
