import { allSketches, PLATFORM_NAMES, type Platform, type Short } from "./shorts";
import { shortLinks, sourceKey } from "./golinks";
import { subtitleForSketch, summaryOf, type SubtitleSummary } from "./subtitles";
import { loadPinterest, type Pin } from "./feeds";
import { firstPublished, pinSketches, type PinSketch } from "./top";
import { pinViews } from "../../shared/metrics.mjs";
import platformsJson from "../../data/platforms.json";

/**
 * Данные для раздела «Видео» админки и выгрузок /admin/videos.csv и /admin/videos.json: один скетч = одна строка, копии
 * в сетях собраны вместе (склейка — src/lib/shorts.ts), цифры по каждой сети и суммарно, хештеги, рубрика
 * (название, которое повторяется у нескольких выпусков, например «Если бы я учился в Хогвартсе»).
 */
export const PLATFORM_ORDER: Exclude<Platform, "pinterest">[] = ["tiktok", "youtube", "instagram"];

export interface PlatformStat {
  id: string;
  url: string;
  title: string;
  views: number;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saved: number | null;
  published: string | null;
  duration: number | null;
  short?: string | null; // короткая ссылка go.daetotyoma.com на этот ролик, если воркер go её завёл
  short_clicks?: number | null; // переходов по ней
}
/** Пин Pinterest, подклеенный к скетчу (by.pinterest): views — видео-просмотры за 90 дней (флаг PINTEREST_VIEWS в shared/metrics.mjs включён), null — у пина их нет. */
export interface PinStat {
  id: string;
  url: string;
  title: string;
  views: number | null;
  published: string | null;
  is_video: boolean;
  stats: Pin["stats"] | null; // 90 дней до stats.as_of: показы, сохранения, клики, переходы, видео-просмотры
  lifetime: Pin["lifetime"] | null; // за всё время (без видео-просмотров)
  match: string; // почему пин — копия этого скетча (название + время)
  short?: string | null;
  short_clicks?: number | null;
}
/** Пин в /admin/videos.json → pins: все пины всех досок, у каждого — скетч и причина (или почему не подклеен). */
export interface PinRow {
  id: string;
  url: string;
  title: string;
  board: string;
  created_at: string | null;
  is_video: boolean;
  stats: Pin["stats"] | null;
  lifetime: Pin["lifetime"] | null;
  sketch: PinSketch | null;
  sketch_reason: string;
}

export interface SketchRow {
  key: string;
  title: string; // без хештегов
  kind: "short" | "long";
  series: string | null; // рубрика: повторяющееся название
  tags: string[];
  published: string | null; // самая ранняя публикация
  year: string;
  duration: number | null;
  best: Platform; // где больше всего просмотров
  platforms: Exclude<Platform, "pinterest">[]; // сети склейки; пин скетча — by.pinterest
  by: Partial<Record<Exclude<Platform, "pinterest">, PlatformStat>> & { pinterest?: PinStat };
  views: number;
  likes: number;
  comments: number;
  shares: number;
  er: number | null; // лайки / просмотры
  subtitles: SubtitleSummary | null; // текст ролика (data/subtitles/): есть ли, откуда, сколько реплик и слов, адреса .vtt/.srt
}

export const cleanTitle = (t: string) =>
  t.replace(/#\S+/g, "").replace(/@\S+/g, "").replace(/\s+/g, " ").trim() || t.trim();
const add = (a: number | null, b: number | null) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));

/** Самое частое значение (при равенстве — самое короткое). */
function mode(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
}

let memo: Promise<SketchRow[]> | null = null;
let pinMemo: Promise<{ rows: PinRow[]; bySketch: Map<string, Pin> }> | null = null;
const DEDUPE_DAYS = platformsJson.shorts.dedupe_days ?? 14;
const sketchId = (key: string, published: string | null) => `${key}|${published ?? ""}`;

/** Пины всех досок → скетч по правилу pinMatcher (название + время, src/lib/top.ts); bySketch — пин скетча по ключу и дате. */
export function pinRows(): Promise<{ rows: PinRow[]; bySketch: Map<string, Pin> }> {
  pinMemo ??= allSketches().then(({ sketches }) => {
    const boards = loadPinterest()?.boards ?? [];
    const list = sketches.map((s) => ({ key: s.key, title: cleanTitle(s.title), published: firstPublished(s) }));
    const match = pinSketches(boards, list, DEDUPE_DAYS);
    const bySketch = new Map<string, Pin>();
    const rows: PinRow[] = [];
    const seen = new Set<string>();
    for (const b of boards)
      for (const pin of b.pins) {
        if (seen.has(pin.id)) continue;
        seen.add(pin.id);
        const m = match.get(pin.id);
        if (m?.sketch) bySketch.set(sketchId(m.sketch.key, m.sketch.published), pin);
        rows.push({
          id: pin.id,
          url: pin.url,
          title: pin.title || pin.description,
          board: b.name,
          created_at: pin.created_at,
          is_video: !!pin.is_video,
          stats: pin.stats ?? null,
          lifetime: pin.lifetime ?? null,
          sketch: m?.sketch ?? null,
          sketch_reason: m?.reason ?? "",
        });
      }
    return { rows, bySketch };
  });
  return pinMemo;
}

