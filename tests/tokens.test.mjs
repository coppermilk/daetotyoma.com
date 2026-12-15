// Session tokens by role: parsing the transcript (one answer written in several lines — count once), the price by the API price list,
// receiving totals from the hook (workers/go/src/tokens.mjs), the summary by role and model, the hook's call body (scripts/usage-hook.mjs). Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { summarizeTranscript, costUsd, priceOf, totals } from "../shared/tokens.mjs";
import { parseReport, recordReport, tokenStats, handleTokens } from "../workers/go/src/tokens.mjs";
import { reportFor, rpcBody } from "../scripts/usage-hook.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const line = (o) => JSON.stringify(o);
const reply = (id, model, usage, extra = {}) =>
  line({
    sessionId: "sess-aaaa-bbbb",
    timestamp: extra.at || "2026-12-03T10:00:00Z",
    message: { id, model, usage },
    ...extra.row,
  });
const U = (input, output, read, create) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: create,
});

const TRANSCRIPT = [
  line({
    sessionId: "sess-aaaa-bbbb",
    timestamp: "2026-12-03T09:59:00Z",
    type: "user",
    message: { role: "user", content: "привет" },
  }),
  reply("m1", "claude-sonnet-5-5", U(10, 100, 1000, 200), { at: "2026-12-03T10:00:00Z" }),
  reply("m1", "claude-sonnet-5-5", U(10, 100, 1000, 200), { at: "2026-12-03T10:00:01Z" }), // the same answer, the block's second line
  reply("m2", "claude-sonnet-5-5", U(5, 50, 3000, 0), { at: "2026-12-03T10:05:00Z", row: { perTurnEffort: "high" } }),
  reply("m3", "claude-opus-5-5", U(1, 10, 500, 0), { at: "2026-12-03T10:06:00Z" }),
  reply("m4", "<synthetic>", U(0, 0, 0, 0)),
  "не json",
  "",
].join("\n");

test("summarizeTranscript: копии одного ответа считаются один раз, служебные ответы и мусор пропускаются", () => {
  const s = summarizeTranscript(TRANSCRIPT);
  assert.equal(s.session_id, "sess-aaaa-bbbb");
  assert.equal(s.turns, 3);
  assert.equal(s.started_at, "2026-12-03T09:59:00Z");
  assert.equal(s.ended_at, "2026-12-03T10:06:00Z");
  assert.equal(s.effort, "high");
  assert.equal(s.ctx_max, 3005); // input + cache read + cache write of the longest turn
  assert.deepEqual(s.models["claude-sonnet-5-5"], {
    turns: 2,
    input: 15,
    output: 150,
    cache_read: 4000,
    cache_create: 200,
  });
  assert.deepEqual(s.models["claude-opus-5-5"], { turns: 1, input: 1, output: 10, cache_read: 500, cache_create: 0 });
  assert.equal("<synthetic>" in s.models, false);
});

test("summarizeTranscript: без ответов модели — null", () => {
  assert.equal(summarizeTranscript(""), null);
  assert.equal(summarizeTranscript(line({ type: "user", message: { role: "user", content: "x" } })), null);
});

test("priceOf: самое длинное совпадение; costUsd: сумма по прайсу, модель без цены — partial", () => {
  assert.deepEqual(priceOf("claude-sonnet-5-5"), [2, 10, 0.1, 2.5]);
  assert.deepEqual(priceOf("claude-sonnet-5"), [2, 10, 0.2, 2.5]);
  assert.equal(priceOf("gpt-x"), null);
  const one = {
    "claude-sonnet-5-5": {
      turns: 1,
      input: 1_000_000,
      output: 1_000_000,
      cache_read: 1_000_000,
      cache_create: 1_000_000,
    },
  };
  assert.deepEqual(costUsd(one), { usd: 14.6, partial: false }); // 2 + 10 + 0,1 + 2,5
  assert.deepEqual(
    costUsd({ ...one, "mystery-1": { turns: 1, input: 5, output: 5, cache_read: 0, cache_create: 0 } }),
    { usd: 14.6, partial: true },
  );
  assert.deepEqual(totals(one), {
    turns: 1,
    input: 1_000_000,
    output: 1_000_000,
    cache_read: 1_000_000,
    cache_create: 1_000_000,
  });
});

