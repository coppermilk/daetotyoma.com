#!/usr/bin/env node
// Хук Stop Claude Code (.claude/settings.json): после каждого хода шлёт сайту счётчики токенов сессии — модель, ходы, токены входа,
// выхода и кэша, размер контекста. Текст переписки не уходит. Сессия идёт по подписке, поэтому токены — не деньги, а способ увидеть,
// какая роль, модель и длина сессии тратят лимит (docs/ANALYTICS.md, «Токены сессий»).
// Кто прислал — сайт узнаёт по токену: в окружении рутины роли секрет daetotyoma.com (Bearer, токен роли) подставляет прокси, а в
// скрипте стоит заглушка «dummy» (как в ~/.claude.json, docs/MCP.md). Без секрета сайт ответит 401 — хук молча ничего не делает.
// Правила хука: ничего не писать в stdout (его вывод попал бы в контекст модели), не падать и не задерживать сессию дольше таймаута.
import { readFileSync } from "node:fs";
import { SITE_URL } from "../shared/site.mjs";
import { summarizeTranscript } from "../shared/tokens.mjs";

const TIMEOUT_MS = 5000;

/** stdin хука { session_id, transcript_path, … } → тело вызова tokens_report или null. */
export function reportFor(input, readText = (p) => readFileSync(p, "utf8")) {
  const path = input && typeof input.transcript_path === "string" ? input.transcript_path : "";
  if (!path) return null;
  const s = summarizeTranscript(readText(path));
  if (!s) return null;
  return { ...s, session_id: s.session_id || String(input.session_id || "") };
}

/** JSON-RPC вызов инструмента MCP без initialize: сервер без состояния (docs/MCP.md, «Проверка без клиента»). */
export const rpcBody = (report) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "tokens_report", arguments: report } });

async function main() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const report = reportFor(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
  if (!report) return;
  await fetch(`${SITE_URL}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer dummy" },
    body: JSON.stringify(rpcBody(report)),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(() => {}).finally(() => process.exit(0));
