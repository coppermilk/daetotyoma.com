import type { APIRoute } from 'astro';
import { buildFeed } from '../../shared/tgedit.mjs';

/** /tgedit.json — фид редактора канала Telegram: одобренные (слитые в main) пакеты правок из data/tgedit/*.json.
 *  Читает юзербот на NAS (minion2, движок tgedit) без токена; схема и правила — shared/tgedit.mjs, docs/FEEDS.md. */
const files = import.meta.glob('../../data/tgedit/*.json', { eager: true, import: 'default' });

export const GET: APIRoute = () => {
  const named = Object.fromEntries(Object.entries(files).map(([p, v]) => [p.split('/').pop() as string, v]));
  return new Response(JSON.stringify(buildFeed(named), null, 1), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Robots-Tag': 'noindex' },
  });
};
