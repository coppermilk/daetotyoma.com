import type { APIRoute, GetStaticPaths } from "astro";
import { subtitleEntries, subtitleFile } from "../../../lib/subtitles";

/** Files of all subtitle tracks: /admin/subtitles/<id>.ru.vtt and .srt (main), <id>.youtube.ru.vtt and .srt (YouTube next to the NAS text) (behind the admin password; content from data/subtitles/ or the YouTube text in src/data/youtube-captions.json). */
export const getStaticPaths: GetStaticPaths = () =>
  subtitleEntries.flatMap((e) => (e.tracks ?? []).flatMap((t) => [t.vtt, t.srt])).map((file) => ({ params: { file } }));

export const GET: APIRoute = ({ params }) => {
  const file = String(params.file);
  const body = subtitleFile(file);
  const type = file.endsWith(".vtt") ? "text/vtt; charset=utf-8" : "text/plain; charset=utf-8";
  return new Response(body, { headers: { "Content-Type": type } });
};
