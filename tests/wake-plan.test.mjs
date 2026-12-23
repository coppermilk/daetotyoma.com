// The role's schedule and model from the card: a cron in Vienna time in the role card, by which the go worker's sweep
// wakes the role with a "schedule" event; the model — a choice in the card and a task for Tyoma to click in the routine (the routines API
// does not change the model). Rights by the tree (shared/org.mjs → mayTuneWake), the platform /fire ceilings always hold. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { parseWakeCron, cronDue, parseModel, ROUTINES, TOKENS_VAR, wakeText } from "../shared/wake.mjs";
import { mayTuneWake } from "../shared/org.mjs";
import { sweep, dispatch, memoryStore, scheduleEvents, LIMIT_STOP, POLICY } from "../workers/go/src/wake.mjs";
import { handleTeam, tokenHash, modelRef } from "../workers/go/src/team.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";
import NOTES from "../shared/phrases/ru/notes/team.mjs";
import WAKE from "../shared/phrases/ru/refusals/wake.mjs";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TOK = "sk-ant-oat01-" + "p".repeat(24);
Object.assign(ROUTINES, { dev: "trig_ppppp1", "lead-site": "trig_ppppp2" });
const env = (extra = {}) => ({
  [TOKENS_VAR]: JSON.stringify({ dev: TOK, "lead-site": TOK }),
  WAKE_QUIET: "off",
  ...extra,
});
const R = (id, kind, extra = {}) => ({
  id,
  name: id,
  kind,
  state: "active",
  mode: kind === "owner" ? "human" : "agent",
  reports_to: null,
  last_seen_at: null,
  ...extra,
});
const fakeFetch = () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  f.calls = calls;
  return f;
};
// 01.12.2026 is a Tuesday; in winter Vienna = UTC+1: 08:00Z is 09:00 in Vienna
const TUE_0900 = Date.parse("2026-12-01T08:00:00Z");

test("parseWakeCron: one minute of 0/15/30/45 (at most once an hour), hours and weekdays as numbers, ranges, steps, lists", () => {
  assert.deepEqual(parseWakeCron("0 9,15 * * 1-5"), {
    cron: "0 9,15 * * 1-5",
    minute: 0,
    hours: [9, 15],
    days: [1, 2, 3, 4, 5],
  });
  assert.deepEqual(parseWakeCron("  30   */6 * * *  ").hours, [0, 6, 12, 18], "spaces collapse");
  assert.deepEqual(parseWakeCron("45 8-20/4 * * 0,7").days, [0], "0 and 7 are Sunday");
  assert.deepEqual(parseWakeCron(""), { cron: null }, "empty — no schedule");
  for (const bad of [
    "5 9 * * *",
    "*/15 9 * * *",
    "0,30 9 * * *",
    "0 24 * * *",
    "0 9 1 * *",
    "0 9 * 12 *",
    "0 9 * * 8",
    "0 9-3 * * *",
    "0 9 * *",
    "утром",
  ]) {
    assert.ok(parseWakeCron(bad).error, `«${bad}» is not accepted`);
  }
  // the reason is a code with parameters (shared/refusal.mjs); the edge puts the phrase in, word for word as before
  assert.deepEqual(parseWakeCron("0 9 * *"), refuse("wake.cron_fields"));
  assert.deepEqual(parseWakeCron("5 9 * * *"), refuse("wake.cron_minute", { step: 15 }));
  assert.deepEqual(parseWakeCron("0 9 1 * *"), refuse("wake.cron_month"));
  assert.deepEqual(parseWakeCron("0 24 * * *"), refuse("wake.cron_hours"));
  assert.deepEqual(parseWakeCron("0 9 * * 8"), refuse("wake.cron_days"));
  assert.equal(
    spoken(parseWakeCron("5 9 * * *")).error,
    "Минута — одно число из 0, 15, 30, 45: обход будильника идёт раз в 15 минут, плановый запуск — не чаще раза в час",
  );
});

