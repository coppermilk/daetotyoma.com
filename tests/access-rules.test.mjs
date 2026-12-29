// Rights matrix edits (Team → Access): Tyoma turns a command off for a role kind or for one role, the MCP server decides
// by the same edits, every change goes to the log and can be rolled back. Only the admin page in Tyoma's session may write
// edits: the command registry has no command for it. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  cleanRules,
  allows,
  kindAllows,
  isException,
  applyChanges,
  needReason,
  appendLog,
  ACCESS_KINDS,
  ACCESS_LOG_MAX,
} from "../shared/access.mjs";
import { KIND_WORDS } from "../functions/_lib/labels.mjs";
import { t } from "../shared/phrases/admin.mjs";
import {
  accessModel,
  accessBody,
  visible,
  whoOfRole,
  shownCells,
  loadAccess,
  readAccessLog,
  saveAccess,
  undoAccess,
  forgetAccess,
} from "../functions/_lib/access.mjs";
import { refusal } from "../functions/_lib/mcp-server.mjs";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { onRequest as mcp } from "../functions/mcp.js";

const DEPTS = [{ id: "site", name: "Сайт" }];
const ROLES = [
  { id: "admin", name: "админ", kind: "owner", mode: "human", state: "active" },
  { id: "ceo", name: "CEO", kind: "ceo", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "lead", name: "Руководитель", kind: "lead", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "dev", name: "Разработчик", kind: "worker", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "smm", name: "Соцсети", kind: "worker", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "design", name: "Дизайнер", kind: "worker", mode: "agent", state: "paused", dept: "site", has_token: true },
];
const cmd = (name) => COMMANDS.find((c) => c.name === name);
const kindOf = (id) => ROLES.find((r) => r.id === id)?.kind || null;
const who = (id, rules) =>
  whoOfRole(
    ROLES.find((r) => r.id === id),
    rules,
  );

/** Admin storage in memory; fail — reads throw (like a KV failure). */
function kvOf(init = {}) {
  const map = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  const kv = {
    fail: false,
    map,
    get: async (k, type) => {
      if (kv.fail) throw new Error("KV unavailable");
      return map.has(k) ? (type === "json" ? JSON.parse(map.get(k)) : map.get(k)) : null;
    },
    put: async (k, v) => {
      map.set(k, v);
    },
  };
  return kv;
}
const formOf = (fields, checked = []) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, String(v));
  for (const c of checked) f.append("c", c);
  return f;
};
/** Every cell the page showed as checked: this is what the form sends if nothing is touched. */
const checkedOf = (m, opts) =>
  shownCells(m, opts)
    .filter((x) => x.was)
    .map((x) => x.key);

beforeEach(() => {
  forgetAccess();
  forgetRoles();
});

test("rules: cleaning what is stored — foreign keys, unknown commands and wrong values neither grant nor take away rights", () => {
  const names = COMMANDS.map((c) => c.name);
  const r = cleanRules(
    {
      rev: 3,
      roles: { dev: { create_link: false, nope: false, board: "да" }, "Плохой id": { board: false }, smm: {} },
      kinds: { worker: { refresh: false, board: true }, owner: { board: false }, boss: { board: false } },
      extra: 1,
    },
    names,
  );
  assert.deepEqual(
    r,
    { rev: 3, roles: { dev: { create_link: false } }, kinds: { worker: { refresh: false } } },
    "a kind stores only denials; no owner and no foreign kinds",
  );
  assert.deepEqual(cleanRules(null), { rev: 0, roles: {}, kinds: {} });
  assert.deepEqual(cleanRules("мусор"), { rev: 0, roles: {}, kinds: {} });
  assert.deepEqual(cleanRules({ rev: -2, roles: [], kinds: 5 }), { rev: 0, roles: {}, kinds: {} });
  assert.ok(
    !ACCESS_KINDS.includes("owner") && !ACCESS_KINDS.includes("human"),
    "the owner and humans without a token have no kind switch",
  );
  for (const k of ACCESS_KINDS) assert.ok(KIND_WORDS[k] && !/контрол[её]р|тимлид|работник/i.test(KIND_WORDS[k]), k);
});

