// Roles use native MCP tools: scripts/routine-setup.mjs writes the site's server into Claude Code settings
// at user level and allows its tools; the environment line ROUTINE_SETUP_LINE is one for all roles; catchup names the transport.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  setup,
  withServer,
  withAllow,
  withHook,
  hookCommand,
  serverConfig,
  SERVER_NAME,
  ALLOW_RULE,
  TOOL_TIMEOUT_MS,
} from "../scripts/routine-setup.mjs";
import { ROUTINE_SETUP_LINE, tokenPrompt, tokenHtml, transportOf, PROMPT_VERSION } from "../functions/_lib/team.mjs";
import { SITE_URL } from "../shared/site.mjs";
import { routineSetupBundle, hookBundle } from "../scripts/routine-assets.mjs";
import { esc } from "../functions/_lib/html.mjs";
import { run, COMMANDS } from "../functions/_lib/commands.mjs";

const home = () => mkdtempSync(join(tmpdir(), "routine-setup-"));
const HOOK = new URL("../scripts/usage-hook.mjs", import.meta.url).pathname;
const json = (f) => JSON.parse(readFileSync(f, "utf8"));

test("the site server: HTTP, the MCP address from shared/site.mjs, a placeholder for the proxy instead of a token", () => {
  assert.deepEqual(serverConfig(), {
    type: "http",
    url: `${SITE_URL}/mcp`,
    headers: { Authorization: "Bearer dummy" },
    timeout: 600_000,
  });
  assert.ok(TOOL_TIMEOUT_MS / 1000 > 540, "an ask call waits up to 540 s — the client timeout is longer");
  assert.equal(ALLOW_RULE, `mcp__${SERVER_NAME}`);
  const src = readFileSync(new URL("../scripts/routine-setup.mjs", import.meta.url), "utf8");
  assert.ok(!/dt_[A-Za-z0-9]{8,}|sk-ant-/.test(src), "no tokens in the script");
});

test("other servers and settings stay; a repeat duplicates nothing", () => {
  const h = home();
  writeFileSync(
    join(h, ".claude.json"),
    JSON.stringify({
      userID: "x",
      mcpServers: {
        other: { type: "http", url: "https://example.com/mcp" },
        daetotyoma: { type: "http", url: "https://old" },
      },
    }),
  );
  mkdirSync(join(h, ".claude"));
  writeFileSync(
    join(h, ".claude", "settings.json"),
    JSON.stringify({ model: "x", permissions: { allow: ["Bash(ls:*)"], deny: ["Read(/x)"] } }),
  );
  setup({ home: h });
  setup({ home: h });
  const cfg = json(join(h, ".claude.json")),
    set = json(join(h, ".claude", "settings.json"));
  assert.equal(cfg.userID, "x");
  assert.deepEqual(Object.keys(cfg.mcpServers).sort(), ["daetotyoma", "other"]);
  assert.deepEqual(cfg.mcpServers.daetotyoma, serverConfig(), "the old server entry is replaced");
  assert.deepEqual(set.permissions.allow, ["Bash(ls:*)", ALLOW_RULE]);
  assert.deepEqual(set.permissions.deny, ["Read(/x)"]);
  assert.equal(set.model, "x");
});

test("an empty home folder: both files are created; broken JSON is not overwritten", () => {
  const h = home();
  setup({ home: h });
  assert.equal(statSync(join(h, ".claude.json")).mode & 0o777, 0o600, "new settings are for the owner only");
  assert.deepEqual(json(join(h, ".claude.json")), { mcpServers: { daetotyoma: serverConfig() } });
  assert.deepEqual(json(join(h, ".claude", "settings.json")), withHook({ permissions: { allow: [ALLOW_RULE] } }, HOOK));
  const bad = home();
  writeFileSync(join(bad, ".claude.json"), "{не json");
  assert.throws(() => setup({ home: bad }), /\.claude\.json/);
  assert.equal(readFileSync(join(bad, ".claude.json"), "utf8"), "{не json");
  assert.deepEqual(withAllow(withAllow({})), { permissions: { allow: [ALLOW_RULE] } });
  assert.deepEqual(withServer({}).mcpServers, { daetotyoma: serverConfig() });
});

