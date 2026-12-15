// Stopping runs at the Claude plan limit (workers/go/src/limit.mjs): at ≥75 % of any window or "disable all" the wake wakes
// no one and the sweep looks for no events; below that they work; a window whose reset has passed does not count; a role's
// refusal has no word "limit". No network or database. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LIMIT,
  parseLimit,
  limitStop,
  applyLimit,
  applyHit,
  parseHit,
  ownerStopTask,
  nextWeeklyReset,
} from "../workers/go/src/limit.mjs";
import { failFor, rpcBody } from "../scripts/usage-hook.mjs";
import { dispatch, sweep, memoryStore } from "../workers/go/src/wake.mjs";
import { ROUTINES, TOKENS_VAR } from "../shared/wake.mjs";
import { viennaIso } from "../functions/_lib/commands.mjs";
import { spoken, refusalPhrase } from "../shared/phrases/refusals.mjs";

const NOW = Date.parse("2026-12-01T10:00:00Z"),
  H = 3_600_000;
const TOK = "sk-ant-oat01-" + "l".repeat(24);
Object.assign(ROUTINES, { dev: "trig_lllll1" });
const env = { [TOKENS_VAR]: JSON.stringify({ dev: TOK }), WAKE_QUIET: "off" };
const roles = new Map([
  ["dev", { id: "dev", name: "dev", kind: "worker", state: "active", mode: "agent", last_seen_at: null }],
]);
const ev = { role: "dev", event: "task_assigned", note: 1, from: "lead", urgent: true };
const fetchOk = () => {
  const f = async () => {
    f.n++;
    return { ok: true, status: 200 };
  };
  f.n = 0;
  return f;
};

test('limitStop: a 75 % threshold of any window; below it — null; a past reset does not count; "switch off everyone" has no end', () => {
  assert.equal(LIMIT.stopPct, 75);
  const st = (fh, sd, extra = {}) => ({ five_hour: fh, seven_day: sd, ...extra });
  assert.equal(limitStop(st({ pct: 50, resets_at: NOW + H }, null), NOW), null, "50 % — they work");
  assert.equal(limitStop(st({ pct: 74.9, resets_at: NOW + H }, { pct: 10, resets_at: NOW + 48 * H }), NOW), null);
  assert.deepEqual(
    limitStop(st({ pct: 80, resets_at: NOW + H }, null), NOW),
    { reason: "five_hour", resets_at: NOW + H, stop_pct: 75 },
    "80 % — stop",
  );
  assert.deepEqual(
    limitStop(st({ pct: 75, resets_at: NOW + H }, { pct: 90, resets_at: NOW + 48 * H }), NOW),
    { reason: "seven_day", resets_at: NOW + 48 * H, stop_pct: 75 },
    "two windows — until the later reset",
  );
  assert.deepEqual(
    limitStop({ five_hour: { pct: 61, stop_pct: 60, resets_at: NOW + H } }, NOW),
    { reason: "five_hour", resets_at: NOW + H, stop_pct: 60 },
    "usage reached the saved threshold — stop",
  );
  assert.equal(
    limitStop({ five_hour: { pct: 60, stop_pct: 61, resets_at: NOW + H } }, NOW),
    null,
    "usage below the threshold — we work",
  );
  assert.equal(
    limitStop(st({ pct: 99, resets_at: NOW - 1 }, null), NOW),
    null,
    "the window reset — they work on their own",
  );
  assert.deepEqual(limitStop(st(null, null, { stop_all: true }), NOW), { reason: "all", resets_at: null });
  assert.equal(limitStop(null, NOW), null);
  assert.equal(limitStop("{битый", NOW), null, "broken state is treated as empty");
});

test("applyLimit: checks the input, an empty percent removes the window, what is not passed stays", () => {
  const r = applyLimit(null, { five_hour: "80", five_hour_resets: new Date(NOW + 2 * H).toISOString() }, NOW, "Тёма");
  assert.deepEqual(
    r.state.five_hour,
    { pct: 80, stop_pct: 75, resets_at: NOW + 2 * H, at: NOW, src: "manual" },
    "when and by whom the number was written",
  );
  assert.equal(r.state.by, "Тёма");
  assert.equal(
    applyLimit(null, { five_hour: 65, five_hour_stop_pct: 60, five_hour_resets: NOW + H }, NOW).state.five_hour
      .stop_pct,
    60,
  );
  const kept = applyLimit(r.state, { stop_all: true }, NOW).state;
  assert.deepEqual(
    kept.five_hour,
    { pct: 80, stop_pct: 75, resets_at: NOW + 2 * H, at: NOW, src: "manual" },
    "the flag does not erase the percents",
  );
  assert.equal(kept.stop_all, true);
  assert.equal(applyLimit(kept, { five_hour: "" }, NOW).state.five_hour, null, "empty — window removed");
  assert.equal(applyLimit(kept, { stop_all: "0" }, NOW).state.stop_all, false);
  // a refusal is a code (shared/refusal.mjs); the site puts the phrase together
  assert.equal(
    applyLimit(null, { five_hour: 120, five_hour_resets: NOW + H }, NOW).error,
    "limit.five_hour_pct_invalid",
  );
  assert.equal(applyLimit(null, { five_hour: 80 }, NOW).error, "limit.five_hour_reset_required");
  assert.equal(
    applyLimit(null, { five_hour: 80, five_hour_resets: NOW - H }, NOW).error,
    "limit.five_hour_reset_passed",
  );
  assert.equal(
    applyLimit(null, { five_hour: 80, five_hour_resets: NOW + 6 * H }, NOW).error,
    "limit.five_hour_reset_too_far",
  );
  assert.equal(
    applyLimit(null, { seven_day: "76,5", seven_day_resets: NOW + 6 * 24 * H }, NOW).state.seven_day.pct,
    76.5,
  );
  assert.deepEqual(parseLimit(JSON.stringify(r.state), NOW).five_hour, r.state.five_hour);
});

