import type { APIRoute, GetStaticPaths } from 'astro';
import { subtitleEntries, subtitleFile } from '../../../lib/subtitles';

/** Файлы субтитров как есть: /admin/subtitles/<id>.ru.vtt и .srt (под паролем админки; содержимое — data/subtitles/ или текст YouTube из src/data/youtube-captions.json). */
export const getStaticPaths: GetStaticPaths = () =>
  subtitleEntries.flatMap((e) => (e.subtitles ? [`${e.id}.ru.vtt`, `${e.id}.ru.srt`] : [])).map((file) => ({ params: { file } }));

export const GET: APIRoute = ({ params }) => {
  const file = String(params.file);
  const body = subtitleFile(file);
  const type = file.endsWith('.vtt') ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8';
  return new Response(body, { headers: { 'Content-Type': type } });
};
