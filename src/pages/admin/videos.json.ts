import type { APIRoute } from "astro";
import { pinRows, sketchRows } from "../../lib/admin";
import overridesJson from "../../../data/merge_overrides.json";

/**
 * The same data as /admin/videos.csv, but JSON — for scripts and notebooks. pins — all pins of all Pinterest boards, each with
 * its sketch and match reason (sketch, sketch_reason) — the video command uses them to find a sketch by pin id too. merge_file —
 * merge overrides from the repository file (data/merge_overrides.json): the sketch page shows them next to those made on the site.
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
