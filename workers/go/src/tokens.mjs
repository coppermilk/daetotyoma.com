// Токены сессий Claude Code по ролям (хук scripts/usage-hook.mjs → команда tokens_report → сюда). Строка — сессия: хук после каждого
// хода шлёт накопленные итоги, поэтому запись перезаписывает строку той же сессии, но только если ходов не меньше (опоздавший
// старый отчёт новее не затирает). Текста переписки здесь нет, только счётчики: роль (actor — id роли, не токен), модели и токены.
// Деньги — оценка по прайсу API (shared/tokens.mjs): подписка токены в доллары не переводит. Сроков хранения нет: строка — сумма
// сессии, её размер не растёт с длиной переписки (политика /privacy/: суммы по дням — без срока).
import { costUsd, totals } from "../../../shared/tokens.mjs";

export const TOKENS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS agent_tokens (session_id TEXT PRIMARY KEY, actor TEXT NOT NULL, day TEXT NOT NULL, started_at TEXT, last_at TEXT NOT NULL, effort TEXT NOT NULL DEFAULT '', turns INTEGER NOT NULL DEFAULT 0, ctx_max INTEGER NOT NULL DEFAULT 0, models TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS agent_tokens_day ON agent_tokens (day, actor)",
];

const SESSION_RE = /^[0-9A-Za-z][0-9A-Za-z_-]{7,63}$/;
const ACTOR_RE = /^[a-z][a-z0-9_-]{1,39}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9._:/-]{1,79}$/;
const EFFORTS = new Set(["", "low", "medium", "high", "xhigh", "max"]);
const MAX_MODELS = 8;
const MAX_ROWS = 20000;
const MAX_DAYS = 3660;
const CAP = 1e12;

const count = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= CAP ? Math.round(n) : NaN;
};
const stamp = (v) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** Тело отчёта → запись или null: id сессии, роль и модели — только из знаков своих алфавитов, числа — неотрицательные целые. */
export function parseReport(body) {
  if (!body || typeof body !== "object") return null;
  const session_id = String(body.session_id ?? ""),
    actor = String(body.actor ?? "");
  if (!SESSION_RE.test(session_id) || !ACTOR_RE.test(actor)) return null;
  const raw =
    body.models && typeof body.models === "object" && !Array.isArray(body.models) ? Object.entries(body.models) : [];
  if (!raw.length || raw.length > MAX_MODELS) return null;
  const models = {};
  for (const [id, m] of raw) {
    if (!MODEL_RE.test(id) || !m || typeof m !== "object") return null;
    const row = {
      turns: count(m.turns),
      input: count(m.input),
      output: count(m.output),
      cache_read: count(m.cache_read),
      cache_create: count(m.cache_create),
    };
    if (Object.values(row).some(Number.isNaN)) return null;
    models[id] = row;
  }
  const effort = String(body.effort ?? "");
  const turns = count(body.turns),
    ctx_max = count(body.ctx_max ?? 0);
  if (!EFFORTS.has(effort) || Number.isNaN(turns) || Number.isNaN(ctx_max)) return null;
  return {
    session_id,
    actor,
    effort,
    turns,
    ctx_max,
    models,
    started_at: stamp(body.started_at),
    ended_at: stamp(body.ended_at),
  };
}

/** Записать итоги сессии: новая строка или замена прежней, если ходов не меньше. День — по последнему ходу (UTC). */
export async function recordReport(env, r, now = new Date()) {
  const last = r.ended_at || now.toISOString();
  await env.DB.prepare(
    "INSERT INTO agent_tokens (session_id, actor, day, started_at, last_at, effort, turns, ctx_max, models) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) " +
      "ON CONFLICT (session_id) DO UPDATE SET actor = ?2, day = ?3, started_at = COALESCE(agent_tokens.started_at, ?4), last_at = ?5, effort = ?6, turns = ?7, ctx_max = ?8, models = ?9 " +
      "WHERE ?7 >= agent_tokens.turns",
  )
    .bind(
      r.session_id,
      r.actor,
      last.slice(0, 10),
      r.started_at,
      last,
      r.effort,
      r.turns,
      r.ctx_max,
      JSON.stringify(r.models),
    )
    .run();
}