test("the weekly reset in Vienna time accounts for summer time and zeroes the past percent", () => {
  const beforeDst = Date.parse("2026-03-29T00:00:00Z");
  assert.equal(nextWeeklyReset(beforeDst, { weekday: 2, time: "04:00" }), Date.parse("2026-03-31T02:00:00Z"));
  const expired = parseLimit(
    { seven_day: { pct: 82, resets_at: beforeDst - 1 }, weekly_rule: { weekday: 2, time: "04:00" } },
    beforeDst,
  );
  assert.equal(expired.seven_day.pct, 0);
  assert.equal(expired.seven_day.resets_at, nextWeeklyReset(beforeDst, { weekday: 2, time: "04:00" }));
});

test("dispatch: at 80 % — not a single run, even an urgent one; at 50 % — they work; Tyoma's manual run goes through", async () => {
  const stop80 = limitStop({ five_hour: { pct: 80, resets_at: NOW + H } }, NOW);
  const f = fetchOk();
  const r = await dispatch(env, [ev], { store: memoryStore(), fetchFn: f, byId: roles, now: NOW, stop: stop80 });
  assert.equal(r[0].state, "deferred");
  assert.equal(r[0].detail.error, "wake.launch_stop");
  assert.equal(f.n, 0, "80 % → 0 runs");
  const g = fetchOk();
  const ok = await dispatch(env, [ev], {
    store: memoryStore(),
    fetchFn: g,
    byId: roles,
    now: NOW,
    stop: limitStop({ five_hour: { pct: 50, resets_at: NOW + H } }, NOW),
  });
  assert.equal(ok[0].state, "sent");
  assert.equal(g.n, 1, "50 % → they work");
  const m = fetchOk();
  const man = await dispatch(env, [{ role: "dev", event: "manual", note: null, from: "admin", urgent: true }], {
    store: memoryStore(),
    fetchFn: m,
    byId: roles,
    now: NOW,
    stop: stop80,
    manual: true,
  });
  assert.equal(man[0].state, "sent", "the connection check button is Tyoma's decision, not a stop");
});

test("sweep does not look for events or wake anyone while stopped", async () => {
  const f = fetchOk();
  const tasks = [
    {
      id: 1,
      kind: "task",
      role: "lead",
      assignee: "dev",
      status: "open",
      due: "2026-11-01",
      level: "urgent",
      task_no: 1,
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
    },
  ];
  const r = await sweep(env, {
    store: memoryStore(),
    fetchFn: f,
    now: NOW,
    roles: [...roles.values()],
    tasks,
    stop: { reason: "all", resets_at: null },
  });
  assert.deepEqual(r, [{ state: "stopped", detail: "all" }]);
  assert.equal(f.n, 0);
});

test('the agent does not know about the limit: the role\'s refusal has no percent and no word "limit"; an FYI note (not a task for Tyoma) — one per window and reset', () => {
  // the refusal of a role that comes during the stop is the code limit.stopped; its phrase is what the role reads
  const reply = refusalPhrase("limit.stopped");
  assert.ok(reply, "the catalog has the phrase");
  assert.doesNotMatch(reply, /лимит|%|процент|токен/i);
  const t = ownerStopTask({ reason: "five_hour", resets_at: NOW + H });
  assert.equal(t.kind, "note");
  assert.ok(!t.assignee && !t.level && !t.expect, 'FYI: no assignee, no level, no "done when"');
  assert.equal(t.ref, `limit-stop:five_hour:${NOW + H}`);
  assert.match(t.text, /сброс 01\.12\.2026, 12:00 по Вене/);
  assert.match(ownerStopTask({ reason: "all", resets_at: null }).text, /до снятия в админке/);
});

test("viennaIso: a datetime-local field is Vienna time (winter +1, summer +2), ISO with a zone is taken as is", () => {
  assert.equal(viennaIso("2026-12-01T15:30"), "2026-12-01T14:30:00.000Z");
  assert.equal(viennaIso("2026-07-01T15:30"), "2026-07-01T13:30:00.000Z");
  assert.equal(viennaIso("2026-12-01T15:30:00Z"), "2026-12-01T15:30:00Z");
});

test("the limit lives only in code: the routine instruction, the wake signal, the team rules and skills do not have it", async () => {
  const { readFileSync, readdirSync, existsSync } = await import("node:fs");
  const { tokenPrompt } = await import("../functions/_lib/team.mjs");
  const { wakeText } = await import("../shared/wake.mjs");
  const LIM = /лимит[а-я]* (плана|токен)|75 ?%|стоп запусков|rate_limits/i;
  assert.doesNotMatch(tokenPrompt(), LIM, "routine instruction");
  assert.doesNotMatch(wakeText([{ event: "task_assigned", note: 1, no: 1, from: "lead" }]), LIM, "wake signal");
  assert.doesNotMatch(readFileSync(new URL("../docs/TEAM.md", import.meta.url), "utf8"), LIM, "team rules");
  const skills = new URL("../skills/", import.meta.url);
  for (const d of readdirSync(skills)) {
    const f = new URL(`${d}/SKILL.md`, skills);
    if (existsSync(f)) assert.doesNotMatch(readFileSync(f, "utf8"), LIM, `skill ${d}`);
  }
});