test("cronDue: the sweep window in Vienna time, with the summer time change; a wrong day or hour — no", () => {
  assert.equal(cronDue("0 9 * * 1-5", TUE_0900), true);
  assert.equal(cronDue("0 9 * * 1-5", TUE_0900 + 14 * 60_000), true, "the sweep is late within the 15-minute window");
  assert.equal(cronDue("0 9 * * 1-5", TUE_0900 + 15 * 60_000), false, "the next window — no longer");
  assert.equal(cronDue("0 9 * * 0,6", TUE_0900), false, "Tuesday is not a weekend day");
  assert.equal(cronDue("0 8 * * *", TUE_0900), false, "08:00Z is 09:00 in Vienna, not 08:00");
  assert.equal(cronDue("0 9 * * *", Date.parse("2026-07-01T07:00:00Z")), true, "in summer Vienna = UTC+2");
  assert.equal(cronDue(null, TUE_0900), false);
});

test("parseModel: a name from the routine selector; empty clears it; markup and too long — no", () => {
  assert.deepEqual(parseModel("  Model X  2 "), { model: "Model X 2" });
  assert.deepEqual(parseModel(""), { model: null });
  assert.ok(parseModel("<b>x</b>").error);
  assert.ok(parseModel("m".repeat(41)).error);
  assert.deepEqual(parseModel("<b>x</b>"), refuse("wake.model_invalid", { max: 40 }));
});

test("mayTuneWake: Tyoma — for all agents; ceo and a lead — for direct reports, except independent review; self and upward — no", () => {
  const owner = R("admin", "owner"),
    ceo = R("ceo", "ceo"),
    lead = R("lead-site", "lead", { reports_to: "ceo" }),
    other = R("lead-brand", "lead", { reports_to: "ceo" });
  const dev = R("dev", "worker", { reports_to: "lead-site" }),
    qa = R("qa", "controller", { reports_to: "lead-site" }),
    orphan = R("orphan", "worker", { reports_to: "ceo" });
  assert.ok(mayTuneWake(owner, dev) && mayTuneWake(owner, ceo) && mayTuneWake(owner, qa));
  assert.ok(
    !mayTuneWake(owner, owner) &&
      !mayTuneWake(owner, R("mail", "human")) &&
      !mayTuneWake(owner, { ...dev, state: "fired" }),
  );
  assert.ok(mayTuneWake(ceo, lead) && mayTuneWake(ceo, orphan), "ceo — for leads and roles directly under it");
  assert.ok(mayTuneWake(ceo, dev) && mayTuneWake(ceo, qa), "ceo has Tyoma's rights: any agent role");
  assert.ok(!mayTuneWake(ceo, ceo), "self — no");
  assert.ok(mayTuneWake(lead, dev));
  assert.ok(!mayTuneWake(other, dev), "another department — no");
  assert.ok(!mayTuneWake(lead, qa), "independent review — only Tyoma");
  assert.ok(!mayTuneWake(lead, ceo) && !mayTuneWake(dev, dev) && !mayTuneWake(dev, lead));
  assert.ok(!mayTuneWake({ ...lead, state: "paused" }, dev), "a paused lead — no");
});

test("sweep: a role with a schedule is woken once in its window; paused, planned, another window — no; the text is the «scheduled run» pointer", async () => {
  const roles = [
    R("admin", "owner"),
    R("dev", "worker", { wake_cron: "0 9 * * 1-5" }),
    R("lead-site", "lead", { wake_cron: "0 9 * * 1-5", state: "paused" }),
  ];
  const store = memoryStore(),
    f = fakeFetch();
  const res = await sweep(env(), { store, fetchFn: f, now: TUE_0900, roles, tasks: [] });
  assert.deepEqual(
    res.map((r) => `${r.role}:${r.state}`),
    ["dev:sent"],
  );
  const text = JSON.parse(f.calls[0].init.body).text;
  assert.match(text, new RegExp(escapeRe(WAKE.event_schedule)));
  assert.equal(f.calls[0].url, "https://api.anthropic.com/v1/claude_code/routines/trig_ppppp1/fire");
  // a second sweep in the same window (the cron fired twice) — no second run
  assert.deepEqual(await scheduleEvents(roles, store, TUE_0900 + 5 * 60_000), []);
  // the next window — the schedule does not match
  assert.deepEqual(await scheduleEvents(roles, memoryStore(), TUE_0900 + 15 * 60_000), []);
  assert.equal(wakeText([{ event: "schedule" }]).includes("плановый запуск"), true);
});

