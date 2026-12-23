import type { APIRoute } from "astro";
import { buildFeed, checkQuotePackage, quoteOf } from "../../shared/tgedit.mjs";
import { cuesOfFile, subtitleEntries, transcriptText } from "../lib/subtitles";

/** /tgedit.json — the Telegram channel editor feed: approved (merged to main) edit packages from data/tgedit/*.json.
 *  The userbot on the NAS (minion2, the tgedit engine) reads it without a token; schema and rules: shared/tgedit.mjs, docs/FEEDS.md. */
const files = import.meta.glob("../../data/tgedit/*.json", { eager: true, import: "default" });

/** A package's cue (В3) is checked against all tracks of the video: YouTube texts exist only in the build, so the check is here, not in npm test.
 *  A cue in no track fails the build; a video with no text at all (feeds did not come) gives a warning: nothing to check against. */
function checkQuotes(packages: unknown[]): void {
  const errs: string[] = [];
  for (const pkg of packages) {
    const q = quoteOf(pkg);
    if (!q) continue;
    const entry = subtitleEntries.find((e) => e.id === q.video);
    const texts = (entry?.tracks ?? []).map((t) => transcriptText(cuesOfFile(t.vtt))).filter(Boolean);
    if (!texts.length) {
      console.warn(
        `[tgedit] ${(pkg as { id: string }).id}: у ролика ${q.video} нет расшифровки в сборке — реплика не сверена`,
      );
      continue;
    }
    const found = texts.map((t) => checkQuotePackage(pkg, t));
    if (found.every((e) => e.length)) errs.push(...found[0]);
  }
  if (errs.length) throw new Error(`фид редактора: ${errs.join("; ")}`);
}

export const GET: APIRoute = () => {
  const named = Object.fromEntries(Object.entries(files).map(([p, v]) => [p.split("/").pop() as string, v]));
  const feed = buildFeed(named);
  checkQuotes(feed.packages);
  return new Response(JSON.stringify(feed, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8", "X-Robots-Tag": "noindex" },
  });
};