test('"Run stop" is a block of the "Usage" page of the "Team" section: forms post to /admin/limit, no styles or scripts in the markup', async () => {
  const { limitPage, limitInput } = await import("../functions/_lib/limit.mjs");
  const { href, pageOf, moved } = await import("../functions/_lib/nav.mjs");
  const { block, bodyOf } = await import("../functions/_lib/components.mjs");
  assert.equal(href("team.spend"), "/admin/team/spend/");
  assert.deepEqual([pageOf("/admin/team/spend/").id, pageOf("/admin/team/spend/").section], ["team.spend", "team"]);
  assert.equal(moved("/team/limit"), "/admin/team/spend/#limit", 'the old page address goes to the "Usage" block');
  assert.equal(
    moved("/team/limit", new URLSearchParams("saved=1")),
    "/admin/team/spend/?saved=1#limit",
    "the query is kept on the move",
  );
  const stopped = await limitPage({
    d: {
      five_hour: { pct: 80, resets_at: NOW + H },
      seven_day: null,
      stop_all: false,
      stop: { reason: "five_hour", resets_at: NOW + H },
      stop_pct: 75,
    },
    msg: "",
    now: NOW,
  }).text();
  assert.match(stopped, /Запуски стоят/);
  assert.match(stopped, /Окно 5 часов, до 01\.12\.2026, 12:00 по Вене/);
  assert.equal(
    stopped.match(/<form method="post" action="\/admin\/limit"/g).length,
    2,
    'percents and "switch off everyone"',
  );
  assert.match(stopped, /type="range" name="five_hour_stop_pct"/);
  assert.match(stopped, /стоп: 75 %/);
  assert.match(stopped, /Сейчас использовано, %/);
  assert.match(stopped, /Разовое, до 01\.12\.2026, 12:00 по Вене/);
  assert.match(stopped, /Повторяется каждую неделю/);
  const main = stopped.slice(stopped.indexOf("<main"));
  assert.doesNotMatch(main, /<style|<script(?![^>]*\ssrc=)|\sstyle=/, "styles only in admin.css (CSP)");
  assert.match(
    stopped,
    /<a href="\/admin\/team\/spend\/" class="cur" aria-current="page">Расход<\/a>/,
    '"Usage" is highlighted in the menu',
  );
  // on Usage the page is a block: a body without the shell, the heading goes into the block's row, the lead phrase — a caption, forms and the #limit anchor in place
  const d = {
    five_hour: { pct: 80, resets_at: NOW + H },
    seven_day: null,
    stop_all: false,
    stop: { reason: "five_hour", resets_at: NOW + H },
    stop_pct: 75,
  };
  const blk = block("limit", "Лимиты и стоп запусков", limitPage({ d, msg: "", now: NOW, wrap: bodyOf })).html;
  assert.ok(
    blk.startsWith(
      '<details class="blk" id="limit" open><summary><h2>Лимиты и стоп запусков</h2></summary><div class="blk-b"><p class="muted blk-lead">Процент лимита Claude сервер сам не видит',
    ),
  );
  assert.ok(
    !/<h1|<!doctype|<header/.test(blk) &&
      blk.includes("<h3>Окно 5 часов</h3>") &&
      !blk.includes("<h2>Окно 5 часов</h2>"),
    "no page header; window titles one level lower",
  );
  assert.equal(blk.match(/<form method="post" action="\/admin\/limit"/g).length, 2);
  assert.match(blk, /Запуски стоят<\/b><p>Окно 5 часов, до 01\.12\.2026, 12:00 по Вене\.<\/p>/);
  const idle = await limitPage({
    d: { five_hour: null, seven_day: null, stop_all: false, stop: null, stop_pct: 75 },
    msg: "",
  }).text();
  assert.match(idle, /Запуски идут/);
  assert.deepEqual(
    limitInput(
      new Map([
        ["only", "stop_all"],
        ["stop_all", "1"],
      ]),
    ),
    { stop_all: true },
  );
});

// ── the third row — Cloudflare AI Gateway usage ──
test("AI gateway: a $20 cap by default, stop at 75 % ($15), last month's counter does not count, no number — no stop", async () => {
  const { monthKey, nextMonthStart } = await import("../workers/go/src/gateway.mjs");
  const spend = (usd, at = NOW) => ({
    usd,
    month: monthKey(at),
    fetched_at: new Date(at).toISOString(),
    checked_at: new Date(at).toISOString(),
    error: null,
  });
  const g = (usd, extra = {}) => ({ gateway: extra.gateway, gateway_spend: spend(usd, extra.at ?? NOW) });
  const p = parseLimit(g(10), NOW).gateway;
  assert.deepEqual([p.cap_usd, p.stop_pct, p.spend_usd, p.pct], [20, 75, 10, 50]);
  assert.equal(limitStop(g(14.99), NOW), null, "$14.99 of 20 — they work");
  assert.deepEqual(
    limitStop(g(15), NOW),
    { reason: "gateway", resets_at: nextMonthStart(NOW), stop_pct: 75, spend_usd: 15, cap_usd: 20 },
    "$15 = 75 % — stop until the start of the month",
  );
  assert.equal(nextMonthStart(NOW), Date.parse("2026-12-31T00:00:00Z") + 24 * H, "reset — January 1, 00:00 UTC");
  assert.equal(limitStop(g(15, { gateway: { cap_usd: 40, stop_pct: 75 } }), NOW), null, "a $40 cap — 37.5 %");
  assert.equal(
    limitStop(g(15, { gateway: { cap_usd: 20, stop_pct: 50 } }), NOW)?.reason,
    "gateway",
    "a 50 % threshold — stop",
  );
  assert.equal(
    limitStop(g(500, { at: Date.parse("2026-11-30T12:00:00Z") }), NOW),
    null,
    "November usage in December — 0",
  );
  assert.equal(parseLimit(g(500, { at: Date.parse("2026-11-30T12:00:00Z") }), NOW).gateway.spend_usd, 0);
  assert.equal(limitStop({}, NOW), null, "usage not read — the stop does not turn on");
  assert.equal(parseLimit({}, NOW).gateway.pct, null);
  // read once: the parsed state (readLimit → limitStop) does not lose usage
  assert.equal(limitStop(parseLimit(g(18), NOW), NOW)?.reason, "gateway");
  // a read failure keeps the previous number, the stop is counted by it; the error next to it
  const failed = parseLimit({ gateway_spend: { ...spend(16), error: "Cloudflare API 403" } }, NOW).gateway;
  assert.equal(failed.error, "Cloudflare API 403");
  assert.equal(limitStop({ gateway_spend: { ...spend(16), error: "x" } }, NOW)?.reason, "gateway");
});