test("rules: the decision is the role exception, else its kind, else «allowed»; an exception that differs from the kind is marked", () => {
  const rules = {
    rev: 1,
    kinds: { worker: { create_link: false } },
    roles: { dev: { create_link: true }, smm: { refresh: false, create_link: false } },
  };
  const c = (name) => ({ name, scope: "write" });
  assert.equal(allows(rules, { id: "smm", kind: "worker" }, c("create_link")), false, "the kind turned it off");
  assert.equal(allows(rules, { id: "dev", kind: "worker" }, c("create_link")), true, "a role exception beats the kind");
  assert.equal(
    allows(rules, { id: "lead", kind: "lead" }, c("create_link")),
    true,
    "the denial does not touch another kind",
  );
  assert.equal(allows(rules, { id: "smm", kind: "worker" }, c("refresh")), false, "a denial exception for one role");
  assert.equal(allows(null, { id: "dev", kind: "worker" }, c("refresh")), true, "no rules — allowed");
  assert.equal(kindAllows(rules, "worker", "create_link"), false);
  assert.deepEqual(
    [
      isException(rules, { id: "dev", kind: "worker" }, "create_link"),
      isException(rules, { id: "smm", kind: "worker" }, "create_link"),
      isException(rules, { id: "smm", kind: "worker" }, "refresh"),
      isException(rules, { id: "lead", kind: "lead" }, "refresh"),
    ],
    [true, false, true, false],
    "the dot only where the role differs from its kind",
  );
  assert.deepEqual(
    [
      allows({ locked: true }, { id: "dev", kind: "worker" }, { name: "board", scope: "read" }),
      allows({ locked: true }, { id: "dev", kind: "worker" }, c("refresh")),
    ],
    [true, false],
    "rules not read — read-only",
  );
});

test("rules: applying — kinds first, then roles; a cell that matches the kind does not become an exception; the log records only real changes", () => {
  const at = "2026-12-01T18:00:00.000Z";
  const a = applyChanges(
    cleanRules(null),
    [
      { level: "kind", id: "worker", cmd: "create_link", now: false },
      { level: "role", id: "dev", cmd: "create_link", now: false },
      { level: "role", id: "smm", cmd: "create_link", now: true },
      { level: "role", id: "lead", cmd: "refresh", now: false },
    ],
    { kindOf, at },
  );
  assert.deepEqual(
    a.rules,
    {
      rev: 1,
      kinds: { worker: { create_link: false } },
      roles: { smm: { create_link: true }, lead: { refresh: false } },
    },
    "dev follows the kind — no exception",
  );
  assert.deepEqual(
    a.entries.map((e) => [e.id, e.level, e.target, e.cmd, e.was, e.now]),
    [
      ["1.1", "kind", "worker", "create_link", true, false],
      ["1.2", "role", "smm", "create_link", true, true],
      ["1.3", "role", "lead", "refresh", true, false],
    ],
  );
  assert.ok(a.entries.every((e) => e.at === at && e.by === "Тёма"));
  const b = applyChanges(
    a.rules,
    [
      { level: "kind", id: "worker", cmd: "create_link", now: true },
      { level: "role", id: "lead", cmd: "refresh", now: true },
    ],
    { kindOf, reason: "вернули", at },
  );
  assert.deepEqual(
    b.rules,
    { rev: 2, kinds: {}, roles: { smm: { create_link: true } } },
    "turning a kind on removes the denial instead of writing «yes»",
  );
  assert.ok(b.entries.every((e) => e.reason === "вернули"));
  const none = applyChanges(
    b.rules,
    [
      { level: "kind", id: "worker", cmd: "create_link", now: true },
      { level: "kind", id: "owner", cmd: "board", now: false },
      { level: "role", id: "Плохой", cmd: "board", now: false },
    ],
    { kindOf },
  );
  assert.deepEqual(
    [none.entries.length, none.rules.rev],
    [0, 2],
    "nothing changed — same version; the owner and a foreign id never get rules",
  );
  assert.deepEqual(
    needReason(
      [
        { level: "role", id: "dev", cmd: "create_link", now: true },
        { level: "role", id: "dev", cmd: "board", now: true },
        { level: "kind", id: "worker", cmd: "refresh", now: false },
      ],
      (n) => cmd(n).scope,
    ).map((x) => x.cmd),
    ["create_link"],
    "a reason is needed only to turn a write on",
  );
  const log = appendLog([{ id: "1.1" }, { id: "0.9" }], [{ id: "2.1", undo_of: "1.1" }, { id: "2.2" }]);
  assert.deepEqual(
    log.map((e) => [e.id, !!e.undone]),
    [
      ["2.2", false],
      ["2.1", false],
      ["1.1", true],
      ["0.9", false],
    ],
    "newest first, a rolled-back row is marked",
  );
  assert.equal(
    appendLog(
      Array.from({ length: ACCESS_LOG_MAX + 20 }, (_, i) => ({ id: `x${i}` })),
      [{ id: "n" }],
    ).length,
    ACCESS_LOG_MAX,
  );
});

