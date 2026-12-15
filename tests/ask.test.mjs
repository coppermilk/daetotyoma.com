// Ask: the go worker — a question note, a wake for the addressee without the pause between runs, the answer in the thread,
// "who is waited on", loop protection (workers/go/src/ask.mjs, wake.mjs); the Pages wrapper — the ask command waits for the
// answer in the same call and sends progress (functions/_lib/commands.mjs, mcp-server.mjs). Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleBoard, createNote } from "../workers/go/src/board.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { ASK, ASK_TAG, pendingAsks, askAnswer } from "../workers/go/src/ask.mjs";
import { catchup } from "../workers/go/src/catchup.mjs";
import { POLICY } from "../workers/go/src/wake.mjs";
import { wakeText, EVENT_NAMES } from "../shared/wake.mjs";
import { run, COMMANDS, MCP_INSTRUCTIONS } from "../functions/_lib/commands.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const GO = "https://go.test";
let env;
beforeEach(async () => {
  env = await migratedEnv();
  env.WAKE_DRY_RUN = "1"; // the wake writes the log but starts no one
  env.WAKE_QUIET = "off";
  const at = new Date().toISOString();
  for (const [id, name, kind, state] of [
    ["strateg", "Стратег", "ceo", "active"],
    ["site-lead", "Тимлид сайта", "lead", "active"],
    ["analyst", "Аналитик", "worker", "active"],
    ["smm", "SMM", "worker", "paused"],
  ]) {
    await env.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, state, await tokenHash(`dt_${id}`), at)
      .run();
  }
});
const call = async (method, path, body) => {
  const url = new URL(`${GO}${path}`);
  const res = await handleBoard(
    new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }),
    env,
    url,
    url.pathname.split("/").filter(Boolean),
  );
  return { status: res.status, body: await res.json() };
};
const ask = (from, to, text, extra = {}) =>
  call("POST", "/api/board/ask", { actor_id: from, voter: `agent:${from}`, to, text, ...extra });
const reply = (from, parent, text) =>
  createNote(
    env,
    { board: "admin", actor_id: from, text, parent },
    { ip: "", ua: "", country: null, voter: `agent:${from}` },
  );
const wakes = async (role) =>
  (
    await env.DB.prepare("SELECT event, note_id, state, detail FROM board_wakes WHERE role = ? ORDER BY id")
      .bind(role)
      .all()
  ).results;

test("ask: a note tagged request, for-<id>, ask; the addressee is woken by the ask signal; waiting makes sense", async () => {
  const r = await ask("analyst", "site-lead", "Какой срок у №12 — 01.12 или 03.12?");
  assert.equal(r.status, 201);
  assert.equal(r.body.live, true);
  assert.equal(r.body.waitable, true);
  assert.equal(r.body.wait_max_s, ASK.waitMaxS);
  assert.equal(r.body.note.kind, "question");
  assert.deepEqual(r.body.note.tags, ["заявка", "для-site-lead", ASK_TAG]);
  const w = await wakes("site-lead");
  assert.equal(w.length, 1);
  assert.equal(w[0].event, "ask");
  assert.equal(w[0].note_id, r.body.note.id);
  assert.equal(w[0].state, "dry");
});

test("ask — no pause between runs (a lead has 30 minutes), but two signals within a minute and a half are one run", async () => {
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES ('site-lead', 'request', NULL, ?, 'sent', 202, 'x')",
  )
    .bind(now - 5 * 60_000)
    .run();
  const plain = await call("POST", "/api/board", {
    board: "admin",
    actor_id: "analyst",
    voter: "agent:analyst",
    kind: "question",
    text: "обычная заявка",
    tags: "заявка,для-site-lead",
  });
  assert.equal(plain.status, 201); // a normal request wakes through waitUntil — no ctx here, no signal
  const live = await ask("analyst", "site-lead", "вопрос на лету через 5 минут после прошлого запуска");
  assert.equal(live.body.waitable, true, "the 30-minute pause does not hold an ask");
  await env.DB.prepare(
    "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES ('strateg', 'request', NULL, ?, 'sent', 202, 'x')",
  )
    .bind(Date.now() - 30_000)
    .run();
  const dup = await ask("analyst", "strateg", "вопрос, пока ceo только что разбудили");
  assert.equal(dup.body.wake.state, "deferred");
  assert.equal(dup.body.wake.detail.error, "wake.parallel_signal");
  assert.equal(dup.body.waitable, true, "its session is only starting — it will see the question in catchup");
  assert.ok(POLICY.liveDedupMs <= 120_000);
});