test("a scheduled run goes at night (quiet hours do not hold it), while the gap between runs holds it and the sweep finishes it", async () => {
  const night = Date.parse("2026-12-01T02:00:00Z"); // 03:00 Vienna time
  const roles = [R("dev", "worker", { wake_cron: "0 3 * * *" })];
  const [r] = await sweep(env({ WAKE_QUIET: "23-7" }), {
    store: memoryStore(),
    fetchFn: fakeFetch(),
    now: night,
    roles,
    tasks: [],
  });
  assert.equal(r.state, "sent");
  const store = memoryStore();
  store.rows.push({ role: "dev", event: "reply", note_id: 1, at: night - 60_000, state: "sent" });
  const [d] = await sweep(env(), { store, fetchFn: fakeFetch(), now: night, roles, tasks: [] });
  assert.deepEqual([d.state, d.detail.error], ["deferred", "wake.cooldown"]);
});

test("the platform /fire ceilings (30 an hour per routine, 100 per account) hold even with our own ceilings lifted (WAKE_NONSTOP)", async () => {
  assert.deepEqual([POLICY.platformRoleHour, POLICY.platformHour], [30, 100]);
  const was = LIMIT_STOP.ready;
  LIMIT_STOP.ready = true;
  try {
    const byId = new Map([
      ["dev", R("dev", "worker")],
      ["lead-site", R("lead-site", "lead")],
    ]);
    const e = { role: "dev", event: "schedule", note: null, from: null, urgent: true };
    const fill = (n, role) => {
      const s = memoryStore();
      for (let i = 0; i < n; i++)
        s.rows.push({
          role: typeof role === "function" ? role(i) : role,
          event: "queue",
          note_id: null,
          at: TUE_0900 - 3_500_000 + i,
          state: "sent",
        });
      return s;
    };
    const [a] = await dispatch(env({ WAKE_NONSTOP: "1" }), [e], {
      store: fill(29, "dev"),
      fetchFn: fakeFetch(),
      byId,
      now: TUE_0900,
    });
    assert.equal(a.state, "sent", "29 in an hour — still allowed: our own ceiling of 6 is lifted by the flag");
    const [b] = await dispatch(env({ WAKE_NONSTOP: "1" }), [e], {
      store: fill(30, "dev"),
      fetchFn: fakeFetch(),
      byId,
      now: TUE_0900,
    });
    assert.deepEqual([b.state, b.detail.error], ["deferred", "wake.platform_routine_hour"]);
    const [c] = await dispatch(env({ WAKE_NONSTOP: "1" }), [e], {
      store: fill(100, (i) => `r${i}`),
      fetchFn: fakeFetch(),
      byId,
      now: TUE_0900,
    });
    assert.deepEqual([c.state, c.detail.error], ["deferred", "wake.platform_account_hour"]);
  } finally {
    LIMIT_STOP.ready = was;
  }
});

test("a manual run from «Staff» bypasses our own ceilings but not the platform's: above it the platform answers 429", async () => {
  const byId = new Map([["dev", R("dev", "worker")]]);
  const e = { role: "dev", event: "manual", note: null, from: "admin", urgent: true };
  const fill = (n) => {
    const s = memoryStore();
    for (let i = 0; i < n; i++)
      s.rows.push({ role: "dev", event: "queue", note_id: null, at: TUE_0900 - 3_500_000 + i, state: "sent" });
    return s;
  };
  const f = fakeFetch();
  const [a] = await dispatch(env(), [e], { store: fill(29), fetchFn: f, byId, now: TUE_0900, manual: true });
  assert.equal(a.state, "sent", "29 in an hour — above our own ceiling of 6, allowed for a manual run");
  const [b] = await dispatch(env(), [e], { store: fill(30), fetchFn: f, byId, now: TUE_0900, manual: true });
  assert.deepEqual([b.state, b.detail.error], ["deferred", "wake.platform_routine_hour"]);
  assert.equal(f.calls.length, 1, "only the first went to the platform");
});

