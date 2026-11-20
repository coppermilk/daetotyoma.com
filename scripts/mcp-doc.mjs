// Пересобирает в docs/MCP.md блок между метками registry:start / registry:end — таблицу инструментов, ресурсы и промпты —
// из реестра команд functions/_lib/commands.mjs (решение Тёмы: один реестр на админку и MCP, документ не должен от него отставать).
import fs from "node:fs";
import { COMMANDS, RESOURCES, PROMPTS } from "../functions/_lib/commands.mjs";

const FILE = new URL("../docs/MCP.md", import.meta.url);
const START = "<!-- registry:start", END = "<!-- registry:end -->";
const cell = (s) => String(s).replace(/\|/g, "／").replace(/\n/g, " ");
const row = (c) => `| \`${c.name}\` | ${cell(c.title)} | ${cell(c.description)} | ${Object.keys(c.input?.properties || {}).map((k) => `\`${k}\``).join(", ") || "—"} | ${c.scope === "read" ? "чтение" : c.scope === "write" ? "запись" : "только админка"} |`;
const block = `${START} — ниже всё собирает npm run mcp-doc из functions/_lib/commands.mjs, руками не править -->
## Инструменты (реестр на ${new Date().toISOString().slice(0, 10)})

| Инструмент | Название | Что делает | Параметры | Право |
| --- | --- | --- | --- | --- |
${COMMANDS.map(row).join("\n")}

Периоды \`days\`: 7, 30, 90, 365, 3660 (всё время); другое число округляется. «Людей» в поведении и переходах — код на сутки, суммы по
дням. Те же команды чтения отдаёт админка как JSON: \`GET /admin/api/<команда>?параметры\` под паролем.

## Ресурсы

Документы из репозитория сайта, чтобы агент понимал поля ответов и правила подсчёта. Попадают в сборку как \`/admin/docs.json\`
(\`src/pages/admin/docs.json.ts\`), обновляются при каждой сборке:

${RESOURCES.map((r) => `- \`${r.uri}\` — ${r.title} (\`${r.file}\`): ${r.description}`).join("\n")}

## Промпты

${PROMPTS.map((p) => `- \`${p.name}\` — ${p.title}${p.arguments?.length ? ` (аргументы: ${p.arguments.map((a) => `\`${a.name}\`${a.required ? "" : ", необязательный"}`).join("; ")})` : ""}: ${p.description}`).join("\n")}

${END}`;
const doc = fs.readFileSync(FILE, "utf8");
const a = doc.indexOf(START), b = doc.indexOf(END);
if (a < 0 || b < 0) { console.error("В docs/MCP.md нет меток registry:start / registry:end"); process.exit(1); }
fs.writeFileSync(FILE, doc.slice(0, a) + block + doc.slice(b + END.length));
console.log(`docs/MCP.md: ${COMMANDS.length} инструментов, ${RESOURCES.length} ресурса, ${PROMPTS.length} промпта`);