test("the MCP server decides by the rules: what is off for a kind is neither visible nor callable, a role exception brings it back, rules do not touch Tyoma", () => {
  const rules = {
    rev: 2,
    kinds: { worker: { create_link: false, board: false } },
    roles: { dev: { create_link: true }, lead: { refresh: false } },
  };
  const names = (id) => new Set(visible(who(id, rules)).map((c) => c.name));
  assert.ok(!names("smm").has("create_link") && !names("smm").has("board"), "off for the kind — both write and read");
  assert.ok(names("dev").has("create_link") && !names("dev").has("board"), "the exception brings back one command");
  assert.ok(names("lead").has("create_link") && !names("lead").has("refresh"));
  assert.equal(
    visible(who("admin", rules)).length,
    COMMANDS.filter((c) => c.scope !== "public").length,
    "Tyoma can do everything under any rules",
  );
  assert.equal(
    visible({ ...who("admin"), access: { locked: true } }).length,
    COMMANDS.filter((c) => c.scope !== "public").length,
  );
  assert.match(
    refusal(cmd("create_link"), who("smm", rules), { paused: null }),
    /create_link выключен для этой роли в «Доступах» админки — включить может только Тёма/,
  );
  assert.equal(refusal(cmd("create_link"), who("dev", rules), { paused: null }), null);
  assert.match(
    refusal(cmd("create_link"), who("design", rules), { paused: "" }),
    /Роль на паузе/,
    "a pause is explained by the pause, not by a rule",
  );
  assert.match(
    refusal(cmd("team_hire"), who("dev", rules), { paused: null }),
    /только Тёме/,
    "an exception cannot grant a Tyoma-only command",
  );
  assert.ok(
    !visible(who("dev", { rev: 1, kinds: {}, roles: { dev: { team_hire: true, team_update: true } } })).some(
      (c) => c.scope === "admin",
    ),
    "a «yes» rule on a Tyoma-only command grants nothing",
  );
  const locked = { ...who("dev"), access: { locked: true } };
  assert.ok(
    visible(locked).every((c) => c.scope === "read"),
    "rules not read — read-only",
  );
  assert.match(
    refusal(cmd("create_link"), locked, { paused: null }),
    /Права ролей сейчас не прочитаны — запись закрыта/,
  );
  // the matrix shows exactly this decision
  const m = accessModel({ roles: ROLES, departments: DEPTS, rules });
  for (const [j, col] of m.cols.entries())
    for (const row of m.rows)
      assert.equal(
        row.cells[j].can,
        refusal(cmd(row.name), whoOfRole(col, rules), { paused: col.state === "paused" ? "" : null }) === null,
        `${col.id} · ${row.name}`,
      );
  const row = (n) => m.rows.find((r) => r.name === n),
    at = (id) => m.cols.findIndex((c) => c.id === id);
  assert.deepEqual(
    [row("create_link").set, row("refresh").set, row("team_hire").set, row("growth").set],
    ["diff", "diff", "owner", "same"],
  );
  assert.deepEqual(
    [
      row("create_link").cells[at("dev")].exc,
      row("create_link").cells[at("smm")].exc,
      row("refresh").cells[at("lead")].exc,
    ],
    [true, false, true],
  );
  assert.equal(row("create_link").cells[at("design")].lock, "pause");
  assert.equal(m.counts[at("smm")], COMMANDS.filter((c) => c.scope !== "admin" && c.scope !== "public").length - 2);
  const html = accessBody({ m });
  assert.ok(
    html.includes(
      `<td class="ac-c ac-x" title="${t("access.exceptionTitle")}"><input type="checkbox" name="c" value="r:dev:create_link" checked`,
    ) && html.includes("data-exc"),
    "the exception is marked with a dot",
  );
  assert.ok(
    html.includes('value="k:worker:create_link" aria-label') && !html.includes('value="k:worker:create_link" checked'),
    "kind off — the checkbox is cleared",
  );
  assert.ok(html.includes(`${t("access.setDiff")} · 3`));
});

