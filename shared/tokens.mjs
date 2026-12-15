// Claude Code session tokens: transcript (jsonl) parsing and cost by the API price list. The same functions serve the
// scripts/usage-hook.mjs hook (counts on the session side; only counters leave it, no conversation text) and the go worker
// (workers/go/src/tokens.mjs). The cost is an estimate "as if paid by API": a subscription does not turn tokens into dollars,
// but it shows who is more expensive and why.

/** Dollars per 1M tokens: input, output, cache read, cache write. API price list as of 2026-11-03 (skills/claude-api, "Current
 *  Models"). The list names only the cache read prices of Fable 5.2 (0.2), Opus 5.5 (0.2) and Sonnet 5.5 (0.1). The rest are
 *  assumptions, each fixed by one number: cache write 1.25 × input price, cache read 0.1 × input price (Sonnet 5 — twice that of
 *  5.5, as follows from "the same prices except cache read"). A model missing from the list has no price: it is marked partial
 *  in the sum.
 *  @type {Array<[string, number[]]>} */
export const PRICES = [
  ["claude-fable-5-2", [8, 40, 0.2, 10]],
  ["claude-opus-5-5", [4, 20, 0.2, 5]],
  ["claude-opus-5", [5, 25, 0.5, 6.25]],
  ["claude-opus-4", [5, 25, 0.5, 6.25]],
  ["claude-sonnet-5-5", [2, 10, 0.1, 2.5]],
  ["claude-sonnet-5", [2, 10, 0.2, 2.5]],
  ["claude-sonnet-4", [3, 15, 0.3, 3.75]],
  ["claude-haiku-5-5", [0.1, 0.5, 0.01, 0.125]],
  ["claude-haiku-4", [1, 5, 0.1, 1.25]],
];

/** Model prices by id: the longest prefix match, so that "claude-sonnet-5-5" does not become "claude-sonnet-5". */
export function priceOf(model) {
  const id = String(model || "");
  /** @type {[string, number[]] | null} */
  let best = null;
  for (const [prefix, price] of PRICES)
    if (id.startsWith(prefix) && (!best || prefix.length > best[0].length)) best = [prefix, price];
  return best ? best[1] : null;
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
const FIELDS = ["input", "output", "cache_read", "cache_create"];

/** models = { id: { turns, input, output, cache_read, cache_create } } → { usd, partial }: the sum by price list, partial — some model has no price. */
export function costUsd(models) {
  let usd = 0,
    partial = false;
  for (const [id, m] of Object.entries(models || {})) {
    const p = priceOf(id);
    if (!p) {
      partial = true;
      continue;
    }
    usd +=
      (num(m.input) * p[0] + num(m.output) * p[1] + num(m.cache_read) * p[2] + num(m.cache_create) * p[3]) / 1_000_000;
  }
  return { usd: Math.round(usd * 10_000) / 10_000, partial };
}

/**
 * Session transcript (jsonl text) → counters. One model response is written to the transcript several times (once per content
 * block), each copy with the same usage, so we count by message.id using the last copy: otherwise the sum doubles. Service
 * responses (model "<synthetic>") and lines without usage are skipped. Subagents (isSidechain) count: the tokens were spent.
 * → { session_id, started_at, ended_at, turns, effort, ctx_max, models } or null if there are no model responses.
 */
export function summarizeTranscript(text) {
  const byId = new Map();
  let sessionId = "",
    startedAt = "",
    endedAt = "",
    effort = "";
  let anon = 0;
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || typeof row !== "object") continue;
    if (!sessionId && typeof row.sessionId === "string") sessionId = row.sessionId;
    if (typeof row.timestamp === "string") {
      if (!startedAt || row.timestamp < startedAt) startedAt = row.timestamp;
      if (!endedAt || row.timestamp > endedAt) endedAt = row.timestamp;
    }
    const e = row.perTurnEffort || row.effort;
    if (typeof e === "string" && e) effort = e;
    const m = row.message;
    if (!m || typeof m !== "object" || !m.usage || !m.model || m.model === "<synthetic>") continue;
    byId.set(m.id || `anon-${anon++}`, { model: String(m.model), usage: m.usage });
  }
  if (!byId.size) return null;
  const models = {};
  let ctxMax = 0;
  for (const { model, usage: u } of byId.values()) {
    const t = (models[model] ||= { turns: 0, input: 0, output: 0, cache_read: 0, cache_create: 0 });
    t.turns += 1;
    t.input += num(u.input_tokens);
    t.output += num(u.output_tokens);
    t.cache_read += num(u.cache_read_input_tokens);
    t.cache_create += num(u.cache_creation_input_tokens);
    ctxMax = Math.max(
      ctxMax,
      num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens),
    );
  }
  return {
    session_id: sessionId,
    started_at: startedAt,
    ended_at: endedAt,
    turns: byId.size,
    effort,
    ctx_max: ctxMax,
    models,
  };
}

/** Sum of counters over models → { turns, input, output, cache_read, cache_create }. */
export function totals(models) {
  const t = { turns: 0, input: 0, output: 0, cache_read: 0, cache_create: 0 };
  for (const m of Object.values(models || {})) {
    t.turns += num(m.turns);
    for (const f of FIELDS) t[f] += num(m[f]);
  }
  return t;
}