test("answer: the addressee's first note in the thread after the question; someone else's answer does not count; \"who is awaited\" and catchup", async () => {
  const q = (await ask("analyst", "site-lead", "Чей это PR?")).body.note;
  assert.equal((await call("GET", `/api/board/ask/${q.id}`)).body.answered, false);
  assert.deepEqual(
    (await pendingAsks(env, "site-lead")).map((a) => [a.id, a.from]),
    [[q.id, "analyst"]],
  );
  const c = await catchup(env, "site-lead");
  assert.deepEqual(
    c.waiting_on_me.map((a) => a.id),
    [q.id],
  );
  await reply("strateg", q.id, "не мой вопрос, но отвечу");
  assert.equal((await askAnswer(env, q.id)).answered, false, "another role's answer is not the addressee's answer");
  const a = await reply("site-lead", q.id, "Мой, PR #170");
  const got = (await call("GET", `/api/board/ask/${q.id}`)).body;
  assert.equal(got.answered, true);
  assert.equal(got.answer.id, a.body.note.id);
  assert.equal(got.to, "site-lead");
  assert.deepEqual(await pendingAsks(env, "site-lead"), []);
  assert.equal((await catchup(env, "site-lead")).waiting_on_me, undefined);
  // a question as a thread reply: the addressee's answer goes to the root of the same thread
  const root = (await reply("strateg", null, "тред про релиз")).body.note;
  const q2 = (await ask("analyst", "site-lead", "А релиз когда?", { parent: root.id })).body.note;
  assert.equal(q2.parent_id, root.id);
  await reply("site-lead", q2.id, "в понедельник");
  assert.equal((await askAnswer(env, q2.id)).answered, true);
  assert.equal((await call("GET", "/api/board/ask/pending?role=site-lead")).body.asks.length, 0);
});

test("loops and usage: one who is awaited does not ask itself; no more than ASK.perHour an hour; Tyoma, oneself, a paused role and strangers — not allowed", async () => {
  await ask("analyst", "site-lead", "вопрос тимлиду");
  const back = await ask("site-lead", "analyst", "встречный вопрос, пока меня ждут");
  assert.equal(back.status, 201);
  assert.equal(back.body.live, false);
  assert.equal(back.body.reason.error, "ask.waiting_on_you");
  assert.ok(!back.body.note.tags.includes(ASK_TAG), "went as a plain request");
  for (let i = 1; i < ASK.perHour; i++) assert.equal((await ask("analyst", "strateg", `вопрос ${i}`)).body.live, true);
  const over = await ask("analyst", "strateg", "ещё один");
  assert.equal(over.body.live, false);
  assert.deepEqual(over.body.reason, { error: "ask.hour_limit", params: { max: ASK.perHour } });
  assert.equal((await ask("analyst", "analyst", "себе")).status, 400);
  assert.match((await ask("analyst", "admin", "Тёме")).body.error || "", /^ask\.(owner|role_missing)$/);
  {
    const r = await ask("analyst", "smm", "на паузе");
    assert.equal(r.status, 422);
    assert.deepEqual(r.body, { error: "team.role_unreachable_paused", params: { id: "smm", boss: "strateg" } });
  }
  assert.deepEqual((await ask("analyst", "nobody", "кто ты")).body, refuse("ask.role_missing", { to: "nobody" }));
  assert.equal((await ask("", "analyst", "без роли")).status, 403);
});

test("quiet hours hold an ask too: nothing to wait for, the reason in words", async () => {
  const h = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Vienna" }).format(
      Date.now(),
    ),
  );
  env.WAKE_QUIET = `${h}-${(h + 1) % 24}`;
  const r = await ask("analyst", "site-lead", "ночной вопрос");
  assert.equal(r.body.live, true);
  assert.equal(r.body.waitable, false);
  assert.equal(r.body.reason.error, "ask.not_woken");
  assert.equal(r.body.reason.problems[0].error, "wake.quiet_hours");
  // the site reads the reason of the wake in the phrase of the refusal
  assert.match(spoken(r.body).reason.error, /сейчас не разбудить \(тихие часы\)/);
});