test("rules storage: no record — no rules; a read failure — the last copy, and without it roles only read", async () => {
  assert.deepEqual(await loadAccess({}), { rev: 0, roles: {}, kinds: {} }, "storage not bound");
  const kv = kvOf();
  assert.deepEqual(await loadAccess({ ADMIN_KV: kv }), { rev: 0, roles: {}, kinds: {} });
  forgetAccess();
  kv.fail = true;
  assert.equal((await loadAccess({ ADMIN_KV: kv })).locked, true, "no copy and the read failed — writes are closed");
  kv.fail = false;
  kv.map.set("access:rules", JSON.stringify({ rev: 5, kinds: { worker: { refresh: false } }, roles: {}, junk: 1 }));
  assert.equal((await loadAccess({ ADMIN_KV: kv }, { fresh: true })).rev, 5);
  kv.fail = true;
  const kept = await loadAccess({ ADMIN_KV: kv }, { fresh: true });
  assert.deepEqual(
    [kept.rev, kept.locked, kept.kinds.worker.refresh],
    [5, undefined, false],
    "on failure the last read copy applies",
  );
  assert.deepEqual(await readAccessLog({ ADMIN_KV: kv }), { log: [], ok: false });
});

test("saving the matrix: only what differs from what was shown changes; a foreign version and turning a write on without a reason are refused; rolling back a row", async () => {
  const kv = kvOf(),
    env = { ADMIN_KV: kv };
  const base = accessModel({ roles: ROLES, departments: DEPTS, rules: cleanRules(null) });
  const opts = { shown: ["diff", "same"], only: "" };
  const all = checkedOf(base, opts);
  const now = new Date("2026-12-01T18:00:00Z");
  // nothing touched
  assert.deepEqual(
    await saveAccess({ env, form: formOf({ rev: 0, shown: "diff,same" }, all), roles: ROLES, departments: DEPTS, now }),
    { ok: true, text: t("access.noChanges") },
  );
  assert.equal(kv.map.has("access:rules"), false);
  // turned off for a kind and for one role; the script unchecked the kind's role cells with the kind — the log says nothing about them
  const off = all.filter(
    (k) => !["k:worker:create_link", "r:dev:create_link", "r:smm:create_link", "r:lead:refresh"].includes(k),
  );
  const r1 = await saveAccess({
    env,
    form: formOf({ rev: 0, shown: "diff,same" }, off),
    roles: ROLES,
    departments: DEPTS,
    now,
  });
  assert.deepEqual(r1, { ok: true, text: t("access.saved", { n: 2 }) });
  assert.deepEqual(JSON.parse(kv.map.get("access:rules")), {
    rev: 1,
    kinds: { worker: { create_link: false } },
    roles: { lead: { refresh: false } },
  });
  assert.deepEqual(
    JSON.parse(kv.map.get("access:log")).map((e) => [e.id, e.level, e.target, e.cmd, e.now]),
    [
      ["1.2", "role", "lead", "refresh", false],
      ["1.1", "kind", "worker", "create_link", false],
    ],
  );
  // the page was opened with an old version
  const stale = await saveAccess({
    env,
    form: formOf({ rev: 0, shown: "diff,same" }, all),
    roles: ROLES,
    departments: DEPTS,
    now,
  });
  assert.equal(stale.ok, false);
  assert.match(stale.text, /успели измениться/);
  // without the script: only the kind's checkbox was cleared — the kind's roles follow it, no exceptions appear
  const rules1 = await loadAccess(env, { fresh: true });
  const m1 = accessModel({ roles: ROLES, departments: DEPTS, rules: rules1 });
  assert.deepEqual(
    shownCells(m1, { shown: ["diff"] })
      .filter((x) => x.cmd === "create_link" && !x.was)
      .map((x) => x.key),
    ["k:worker:create_link", "r:dev:create_link", "r:smm:create_link"],
    "a pause and Tyoma are not switches",
  );
  // exception: giving write back to one role needs a reason
  const grant = [...checkedOf(m1, { shown: ["diff"] }), "r:dev:create_link"];
  const noReason = await saveAccess({
    env,
    form: formOf({ rev: 1, shown: "diff" }, grant),
    roles: ROLES,
    departments: DEPTS,
    now,
  });
  assert.equal(noReason.ok, false);
  assert.match(noReason.text, /Нужна причина: включается запись — create_link для «Разработчик»/);
  assert.equal(JSON.parse(kv.map.get("access:rules")).rev, 1, "nothing is written without a reason");
  const ok = await saveAccess({
    env,
    form: formOf({ rev: 1, shown: "diff", reason: "  ведёт ссылки   кампании " }, grant),
    roles: ROLES,
    departments: DEPTS,
    now,
  });
  assert.deepEqual(ok, { ok: true, text: t("access.saved", { n: 1 }) });
  const rules2 = JSON.parse(kv.map.get("access:rules"));
  assert.deepEqual(rules2, {
    rev: 2,
    kinds: { worker: { create_link: false } },
    roles: { lead: { refresh: false }, dev: { create_link: true } },
  });
  assert.equal(JSON.parse(kv.map.get("access:log"))[0].reason, "ведёт ссылки кампании");
  // collapsed rows and other columns do not change: one role's form touches only its own cells
  const m2 = accessModel({ roles: ROLES, departments: DEPTS, rules: rules2 });
  const oneCol = checkedOf(m2, { shown: ["diff"], only: "r:smm" });
  await saveAccess({
    env,
    form: formOf({ rev: 2, shown: "diff", col: "r:smm" }, oneCol),
    roles: ROLES,
    departments: DEPTS,
    now,
  });
  assert.equal(
    JSON.parse(kv.map.get("access:rules")).rev,
    2,
    "nothing touched in one role's list — other roles' rights are not affected",
  );
  // turning read off needs no reason
  const offRead = checkedOf(m2, { shown: ["diff", "same"], only: "r:smm" }).filter((k) => k !== "r:smm:growth");
  assert.equal(
    (
      await saveAccess({
        env,
        form: formOf({ rev: 2, shown: "diff,same", col: "r:smm" }, offRead),
        roles: ROLES,
        departments: DEPTS,
        now,
      })
    ).ok,
    true,
  );
  assert.equal(JSON.parse(kv.map.get("access:rules")).roles.smm.growth, false);
  // rolling back a log row
  const undo = await undoAccess({ env, id: "1.1", roles: ROLES, now });
  assert.deepEqual(
    [undo.ok, undo.text],
    [true, t("access.undoneCan", { cmd: "create_link", name: KIND_WORDS.worker })],
  );
  const after = JSON.parse(kv.map.get("access:rules"));
  assert.deepEqual([after.rev, after.kinds, after.roles.dev], [4, {}, { create_link: true }]);
  const log = JSON.parse(kv.map.get("access:log"));
  assert.deepEqual([log[0].undo_of, log[0].now, log.find((e) => e.id === "1.1").undone], ["1.1", true, true]);
  assert.match((await undoAccess({ env, id: "1.1", roles: ROLES })).text, /уже откатана/);
  assert.match((await undoAccess({ env, id: "9.9", roles: ROLES })).text, /нет/);
  // storage cannot be read — do not save blindly
  forgetAccess();
  kv.fail = true;
  assert.equal(
    (await saveAccess({ env, form: formOf({ rev: 4, shown: "diff" }, []), roles: ROLES, departments: DEPTS })).ok,
    false,
  );
  assert.equal(
    (await saveAccess({ env: {}, form: formOf({ rev: 0 }, []), roles: ROLES })).ok,
    false,
    "without storage rights do not change",
  );
});

