// The Versions section: parsing the deploy script's report (the go worker) and project assessment (Pages functions).
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateReport, EVENTS, HISTORY_PER_PROJECT } from "../workers/go/src/versions.mjs";
import { assess, summarize, keyNote, transportNote, versionsPage } from "../functions/_lib/versions.mjs";

const PROJECTS = JSON.parse(fs.readFileSync(new URL("../data/projects.json", import.meta.url), "utf8")).projects;
const NOW = Date.parse("2026-11-23T12:00:00Z");
const nas = PROJECTS.find((p) => p.id === "minion2-nas");
const site = PROJECTS.find((p) => p.id === "daetotyoma-site");

test("report: project from the path, sha lowercased, event heartbeat by default, ok by event, details → a JSON string", () => {
  const v = validateReport(
    { commit: "2209F142FBFA021B8A8A9FF4924AC7786736CD10", message: "ок", details: { unhealthy: ["props"] } },
    "Minion2-NAS",
  );
  assert.equal(v.ok, true);
  assert.equal(v.report.project, "minion2-nas");
  assert.equal(v.report.event, "heartbeat");
  assert.equal(v.report.ok, true);
  assert.equal(v.report.commit, "2209f142fbfa021b8a8a9ff4924ac7786736cd10");
  assert.equal(v.report.details, '{"unhealthy":["props"]}');
  assert.equal(validateReport({ event: "rollback" }, "x").report.ok, false, "a rollback without ok failed");
  assert.equal(validateReport({ event: "deploy", ok: "0" }, "x").report.ok, false);
  assert.equal(
    validateReport({ event: "deploy", ok: "true", started_at: "2026-11-22T09:40:01+01:00" }, "x").report.started_at,
    "2026-11-22T08:40:01.000Z",
  );
});

test("report: malformed project and event are rejected, long fields are cut", () => {
  // a refusal is a code and parameters (shared/refusal.mjs); the site puts the phrase together
  assert.equal(validateReport({}, "плохой проект").error, "versions.project_invalid");
  const bad = validateReport({ event: "reboot" }, "ok");
  assert.deepEqual([bad.error, bad.params], ["versions.event_invalid", { events: EVENTS.join(", ") }]);
  assert.ok(EVENTS.includes("heartbeat") && HISTORY_PER_PROJECT === 50);
  assert.equal(validateReport({ message: "x".repeat(2000) }, "p").report.message.length, 500);
});

test("assessment: a rollback is failed, silence longer than heartbeat_hours is stale, a fresh heartbeat is ok", () => {
  const rollback = {
    project: "minion2-nas",
    event: "heartbeat",
    ok: true,
    commit: "2209f14",
    reported_at: "2026-11-23T03:00:00Z",
    last_deploy: {
      event: "rollback",
      ok: false,
      commit: "2209f14",
      prev_commit: "abc1234",
      reported_at: "2026-11-22T09:44:00Z",
      message: "НЕЗДОРОВ: props",
    },
  };
  assert.equal(assess(nas, rollback, null, NOW).state, "failed");
  const old = {
    project: "minion2-nas",
    event: "heartbeat",
    ok: true,
    commit: "2209f14",
    reported_at: "2026-11-20T03:00:00Z",
    last_deploy: null,
  };
  assert.equal(assess(nas, old, null, NOW).state, "stale");
  const fresh = {
    ...old,
    reported_at: "2026-11-23T03:00:00Z",
    last_deploy: { event: "deploy", ok: true, commit: "2209f14", reported_at: "2026-11-22T09:44:00Z" },
  };
  assert.equal(assess(nas, fresh, null, NOW).state, "ok");
  assert.equal(assess(nas, null, null, NOW).state, "unset");
});

test("assessment: a live poll is ok, a difference from the report is mismatch, no answer is unknown", () => {
  assert.equal(assess(site, null, { commit: "b9b06b5", built_at: "2026-11-23T08:53:00Z" }, NOW).state, "ok");
  assert.equal(
    assess(site, { commit: "aaaaaaa", reported_at: "2026-11-23T08:00:00Z" }, { commit: "b9b06b5" }, NOW).state,
    "mismatch",
  );
  assert.equal(assess(site, null, null, NOW).state, "unknown");
});