test("AI gateway: the cap and threshold input is checked, saved without usage; a gateway stop is one task for Tyoma per month", () => {
  const r = applyLimit(null, { gateway_cap_usd: "30,5", gateway_stop_pct: 60 }, NOW, "Тёма");
  assert.deepEqual(r.state.gateway, { cap_usd: 30.5, stop_pct: 60 });
  assert.equal("gateway_spend" in r.state, false, "usage lives in its own meta row, not in Tyoma's input");
  assert.deepEqual(
    applyLimit(r.state, { stop_all: true }, NOW).state.gateway,
    { cap_usd: 30.5, stop_pct: 60 },
    "other input does not erase the cap",
  );
  assert.equal(applyLimit(null, { gateway_cap_usd: 0 }, NOW).error, "limit.gateway_cap_invalid");
  assert.equal(applyLimit(null, { gateway_cap_usd: "много" }, NOW).error, "limit.gateway_cap_invalid");
  assert.equal(applyLimit(null, { gateway_stop_pct: 120 }, NOW).error, "limit.gateway_stop_pct_invalid");
  const stop = {
    reason: "gateway",
    resets_at: Date.parse("2027-01-01T00:00:00Z"),
    stop_pct: 75,
    spend_usd: 15.2,
    cap_usd: 20,
  };
  const t = ownerStopTask(stop);
  assert.equal(t.kind, "note");
  assert.equal(t.assignee, undefined);
  assert.equal(t.ref, "limit-stop:gateway:1798761600000");
  assert.match(t.text, /75 % потолка Cloudflare AI Gateway \(15\.2 \$ из 20 \$/);
  assert.match(t.text, /обнулится 01\.01\.2027, 01:00 по Вене/);
});

test("AI gateway: fetchGatewaySpend sums cost from GraphQL; refreshGateway once an hour, an error neither erases the number nor turns on the stop", async () => {
  const { fetchGatewaySpend, refreshGateway, readSpend, GATEWAY } = await import("../workers/go/src/gateway.mjs");
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(
      JSON.stringify({
        data: {
          viewer: {
            accounts: [{ aiGatewayRequestsAdaptiveGroups: [{ sum: { cost: 3.25 } }, { sum: { cost: 1.5 } }] }],
          },
        },
      }),
      { status: 200 },
    );
  };
  try {
    const env = { CF_API_TOKEN: "t", CF_ACCOUNT_ID: "acc", CF_API_BASE: "https://cf.test/v4" };
    assert.equal(await fetchGatewaySpend(env, NOW), 4.75);
    assert.equal(calls[0].url, "https://cf.test/v4/graphql");
    const body = JSON.parse(calls[0].init.body).query;
    assert.match(body, /aiGatewayRequestsAdaptiveGroups/);
    assert.match(body, /accountTag: "acc"/);
    assert.match(
      body,
      /datetime_geq: "2026-12-01T00:00:00\.000Z"/,
      "from the start of the month (window under 32 days)",
    );
    await assert.rejects(fetchGatewaySpend({}, NOW), { name: "Refused", code: "gateway.not_configured" });
  } finally {
    globalThis.fetch = realFetch;
  }

  const rows = new Map();
  const DB = {
    prepare: (sql) => ({
      bind: (...a) => ({
        first: async () => (rows.has(a[0]) ? { v: rows.get(a[0]) } : null),
        run: async () => {
          rows.set(a[0], a[1]);
          return {};
        },
      }),
    }),
  };
  let n = 0,
    mode = "ok";
  const fetchFn = async () => {
    n++;
    if (mode === "fail") throw new Error("Cloudflare API 403");
    return 15.5;
  };
  const first = await refreshGateway({ DB }, NOW, { fetchFn });
  assert.deepEqual([first.usd, first.error, first.month], [15.5, null, "2026-12"]);
  await refreshGateway({ DB }, NOW + 10 * 60_000, { fetchFn });
  assert.equal(n, 1, "a fresh number (under an hour) is not reread");
  mode = "fail";
  const failed = await refreshGateway({ DB }, NOW + GATEWAY.refreshMs + 60_000, { fetchFn });
  assert.equal(n, 2);
  assert.deepEqual(
    [failed.usd, failed.error],
    [15.5, "Cloudflare API 403"],
    "the old number stays, the error next to it",
  );
  assert.equal((await readSpend({ DB })).error, "Cloudflare API 403");
  const noCfg = await refreshGateway({ DB: { prepare: DB.prepare } }, NOW, { fetchFn: undefined });
  assert.equal(noCfg.error, "gateway.not_configured", "no token — an error on the page, not a stop");
});

