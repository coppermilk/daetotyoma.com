// The rules table of docs/EVENTS.md is built from shared/event-rules.mjs: npm run events:doc rewrites the block between
// the markers, a test compares it.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EVENT_RULES } from "../shared/event-rules.mjs";

const yes = (v) => (v ? "да" : "нет");
export function eventsTable(rules = EVENT_RULES) {
  const head =
    "| Правило | Событие | Работает | Будит | Срочно | Срок реакции | Контроль | Потолок |\n| --- | --- | --- | --- | --- | --- | --- | --- |";
  const rows = rules.map(
    (r) =>
      `| \`${r.id}\` | \`${r.event}\` | ${yes(r.implemented)} | ${r.wake.join(", ")} | ${yes(r.urgent && !r.quiet)} | ${r.slaMin} мин | ` +
      `${r.followup ? `через ${r.followup.afterMin} мин, пока не выполнено \`${r.followup.unless}\`: повтор ${r.followup.wake.join(", ")}, заметка ${r.followup.note_to}` : "нет"} | ${r.capHour}/ч, ${r.capDay}/сутки |`,
  );
  return [head, ...rows].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = new URL("../docs/EVENTS.md", import.meta.url);
  const text = fs.readFileSync(path, "utf8");
  fs.writeFileSync(
    path,
    text.replace(/(<!-- rules:start -->\n)[\s\S]*?(\n<!-- rules:end -->)/, (_, a, b) => a + eventsTable() + b),
  );
}