test("summary: all listed projects plus unknown ones from reports; problems as a list (shown on Today)", () => {
  const v = summarize(
    PROJECTS,
    [
      {
        project: "kindle-script",
        event: "heartbeat",
        ok: true,
        commit: null,
        reported_at: "2026-11-23T10:00:00Z",
        last_deploy: null,
      },
    ],
    { "daetotyoma-site": { commit: "b9b06b5" } },
    NOW,
  );
  assert.equal(v.total, PROJECTS.length + 1);
  assert.ok(v.projects.some((p) => p.id === "kindle-script" && p.state === "ok"));
  assert.ok(Array.isArray(v.problems));
  const allOk = summarize(
    [{ id: "a", name: "A", heartbeat_hours: 24 }],
    [{ project: "a", event: "heartbeat", ok: true, reported_at: "2026-11-23T11:00:00Z" }],
    {},
    NOW,
  );
  assert.deepEqual([allOk.total, allOk.ok, allOk.problems.length], [1, 1, 0]);
});

test("assessment: lagging behind main on GitHub is behind, the same commit as a short sha is ok", () => {
  const up = { sha: "b73724a0000000000000000000000000000000000", date: "2026-11-23T13:00:00Z" };
  assert.equal(assess(site, null, { commit: "c5445ae" }, NOW, up).state, "behind");
  assert.equal(assess(site, null, { commit: "b73724a" }, NOW, up).state, "ok");
  const fresh = {
    project: "minion2-nas",
    event: "heartbeat",
    ok: true,
    commit: "c5445ae",
    reported_at: "2026-11-23T11:00:00Z",
    last_deploy: null,
  };
  assert.equal(assess(nas, fresh, null, NOW, up).state, "behind");
  assert.equal(assess(nas, { ...fresh, commit: up.sha }, null, NOW, up).state, "ok");
  const v = summarize(PROJECTS, [], { "daetotyoma-site": { commit: "c5445ae" } }, NOW, {
    "coppermilk/daetotyoma.com": up,
  });
  assert.equal(v.projects.find((p) => p.id === "daetotyoma-site").state, "behind");
});

test("a relay (relay: true) is not deployed, so the tip of main does not apply: not behind, and the card does not warn about an unread main", async () => {
  const tgedit = PROJECTS.find((p) => p.id === "minion2-tgedit");
  assert.equal(tgedit.relay, true, "minion2-tgedit in data/projects.json is a relay");
  const up = { sha: "16584b70000000000000000000000000000000000", date: "2026-11-27T11:00:00Z" };
  const report = {
    project: "minion2-tgedit",
    event: "heartbeat",
    ok: true,
    commit: "2575ea9",
    reported_at: "2026-11-27T11:25:00Z",
    last_deploy: null,
  };
  const v = summarize(PROJECTS, [report], {}, NOW, { "coppermilk/minion2": up });
  const row = v.projects.find((p) => p.id === "minion2-tgedit");
  assert.equal(row.state, "ok");
  assert.equal(row.upstream, null);
  assert.ok(!v.problems.some((p) => p.id === "minion2-tgedit"));
  assert.equal(
    v.projects.find((p) => p.id === "minion2-nas").upstream,
    up,
    "the same repo without relay is checked against main",
  );
  const html = await versionsPage({ v }).text();
  const card = html.slice(html.indexOf(row.name), html.indexOf("История", html.indexOf(row.name)));
  assert.doesNotMatch(card, /main на GitHub не прочитан/);
  assert.match(card, /не деплоится — с main не сверяется/);
});

test("report key: without VERSIONS_KEY the page and Overview say so, with the key they are silent", () => {
  const v = summarize(PROJECTS, [], {}, NOW);
  assert.equal(keyNote({ ...v, report_key: true }), "");
  assert.equal(keyNote(v), ""); // old summaries without the field — no mark
  assert.match(keyNote({ ...v, report_key: false }), /VERSIONS_KEY в Pages не задан/);
});

test("site-to-service link: the transport field is a line in the developer block, no field means no line", async () => {
  const v = summarize(PROJECTS, [], {}, NOW);
  assert.equal(transportNote(v), ""); // old summaries without the field — no row
  const note = transportNote({ ...v, transport: { go: "binding", social: "http" } });
  assert.match(note, /go — по привязке сервиса, без пароля; social — по адресу с паролем/);
  const html = await versionsPage({ v: { ...v, transport: { go: "binding", social: "http" } } }).text();
  const dev = [...html.matchAll(/<details class="dev">[\s\S]*?<\/details>/g)].map((m) => m[0]).join("");
  assert.match(dev, /Связь сайта с сервисами: go — по привязке сервиса/, "the line is in the collapsed block");
  assert.equal(html.split("Связь сайта с сервисами").length, 2, "and only there");
});

