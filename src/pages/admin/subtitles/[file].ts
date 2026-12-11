import type { APIRoute, GetStaticPaths } from "astro";
import { subtitleEntries, subtitleFile } from "../../../lib/subtitles";

/** Файлы всех дорожек субтитров: /admin/subtitles/<id>.ru.vtt и .srt (основная), <id>.youtube.ru.vtt и .srt (YouTube рядом с текстом NAS) (под паролем админки; содержимое — data/subtitles/ или текст YouTube из src/data/youtube-captions.json). */
export const getStaticPaths: GetStaticPaths = () =>
  subtitleEntries.flatMap((e) => (e.tracks ?? []).flatMap((t) => [t.vtt, t.srt])).map((file) => ({ params: { file } }));

export const GET: APIRoute = ({ params }) => {
  const file = String(params.file);
  const body = subtitleFile(file);
  const type = file.endsWith(".vtt") ? "text/vtt; charset=utf-8" : "text/plain; charset=utf-8";
  return new Response(body, { headers: { "Content-Type": type } });
};
