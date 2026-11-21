import type { APIRoute, GetStaticPaths } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { SUBTITLES_DIR, subtitleEntries } from '../../../lib/subtitles';

/** Файлы субтитров как есть: /admin/subtitles/<id>.ru.vtt и .srt (под паролем админки; содержимое — data/subtitles/). */
export const getStaticPaths: GetStaticPaths = () =>
  subtitleEntries.flatMap((e) => (e.subtitles ? [e.subtitles.ru.vtt, e.subtitles.ru.srt] : [])).map((file) => ({ params: { file } }));

export const GET: APIRoute = ({ params }) => {
  const file = String(params.file);
  const body = fs.readFileSync(path.join(SUBTITLES_DIR, path.basename(file)));
  const type = file.endsWith('.vtt') ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8';
  return new Response(body, { headers: { 'Content-Type': type } });
};