test('"Run stop" page: the third line is the gateway — "gateway: $X of $Y", update time, the same form writes cap and threshold', async () => {
  const { limitPage, limitInput } = await import("../functions/_lib/limit.mjs");
  const gateway = {
    cap_usd: 20,
    stop_pct: 75,
    spend_usd: 15.2,
    pct: 76,
    resets_at: Date.parse("2027-01-01T00:00:00Z"),
    fetched_at: "2026-12-01T09:30:00Z",
    error: null,
  };
  const html = await limitPage({
    d: {
      five_hour: null,
      seven_day: null,
      gateway,
      stop_all: false,
      stop: { reason: "gateway", resets_at: gateway.resets_at },
      stop_pct: 75,
    },
    msg: "",
    now: NOW,
  }).text();
  assert.match(html, /шлюз: 15\.20 \$ из 20 \$/);
  assert.match(html, /Обновлено 01\.12\.2026, 10:30 по Вене/);
  assert.match(html, /name="gateway_cap_usd"/);
  assert.match(html, /type="range" name="gateway_stop_pct"/);
  assert.match(html, /Шлюз AI, до 01\.01\.2027, 01:00 по Вене/);
  // the page gets the worker's answer through the edge, which puts the phrase in by the code (call() → spoken)
  const none = await limitPage({
    d: spoken({
      five_hour: null,
      seven_day: null,
      gateway: {
        ...gateway,
        spend_usd: null,
        pct: null,
        fetched_at: null,
        error: "gateway.not_configured",
      },
      stop_all: false,
      stop: null,
      stop_pct: 75,
    }),
    msg: "",
    now: NOW,
  }).text();
  assert.match(none, /шлюз: нет данных \(потолок 20 \$\)/);
  assert.match(none, /Не удалось прочитать расход: не настроено/);
  assert.match(none, /Запуски идут/);
  const form = new Map([
    ["five_hour", "0"],
    ["gateway_cap_usd", "25"],
    ["gateway_stop_pct", "70"],
  ]);
  const input = limitInput(Object.assign(form, { has: (k) => Map.prototype.has.call(form, k) }));
  assert.deepEqual([input.gateway_cap_usd, input.gateway_stop_pct], ["25", "70"]);
});

// ── unknown usage is not 0 %; a session hit the limit — a stop without input (it must work through code) ──
const HIT_5H = "You've hit your 5-hour limit · resets 5pm (Europe/Vienna)"; // a Claude Code 2.1.339 line

test('unknown usage is not 0 %: an empty week and the week after a reset are known: false; an entered 0 is known; the "when" mark lives with the number', () => {
  assert.equal(parseLimit(null, NOW).seven_day.known, false, "nothing entered");
  const empty = applyLimit(null, { seven_day: "", seven_day_stop_pct: 42 }, NOW).state;
  assert.equal(parseLimit(empty, NOW).seven_day.known, false, "empty field — unknown");
  assert.equal(parseLimit(empty, NOW).seven_day.stop_pct, 42, "the threshold is saved anyway");
  const zero = applyLimit(null, { seven_day: 0 }, NOW).state,
    z = parseLimit(zero, NOW).seven_day;
  assert.deepEqual([z.known, z.pct, z.src, z.at], [true, 0, "manual", NOW], "a zero that was entered is a number");
  assert.equal(parseLimit(zero, z.resets_at + 1).seven_day.known, false, "after a reset usage is unknown again");
  // the form sends both windows when any field is edited: the same number — the previous mark, a different one — a new one
  const again = applyLimit(zero, { seven_day: 0, seven_day_stop_pct: 60 }, NOW + H).state;
  assert.equal(parseLimit(again, NOW + H).seven_day.at, NOW);
  assert.equal(parseLimit(applyLimit(zero, { seven_day: 12 }, NOW + H).state, NOW + H).seven_day.at, NOW + H);
  // editing the threshold of another window does not turn an unknown week into a "known zero"
  const other = applyLimit(empty, { five_hour: 10, five_hour_resets: NOW + H }, NOW).state;
  assert.equal(parseLimit(other, NOW).seven_day.known, false);
});

test("parseHit: window and reset time from the error line; what is not in the line is null, no guessing", () => {
  assert.deepEqual(
    parseHit(HIT_5H, NOW),
    { window: "five_hour", resets_at: Date.parse("2026-12-01T16:00:00Z") },
    "5pm Vienna time in winter is 16:00 UTC",
  );
  assert.deepEqual(
    parseHit("You've hit your 5-hour limit · resets 9:30am (Europe/Vienna)", NOW),
    { window: "five_hour", resets_at: Date.parse("2026-12-02T08:30:00Z") },
    "the time has passed today — tomorrow",
  );
  assert.deepEqual(parseHit("You've hit your weekly limit · resets Dec 8, 4am (Europe/Vienna)", NOW), {
    window: "seven_day",
    resets_at: Date.parse("2026-12-08T03:00:00Z"),
  });
  assert.deepEqual(parseHit("API Error: Rate limit reached", NOW), { window: null, resets_at: null });
  assert.deepEqual(
    parseHit("You've hit your 5-hour limit · resets 5pm (Mars/Olympus)", NOW),
    { window: "five_hour", resets_at: null },
    "unknown zone",
  );
  assert.deepEqual(parseHit("You've hit your 5-hour limit · resets 25pm (Europe/Vienna)", NOW), {
    window: "five_hour",
    resets_at: null,
  });
  assert.deepEqual(parseHit(undefined, NOW), { window: null, resets_at: null });
});