test('wake: "ask" comes first in the run text, with the reply address', () => {
  const text = wakeText([
    { event: "reply", note: 5 },
    { event: "ask", note: 9, from: "analyst" },
  ]);
  const lines = text.split("\n");
  assert.ok(lines[1].startsWith(`• ${EVENT_NAMES.ask}`));
  assert.match(EVENT_NAMES.ask, /parent=#id/);
});

// ---------- the Pages wrapper: the ask command ----------

const fakeCtx = ({
  waitable = true,
  answerAfterPolls = Infinity,
  waitMax = ASK.waitMaxS,
  reason = "не разбудить",
} = {}) => {
  let t = 0,
    polls = 0;
  const said = [];
  const ctx = {
    role: { id: "analyst", kind: "worker", name: "Аналитик" },
    client: {},
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    progress: async (p, total, message) => {
      said.push([p, total, message]);
    },
    callGo: async (path, init = {}) => {
      if (path === "/api/board/ask") {
        const body = JSON.parse(init.body);
        // the command gets the worker's answer as on the site: through the edge, which puts the phrase in by the code (call() → spoken)
        return {
          ok: true,
          status: 201,
          data: spoken({
            note: { id: 77, parent_id: null, kind: "question", text: body.text, tags: [] },
            live: waitable,
            waitable,
            wake: { state: waitable ? "sent" : "deferred", detail: waitable ? null : refuse("wake.quiet_hours") },
            reason: waitable ? null : reason,
            wait_max_s: waitMax,
          }),
        };
      }
      polls++;
      return {
        ok: true,
        status: 200,
        data:
          polls > answerAfterPolls
            ? { answered: true, answer: { id: 78, text: "ответ", role: "site-lead" } }
            : { answered: false },
      };
    },
  };
  return { ctx, said, polls: () => polls, clock: () => t };
};

test("ask command: waits for the answer in the same call, sends progress; the answer is answered and answer", async () => {
  const f = fakeCtx({ answerAfterPolls: 3 });
  const r = await run("ask", f.ctx, { to: "site-lead", question: "Чей PR?" });
  assert.equal(r.ok, true);
  assert.equal(r.data.answered, true);
  assert.equal(r.data.answer.id, 78);
  assert.equal(f.polls(), 4, "the first poll is immediate, then every 10 s");
  assert.equal(r.data.waited_s, 30);
  assert.ok(f.said.length >= 2 && f.said[0][0] === 0, 'progress: "asked" and "waiting"');
  assert.match(r.summary, /site-lead ответил\(а\) за 30 с/);
});

test('ask command: did not get it in time — answered=false and "the answer will come in catchup"; wait=0 and an unreachable addressee — no waiting', async () => {
  const f = fakeCtx();
  const r = await run("ask", f.ctx, { to: "site-lead", question: "Чей PR?", wait: 60 });
  assert.equal(r.data.answered, false);
  assert.equal(r.data.waited_s, 60);
  assert.equal(f.clock(), 60_000, "no longer than wait");
  assert.match(r.data.reason, /придёт в catchup/);
  const none = fakeCtx();
  assert.equal((await run("ask", none.ctx, { to: "site-lead", question: "x", wait: 0 })).data.waited_s, 0);
  assert.equal(none.polls(), 0);
  const asleep = fakeCtx({ waitable: false });
  const s = await run("ask", asleep.ctx, { to: "site-lead", question: "x" });
  assert.equal(s.data.answered, false);
  assert.equal(asleep.polls(), 0);
  assert.equal(s.data.reason, "не разбудить");
  // the worker gives the reason as a refusal with a code: the command hands on its phrase, word for word
  const coded = fakeCtx({
    waitable: false,
    reason: {
      ...refuse("ask.not_woken", { name: "Тимлид сайта", problems: "wake.quiet_hours" }),
      problems: [refuse("wake.quiet_hours")],
    },
  });
  const c = await run("ask", coded.ctx, { to: "site-lead", question: "x" });
  assert.equal(c.data.reason, "Тимлид сайта сейчас не разбудить (тихие часы) — ответ придёт в catchup");
  assert.match(c.summary, /ответа нет \(Тимлид сайта сейчас не разбудить \(тихие часы\) — ответ придёт в catchup\)/);
  const capped = fakeCtx({ waitMax: 120 });
  await run("ask", capped.ctx, { to: "site-lead", question: "x", wait: 540 });
  assert.equal(capped.clock(), 120_000, "the worker's limit wins");
});

test('ask in the registry and in the server instruction; catchup says "you are awaited by an ask"', async () => {
  const c = COMMANDS.find((x) => x.name === "ask");
  assert.equal(c.scope, "write");
  assert.deepEqual(c.input.required, ["to", "question"]);
  assert.match(MCP_INSTRUCTIONS, /ask \(to, question\)/);
  const catchupCmd = COMMANDS.find((x) => x.name === "catchup");
  assert.match(
    catchupCmd.summary({
      waiting_on_me: [{ id: 9, from: "analyst" }],
      counts: { queue: 0, overdue: 0, review: 0, replies: 0, events: 0 },
      since: "s",
      memo: "m",
      brief: {},
    }),
    /^тебя ждут на лету: #9 от analyst/,
  );
});

test("MCP: ask with progressToken answers as a stream — progress, then the addressee's answer", async () => {
  forgetRoles();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const href = String(typeof input === "string" ? input : input.url);
    if (!href.startsWith(GO)) return realFetch(input, init);
    const url = new URL(href),
      parts = url.pathname.split("/").filter(Boolean);
    const req = new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body });
    if (parts[1] === "board") {
      const res = await handleBoard(req, env, url, parts);
      if (parts[2] === "ask" && parts.length === 3) {
        // the addressee answers at once — the first poll finds the answer
        const q = (await res.clone().json()).note;
        await reply("site-lead", q.id, "ответ на лету");
      }
      return res;
    }
    return handleTeam(req, env, url, parts);
  };
  try {
    const V = "2026-07-28";
    const META = {
      "io.modelcontextprotocol/protocolVersion": V,
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
      progressToken: "p9",
    };
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer dt_analyst",
      "MCP-Protocol-Version": V,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "ask",
    };
    const penv = {
      DASHBOARD_PASSWORD: "pw",
      GO_URL: GO,
      ADMIN_KV: { get: async () => null, put: async () => {} },
      ASSETS: { fetch: async () => new Response('{"docs":{}}', { headers: { "Content-Type": "application/json" } }) },
    };
    const res = await mcp({
      request: new Request("https://daetotyoma.com/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "ask", arguments: { to: "site-lead", question: "Срок №12?" }, _meta: META },
        }),
      }),
      env: penv,
    });
    assert.equal(res.headers.get("content-type")?.split(";")[0], "text/event-stream");
    const events = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)));
    assert.ok(events.some((e) => e.method === "notifications/progress" && e.params.progressToken === "p9"));
    const result = events.at(-1).result;
    assert.equal(result.structuredContent.answered, true);
    assert.equal(result.structuredContent.answer.text, "ответ на лету");
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------- the addressee is working now: the question goes into its running session, a second one is not started ----------

