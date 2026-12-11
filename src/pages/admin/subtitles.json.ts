import type { APIRoute } from "astro";
import { sketchRows } from "../../lib/admin";
import {
  cuesOf,
  cuesOfFile,
  subtitleEntries,
  subtitleUrls,
  tracksOf,
  transcriptText,
  youtubeCaptionsStatus,
} from "../../lib/subtitles";

/**
 * Текст всех публичных роликов для аналитики (команды subtitles и video, ноутбуки): одна запись на ролик — что за ролик, к какому
 * скетчу сборки он подшит, реплики с таймкодами и сплошной текст. Источники — data/subtitles/ (NAS) и субтитры YouTube (docs/SUBTITLES.md), под паролем админки.
 */
export const GET: APIRoute = async () => {
  const rows = await sketchRows();
  const sketchOf = new Map<string, { key: string; title: string }>();
  for (const r of rows) if (r.subtitles) sketchOf.set(r.subtitles.id, { key: r.key, title: r.title });
  const entries = subtitleEntries.map((e) => {
    const cues = cuesOf(e);
    return {
      id: e.id,
      title: e.title,
      date: e.date,
      tiktok_id: e.tiktok_id,
      youtube_id: e.youtube_id,
      duration_s: e.duration_s,
      hashtags: e.hashtags,
      sketch: sketchOf.get(e.id) ?? null, // скетч сборки, к которому подшит текст (null — ролика нет в фидах сетей)
      source: e.source,
      model: e.model,
      quality: e.quality,
      flags: e.flags,
      manual: e.manual,
      cues: cues.map((c) => ({ start: c.start, end: c.end, text: c.text })),
      words: e.words,
      text: transcriptText(cues),
      ...subtitleUrls(e),
      // все дорожки: основная (её реплики выше) и остальные — с репликами и текстом, если у ролика есть и NAS, и YouTube
      tracks: tracksOf(e).map(({ file, ...t }) => {
        if (t.primary) return t;
        const alt = cuesOfFile(file);
        return {
          ...t,
          cues_list: alt.map((c) => ({ start: c.start, end: c.end, text: c.text })),
          text: transcriptText(alt),
        };
      }),
    };
  });
  const body = {
    generated_at: new Date().toISOString(),
    language: "ru",
    youtube_captions: youtubeCaptionsStatus, // последний сбор субтитров YouTube воркером: когда и что ответил (нет права — повторный вход)
    by_source: entries.reduce<Record<string, number>>((m, e) => {
      const k = e.source ?? "none";
      m[k] = (m[k] ?? 0) + 1;
      return m;
    }, {}),
    tracks_by_source: entries
      .flatMap((e) => e.tracks)
      .reduce<Record<string, number>>((m, t) => {
        const k = t.source ?? "none";
        m[k] = (m[k] ?? 0) + 1;
        return m;
      }, {}), // все дорожки, не только основные
    count: entries.length,
    with_text: entries.filter((e) => e.cues.length).length,
    words: entries.reduce((n, e) => n + e.words, 0),
    entries,
  };
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json; charset=utf-8" } });
};
