// /merge-overrides.json — ручные решения по склейке роликов в скетчи, принятые на странице скетча в админке (кнопки «Склеить с…» и
// «Разделить»; команда video_merge, KV ADMIN_KV, ключ video:merge). Открытый фид без секретов: имена — коды коротких ссылок копий.
// Его читает шаг сборки scripts/fetch-feeds.mjs и кладёт рядом с фидами сетей; склейка (src/lib/shorts.ts) складывает его с файлом
// репозитория data/merge_overrides.json. Формат тот же, что у файла: { merge: [[имена]], split: [[имена]] }.
import { readMerge } from "./_lib/commands.mjs";

export async function onRequestGet({ env }) {
  const d = await readMerge(env); // хранилище недоступно — пустой фид: сборка оставит прошлый файл
  const body = {
    generated_at: new Date().toISOString(),
    storage: !!env.ADMIN_KV,
    merge: d.merge.map((x) => x.names),
    split: d.split.map((x) => x.names),
  };
  return new Response(JSON.stringify(body, null, 1), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