const merge = (into, models) => {
  for (const [id, m] of Object.entries(models)) {
    const t = (into[id] ||= { turns: 0, input: 0, output: 0, cache_read: 0, cache_create: 0 });
    for (const k of Object.keys(t)) t[k] += m[k] || 0;
  }
};
const parseModels = (text) => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};
const rounded = (n) => Math.round(n * 100) / 100;

/** Одна группа (роль, модель, день) → её итоги: сессий, ходов, токены, оценка в долларах, самый длинный контекст. */
function summary(key, models, sessions, ctxMax) {
  const t = totals(models),
    cost = costUsd(models);
  return {
    key,
    sessions,
    ...t,
    usd: rounded(cost.usd),
    partial: cost.partial,
    ctx_max: ctxMax,
    ctx_avg: t.turns ? Math.round((t.input + t.cache_read + t.cache_create) / t.turns) : 0,
  };
}

/**
 * Токены за days дней (сегодня — последний из них): по ролям, моделям и дням, дорогие сессии. Всё — из строк сессий; цена — оценка по
 * прайсу API. ctx_avg — средний контекст на ход (вход + кэш): чем он длиннее, тем дороже каждый ход, это главный рычаг расхода.
 */
export async function tokenStats(env, days, now = new Date()) {
  const span = Math.min(Math.max(Math.trunc(Number(days)) || 7, 1), MAX_DAYS);
  const since = new Date(now.getTime() - (span - 1) * 86_400_000).toISOString().slice(0, 10);
  const { results = [] } = await env.DB.prepare(
    "SELECT session_id, actor, day, started_at, last_at, effort, turns, ctx_max, models FROM agent_tokens WHERE day >= ?1 ORDER BY day DESC LIMIT ?2",
  )
    .bind(since, MAX_ROWS)
    .all();
  const groups = { actor: new Map(), day: new Map() },
    byModel = {};
  const sessions = [];
  const all = {};
  for (const r of results) {
    const models = parseModels(r.models);
    merge(all, models);
    for (const [name, key] of [
      ["actor", r.actor],
      ["day", r.day],
    ]) {
      const g = groups[name].get(key) || { models: {}, sessions: 0, ctx: 0 };
      merge(g.models, models);
      g.sessions += 1;
      g.ctx = Math.max(g.ctx, r.ctx_max);
      groups[name].set(key, g);
    }
    const cost = costUsd(models);
    sessions.push({
      session_id: r.session_id,
      actor: r.actor,
      day: r.day,
      effort: r.effort,
      turns: r.turns,
      ctx_max: r.ctx_max,
      usd: rounded(cost.usd),
      partial: cost.partial,
      models: Object.keys(models),
    });
  }
  for (const [id, m] of Object.entries(all))
    byModel[id] = summary(id, { [id]: m }, results.filter((r) => id in parseModels(r.models)).length, 0);
  const list = (map) => [...map].map(([key, g]) => summary(key, g.models, g.sessions, g.ctx));
  const byUsd = (a, b) => b.usd - a.usd || b.output - a.output || String(a.key).localeCompare(String(b.key));
  return {
    days: span,
    since,
    estimate:
      "по прайсу API на 2026-11-03: подписка токены в доллары не переводит, это способ сравнить роли, модели и сессии",
    total: summary("all", all, results.length, Math.max(0, ...results.map((r) => r.ctx_max))),
    actors: list(groups.actor).sort(byUsd),
    models: Object.values(byModel).sort(byUsd),
    daily: list(groups.day).sort((a, b) => String(a.key).localeCompare(String(b.key))),
    top_sessions: sessions.sort((a, b) => b.usd - a.usd || b.turns - a.turns).slice(0, 10),
    truncated: results.length >= MAX_ROWS,
  };
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

/** POST /api/tokens — записать итоги сессии ({ session_id, actor, models, … }); GET /api/tokens?days=7 — сводка. Оба — под паролем сайта. */
export async function handleTokens(request, env, url) {
  if (request.method === "POST") {
    const report = parseReport(await request.json().catch(() => null));
    if (!report)
      return json(
        {
          error:
            "Нужен JSON { session_id, actor, models: { модель: { turns, input, output, cache_read, cache_create } }, turns, effort?, ctx_max?, started_at?, ended_at? }",
        },
        400,
      );
    await recordReport(env, report);
    return json({ ok: true }, 201);
  }
  if (request.method === "GET") return json(await tokenStats(env, url.searchParams.get("days")));
  return json({ error: "method not allowed" }, 405);
}
