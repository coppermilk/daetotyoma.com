// The rules table of docs/EVENTS.md is built from shared/event-rules.mjs: npm run events:doc rewrites the block between
// the markers, a test compares it.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EVENT_RULES } from "../shared/event-rules.mjs";

const yes = (v) => (v ? "yes" : "no");
export function eventsTable(rules = EVENT_RULES) {
  const head =
    "| Rule | Event | Works | Wakes | Urgent | Reaction time | Follow-up | Cap |\n| --- | --- | --- | --- | --- | --- | --- | --- |";
  const rows = rules.map(
    (r) =>
      `| \`${r.id}\` | \`${r.event}\` | ${yes(r.implemented)} | ${r.wake.join(", ")} | ${yes(r.urgent && !r.quiet)} | ${r.slaMin} min | ` +
      `${r.followup ? `after ${r.followup.afterMin} min, unless \`${r.followup.unless}\` holds: repeat ${r.followup.wake.join(", ")}, note to ${r.followup.note_to}` : "no"} | ${r.capHour}/h, ${r.capDay}/day |`,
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