const onAir = async (id) =>
  env.DB.prepare("UPDATE team_roles SET last_seen_at = ? WHERE id = ?").bind(new Date().toISOString(), id).run();

test('the addressee is online: not woken for a second session (inflight), its session is shown the question and marks it "shown"', async () => {
  await onAir("site-lead");
  const r = await ask("analyst", "site-lead", "Срок №12 какой?");
  assert.equal(r.body.wake.state, "inflight");
  assert.equal(r.body.waitable, true);
  assert.deepEqual(
    (await wakes("site-lead")).map((w) => w.state),
    ["inflight"],
    "not a single run",
  );
  const q = r.body.note.id;
  let a = (await call("GET", `/api/board/ask/${q}`)).body;
  assert.equal(a.delivery, "inflight");
  assert.equal(a.nudge_due, false, "a minute has not passed yet");
  const seen = await call("POST", "/api/board/ask/seen", { actor_id: "site-lead" });
  assert.deepEqual(
    seen.body.asks.map((x) => [x.id, x.from]),
    [[q, "analyst"]],
  );
  assert.match(seen.body.asks[0].text, /Срок №12/);
  await call("POST", "/api/board/ask/seen", { actor_id: "site-lead" });
  assert.equal((await wakes("site-lead")).filter((w) => w.state === "shown").length, 1, '"shown" — once');
  a = (await call("GET", `/api/board/ask/${q}`)).body;
  assert.equal(a.delivery, "shown");
  assert.equal(
    (await call("POST", `/api/board/ask/${q}/nudge`, { actor_id: "analyst" })).body.nudged,
    false,
    "a shown question does not wake again",
  );
});

