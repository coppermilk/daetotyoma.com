#!/usr/bin/env node
// Claude Code Stop hook (.claude/settings.json): after each turn sends the site the session's token counters — model,
// turns, input, output and cache tokens, context size. The conversation text is not sent. The session runs on a
// subscription, so tokens are not money but a way to see which role, model and session length spend the limit
// (docs/ANALYTICS.md, «Токены сессий»).
// The site knows the sender by the token: in a role routine's environment the proxy injects the daetotyoma.com secret
// (Bearer, the role token), and the script holds the placeholder "dummy" (as in ~/.claude.json, docs/MCP.md). Without
// the secret the site answers 401 — the hook silently does nothing.
// The same script is on the StopFailure event (an API error broke the turn — Stop does not fire then): the counters are
// sent the same way, and with error = rate_limit the site also gets a session_fail signal with the error line — on it
// the server itself stops runs until the limit resets (workers/go/src/limit.mjs). The hook has no percent-to-limit:
// Claude Code gives it only to the terminal status line.
// Hook rules: write nothing to stdout (its output would get into the model's context), do not fail and do not hold the
// session longer than the timeout.
import { readFileSync } from "node:fs";
import { SITE_URL } from "../shared/site.mjs";
import { summarizeTranscript } from "../shared/tokens.mjs";

const TIMEOUT_MS = 5000;

/** Hook stdin { session_id, transcript_path, … } → body of a tokens_report call, or null. */
export function reportFor(input, readText = (p) => readFileSync(p, "utf8")) {
  const path = input && typeof input.transcript_path === "string" ? input.transcript_path : "";
  if (!path) return null;
  const s = summarizeTranscript(readText(path));
  if (!s) return null;
  return { ...s, session_id: s.session_id || String(input.session_id || "") };
}

/** StopFailure hook stdin { error, last_assistant_message, … } → body of a session_fail call, or null (wrong hook or error). */
export function failFor(input) {
  if (!input || input.hook_event_name !== "StopFailure" || input.error !== "rate_limit") return null;
  return {
    error: "rate_limit",
    message: String(input.last_assistant_message || input.error_details || "").slice(0, 300),
  };
}

/** JSON-RPC call of an MCP tool without initialize: the server is stateless (docs/MCP.md, «Проверка без клиента»). */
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
  } // the transcript did not read — the failure signal is sent anyway
  await Promise.allSettled(
    [fail && send(rpcBody(fail, "session_fail")), report && send(rpcBody(report))].filter(Boolean),
  );
}

if (import.meta.url === `file://${process.argv[1]}`)
  main()
    .catch(() => {})
    .finally(() => process.exit(0));
