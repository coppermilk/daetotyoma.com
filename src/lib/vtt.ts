/**
 * Dependency-free subtitle parsing (WebVTT and SRT as scripts/subtitles.mjs writes them): shared by the build
 * (src/lib/subtitles.ts) and tests. Imports nothing, so plain Node (npm test) can read it too.
 */
export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** "00:01:02.340" or "00:01:02,340" → seconds. */
export function parseTimestamp(s: string): number {
  const [h, m, rest] = s.trim().replace(",", ".").split(":");
  if (rest === undefined) return Number(h) * 60 + Number(m); // mm:ss.mmm without hours
  return Number(h) * 3600 + Number(m) * 60 + Number(rest);
}

/** WebVTT (as scripts/subtitles.mjs writes it: header, blank line, "number / time / text" blocks) → cues. SRT parses the same. */
export function parseVtt(text: string): Cue[] {
  const cues: Cue[] = [];
  const body = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  for (const block of body.split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue; // WEBVTT / Kind / Language header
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

/** The video's continuous text: cues joined by spaces, line breaks inside a cue become spaces. */
export const transcriptText = (cues: Cue[]): string =>
  cues
    .map((c) => c.text.replace(/\s*\n\s*/g, " "))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