test("the autumn clock change: 02:00 in Vienna happens twice — one scheduled run, both after a sent one and after a deferred one", async () => {
  // 25.10.2026, Sunday: 00:00Z is 02:00 summer time, 01:00Z is 02:00 again, already winter time
  const first = Date.parse("2026-10-25T00:00:00Z"),
    again = Date.parse("2026-10-25T01:00:00Z");
  assert.ok(cronDue("0 2 * * *", first) && cronDue("0 2 * * *", again), "the schedule window matches both times");
  const roles = [R("dev", "worker", { wake_cron: "0 2 * * *" })];
  const store = memoryStore();
  assert.deepEqual(
    (await sweep(env(), { store, fetchFn: fakeFetch(), now: first, roles, tasks: [] })).map((r) => r.state),
    ["sent"],
  );
  assert.deepEqual(await scheduleEvents(roles, store, again), [], "after a sent one — no repeat");
  const deferred = memoryStore();
  deferred.rows.push({ role: "dev", event: "schedule", note_id: null, at: first, state: "held" });
  assert.deepEqual(
    await scheduleEvents(roles, deferred, again),
    [],
    "after a deferred one — neither: it goes by itself",
  );
  const nextDay = Date.parse("2026-10-26T01:00:00Z"); // 02:00 winter time — the next day
  assert.equal((await scheduleEvents(roles, store, nextDay)).length, 1, "the next day — its own run");
});

// ---------- the worker's HTTP: POST /api/team/<id>/wake ----------

async function teamEnv() {
  const e = await migratedEnv();
  const at = new Date().toISOString();
  const rows = [
    ["ceo", "Стратег-CEO", "ceo", "admin"],
    ["lead-site", "Тимлид сайта", "lead", "ceo"],
    ["lead-brand", "Тимлид бренда", "lead", "ceo"],
    ["dev", "Разработчик", "worker", "lead-site"],
    ["qa", "Страж", "controller", "lead-site"],
  ];
  for (const [id, name, kind, boss] of rows)
    await e.DB.prepare(
      "INSERT INTO team_roles (id, name, kind, reports_to, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6, ?6)",
    )
      .bind(id, name, kind, boss, await tokenHash(`dt_${id}`), at)
      .run();
  return e;
}
const post = async (e, id, body) => {
  const url = new URL(`https://go.test/api/team/${id}/wake`);
  const res = await handleTeam(
    new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    e,
    url,
    url.pathname.split("/").filter(Boolean),
  );
  return { status: res.status, body: await res.json() };
};
const tasksWithRef = async (e, ref) =>
  (
    await e.DB.prepare("SELECT id, assignee, level, text FROM board_notes WHERE ref = ? AND kind = 'task'")
      .bind(ref)
      .all()
  ).results;

test("POST /wake: a lead sets the schedule of its own worker; another's and independent review — 403; a broken cron — 400", async () => {
  const e = await teamEnv();
  const ok = await post(e, "dev", { cron: "0 9 * * 1-5", actor_id: "lead-site" });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.role.wake_cron, ok.body.role.wake_by], ["0 9 * * 1-5", "Тимлид сайта"]);
  assert.equal((await post(e, "dev", { cron: "0 9 * * *", actor_id: "lead-brand" })).status, 403);
  assert.equal((await post(e, "qa", { cron: "0 9 * * *", actor_id: "lead-site" })).status, 403);
  assert.equal((await post(e, "dev", { cron: "0 9 * * *", actor_id: "dev" })).status, 403, "self — no");
  const bad = await post(e, "dev", { cron: "*/5 * * * *", actor_id: "lead-site" });
  assert.equal(bad.status, 400);
  assert.deepEqual([bad.body.error, bad.body.params], ["wake.cron_minute", { step: 15 }]);
  assert.equal(
    (await post(e, "dev", { cron: "", actor_id: "admin" })).body.role.wake_cron,
    null,
    "Tyoma clears the schedule with an empty string",
  );
});