export function sketchRows(): Promise<SketchRow[]> {
  memo ??= Promise.all([allSketches(), shortLinks(), pinRows()]).then(([{ sketches }, go, pins]) => {
    const byKey = new Map<string, Short[]>();
    for (const s of sketches) if (s.key.length >= 4) byKey.set(s.key, [...(byKey.get(s.key) ?? []), s]);
    const series = new Map<string, string>();
    for (const [key, list] of byKey) if (list.length >= 2) series.set(key, mode(list.map((s) => cleanTitle(s.title))));

    return sketches.map((s): SketchRow => {
      const all = [s, ...s.copies];
      const by: SketchRow["by"] = {};
      for (const c of all) {
        if (c.platform === "pinterest") continue; // пины в склейку не идут: пин скетча — ниже, по названию и времени
        const net = c.platform;
        const prev = by[net];
        if (!prev) {
          by[net] = {
            id: c.id,
            url: c.url,
            title: c.title,
            views: c.views,
            likes: c.likes,
            comments: c.comments,
            shares: c.shares,
            saved: c.saved,
            published: c.published,
            duration: c.duration,
          };
        } else {
          // повтор в той же сети — складываем
          prev.views += c.views;
          prev.likes = add(prev.likes, c.likes);
          prev.comments = add(prev.comments, c.comments);
          prev.shares = add(prev.shares, c.shares);
          prev.saved = add(prev.saved, c.saved);
        }
      }
      const platforms = PLATFORM_ORDER.filter((p) => by[p]);
      for (const p of platforms) {
        const l = go.get(sourceKey(p, by[p]!.id, by[p]!.url));
        if (l) {
          by[p]!.short = l.short;
          by[p]!.short_clicks = l.clicks;
        }
      }
      const pin = pins.bySketch.get(sketchId(s.key, firstPublished(s)));
      const pinRow = pin ? pins.rows.find((r) => r.id === pin.id) : null;
      if (pin && pinRow?.sketch) {
        const l = go.get(sourceKey("pinterest", pin.id, pin.url));
        by.pinterest = {
          id: pin.id,
          url: pin.url,
          title: pin.title || pin.description,
          views: pinViews(pin),
          published: pin.created_at,
          is_video: !!pin.is_video,
          stats: pin.stats ?? null,
          lifetime: pin.lifetime ?? null,
          match: pinRow.sketch.reason,
          ...(l ? { short: l.short, short_clicks: l.clicks } : {}),
        };
      }
      const views = all.reduce((n, c) => n + c.views, 0) + (by.pinterest?.views ?? 0); // видео-просмотры пина (флаг PINTEREST_VIEWS)
      const likes = all.reduce((n, c) => n + (c.likes ?? 0), 0);
      const comments = all.reduce((n, c) => n + (c.comments ?? 0), 0);
      const shares = all.reduce((n, c) => n + (c.shares ?? 0), 0);
      const dates = all
        .map((c) => c.published)
        .filter((d): d is string => !!d)
        .sort();
      const published = dates[0] ?? null;
      return {
        key: s.key,
        title: cleanTitle(s.title),
        kind: s.kind,
        series: series.get(s.key) ?? null,
        tags: [...new Set(all.flatMap((c) => c.tags))].sort(),
        published,
        year: published ? published.slice(0, 4) : "",
        duration: all.map((c) => c.duration).find((d) => d != null) ?? null,
        best: s.platform,
        platforms,
        by,
        views,
        likes,
        comments,
        shares,
        er: views > 0 ? likes / views : null,
        subtitles: (() => {
          const e = subtitleForSketch(by);
          return e ? summaryOf(e) : null;
        })(),
      };
    });
  });
  return memo;
}

/** CSV для Excel и Google Таблиц: BOM, разделитель «;», числа без форматирования. */
export function rowsCsv(rows: SketchRow[]): string {
  const cols = [
    "название",
    "рубрика",
    "тип",
    "дата",
    "длительность_с",
    "хештеги",
    "сети",
    "просмотры_всего",
    "лайки_всего",
    "комментарии_всего",
    "репосты_всего",
    "вовлечённость",
    "субтитры_слов",
  ];
  for (const p of PLATFORM_ORDER) {
    const n = PLATFORM_NAMES[p];
    cols.push(
      `${n}_просмотры`,
      `${n}_лайки`,
      `${n}_комментарии`,
      `${n}_репосты`,
      `${n}_сохранения`,
      `${n}_дата`,
      `${n}_ссылка`,
      `${n}_короткая_ссылка`,
      `${n}_переходы`,
    );
  }
  const cell = (v: unknown) => {
    if (v == null) return "";
    const s = String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(";")];
  for (const r of rows) {
    const vals: unknown[] = [
      r.title,
      r.series,
      r.kind === "long" ? "длинное" : "короткое",
      r.published?.slice(0, 10),
      r.duration,
      r.tags.map((t) => `#${t}`).join(" "),
      r.platforms.map((p) => PLATFORM_NAMES[p]).join(" "),
      r.views,
      r.likes,
      r.comments,
      r.shares,
      r.er == null ? "" : (r.er * 100).toFixed(2).replace(".", ","),
      r.subtitles?.words ?? "",
    ];
    for (const p of PLATFORM_ORDER) {
      const b = r.by[p];
      vals.push(
        b?.views,
        b?.likes,
        b?.comments,
        b?.shares,
        b?.saved,
        b?.published?.slice(0, 10),
        b?.url,
        b?.short,
        b?.short_clicks,
      );
    }
    lines.push(vals.map(cell).join(";"));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}
