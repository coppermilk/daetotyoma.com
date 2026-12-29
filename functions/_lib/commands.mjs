// The admin command registry — the only place that describes what the system can do: the admin and MCP for AI marketers call one
// registry, no two parallel implementations. A command = name, title, description, input schema (zod; JSON Schema is derived from it),
// right (read | write | admin) and the executor run(ctx, input) → { ok, data, error }. The admin HTML page and the MCP tool are two
// views of one command: the router functions/admin/[[path]].js turns a route into a command and passes the result to a renderer,
// the /admin/*.json exports and /admin/api/<command> are the same command as JSON, MCP (functions/mcp.js) is the same list as
// tools/list and tools/call. A new capability = a new command in its domain file.
//
// This file only assembles the list: commands live by domain in commands/<domain>.mjs (the domain order below is the order of MCP
// tools and of the /developers/ table), their shared parts — commands/core.mjs, resources, prompts and skills — commands/resources.mjs.
import { cachedRun } from "./cache.mjs";
import { COMMANDS } from "./commands/core.mjs";
import { jsonSchema, SIGNS } from "./commands/schema.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { problem, coded } from "./commands/errors.mjs";
import { RESOURCES, LIVE_RESOURCES, PROMPTS } from "./commands/resources.mjs";
import { commands as state } from "./commands/state.mjs";
import { commands as channel } from "./commands/channel.mjs";
import { commands as analytics } from "./commands/analytics.mjs";
import { commands as actions } from "./commands/actions.mjs";
import { commands as board } from "./commands/board.mjs";
import { commands as team } from "./commands/team.mjs";
import { commands as staff } from "./commands/staff.mjs";
import { commands as access } from "./commands/access.mjs";
import { commands as pages } from "./commands/pages.mjs";
import { commands as autopost } from "./commands/autopost.mjs";
import { commands as files } from "./commands/files.mjs";
import { commands as docs } from "./commands/docs.mjs";
import { commands as grants } from "./commands/grants.mjs";
import { commands as collab } from "./commands/collab.mjs";

// Everything the rest of the code imports from the registry keeps this address.
export {
  PERIOD_DAYS,
  clampDays,
  context,
  viennaIso,
  mailCount,
  noteRef,
  noteLabel,
  MERGE_KEY,
  readMerge,
  growthOf,
  NET_NAMES,
  START_LIMITS,
  queueLine,
  briefHash,
  COMMANDS,
} from "./commands/core.mjs";
export {
  MCP_INSTRUCTIONS,
  RESOURCES,
  LIVE_RESOURCES,
  PROMPTS,
  SKILLS,
  roleSkillPool,
  roleSkillsOf,
} from "./commands/resources.mjs";

export { SIGNS, fieldKey, fieldHint } from "./commands/schema.mjs";

export {
  BRIEF_ROLES,
  BRIEF_MAX,
  BRIEF_HINT,
  TOOL_LIST_BUDGET,
  TOOL_DOC_TEMPLATE,
  isBrief,
  listedDescription,
  listSize,
  estimateTokens,
  toolDoc,
  toolDocUri,
  briefPointer,
} from "./commands/brief.mjs";

COMMANDS.push(
  ...state,
  ...channel,
  ...analytics,
  ...actions,
  ...board,
  ...team,
  ...staff,
  ...access,
  ...pages,
  ...autopost,
  ...files,
  ...docs,
  ...grants,
  ...collab,
);
/** The words of a command: phrases of the catalog `commands` (shared/phrases/<language>/admin/commands.mjs) by its name —
 *  `<name>.title`, `<name>.brief` (the short tool list), `<name>.description` (the full text). */