test("applyHit: the session hit the limit — the window is 100 % until the reset from the line; the stop sets itself, the threshold and the rest are untouched", () => {
  const prev = applyLimit(null, { seven_day: 30, seven_day_stop_pct: 42, gateway_cap_usd: 50 }, NOW - H, "Тёма").state;
  const r = applyHit(prev, { error: "rate_limit", message: HIT_5H.replace("5pm", "2pm") }, NOW, "dev"); // now 11:00 Vienna time
  const until = Date.parse("2026-12-01T13:00:00Z");
  assert.deepEqual(r.state.five_hour, { pct: 100, stop_pct: 75, resets_at: until, at: NOW, src: "session" });
  assert.deepEqual(r.state.hit, { at: new Date(NOW).toISOString(), by: "dev", window: "five_hour", exact: true });
  assert.deepEqual(limitStop(r.state, NOW), { reason: "five_hour", resets_at: until, stop_pct: 75, hit: true });
  assert.equal(limitStop(r.state, until + 1), null, "the reset passed — they work on their own");
  const back = parseLimit(JSON.stringify(r.state), NOW);
  assert.deepEqual(
    [back.seven_day.pct, back.seven_day.stop_pct, back.seven_day.known, back.gateway.cap_usd, back.by],
    [30, 42, true, 50, "Тёма"],
    "Tyoma's input is intact",
  );
  assert.match(
    ownerStopTask(limitStop(r.state, NOW)).text,
    /сессия роли упёрлась в лимит плана Claude, окно «5 часов»; сброс 01\.12\.2026, 14:00 по Вене/,
  );
  assert.equal(applyHit(prev, { error: "server_error", message: "" }, NOW).error, "limit.only_rate_limit");
  // the signal only stops: an unknown week stays unknown, the window threshold stays as it was
  const strict = applyLimit(
    null,
    { five_hour: 20, five_hour_stop_pct: 60, five_hour_resets: NOW + 2 * H },
    NOW - H,
  ).state;
  const hit = applyHit(strict, { error: "rate_limit", message: "API Error: Rate limit reached" }, NOW, "dev").state;
  assert.deepEqual(
    hit.five_hour,
    { pct: 100, stop_pct: 60, resets_at: NOW + 2 * H, at: NOW, src: "session" },
    "the window was already running — we stop until its reset, no longer",
  );
  assert.equal(parseLimit(hit, NOW).seven_day.known, false);
});

test("applyHit: reset not parsed — an hour's probe, one task for Tyoma per day; a week — until the reset by rule", () => {
  const r = applyHit(null, { error: "rate_limit", message: "API Error: Rate limit reached" }, NOW, "dev");
  assert.deepEqual(r.state.five_hour, {
    pct: 100,
    stop_pct: 75,
    resets_at: NOW + LIMIT.probeMs,
    at: NOW,
    src: "session",
    probe: true,
  });
  const stop = limitStop(r.state, NOW);
  assert.deepEqual(stop, { reason: "five_hour", resets_at: NOW + LIMIT.probeMs, stop_pct: 75, hit: true, probe: true });
  assert.equal(limitStop(r.state, NOW + LIMIT.probeMs + 1), null, "in an hour one role tries again");
  const next = applyHit(r.state, { error: "rate_limit", message: "" }, NOW + LIMIT.probeMs + 60_000, "dev");
  assert.equal(
    next.state.five_hour.resets_at,
    NOW + 2 * LIMIT.probeMs + 60_000,
    "hit it again — the probe is extended",
  );
  assert.equal(
    ownerStopTask(stop).ref,
    ownerStopTask(limitStop(next.state, NOW + LIMIT.probeMs + 60_000)).ref,
    "extending the probe does not multiply tasks",
  );
  assert.match(
    ownerStopTask(stop).text,
    /не разобрано: стоим до 01\.12\.2026, 12:00 по Вене, потом одна роль попробует снова/,
  );
  // a reset beyond the window length — the line is not trusted (at 11:00 a 5-hour window cannot reset at 17:00)
  assert.equal(applyHit(null, { error: "rate_limit", message: HIT_5H }, NOW).state.five_hour.probe, true);
  assert.equal(
    applyHit(
      null,
      { error: "rate_limit", message: "You've hit your 5-hour limit · resets Dec 20, 4am (Europe/Vienna)" },
      NOW,
    ).state.five_hour.probe,
    true,
  );
  const week = applyHit(null, { error: "rate_limit", message: "You've hit your weekly limit" }, NOW, "dev").state;
  assert.deepEqual(week.seven_day, {
    pct: 100,
    stop_pct: 75,
    resets_at: nextWeeklyReset(NOW),
    at: NOW,
    src: "session",
  });
  assert.equal(week.five_hour, null);
  assert.equal(limitStop(week, NOW).reason, "seven_day");
});