test("POST /wake: a model change by a lead — one task for Tyoma per role and model (ref), «waits for Tyoma» until he marks it; only Tyoma marks", async () => {
  const e = await teamEnv();
  const a = await post(e, "dev", {
    model: "Model X 2",
    actor_id: "lead-site",
    reason: "Tests red three runs in a row",
  });
  assert.equal(a.status, 200);
  assert.equal(a.body.role.model_waits, true);
  assert.ok(a.body.owner_task?.task_no, "the task for Tyoma is set");
  const t = await tasksWithRef(e, modelRef("dev", "Model X 2"));
  assert.equal(t.length, 1);
  assert.deepEqual([t[0].assignee, t[0].level], ["admin", "week"]);
  assert.match(t[0].text, /claude\.ai\/code\/routines\/trig_/);
  // there and back and the same model again — no duplicate
  await post(e, "dev", { model: "Model Y", actor_id: "lead-site", reason: "Tests red three runs in a row" });
  await post(e, "dev", { model: "Model X 2", actor_id: "lead-site", reason: "Tests red three runs in a row" });
  assert.equal((await tasksWithRef(e, modelRef("dev", "Model X 2"))).length, 1);
  assert.equal((await post(e, "dev", { model_ok: true, actor_id: "lead-site" })).status, 403);
  const done = await post(e, "dev", { model_ok: true, actor_id: "admin" });
  assert.deepEqual([done.body.role.model_ok, done.body.role.model_waits], ["Model X 2", false]);
  // Tyoma changes the model himself — sets no task for himself, the mark stays until he clears it
  const self = await post(e, "dev", { model: "Model Z", actor_id: "admin" });
  assert.equal(self.body.owner_task, undefined);
  assert.equal(self.body.role.model_waits, true);
  assert.equal((await post(e, "dev", { model: "<script>", actor_id: "admin" })).status, 400);
});

test("POST /wake: a manager must give a reason for a model change (else 400, nothing in the DB); the reason is in the card and in a board note under their name; optional for Tyoma", async () => {
  const e = await teamEnv();
  const notes = async () =>
    (
      await e.DB.prepare(
        "SELECT author, kind, text FROM board_notes WHERE kind = 'note' AND text LIKE '%Model R%' ORDER BY id",
      ).all()
    ).results;
  const none = await post(e, "dev", { model: "Model R", actor_id: "lead-site" });
  assert.equal(none.status, 400);
  assert.match(none.body.error, /reason/);
  assert.equal(
    (await post(e, "dev", { model: "Model R", reason: "need", actor_id: "lead-site" })).status,
    400,
    "shorter than 10 characters",
  );
  assert.equal((await e.DB.prepare("SELECT model FROM team_roles WHERE id = 'dev'").first()).model, null);
  assert.equal((await notes()).length, 0);
  const why = "Three PRs in a row with red tests on this model";
  const ok = await post(e, "dev", { model: "Model R", reason: why, actor_id: "lead-site" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.role.model_reason, why);
  assert.ok(ok.body.model_note?.id);
  const [n] = await notes();
  assert.equal(n.author, (await e.DB.prepare("SELECT name FROM team_roles WHERE id = 'lead-site'").first()).name);
  assert.ok(n.text.includes("default → Model R") && n.text.includes(why), n.text);
  // a schedule without a model change needs no reason; the same model writes no new note
  assert.equal((await post(e, "dev", { cron: "0 9 * * 1-5", model: "Model R", actor_id: "lead-site" })).status, 200);
  assert.equal((await notes()).length, 1);
  // Tyoma changes it without a reason — the note is still written
  assert.equal((await post(e, "dev", { model: "", actor_id: "admin" })).status, 200);
  const last = (await notes())[1].text;
  assert.ok(last.includes("Model R → default") && last.endsWith(NOTES.reason_missing), last);
});