test("version report from outside: the key only in a header, the refusal names no secrets or site settings", async () => {
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const kv = () => {
    const m = new Map();
    return {
      get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null),
      put: async (k, v) => {
        m.set(k, v);
      },
    };
  };
  const env = { VERSIONS_KEY: "k".repeat(32), DASHBOARD_PASSWORD: "p".repeat(24), ADMIN_KV: kv() };
  const put = (url, headers = {}) =>
    onRequest({
      request: new Request(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...headers },
        body: "{}",
      }),
      env,
    });
  for (const res of [
    await put(`https://daetotyoma.com/admin/versions/minion2-nas?key=${env.VERSIONS_KEY}`),
    await put("https://daetotyoma.com/admin/versions/minion2-nas", { "X-Board-Key": "wrong" }),
    await onRequest({
      request: new Request("https://daetotyoma.com/admin/versions/minion2-nas", { method: "PUT", body: "{}" }),
      env: { ADMIN_KV: kv() },
    }),
  ]) {
    assert.equal(res.status, 401);
    assert.doesNotMatch(await res.text(), /VERSIONS_KEY|BOARD_KEY|DASHBOARD_PASSWORD|Cloudflare|Settings|Variables/);
  }
  // the same key in the header passes the check (next is the go worker, which the test does not have)
  assert.notEqual(
    (await put("https://daetotyoma.com/admin/versions/minion2-nas", { "X-Board-Key": env.VERSIONS_KEY })).status,
    401,
  );
});

test("assessment: heartbeat_hours 0 means reports only on events, silence is not stale", () => {
  const last = { project: "ev", event: "heartbeat", ok: true, reported_at: "2026-01-01T00:00:00Z" };
  assert.equal(assess({ id: "ev", heartbeat_hours: 0 }, last, null, Date.parse("2026-11-26T00:00:00Z")).state, "ok");
  assert.equal(assess({ id: "ev" }, last, null, Date.parse("2026-11-26T00:00:00Z")).state, "stale");
});

test("upstream: the go worker reads the last main commit with its GitHub token; private and malformed give sha null or 400", async () => {
  const { upstreamCommit, handleUpstream } = await import("../workers/go/src/versions.mjs");
  const calls = [];
  const ok = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      json: async () => ({
        sha: "abc1234",
        commit: { committer: { date: "2026-12-04T10:00:00Z" }, message: "Первая строка\nвторая" },
      }),
    };
  };
  const GH = "github_pat_" + "k".repeat(30);
  assert.deepEqual(await upstreamCommit({ GITHUB_TOKEN: GH }, "coppermilk/daetotyoma.com", "main", ok), {
    sha: "abc1234",
    date: "2026-12-04T10:00:00Z",
    message: "Первая строка",
  });
  assert.equal(calls[0].url, "https://api.github.com/repos/coppermilk/daetotyoma.com/commits/main");
  assert.equal(calls[0].init.headers.Authorization, "Bearer " + GH);
  await upstreamCommit({}, "coppermilk/minion2", "main", ok);
  assert.equal(calls[1].init.headers.Authorization, undefined, "without a token: public read");
  assert.equal(await upstreamCommit({}, "coppermilk/x", "main", async () => ({ ok: false, status: 404 })), null);
  assert.equal(await upstreamCommit({}, "../etc", "main", ok), null, "repo only as owner/name");
  const q = (s) => new URL("https://go.test/api/upstream" + s);
  assert.equal((await handleUpstream(new Request(q("?repo=a/b")), {}, q("?repo=a/b"), ok)).status, 200);
  assert.equal((await handleUpstream(new Request(q("?repo=bad")), {}, q("?repo=bad"), ok)).status, 400);
  assert.equal(
    (await handleUpstream(new Request(q("?repo=a/b"), { method: "POST" }), {}, q("?repo=a/b"), ok)).status,
    405,
  );
  assert.deepEqual(
    await (await handleUpstream(new Request(q("?repo=a/b")), {}, q("?repo=a/b"), async () => ({ ok: false }))).json(),
    { sha: null },
  );
});