test("parseReport: только свои алфавиты и неотрицательные целые; лишнее не принимается", () => {
  const good = {
    session_id: "sess-aaaa-bbbb",
    actor: "analyst",
    turns: 3,
    effort: "high",
    ctx_max: 10,
    models: { "claude-sonnet-5-5": { turns: 3, input: 1, output: 2, cache_read: 3, cache_create: 4 } },
  };
  const r = parseReport({ ...good, started_at: "2026-12-03T10:00:00Z" });
  assert.equal(r.actor, "analyst");
  assert.equal(r.started_at, "2026-12-03T10:00:00.000Z");
  for (const bad of [
    null,
    {},
    { ...good, session_id: "x" },
    { ...good, actor: "<b>" },
    { ...good, effort: "turbo" },
    { ...good, models: {} },
    { ...good, models: { "bad model": good.models["claude-sonnet-5-5"] } },
    { ...good, models: { "claude-sonnet-5-5": { ...good.models["claude-sonnet-5-5"], output: -1 } } },
    { ...good, turns: "много" },
    {
      ...good,
      models: Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`claude-m${i}x`, good.models["claude-sonnet-5-5"]]),
      ),
    },
  ]) {
    assert.equal(parseReport(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

let env;
beforeEach(async () => {
  env = await migratedEnv();
  env.DASHBOARD_PASSWORD = "pw";
});
const NOW = new Date("2026-12-03T12:00:00Z");
const report = (session, actor, turns, out, ended = "2026-12-03T10:00:00Z", model = "claude-sonnet-5-5") =>
  parseReport({
    session_id: session,
    actor,
    turns,
    ctx_max: 100,
    ended_at: ended,
    models: { [model]: { turns, input: 10, output: out, cache_read: 1000, cache_create: 100 } },
  });

test("recordReport: повтор сессии заменяет итоги, старый отчёт новее не затирает", async () => {
  await recordReport(env, report("sess-0001-aaaa", "ceo", 2, 100), NOW);
  await recordReport(env, report("sess-0001-aaaa", "ceo", 5, 500), NOW);
  await recordReport(env, report("sess-0001-aaaa", "ceo", 3, 300), NOW); // a late one: fewer turns
  const rows = env.DB.raw.prepare("SELECT * FROM agent_tokens").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].turns, 5);
  assert.equal(JSON.parse(rows[0].models)["claude-sonnet-5-5"].output, 500);
});

test("tokenStats: по ролям, моделям и дням, дорогие сессии; период отсекает старое", async () => {
  await recordReport(env, report("sess-0001-aaaa", "ceo", 10, 1000), NOW);
  await recordReport(env, report("sess-0002-aaaa", "analyst", 2, 100, "2026-12-03T11:00:00Z", "claude-opus-5-5"), NOW);
  await recordReport(env, report("sess-0003-aaaa", "ceo", 4, 400, "2026-11-01T11:00:00Z"), NOW); // older than a week
  const s = await tokenStats(env, 7, NOW);
  assert.equal(s.total.sessions, 2);
  assert.deepEqual(s.actors.map((a) => a.key).sort(), ["analyst", "ceo"]);
  assert.deepEqual(s.models.map((m) => m.key).sort(), ["claude-opus-5-5", "claude-sonnet-5-5"]);
  assert.equal(s.daily.length, 1);
  assert.equal(s.top_sessions[0].session_id, "sess-0001-aaaa");
  assert.equal(s.total.turns, 12);
  assert.equal((await tokenStats(env, 90, NOW)).total.sessions, 3);
  assert.ok(s.actors.every((a) => a.ctx_avg > 0 && a.usd >= 0));
});

test("handleTokens: POST пишет, кривое тело — 400, GET отдаёт сводку, другой метод — 405", async () => {
  const post = (body) =>
    handleTokens(
      new Request("https://go.test/api/tokens", { method: "POST", body: JSON.stringify(body) }),
      env,
      new URL("https://go.test/api/tokens"),
    );
  assert.equal(
    (
      await post({
        session_id: "sess-0001-aaaa",
        actor: "ceo",
        turns: 1,
        models: { "claude-sonnet-5-5": { turns: 1, input: 1, output: 1, cache_read: 0, cache_create: 0 } },
      })
    ).status,
    201,
  );
  assert.equal((await post({ nope: true })).status, 400);
  const got = await handleTokens(
    new Request("https://go.test/api/tokens?days=7"),
    env,
    new URL("https://go.test/api/tokens?days=7"),
  );
  assert.equal((await got.json()).days, 7);
  assert.equal(
    (
      await handleTokens(
        new Request("https://go.test/api/tokens", { method: "DELETE" }),
        env,
        new URL("https://go.test/api/tokens"),
      )
    ).status,
    405,
  );
});

test("хук: тело вызова tokens_report из транскрипта; без транскрипта — ничего", () => {
  const r = reportFor({ session_id: "fallback-id", transcript_path: "/x.jsonl" }, () => TRANSCRIPT);
  assert.equal(r.session_id, "sess-aaaa-bbbb");
  assert.equal(r.turns, 3);
  assert.equal(
    reportFor({ session_id: "s", transcript_path: "/x.jsonl" }, () => line({ sessionId: "" })),
    null,
  );
  assert.equal(
    reportFor({}, () => TRANSCRIPT),
    null,
  );
  const body = rpcBody(r);
  assert.equal(body.method, "tools/call");
  assert.equal(body.params.name, "tokens_report");
  assert.equal(JSON.stringify(body).includes("привет"), false, "текст переписки не уходит");
});

test("реестр: tokens_report — запись роли, tokens — только Тёма", async () => {
  const report = COMMANDS.find((c) => c.name === "tokens_report"),
    stats = COMMANDS.find((c) => c.name === "tokens");
  assert.equal(report.scope, "write");
  assert.equal(stats.scope, "admin");
  assert.equal((await stats.run({ role: { kind: "worker", id: "analyst" } }, {})).ok, false);
  assert.equal((await report.run({}, {})).ok, false);
  const sent = [];
  const ctx = {
    role: { kind: "worker", id: "analyst" },
    callGo: async (path, init) => {
      sent.push([path, JSON.parse(init.body)]);
      return { ok: true, status: 201, data: { ok: true } };
    },
  };
  assert.equal((await report.run(ctx, { session_id: "sess-0001-aaaa", actor: "ceo", turns: 1, models: {} })).ok, true);
  assert.equal(sent[0][1].actor, "analyst", "роль берётся из токена, а не из тела: подменить чужую нельзя");
});

// ---- the "token usage by role" block of Team → Usage (functions/_lib/tokens-page.mjs, /admin/team/spend/#tokens) ----
import { tokensPage, mln, usd } from "../functions/_lib/tokens-page.mjs";
import { withAdmin } from "./setup/admin.mjs";

const GROUP = (key, extra = {}) => ({
  key,
  sessions: 2,
  turns: 30,
  input: 100,
  output: 5000,
  cache_read: 900000,
  cache_create: 20000,
  usd: 1.23,
  partial: false,
  ctx_max: 150000,
  ctx_avg: 31000,
  ...extra,
});
const DATA = {
  days: 7,
  since: "2026-11-27",
  estimate: "x",
  total: GROUP("all", { sessions: 4, turns: 60 }),
  actors: [GROUP("analyst"), GROUP("<img src=x onerror=1>")],
  models: [GROUP("claude-sonnet-5-5", { partial: true })],
  daily: [GROUP("2026-12-02"), GROUP("2026-12-03")],
  top_sessions: [
    {
      session_id: "s1",
      actor: "analyst",
      day: "2026-12-03",
      effort: "medium",
      turns: 20,
      ctx_max: 180000,
      usd: 0.9,
      partial: false,
      models: ["claude-sonnet-5-5"],
    },
  ],
  truncated: false,
};

test("страница токенов: цифры, таблицы по ролям и моделям, чужие строки экранируются, на телефоне колонки сворачиваются", async () => {
  const html = await tokensPage({ d: DATA, days: 7 }).text();
  assert.ok(html.includes("Токены сессий"));
  assert.ok(html.includes("По ролям") && html.includes("По моделям") && html.includes("Самые дорогие сессии"));
  assert.ok(html.includes("<code>analyst</code>"));
  assert.equal(html.includes("<img src=x"), false, "роль экранируется");
  assert.ok(html.includes("m-hide"), "второстепенные колонки скрываются на телефоне");
  assert.ok(html.includes('class="scroll wide"'), "широкая таблица — в .scroll.wide");
  assert.ok(html.includes("≈ $1,23") && html.includes("≈ $1,23+"), "деньги — оценка; «+» у неполной суммы");
  assert.ok(
    html.includes(
      '<p class="periods"><a href="/admin/team/spend/?days=1">сегодня</a><a href="/admin/team/spend/?days=7" class="cur">7 дней</a><a href="/admin/team/spend/?days=30">30 дней</a><a href="/admin/team/spend/?days=90">90 дней</a></p>',
    ),
    "период — ссылками на «Расход», слова — из общего словаря периодов",
  );
  assert.equal(
    (await tokensPage({ d: DATA, days: 7, nav: false }).text()).includes('class="periods"'),
    false,
    "блоком «Расхода» — без своего переключателя: период у страницы один",
  );
  // a staff role — a chip linking to its card, as on the board; a key outside the staff stays a code, a session without a role — «без роли»
  const roles = [{ id: "analyst", name: "Аналитик", kind: "worker", mode: "agent", state: "active" }];
  const chips = await tokensPage({
    d: {
      ...DATA,
      actors: [GROUP("analyst"), GROUP("stranger"), GROUP("")],
      no_data: [{ id: "analyst", name: "Аналитик" }],
    },
    days: 7,
    roles,
  }).text();
  assert.match(
    chips,
    /<tr><td><a class="tc" data-role="analyst" href="\/admin\/team\/staff\/analyst\/"[^>]*>(?:(?!<\/a>)[^])*<span class="tc-n">Аналитик<\/span><\/a><\/td><td class="num m-hide">2<\/td>/,
    "по ролям — чип роли",
  );
  assert.match(
    chips,
    /<tr><td><a class="tc" data-role="analyst" href="\/admin\/team\/staff\/analyst\/"[^>]*>(?:(?!<\/a>)[^])*<span class="tc-n">Аналитик<\/span><\/a><br><small class="muted">claude-sonnet-5-5<\/small><\/td>/,
    "в дорогих сессиях — тоже чип",
  );
  assert.match(
    chips,
    /<tr><td><a class="tc" data-role="analyst"[^>]*>(?:(?!<\/a>)[^])*<\/a><\/td><td class="num m-hide">—<\/td><td class="num muted" colspan="4">нет данных<\/td>/,
    "и в строке «нет данных»",
  );
  assert.ok(
    !chips.includes("<code>analyst</code>") &&
      chips.includes("<td><code>stranger</code></td>") &&
      />без роли<\/span>/.test(chips),
    "латинского ключа роли штата нет; чужой ключ — кодом, пустой — «без роли»",
  );
});

test("страница токенов: работающая роль без сессий — строка «нет данных», числа не придуманы, роль экранируется", async () => {
  const html = await tokensPage({
    d: {
      ...DATA,
      no_data: [
        { id: "fincontrol", name: "x" },
        { id: "<b>z</b>", name: "y" },
      ],
    },
    days: 7,
  }).text();
  assert.ok(
    html.includes(
      '<code>fincontrol</code></td><td class="num m-hide">—</td><td class="num muted" colspan="4">нет данных</td>',
    ),
  );
  assert.equal(html.includes("<b>z</b>"), false);
  const none = await tokensPage({
    d: {
      ...DATA,
      total: GROUP("all", { sessions: 0 }),
      actors: [],
      models: [],
      daily: [],
      top_sessions: [],
      no_data: [{ id: "analyst", name: "a" }],
    },
    days: 7,
  }).text();
  assert.ok(
    none.includes("За этот период сессий нет") && none.includes("<code>analyst</code>") && none.includes("нет данных"),
  );
});

test("команда tokens: no_data — активные агенты с токеном без сессий за период; список не получен — null", async () => {
  const cmd = COMMANDS.find((c) => c.name === "tokens");
  const roles = [
    { id: "admin", kind: "owner", state: "active", has_token: true, mode: "human", name: "админ" },
    { id: "analyst", kind: "worker", state: "active", has_token: true, mode: "agent", name: "аналитик" },
    { id: "astro-dev", kind: "worker", state: "active", has_token: true, mode: "agent", name: "разработчик" },
    { id: "fincontrol", kind: "controller", state: "paused", has_token: true, mode: "agent", name: "фин" },
    { id: "plan", kind: "worker", state: "planned", has_token: false, mode: "agent", name: "план" },
    { id: "notoken", kind: "worker", state: "active", has_token: false, mode: "agent", name: "без токена" },
  ];
  const make = (team) => ({
    role: { kind: "owner", id: "admin" },
    callGo: async (path) => (path.startsWith("/api/tokens") ? { ok: true, status: 200, data: { ...DATA } } : team),
  });
  const ok = await cmd.run(make({ ok: true, status: 200, data: { roles } }), { days: 7 });
  assert.deepEqual(
    ok.data.no_data.map((r) => r.id),
    ["astro-dev"],
    "analyst прислал сессии, остальные — не работающие агенты",
  );
  const lost = await cmd.run(make({ ok: false, status: 500, data: {} }), { days: 7 });
  assert.equal(lost.ok, true);
  assert.equal(lost.data.no_data, null);
});

test("страница токенов: пусто и ошибка — понятные состояния, без таблиц", async () => {
  const empty = await tokensPage({
    d: { ...DATA, total: GROUP("all", { sessions: 0 }), actors: [], models: [], daily: [], top_sessions: [] },
    days: 7,
  }).text();
  assert.ok(empty.includes("За этот период сессий нет"));
  assert.equal(empty.includes("<table"), false);
  const bad = await tokensPage({ d: null, days: 7, error: "<b>нет связи</b>" }).text();
  assert.ok(bad.includes("Токены не получены"));
  assert.equal(bad.includes("<b>нет связи</b>"), false, "текст ошибки экранируется");
});

test("mln и usd: токены словами, доллары с запятой и «+» у неполной суммы", () => {
  assert.equal(mln(27_610_050), "27,6 млн");
  assert.equal(mln(500), "500");
  assert.equal(usd(5.7), "≈ $5,70");
  assert.equal(usd(1, true), "≈ $1,00+");
});

test("маршрут: токены — блок «Расхода» (/admin/team/spend/#tokens); прежний адрес /admin/system/tokens/ переезжает, период идёт в команду, меню знает адрес", async () => {
  await withAdmin(async ({ hit, calls }) => {
    const was = await hit("/admin/system/tokens/?days=30");
    assert.deepEqual([was.status, was.headers.get("location")], [302, "/admin/team/spend/?days=30#tokens"]);
    assert.equal((await hit("/admin/system/tokens/")).headers.get("location"), "/admin/team/spend/#tokens");
    assert.ok(!calls.some((c) => c.path === "/api/tokens"), "редирект команду не зовёт");
    const res = await hit("/admin/team/spend/?days=30");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(
      html.includes("<title>Расход — админка daetotyoma.com</title>") &&
        html.includes('<details class="blk" id="tokens" open><summary><h2>Расход токенов по ролям</h2></summary>'),
    );
    assert.match(
      html,
      /<a href="\/admin\/team\/spend\/" class="cur" aria-current="page">Расход<\/a>/,
      "пункт меню подсвечен",
    );
    assert.doesNotMatch(html, />Токены<\/a>/, "пункта «Токены» в меню нет");
    assert.equal(html.split('class="periods"').length - 1, 1, "переключатель периода один на страницу");
    assert.ok(html.includes('<a href="/admin/team/spend/?days=30" class="cur">30 дней</a>'));
    assert.ok(
      calls.some((c) => c.path === "/api/tokens" && c.query.get("days") === "30"),
      "период ушёл в воркер go",
    );
  });
});
