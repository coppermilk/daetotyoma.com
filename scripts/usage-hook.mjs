#!/usr/bin/env node
// Хук Stop Claude Code (.claude/settings.json): после каждого хода шлёт сайту счётчики токенов сессии — модель, ходы, токены входа,
// выхода и кэша, размер контекста. Текст переписки не уходит. Сессия идёт по подписке, поэтому токены — не деньги, а способ увидеть,
// какая роль, модель и длина сессии тратят лимит (docs/ANALYTICS.md, «Токены сессий»).
// Кто прислал — сайт узнаёт по токену: в окружении рутины роли секрет daetotyoma.com (Bearer, токен роли) подставляет прокси, а в
// скрипте стоит заглушка «dummy» (как в ~/.claude.json, docs/MCP.md). Без секрета сайт ответит 401 — хук молча ничего не делает.
// Тот же скрипт стоит на событии StopFailure (ход оборвала ошибка API — Stop тогда не срабатывает): счётчики уходят так же, а при
// error = rate_limit сайту идёт ещё и сигнал session_fail со строкой ошибки — по нему сервер сам ставит стоп запусков до сброса
// лимита (workers/go/src/limit.mjs). Процента до лимита у хука нет: Claude Code отдаёт его только строке состояния в терминале.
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

/** stdin хука StopFailure { error, last_assistant_message, … } → тело вызова session_fail или null (не тот хук, не та ошибка). */
export function failFor(input) {
  if (!input || input.hook_event_name !== "StopFailure" || input.error !== "rate_limit") return null;
  return {
    error: "rate_limit",
    message: String(input.last_assistant_message || input.error_details || "").slice(0, 300),
  };
}

/** JSON-RPC вызов инструмента MCP без initialize: сервер без состояния (docs/MCP.md, «Проверка без клиента»). */
export const rpcBody = (args, name = "tokens_report") => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

const send = (body) =>
  fetch(`${SITE_URL}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer dummy",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

async function main() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  const fail = failFor(input);
  let report = null;
  try {
    report = reportFor(input);
  } catch {
    report = null;
  } // транскрипт не прочитался — сигнал о сбое всё равно уходит
  await Promise.allSettled(
    [fail && send(rpcBody(fail, "session_fail")), report && send(rpcBody(report))].filter(Boolean),
  );
}

if (import.meta.url === `file://${process.argv[1]}`)
  main()
    .catch(() => {})
    .finally(() => process.exit(0));
