import type { APIRoute } from 'astro';
import { sketchRows } from '../../lib/admin';

/** Те же данные, что в /admin/videos.csv, но JSON — для скриптов и ноутбуков. */
export const GET: APIRoute = async () => {
  const rows = await sketchRows();
  return new Response(JSON.stringify({ generated_at: new Date().toISOString(), count: rows.length, videos: rows }, null, 1), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