test("only the password-protected admin page can change rights: no registry command for it, a form from a foreign site is rejected", async () => {
  assert.ok(
    !COMMANDS.some((c) => /access/.test(c.name)),
    "a role cannot grant rights to itself: no command in MCP or in /admin/api/",
  );
  const kv = kvOf(),
    env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test", ADMIN_KV: kv };
  const real = globalThis.fetch;
  globalThis.fetch = async (u) =>
    new URL(String(u)).pathname === "/api/team"
      ? Response.json({ roles: ROLES, departments: DEPTS })
      : Response.json({ notes: [] });
  try {
    const url = new URL("https://daetotyoma.com/admin/dashboard/access/save");
    const m = accessModel({ roles: ROLES, departments: DEPTS, rules: cleanRules(null) });
    const body = new URLSearchParams([
      ["rev", "0"],
      ["shown", "diff,same"],
      ...checkedOf(m, { shown: ["diff", "same"] })
        .filter((k) => k !== "r:dev:growth")
        .map((k) => ["c", k]),
    ]);
    const post = (headers) =>
      boardAdmin(
        new Request(url, {
          method: "POST",
          headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded", ...headers },
          body,
        }),
        env,
        url,
        "/access/save",
      );
    const foreign = await post({ "sec-fetch-site": "cross-site", origin: "https://evil.example" });
    assert.equal(foreign.status, 403, "a forged request from a foreign site");
    assert.equal(kv.map.has("access:rules"), false);
    const mine = await post({ "sec-fetch-site": "same-origin", origin: "https://daetotyoma.com" });
    assert.equal(mine.status, 303);
    assert.match(
      decodeURIComponent(mine.headers.get("location")),
      /^\/admin\/team\/commands\/access\/\?open=same&msg=Права\+сохранены:\+1\+изменение$/,
    );
    assert.deepEqual(JSON.parse(kv.map.get("access:rules")).roles, { dev: { growth: false } });
    // the page shows what was saved and the log
    const page = new URL("https://daetotyoma.com/admin/team/commands/access/");
    const html = await (
      await boardAdmin(new Request(page, { headers: { accept: "text/html" } }), env, page, "", { view: "access" })
    ).text();
    assert.ok(
      html.includes(`${t("access.setDiff")} · 1`) &&
        html.includes('value="r:dev:growth" aria-label="Разработчик · growth"') &&
        html.includes('<input type="hidden" name="rev" value="1">'),
    );
    assert.ok(
      html.includes('action="/admin/dashboard/access/undo"><input type="hidden" name="id" value="1.1">') &&
        html.includes("можно → <b>нельзя</b>"),
    );
  } finally {
    globalThis.fetch = real;
  }
});

test("MCP entry: a role with a command turned off gets a refusal in words, not «no tool»; its other commands work", async () => {
  const kv = kvOf({ "access:rules": { rev: 1, kinds: {}, roles: { dev: { create_link: false } } } });
  const env = { DASHBOARD_PASSWORD: "pw", GO_URL: "https://go.test", SOCIAL_URL: "https://social.test", ADMIN_KV: kv };
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const p = new URL(String(typeof u === "string" ? u : u.url)).pathname;
    if (p === "/api/team/whois")
      return Response.json({ role: { id: "dev", name: "Разработчик", kind: "worker", state: "active" } });
    return Response.json({});
  };
  try {
    const call = (name) =>
      mcp({
        request: new Request("https://daetotyoma.com/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer dt_dev",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: {} } }),
        }),
        env,
      });
    const no = await (await call("create_link")).json();
    assert.match(no.error.message, /create_link выключен для этой роли в «Доступах» админки/);
    const hire = await (await call("team_hire")).json();
    assert.match(hire.error.message, /только Тёме/);
  } finally {
    globalThis.fetch = real;
  }
});