test("a running session did not respond within a minute — the asker wakes the addressee with a new one (nudge, force); someone else's — not allowed", async () => {
  await onAir("site-lead");
  const q = (await ask("analyst", "site-lead", "Чей PR?")).body.note.id;
  await env.DB.prepare("UPDATE board_wakes SET at = ? WHERE role = 'site-lead' AND state = 'inflight'")
    .bind(Date.now() - ASK.deliverMs - 1000)
    .run();
  assert.equal((await call("GET", `/api/board/ask/${q}`)).body.nudge_due, true);
  assert.equal((await call("POST", `/api/board/ask/${q}/nudge`, { actor_id: "strateg" })).status, 403);
  const n = await call("POST", `/api/board/ask/${q}/nudge`, { actor_id: "analyst" });
  assert.equal(n.body.nudged, true);
  assert.equal(n.body.wake.state, "dry", "online, but force — woken");
  const a = (await call("GET", `/api/board/ask/${q}`)).body;
  assert.equal(a.delivery, "woken");
  assert.equal(a.nudge_due, false);
});

test("ask command: the running session did not see the question — one nudge, then it waits for the new session's answer", async () => {
  let t = 0,
    polls = 0,
    nudges = 0;
  const ctx = {
    role: { id: "analyst", kind: "worker", name: "Аналитик" },
    client: {},
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    progress: async () => {},
    callGo: async (path) => {
      if (path === "/api/board/ask")
        return {
          ok: true,
          status: 201,
          data: {
            note: { id: 5, parent_id: null },
            live: true,
            waitable: true,
            wake: { state: "inflight" },
            wait_max_s: 540,
          },
        };
      if (path.endsWith("/nudge")) {
        nudges++;
        return { ok: true, status: 200, data: { nudged: true, wake: { state: "sent" } } };
      }
      polls++;
      return {
        ok: true,
        status: 200,
        data: polls >= 10 ? { answered: true, answer: { id: 6 } } : { answered: false, nudge_due: polls >= 7 },
      };
    },
  };
  const r = await run("ask", ctx, { to: "site-lead", question: "x" });
  assert.equal(nudges, 1);
  assert.equal(r.data.answered, true);
  assert.equal(r.data.nudged, true);
  assert.equal(r.data.wake.state, "sent");
});

test("MCP: the awaited role sees the question in the answer to any of its calls — on a separate line; no questions — no line", async () => {
  forgetRoles();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const href = String(typeof input === "string" ? input : input.url);
    if (!href.startsWith(GO)) return realFetch(input, init);
    const url = new URL(href),
      parts = url.pathname.split("/").filter(Boolean);
    const req = new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body });
    return parts[1] === "board" ? handleBoard(req, env, url, parts) : handleTeam(req, env, url, parts);
  };
  try {
    const V = "2026-07-28";
    const META = {
      "io.modelcontextprotocol/protocolVersion": V,
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const penv = {
      DASHBOARD_PASSWORD: "pw",
      GO_URL: GO,
      ADMIN_KV: { get: async () => null, put: async () => {} },
      ASSETS: { fetch: async () => new Response('{"docs":{}}', { headers: { "Content-Type": "application/json" } }) },
    };
    const tool = async (token, name, args = {}) =>
      (
        await (
          await mcp({
            request: new Request("https://daetotyoma.com/mcp", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                Authorization: `Bearer ${token}`,
                "MCP-Protocol-Version": V,
                "Mcp-Method": "tools/call",
                "Mcp-Name": name,
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name, arguments: args, _meta: META },
              }),
            }),
            env: penv,
          })
        ).json()
      ).result;
    assert.equal(
      (await tool("dt_site-lead", "board", { limit: 1 })).content.length,
      1,
      "nobody awaits — the answer as it was",
    );
    await onAir("site-lead");
    const q = (await ask("analyst", "site-lead", "Когда релиз?")).body.note.id;
    const res = await tool("dt_site-lead", "board", { limit: 1 });
    assert.equal(res.content.length, 2);
    assert.match(
      res.content[1].text,
      new RegExp(`^ТЕБЯ ЖДУТ НА ЛЕТУ: вопрос #${q} от роли analyst — «Когда релиз\\?»`),
    );
    assert.equal((await call("GET", `/api/board/ask/${q}`)).body.delivery, "shown");
    const answer = await tool("dt_site-lead", "board_post", { text: "в понедельник", parent: q });
    assert.equal(answer.content.length, 1, "answered — the line is gone");
    assert.equal((await tool("dt_analyst", "board", { limit: 1 })).content.length, 1, "nobody awaits the asker");
  } finally {
    globalThis.fetch = realFetch;
  }
});
