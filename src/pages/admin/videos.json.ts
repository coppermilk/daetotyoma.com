import type { APIRoute } from "astro";
import { pinRows, sketchRows } from "../../lib/admin";
import overridesJson from "../../../data/merge_overrides.json";

/**
 * Те же данные, что в /admin/videos.csv, но JSON — для скриптов и ноутбуков. pins — все пины всех досок Pinterest: у каждого
 * скетч и причина совпадения (sketch, sketch_reason) — по ним команда video находит скетч и по id пина. merge_file — ручные решения
 * по склейке из файла репозитория (data/merge_overrides.json): страница скетча показывает их рядом с решениями, принятыми на сайте.
 */
export const GET: APIRoute = async () => {
  const [rows, pins] = await Promise.all([sketchRows(), pinRows()]);
  return new Response(
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        count: rows.length,
        merge_file: { merge: overridesJson.merge ?? [], split: overridesJson.split ?? [] },
        videos: rows,
        pins: pins.rows,
      },
      null,
      1,
    ),
    {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    },
  );
};