test("the environment line works without the repository: the bundle from the site writes the same as the script and adds the hook; a repeat and other settings stay intact", () => {
  const dir = home(),
    bin = join(dir, "bin"),
    cwd = join(dir, "cwd"); // cwd is an empty folder: no repository clone, as for a routine
  mkdirSync(bin);
  mkdirSync(cwd);
  writeFileSync(join(dir, "bundle.mjs"), routineSetupBundle());
  writeFileSync(join(bin, "curl"), `#!/bin/sh\ncat "${join(dir, "bundle.mjs")}"\n`, { mode: 0o755 }); // no site in the test: curl serves the build from a file
  assert.match(
    ROUTINE_SETUP_LINE,
    new RegExp(
      `^curl -fsS ${SITE_URL.replaceAll(".", "\\.")}/routine-setup\\.mjs \\| node --input-type=module \\|\\| true$`,
    ),
  );
  const run = (h) =>
    execFileSync("bash", ["-c", ROUTINE_SETUP_LINE], {
      cwd,
      env: { ...process.env, HOME: h, PATH: `${bin}:${process.env.PATH}` },
      stdio: "pipe",
    });
  const a = home(),
    b = home();
  setup({ home: a, hookScript: join(b, ".claude", "usage-hook.mjs") });
  run(b);
  assert.deepEqual(json(join(b, ".claude.json")), json(join(a, ".claude.json")));
  assert.deepEqual(json(join(b, ".claude", "settings.json")), json(join(a, ".claude", "settings.json")));
  assert.ok(
    statSync(join(b, ".claude", "usage-hook.mjs")).size > 1000,
    "the tokens hook is built into the bundle and written",
  );
  execFileSync("node", [join(b, ".claude", "usage-hook.mjs")], { input: "{}", stdio: "pipe" }); // the hook is self-contained and exits silently without a transcript
  run(b); // a repeat — no duplicates
  const st = json(join(b, ".claude", "settings.json"));
  assert.deepEqual(st.permissions.allow, [ALLOW_RULE]);
  assert.equal(st.hooks.Stop.length, 1);
  const c = home();
  writeFileSync(
    join(c, ".claude.json"),
    JSON.stringify({ theme: "dark", mcpServers: { other: { type: "http", url: "https://x.test" } } }),
  );
  run(c);
  const cfg = json(join(c, ".claude.json"));
  assert.equal(cfg.theme, "dark");
  assert.ok(cfg.mcpServers.other);
  assert.deepEqual(cfg.mcpServers.daetotyoma, serverConfig());
  const broken = home();
  writeFileSync(join(broken, ".claude.json"), "{oops");
  run(broken); // a broken file — the session starts (|| true), the file is untouched
  assert.equal(readFileSync(join(broken, ".claude.json"), "utf8"), "{oops");
  const noSite = home(); // the site did not serve the script — no failure either
  writeFileSync(join(bin, "curl"), "#!/bin/sh\nexit 22\n", { mode: 0o755 });
  run(noSite);
});

test("one environment line: the same in docs/MCP.md and on the token page after hiring", () => {
  const doc = readFileSync(new URL("../docs/MCP.md", import.meta.url), "utf8");
  assert.ok(doc.includes(ROUTINE_SETUP_LINE), "docs/MCP.md, «Рутины ролей»");
  const html = tokenHtml({ role: { id: "analyst", name: "Аналитик", kind: "worker" }, token: "dt_test" });
  assert.ok(html.includes(esc(ROUTINE_SETUP_LINE)), "the token page shows the line");
});