export const COMMAND_WORDS = ["title", "brief", "description"];
// They are read in the language of the request each time they are asked for (c.title, c.description), so every reader keeps
// its field; MCP and the build read them in the default language. A placeholder takes its value from the command's `fill`
// ({ description: { … } }; a getter there is read with the phrase), a sign a text phrase cannot hold from SIGNS
// (commands/schema.mjs). A command writes none of its words in its own file.
for (const c of COMMANDS)
  for (const word of COMMAND_WORDS) {
    if (Object.hasOwn(c, word))
      throw new Error(`${c.name}.${word}: the words of a command live in the catalog commands`);
    Object.defineProperty(c, word, {
      get: () => t(`commands.${c.name}.${word}`, { ...SIGNS, ...c.fill?.[word] }),
      enumerable: true,
      configurable: true,
    });
  }
/** The words of what MCP gives besides the commands, read the same way: phrases of the catalog `registryMcp` by name —
 *  `resource.<name>.title|description` (RESOURCES, LIVE_RESOURCES), `prompt.<name>.title|description` and
 *  `prompt.<name>.arg.<argument>` (the description of an argument of a prompt). */
export const MCP_WORDS = ["title", "description"];
const said = (o, field, key) =>
  Object.defineProperty(o, field, { get: () => t(`registryMcp.${key}`, SIGNS), enumerable: true, configurable: true });
for (const r of [...RESOURCES, ...LIVE_RESOURCES])
  for (const word of MCP_WORDS) said(r, word, `resource.${r.name}.${word}`);
for (const p of PROMPTS) {
  for (const word of MCP_WORDS) said(p, word, `prompt.${p.name}.${word}`);
  for (const a of p.arguments || []) said(a, "description", `prompt.${p.name}.arg.${a.name}`);
}
// The input of a command is described once, as a zod schema; the JSON Schema everyone reads (MCP, admin form, docs) is derived.
for (const c of COMMANDS) {
  let derived;
  Object.defineProperty(c, "input", { enumerable: true, get: () => (derived ??= jsonSchema(c.schema)) });
}

/**
 * Long commands (task field: refresh, traffic_sync, sync_links): call(input) — which worker call to make, finish(r, input) — how to
 * shape its answer. A plain call runs at once; for an MCP client that declared tasks the go worker's Workflow runs the same call
 * (workers/go/src/tasks.mjs), and finish is applied to the task result (functions/_lib/mcp-server.mjs). One implementation for both paths.
 * call(input) may return null for a part of the command that no single worker does: then local(ctx, input) runs here, at once, and
 * no task is started for it.
 */
export const callWorker = (ctx, spec) =>
  (spec.worker === "social" ? ctx.callSocial : ctx.callGo)(spec.path, {
    method: spec.method,
    ...(spec.body ? { body: spec.body, headers: { "Content-Type": spec.contentType } } : {}),
    ...(spec.timeoutMs ? { timeoutMs: spec.timeoutMs } : {}),
  });
for (const c of COMMANDS)
  if (c.task && !c.run)
    c.run = (ctx, input = {}) => {
      const spec = c.task.call(input);
      return spec ? callWorker(ctx, spec).then((r) => c.task.finish(r, input)) : c.task.local(ctx, input);
    };

export const command = (name) => COMMANDS.find((c) => c.name === name) || null;

/** Run a command: always { ok, data, error, summary }, exceptions go to error too; a refusal has code and params
 *  (commands/errors.mjs): code — what happened, error — the same reason as a phrase. */
/** A read command through the short page cache (cache.mjs): only for rendering admin pages; MCP and /admin/api/ call run(). */
export const cached = (name, ctx, input = {}, opts = {}) => cachedRun(run, name, ctx, input, opts);
export async function run(name, ctx, input = {}) {
  const c = command(name);
  if (!c) return problem("unknown_command", { name });
  try {
    const r = coded(await c.run(ctx, input || {}));
    ctx.note?.(name, !!r.ok);
    return { ...r, summary: r.ok && c.summary ? c.summary(r.data, ctx) : r.error || "" };
  } catch (err) {
    ctx.note?.(name, false);
    return { ...problem("crashed", { title: c.title, message: String(err?.message || err) }), summary: "" };
  }
}
