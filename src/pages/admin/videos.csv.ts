import type { APIRoute } from 'astro';
import { rowsCsv, sketchRows } from '../../lib/admin';

/** Выгрузка раздела «Видео» админки для Excel и Google Таблиц (см. src/lib/admin.ts). */
export const GET: APIRoute = async () =>
  new Response(rowsCsv(await sketchRows()), { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
