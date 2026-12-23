// Premium emoji reference: the cards and the "intent → numbers" index in docs/TG-EMOJI.md are built from
// data/tg-emoji/core.json (between the tg-emoji:start/end markers). Run: npm run emoji; --check only compares (npm test
// does the same).
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
export const DATA = new URL("data/tg-emoji/core.json", root);
export const DOC = new URL("docs/TG-EMOJI.md", root);
export const GEN = new URL("shared/tg-emoji.gen.mjs", root);
const START = "<!-- tg-emoji:start -->";
const END = "<!-- tg-emoji:end -->";

/** Intent → emoji numbers, intents in alphabetical order; numbers ascending. */
export function intentIndex(core) {
  const map = new Map();
  for (const e of core.emoji) for (const i of e.intents) map.set(i, [...(map.get(i) || []), e.n]);
  return new Map([...map].sort(([a], [b]) => a.localeCompare(b)).map(([i, ns]) => [i, ns.sort((a, b) => a - b)]));
}

const multiline = (s) => s.split("\n").join("\n  ");

export function renderBlock(core) {
  const out = [
    START,
    "",
    "## Указатель: намерение → номера",
    "",
    "Собран из поля `intents` каждого эмодзи.",
    "",
    "| Намерение | Номера |",
    "| --- | --- |",
  ];
  for (const [i, ns] of intentIndex(core)) out.push(`| \`${i}\` | ${ns.join(", ")} |`);
  out.push("", "## Карточки", "", "В примерах `{e}` — место, куда встаёт эмодзи.");
  for (const e of core.emoji) {
    out.push(
      "",
      `### ${e.n} · ${e.name_ru}`,
      "",
      `\`${e.id}\` · глиф ${e.fallback} · категория \`${e.category}\` · тон ${e.tone ? `\`${e.tone}\`` : "—"}`,
      "",
      `- **Вид:** ${e.visual}`,
      `- **Намерения:** ${e.intents.join(", ")}`,
      `- **Когда ставить:** ${e.best_use}`,
      `- **Не ставить:** ${e.avoid_when}`,
      `- **Пример:** ${multiline(e.example)}`,
    );
  }
  out.push("", END);
  return out.join("\n");
}

/** shared/tg-emoji.gen.mjs: set ids for checking a post's text (the go worker and Pages Functions do not read JSON directly). */
export function renderGen(core) {
  const ids = core.emoji.map((e) => e.id);
  const down = core.emoji.filter((e) => e.intents.includes("pointing_down")).map((e) => e.id);
  return (
    `// Сгенерировано scripts/tg-emoji.mjs из data/tg-emoji/core.json (npm run emoji) — руками не править.\n` +
    `export const TG_EMOJI_IDS = ${JSON.stringify(ids)};\n` +
    `/** Эмодзи-«указатели вниз»: стрелку под названием ставит сайт, в строке автора они лишние. */\n` +
    `export const TG_EMOJI_POINTING_DOWN = ${JSON.stringify(down)};\n` +
    `/** Номер карточки набора → [id, глиф]: по нему токен {eN} в тексте автора собирается в тег <tg-emoji>. */\n` +
    `export const TG_EMOJI_BY_N = ${JSON.stringify(Object.fromEntries(core.emoji.map((e) => [e.n, [e.id, e.fallback]])))};\n`
  );
}

export function renderDoc(doc, core) {
  const a = doc.indexOf(START),
    b = doc.indexOf(END);
  if (a < 0 || b < a) throw new Error("docs/TG-EMOJI.md: нет меток tg-emoji:start/end");
  return doc.slice(0, a) + renderBlock(core) + doc.slice(b + END.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const core = JSON.parse(fs.readFileSync(DATA, "utf8"));
  const doc = fs.readFileSync(DOC, "utf8");
  const next = renderDoc(doc, core);
  if (process.argv.includes("--check")) {
    if (fs.readFileSync(GEN, "utf8") !== renderGen(core)) {
      console.error("shared/tg-emoji.gen.mjs отстал от data/tg-emoji/core.json: npm run emoji");
      process.exit(1);
    }
    if (next !== doc) {
      console.error("docs/TG-EMOJI.md отстал от data/tg-emoji/core.json: npm run emoji");
      process.exit(1);
    }
    console.log("docs/TG-EMOJI.md совпадает с данными");
  } else {
    fs.writeFileSync(DOC, next);
    fs.writeFileSync(GEN, renderGen(core));
    console.log(`docs/TG-EMOJI.md: ${core.emoji.length} карточек, ${intentIndex(core).size} намерений`);
  }
}
