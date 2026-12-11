/**
 * Разбор субтитров без зависимостей (WebVTT и SRT в том виде, как их пишет scripts/subtitles.mjs): общий для сборки
 * (src/lib/subtitles.ts) и тестов. Ничего не импортирует — так его читает и голый Node (npm test).
 */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** «00:01:02.340» или «00:01:02,340» → секунды. */
export function parseTimestamp(s: string): number {
  const [h, m, rest] = s.trim().replace(",", ".").split(":");
  if (rest === undefined) return Number(h) * 60 + Number(m); // mm:ss.mmm без часов
  return Number(h) * 3600 + Number(m) * 60 + Number(rest);
}

/** WebVTT (как пишет scripts/subtitles.mjs: заголовок, пустая строка, блоки «номер / время / текст») → реплики. SRT разбирается так же. */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = [];
  const body = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  for (const block of body.split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue; // заголовок WEBVTT / Kind / Language
    const m = lines[at]!.match(/(\S+)\s*-->\s*(\S+)/);
    if (!m) continue;
    const t = lines
      .slice(at + 1)
      .map((l) => l.trim())
      .join("\n");
    if (!t) continue;
    cues.push({ start: parseTimestamp(m[1]!), end: parseTimestamp(m[2]!), text: t });
  }
  return cues;
}

/** Сплошной текст ролика: реплики через пробел, переносы строк внутри реплики — пробелы. */
export const transcriptText = (cues: Cue[]): string =>
  cues
    .map((c) => c.text.replace(/\s*\n\s*/g, " "))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
