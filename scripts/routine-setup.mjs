// Sets up a role routine's environment: the site through native MCP tools, not curl (it is critical for spending fewer
// tokens; docs/MCP.md, «Рутины ролей»). Registers the site server in Claude Code at user level
// (~/.claude.json → mcpServers.daetotyoma) and allows its tools without prompts (~/.claude/settings.json →
// permissions.allow). The Stop and StopFailure hook of the token counter (scripts/usage-hook.mjs) goes there too: the
// project's .claude/settings.json is not visible to the routine for the same reason.
// A project .mcp.json does not work for the routine: its session starts in /home/user, above the repository, while
// Claude Code reads user settings from any folder.
// There is no token here and there cannot be one: Authorization: Bearer dummy — the real role token is injected by the
// environment's proxy (the daetotyoma.com network secret in the site:<id> environment). Rights come from the token on
// the server; allowing tools in the settings does not widen them.
// Run by the ROUTINE_SETUP_LINE line (functions/_lib/team.mjs) in the environment setup script: it downloads the build
// of this file published on the site (/routine-setup.mjs, made by scripts/routine-assets.mjs at build time; the routine
// needs no clone of the repository): one for all roles; what exactly gets set up changes here, without editing the
// environments. A repeated run duplicates nothing and does not touch other servers and settings.
// node scripts/routine-setup.mjs [--home <folder>] [--print]   (--print — show what would be written, changing nothing)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";

/** Source of the token hook embedded in the build published on the site (scripts/routine-assets.mjs → /routine-setup.mjs).
 *  null in the repository: there the hook lies next to it (usage-hook.mjs). The routine has no clone, so the build
 *  writes the hook to ~/.claude/usage-hook.mjs itself. */
const EMBEDDED_HOOK = null;

/** Server name in Claude Code: the role's tools are mcp__daetotyoma__<command>. */
export const SERVER_NAME = "daetotyoma";
/** Allow rule: every tool of this server (the server decides rights by the role token anyway). */
export const ALLOW_RULE = `mcp__${SERVER_NAME}`;
/** How long Claude Code waits for one site tool call, ms: ask waits up to 540 s for another role's answer — with margin. */
export const TOOL_TIMEOUT_MS = 600_000;
/** Server entry: HTTP, the site's MCP address, a placeholder instead of the token — the environment's proxy replaces it; call timeout — TOOL_TIMEOUT_MS. */
export const serverConfig = () => ({
  type: "http",
  url: `${SITE_URL}/mcp`,
  headers: { Authorization: "Bearer dummy" },
  timeout: TOOL_TIMEOUT_MS,
});

/** ~/.claude.json with the site server; other keys and servers as they were. */
export const withServer = (cfg = {}) => ({
  ...cfg,
  mcpServers: { ...(cfg.mcpServers || {}), [SERVER_NAME]: serverConfig() },
});

/** ~/.claude/settings.json with the site tools allowed; already there — unchanged. */
export const withAllow = (settings = {}) => {
  const allow = Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : [];
  return allow.includes(ALLOW_RULE)
    ? settings
    : { ...settings, permissions: { ...(settings.permissions || {}), allow: [...allow, ALLOW_RULE] } };
};

/**
 * Stop hook command: the session's token counters → the site (scripts/usage-hook.mjs). NODE_USE_ENV_PROXY=1 is required:
 * without it Node's fetch bypasses the environment's proxy, which then does not swap the placeholder for the role token,
 * the site answers 401, and the hook silently does nothing.
 */
export const hookCommand = (script) => `NODE_USE_ENV_PROXY=1 node --no-warnings "${script}"`;
const isUsageHook = (h) => h && typeof h.command === "string" && h.command.includes("usage-hook.mjs");

/** Hook events: Stop — the turn ended; StopFailure — an API error broke the turn (Stop does not fire then; on rate_limit the hook signals the site). */
export const HOOK_EVENTS = ["Stop", "StopFailure"];
/** ~/.claude/settings.json with the hook on HOOK_EVENTS: the previous token hook entry is replaced (the path may have changed), other hooks stay. */
export const withHook = (settings = {}, script) => {
  const command = hookCommand(script),
    hooks = { ...(settings.hooks || {}) };
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
    const kept = groups
      .map((g) => ({ ...g, hooks: (Array.isArray(g?.hooks) ? g.hooks : []).filter((h) => !isUsageHook(h)) }))
      .filter((g) => g.hooks.length);
    hooks[event] = [...kept, { hooks: [{ type: "command", command, timeout: 10 }] }];
  }
  return { ...settings, hooks };
};

// No file — an empty object; broken JSON — an error: we do not overwrite someone else's file blindly.
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw new Error(`${file}: ${err.message}`);
  }
};
const writeJson = (file, obj) => writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 });

/** Writes both files in the home folder home; returns their paths. */
export function setup({
  home = homedir(),
  hookScript = EMBEDDED_HOOK === null
    ? join(dirname(fileURLToPath(import.meta.url)), "usage-hook.mjs")
    : join(home, ".claude", "usage-hook.mjs"),
} = {}) {
  const config = join(home, ".claude.json"),
    settings = join(home, ".claude", "settings.json");
  writeJson(config, withServer(readJson(config)));
  mkdirSync(join(home, ".claude"), { recursive: true });
  if (EMBEDDED_HOOK !== null) writeFileSync(hookScript, EMBEDDED_HOOK, { mode: 0o600 });
  writeJson(settings, withHook(withAllow(readJson(settings)), hookScript));
  return { config, settings };
}

// The published build (EMBEDDED_HOOK) runs from stdin (curl … | node) and has no argv[1]: it always runs; the source only
// as a file.
if (EMBEDDED_HOOK !== null || (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2),
    at = args.indexOf("--home");
  const home = at >= 0 && args[at + 1] ? resolve(args[at + 1]) : homedir();
  if (args.includes("--print")) {
    console.log(
      JSON.stringify(
        {
          home,
          mcpServers: { [SERVER_NAME]: serverConfig() },
          allow: ALLOW_RULE,
          stopHook: hookCommand(join(dirname(fileURLToPath(import.meta.url)), "usage-hook.mjs")),
        },
        null,
        2,
      ),
    );
  } else {
    const out = setup({ home });
    console.log(
      `MCP: сервер ${SERVER_NAME} → ${serverConfig().url} (${out.config}); разрешены ${ALLOW_RULE}, хук токенов ${HOOK_EVENTS.join(" и ")} (${out.settings})`,
    );
  }
}
