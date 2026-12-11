import type { APIRoute } from "astro";
import { buildFeed, checkQuotePackage, quoteOf } from "../../shared/tgedit.mjs";
import { cuesOfFile, subtitleEntries, transcriptText } from "../lib/subtitles";

/** /tgedit.json — фид редактора канала Telegram: одобренные (слитые в main) пакеты правок из data/tgedit/*.json.
 *  Читает юзербот на NAS (minion2, движок tgedit) без токена; схема и правила — shared/tgedit.mjs, docs/FEEDS.md. */
const files = import.meta.glob("../../data/tgedit/*.json", { eager: true, import: "default" });

/** Реплика пакета В3 сверяется со всеми дорожками ролика: тексты YouTube есть только в сборке, поэтому сверка здесь, а не в npm test.
 *  Реплики нет ни в одной дорожке — сборка падает; у ролика нет текста вовсе (фиды не пришли) — предупреждение: сверять не с чем. */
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