test("instructions v3: native mcp__daetotyoma__ tools, curl only as a fallback", () => {
  const p = tokenPrompt();
  assert.ok(PROMPT_VERSION >= 3);
  assert.match(p, /mcp__daetotyoma__<команда>/);
  assert.match(p, /без curl/);
  assert.match(p, /в сессии нет — тот же сервер https:\/\/daetotyoma\.com\/mcp curl'ом/);
  assert.match(p, /«сайт через curl»/);
  assert.ok(!/resources\/read/.test(p), "resources come from the server, not by hand-written JSON-RPC");
});

test("transport by User-Agent; catchup gives it and names the reason with curl", async () => {
  assert.equal(transportOf("claude-code/2.1.332 (remote)"), "mcp");
  assert.equal(transportOf("curl/8.5.0"), "curl");
  assert.equal(transportOf(""), "other");
  assert.equal(transportOf(undefined), "other");
  const go = {
    counts: { queue: 0, overdue: 0, review: 0, replies: 0, events: 0 },
    since: "2026-11-29T00:00:00.000Z",
    memo: "m",
    brief: { text: "b" },
  };
  const ctx = (ua) => ({
    role: { id: "analyst", kind: "worker", skills: [] },
    client: { ua },
    callGo: async () => ({ ok: true, status: 200, data: go }),
  });
  const native = await run("catchup", ctx("claude-code/2.1.332 (remote)"), { prompt_version: String(PROMPT_VERSION) });
  assert.equal(native.data.transport, "mcp");
  assert.ok(!/curl/.test(native.summary));
  const viaCurl = await run("catchup", ctx("curl/8.5.0"), { prompt_version: String(PROMPT_VERSION) });
  assert.equal(viaCurl.data.transport, "curl");
  assert.match(viaCurl.summary, /^сайт через curl: в сессии нет сервера daetotyoma/);
});

test("the tokens hook is in the user settings: a routine starts above the repository, the project .claude/settings.json is not visible to it", () => {
  const cmd = hookCommand("/home/user/daetotyoma.com/scripts/usage-hook.mjs");
  assert.match(
    cmd,
    /^NODE_USE_ENV_PROXY=1 node /,
    "without the environment proxy the role token is not injected — the site answers 401",
  );
  const h = home();
  mkdirSync(join(h, ".claude"));
  const other = { hooks: [{ type: "command", command: "echo stop" }] };
  writeFileSync(
    join(h, ".claude", "settings.json"),
    JSON.stringify({ hooks: { Stop: [other], PreToolUse: [{ hooks: [{ type: "command", command: "x" }] }] } }),
  );
  setup({ home: h, hookScript: "/old/place/usage-hook.mjs" });
  setup({ home: h });
  const stop = json(join(h, ".claude", "settings.json")).hooks.Stop;
  assert.equal(stop.length, 2, "the other hook stayed, one tokens hook — the old path replaced, not duplicated");
  assert.deepEqual(stop[0], other);
  assert.equal(stop[1].hooks[0].command, hookCommand(HOOK));
  assert.ok(json(join(h, ".claude", "settings.json")).hooks.PreToolUse, "other events untouched");
  const project = json(new URL("../.claude/settings.json", import.meta.url).pathname).hooks.Stop[0].hooks[0].command;
  assert.match(project, /^NODE_USE_ENV_PROXY=1 node .*usage-hook\.mjs/, "the same prefix on the project hook");
});

test("a session in the repository calls the site tools without a prompt, the irreversible ones still ask", () => {
  // The project file is the routine's ALLOW_RULE for people's sessions: one rule per name the site server has there
  // (the routine's own and the claude.ai connector's). An allow rule covers every tool of a server, so the commands the
  // registry marks with confirm stay on ask: a client that cannot answer the server's own question would otherwise run
  // them at once.
  const { allow, ask } = json(new URL("../.claude/settings.json", import.meta.url).pathname).permissions;
  const servers = [SERVER_NAME, `${SERVER_NAME}_com`];
  assert.deepEqual(
    allow,
    servers.map((s) => `mcp__${s}`),
  );
  assert.ok(allow.includes(ALLOW_RULE));
  const irreversible = COMMANDS.filter((c) => c.confirm)
    .map((c) => c.name)
    .sort();
  assert.ok(irreversible.length > 0);
  assert.deepEqual(
    [...ask].sort(),
    servers.flatMap((s) => irreversible.map((name) => `mcp__${s}__${name}`)).sort(),
    "a new command with confirm goes on the ask list of both server names",
  );
});

test("the built-in routine hook reaches the site: reads the transcript from disk and sends tokens_report (№476)", async () => {
  // An earlier build stripped import node:fs from the hook: the hook failed on readFileSync, catch swallowed the error — routines sent
  // no reports, and the check above ({} without a transcript) never reached the file read. Here the hook runs as in a routine, only the
  // site address is local.
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      res.end("{}");
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const dir = realpathSync(home()),
      hook = join(dir, "usage-hook.mjs"),
      transcript = join(dir, "session.jsonl");
    const bundle = hookBundle();
    assert.ok(bundle.includes(JSON.stringify(SITE_URL)), "the site address is built into the hook");
    assert.ok(
      !/^import .* from ["']\.{1,2}\//m.test(bundle),
      "no imports of own files in the bundle: the routine has no repository clone",
    );
    writeFileSync(
      hook,
      bundle.replace(JSON.stringify(SITE_URL), JSON.stringify(`http://127.0.0.1:${server.address().port}`)),
    );
    const usage = {
      input_tokens: 10,
      output_tokens: 100,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 200,
    };
    writeFileSync(
      transcript,
      `${JSON.stringify({ sessionId: "sess-routine", timestamp: "2026-12-08T10:00:00Z", message: { id: "m1", model: "claude-sonnet-5-5", usage } })}\n`,
    );
    const { NODE_USE_ENV_PROXY: _proxy, ...env } = process.env; // a local address — bypassing the environment's proxy
    const child = spawn("node", ["--no-warnings", hook], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => {
      out += c;
    });
    child.stdin.end(JSON.stringify({ session_id: "sess-routine", transcript_path: transcript }));
    const code = await new Promise((ok) => child.on("close", ok));
    assert.equal(code, 0);
    assert.equal(out, "", "the hook writes nothing to stdout: its output would get into the model context");
    assert.equal(seen.length, 1, "the hook reached the site");
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/mcp");
    assert.equal(seen[0].auth, "Bearer dummy");
    const rpc = JSON.parse(seen[0].body);
    assert.equal(rpc.method, "tools/call");
    assert.equal(rpc.params.name, "tokens_report");
    assert.equal(rpc.params.arguments.session_id, "sess-routine");
    assert.equal(rpc.params.arguments.turns, 1);
    assert.deepEqual(rpc.params.arguments.models["claude-sonnet-5-5"], {
      turns: 1,
      input: 10,
      output: 100,
      cache_read: 1000,
      cache_create: 200,
    });
  } finally {
    server.close();
  }
});