test("StopFailure hook: a signal only on rate_limit, the error line up to 300 characters; the session_fail command does not give the role a percent", async () => {
  assert.equal(failFor({ hook_event_name: "Stop" }), null);
  assert.equal(failFor({ hook_event_name: "StopFailure", error: "server_error" }), null);
  assert.deepEqual(failFor({ hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: HIT_5H }), {
    error: "rate_limit",
    message: HIT_5H,
  });
  assert.equal(
    failFor({ hook_event_name: "StopFailure", error: "rate_limit", last_assistant_message: "x".repeat(900) }).message
      .length,
    300,
  );
  assert.deepEqual(rpcBody({ error: "rate_limit", message: "" }, "session_fail").params, {
    name: "session_fail",
    arguments: { error: "rate_limit", message: "" },
  });
  assert.equal(rpcBody({ turns: 1 }).params.name, "tokens_report", "no name — the old token report");
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  const c = COMMANDS.find((x) => x.name === "session_fail");
  assert.equal(c.scope, "write");
  assert.doesNotMatch(c.description, /лимит|%|процент/i, "the description the role sees says nothing about the limit");
  const calls = [];
  const ctx = {
    role: { id: "dev", name: "dev", kind: "worker", state: "active" },
    callGo: async (path, init) => {
      calls.push([path, JSON.parse(init.body)]);
      return { ok: true, status: 200, data: { ok: true } };
    },
  };
  const out = await c.run(ctx, { error: "rate_limit", message: HIT_5H });
  assert.deepEqual(calls, [["/api/limit/hit", { error: "rate_limit", message: HIT_5H, by: "dev" }]]);
  assert.deepEqual(out.data, { ok: true });
  const settings = JSON.parse(
    (await import("node:fs")).readFileSync(new URL("../.claude/settings.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(
    settings.hooks.StopFailure,
    settings.hooks.Stop,
    "in the repository folder the hook is on both events",
  );
});

test('"Run stop" page: unknown usage is an empty field and "usage unknown", known usage comes with its source', async () => {
  const { limitPage, limitInput } = await import("../functions/_lib/limit.mjs");
  const base = { stop_all: false, stop: null, stop_pct: 75 };
  const idle = await limitPage({
    d: { ...base, five_hour: null, seven_day: { pct: 0, stop_pct: 42, resets_at: NOW + 24 * H, known: false } },
    msg: "",
    now: NOW,
  }).text();
  assert.equal(idle.match(/>расход неизвестен<\/strong>/g).length, 2, "both windows without data");
  assert.doesNotMatch(idle, /использовано 0 %/, "a zero nobody measured is not shown");
  assert.match(idle, /name="seven_day" min="0" max="100" step="0\.1" value="" placeholder="нет данных"/);
  assert.match(idle, /стоп: 42 %/, "the week threshold is in place");
  const known = await limitPage({
    d: {
      ...base,
      five_hour: { pct: 100, stop_pct: 75, resets_at: NOW + H, at: NOW, src: "session", probe: true },
      seven_day: { pct: 12, stop_pct: 42, resets_at: NOW + 24 * H, known: true, at: NOW - H, src: "manual" },
      stop: { reason: "five_hour", resets_at: NOW + H },
    },
    msg: "",
    now: NOW,
  }).text();
  assert.match(known, /использовано 100 %<\/strong> <span id="five_hour-remaining">· осталось 0 %/);
  assert.match(
    known,
    /сессия роли упёрлась в лимит 01\.12\.2026, 11:00 по Вене; время сброса из текста ошибки не разобрано/,
  );
  assert.match(known, /использовано 12 %/);
  assert.match(known, /введено вручную 01\.12\.2026, 10:00 по Вене/);
  const gone = await limitPage({
    d: { ...base, five_hour: { pct: 0, stop_pct: 75, resets_at: NOW - H }, seven_day: null },
    msg: "",
    now: NOW,
  }).text();
  assert.match(gone, /Нет данных после сброса/);
  assert.equal(
    limitInput(
      new Map([
        ["five_hour", ""],
        ["seven_day", ""],
      ]),
    ).seven_day,
    "",
    "an empty field goes out empty, not as zero",
  );
});

// ── the exact percentage from the Claude Code status line in the terminal (scripts/limit-status.mjs) ──
test("status line: rate_limits → form fields only for windows that were read; the week reset by the Vienna rule; no data — null", async () => {
  const { formFor, statusText, weeklyRule } = await import("../scripts/limit-status.mjs");
  const sec = (ms) => Math.round(ms / 1000);
  const week = Date.parse("2026-12-08T03:00:00Z"); // Tuesday 04:00 Vienna time
  const input = {
    model: { display_name: "Fable 5.2" },
    rate_limits: {
      five_hour: { used_percentage: 34.56, resets_at: sec(NOW + 2 * H) },
      seven_day: { used_percentage: 12, resets_at: sec(week) },
    },
  };
  assert.deepEqual(formFor(input, NOW), {
    src: "status",
    five_hour: "34.6",
    five_hour_resets: new Date(NOW + 2 * H).toISOString(),
    seven_day: "12",
    seven_day_weekday: "2",
    seven_day_time: "04:00",
  });
  assert.deepEqual(
    weeklyRule(Date.parse("2026-07-05T21:30:00Z")),
    { weekday: 0, time: "23:30" },
    "in summer Vienna is UTC+2",
  );
  assert.deepEqual(
    formFor({ rate_limits: { five_hour: { used_percentage: 5, resets_at: sec(NOW + H) } } }, NOW),
    { src: "status", five_hour: "5", five_hour_resets: new Date(NOW + H).toISOString() },
    "no week — no week fields",
  );
  assert.equal(
    formFor({ rate_limits: { five_hour: { used_percentage: 99, resets_at: sec(NOW - H) } } }, NOW),
    null,
    "a window whose reset passed is not sent",
  );
  assert.equal(formFor({ rate_limits: { five_hour: { used_percentage: 140, resets_at: sec(NOW + H) } } }, NOW), null);
  assert.equal(formFor({}, NOW), null, "before the model's first answer there is no rate_limits");
  assert.match(
    statusText(input, NOW, "Europe/Vienna"),
    /^\[Fable 5\.2\] 5 ч: 34\.6 % до 13:00 · неделя: 12 % до вт,? 04:00$/,
  ); // not every ICU version puts a comma after the day
  assert.equal(statusText({}, NOW), "лимит: данных пока нет");
});

test("status line: the same reading is not sent again, a minute between sends, a password refusal pauses until .dev.vars is fixed", async () => {
  const { shouldSend, parseVars, GAP_MS, BLOCK_MS } = await import("../scripts/limit-status.mjs");
  assert.equal(shouldSend({}, "a", NOW), true, "first reading");
  assert.equal(shouldSend({ key: "a", sent_at: NOW - 10 * H }, "a", NOW), false, "an idle terminal knows nothing new");
  assert.equal(shouldSend({ key: "a", sent_at: NOW - GAP_MS + 1 }, "b", NOW), false);
  assert.equal(shouldSend({ key: "a", sent_at: NOW - GAP_MS }, "b", NOW), true);
  const blocked = { key: "a", sent_at: NOW - H, blocked_until: NOW + BLOCK_MS, vars_mtime: 5 };
  assert.equal(shouldSend(blocked, "b", NOW, 5), false, "password not accepted — we stay silent");
  assert.equal(shouldSend(blocked, "b", NOW, 6), true, ".dev.vars fixed — we try right away");
  assert.equal(shouldSend(blocked, "b", NOW + BLOCK_MS + 1, 5), true);
  assert.deepEqual(
    parseVars("# локально\nDASHBOARD_PASSWORD=\"p=1 2\"\r\nGO_URL=http://127.0.0.1:8787\n  X = 'y' \nкривая строка"),
    { DASHBOARD_PASSWORD: "p=1 2", GO_URL: "http://127.0.0.1:8787", X: "y" },
  );
  const settings = JSON.parse(
    (await import("node:fs")).readFileSync(new URL("../.claude/settings.json", import.meta.url), "utf8"),
  );
  assert.match(settings.statusLine.command, /scripts\/limit-status\.mjs/);
  // Windows: the path from Git Bash and the module path are written differently — the run is recognised by file name
  const { isDirect } = await import("../scripts/limit-status.mjs");
  for (const p of [
    "C:\\Users\\tyoma\\site/scripts/limit-status.mjs",
    "c:/users/tyoma/site/scripts/LIMIT-STATUS.MJS",
    "./scripts/limit-status.mjs",
  ])
    assert.equal(isDirect(p), true, p);
  for (const p of [undefined, "", "/site/tests/limit.test.mjs"]) assert.equal(isDirect(p), false);
});

test("reading the status line on the server: thresholds and an unread window stay intact, the week reset comes from the reading, a number does not go down within one window", async () => {
  const { limitInput, limitPage } = await import("../functions/_lib/limit.mjs");
  const { formFor } = await import("../scripts/limit-status.mjs");
  const sec = (ms) => Math.round(ms / 1000);
  // Tyoma set thresholds, there are no windows yet
  let st = applyLimit(
    null,
    limitInput(
      new Map(
        Object.entries({
          five_hour: "",
          five_hour_stop_pct: "60",
          five_hour_resets: "",
          seven_day: "",
          seven_day_stop_pct: "42",
          seven_day_weekday: "2",
          seven_day_time: "04:00",
        }),
      ),
    ),
    NOW - H,
    "админ",
  ).state;
  assert.deepEqual(
    parseLimit(st, NOW).five_hour,
    { pct: 0, stop_pct: 60, resets_at: 0 },
    "the 5-hour window threshold is kept even without the window",
  );
  const week = Date.parse("2026-12-03T20:30:00Z"); // Thursday 21:30 Vienna time
  const read = (five, at, weekPct) =>
    limitInput(
      new Map(
        Object.entries(
          formFor(
            {
              rate_limits: {
                ...(five === null ? {} : { five_hour: { used_percentage: five, resets_at: sec(at) } }),
                ...(weekPct === undefined ? {} : { seven_day: { used_percentage: weekPct, resets_at: sec(week) } }),
              },
            },
            NOW,
          ),
        ),
      ),
    );
  st = applyLimit(st, read(34.56, NOW + 2 * H, 12), NOW, "админ").state;
  assert.deepEqual(st.five_hour, { pct: 34.6, stop_pct: 60, resets_at: NOW + 2 * H, at: NOW, src: "status" });
  assert.deepEqual(st.seven_day, { pct: 12, stop_pct: 42, resets_at: week, at: NOW, src: "status" });
  assert.deepEqual(st.weekly_rule, { weekday: 4, time: "21:30" }, "the real week reset instead of the default rule");
  assert.equal(limitStop(st, NOW), null);
  // a stale read of the same window (another terminal sat idle) does not lower the number; a new one raises it and turns the stop on
  assert.equal(applyLimit(st, read(20, NOW + 2 * H + 30_000), NOW + 60_000).state.five_hour.pct, 34.6);
  const up = applyLimit(st, read(61, NOW + 2 * H), NOW + 60_000).state;
  assert.deepEqual(limitStop(up, NOW + 60_000), { reason: "five_hour", resets_at: NOW + 2 * H, stop_pct: 60 });
  assert.equal(up.seven_day.pct, 12, "the week was not in the reading — it stays as it was");
  // a new window (a different reset) starts from a small number — that is not "lowering"
  assert.equal(applyLimit(up, read(3, NOW + 7 * H), NOW + 2 * H + 1).state.five_hour.pct, 3);
  // the read is fresher than the "hit the limit" signal: 100 % in the same window stays
  const hit = applyHit(st, { error: "rate_limit", message: "" }, NOW + 1, "dev").state;
  assert.equal(applyLimit(hit, read(98, NOW + 2 * H), NOW + 2).state.five_hour.pct, 100);
  // a manual edit over a read — "manual" again; autosaving the same number does not change the label
  assert.equal(applyLimit(st, { five_hour: 40, five_hour_resets: NOW + 2 * H }, NOW + 5).state.five_hour.src, "manual");
  assert.equal(
    applyLimit(st, { five_hour: 34.6, five_hour_resets: NOW + 2 * H, seven_day: 12 }, NOW + 5).state.five_hour.src,
    "status",
  );
  const html = await limitPage({ d: { ...parseLimit(st, NOW), stop: null, stop_pct: 75 }, msg: "", now: NOW }).text();
  assert.equal(html.match(/из Claude Code в терминале 01\.12\.2026, 11:00 по Вене/g).length, 2);
  assert.match(html, /стоп: 60 %/);
});
