// Токены сессий Claude Code: разбор транскрипта (jsonl) и цена по прайсу API. Одни и те же функции — у хука scripts/usage-hook.mjs
// (считает на стороне сессии, наружу уходят только счётчики, текста переписки нет) и у воркера go (workers/go/src/tokens.mjs).
// Цена — оценка «если бы платили по API»: подписка токены в доллары не переводит, но по ней видно, кто дороже и почему.

/** Доллары за 1 млн токенов: вход, выход, чтение кэша, запись кэша. Прайс API на 2026-11-03 (skills/claude-api, «Current Models»).
 *  В прайсе названы только цены чтения кэша Fable 5.2 (0,2), Opus 5.5 (0,2) и Sonnet 5.5 (0,1). Остальное — допущения, каждое
 *  правится одной цифрой: запись кэша 1,25 × цена входа, чтение кэша 0,1 × цена входа (Sonnet 5 — вдвое дороже, чем у 5.5, как
 *  следует из «те же цены, кроме чтения кэша»). Модель, которой нет в списке, цены не имеет: в сумме она помечается partial.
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

/** Цены модели по id: самое длинное совпадение начала, чтобы «claude-sonnet-5-5» не стала «claude-sonnet-5». */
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

/** models = { id: { turns, input, output, cache_read, cache_create } } → { usd, partial }: сумма по прайсу, partial — у какой-то модели цены нет. */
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
 * Транскрипт сессии (текст jsonl) → счётчики. Один ответ модели пишется в транскрипт несколько раз (по блоку контента), и в каждой
 * копии те же usage, поэтому считаем по message.id, последней копией: иначе сумма удваивается. Служебные ответы (model «<synthetic>»)
 * и строки без usage пропускаются. Подагенты (isSidechain) считаются: токены потрачены.
 * → { session_id, started_at, ended_at, turns, effort, ctx_max, models } или null, если ответов модели нет.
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

/** Сумма счётчиков по моделям → { turns, input, output, cache_read, cache_create }. */
export function totals(models) {
  const t = { turns: 0, input: 0, output: 0, cache_read: 0, cache_create: 0 };
  for (const m of Object.values(models || {})) {
    t.turns += num(m.turns);
    for (const f of FIELDS) t[f] += num(m[f]);
  }
  return t;
}
