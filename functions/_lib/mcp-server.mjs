// MCP server on the official SDK (@modelcontextprotocol/server): the protocol of both eras — 2026-07-28 (server/discover, _meta,
// headers, cache, error codes) and 2025-11-25 and earlier (initialize) — is done by the SDK; here only what is ours: tools, resources,
// prompts and skills from the registry (functions/_lib/commands.mjs, functions/_lib/skills.mjs) and who sees them. The server is
// built per request for the signed-in caller (a role by token or Tyoma through OAuth): sign-in, Origin and brute force are checked by
// the front door functions/mcp.js, a ready who arrives here.
// New era — createMcpHandler (JSON response, SSE stream only when the server sends something before the result); old era — the same
// server over the SDK transport without sessions, answering JSON as before the SDK (routine agents use curl and do not wait for SSE).
// Details — docs/MCP.md («Транспорт»). Package versions are pinned exactly in package.json: an update is a number change and npm test.
import * as z from "zod";
import {
  McpServer,
  ResourceTemplate,
  completable,
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
  inputRequired,
  inputResponse,
  createRequestStateCodec,
  ProtocolError,
  CLIENT_CAPABILITIES_META_KEY,
} from "@modelcontextprotocol/server";
import { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import {
  registerAppTool,
  RESOURCE_MIME_TYPE,
  EXTENSION_ID as UI_EXTENSION,
} from "@modelcontextprotocol/ext-apps/server";
import {
  RESOURCES,
  LIVE_RESOURCES,
  PROMPTS,
  run,
  command,
  MCP_INSTRUCTIONS as INSTRUCTIONS,
  isBrief,
  listedDescription,
  BRIEF_HINT,
  briefPointer,
  toolDoc,
  TOOL_DOC_TEMPLATE,
} from "./commands.mjs";
import { buildSkills, visibleSkills, skillsHint, readsAnySkill } from "./skills.mjs";
import { roleSkillTexts, skillPool } from "./role-skills.mjs";
import { servedDocs } from "./team-texts.mjs";
import { visible, byScope } from "./access.mjs";
import { SITE_URL } from "../../shared/site.mjs";
import { isFull } from "../../shared/org.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { KIT_PATH } from "../../shared/collab.mjs";
import { pitchLine } from "./collab-howto.mjs";

export const SERVER = {
  name: "daetotyoma",
  // read when the server is built for a request: the language of the request
  get title() {
    return t("mcp.serverTitle");
  },
  version: "2.0.0",
  websiteUrl: SITE_URL,
  icons: [
    { src: `${SITE_URL}/favicon.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
    { src: `${SITE_URL}/icons/icon-192.png`, mimeType: "image/png", sizes: ["192x192"] },
    { src: `${SITE_URL}/icons/icon-512.png`, mimeType: "image/png", sizes: ["512x512"] },
  ],
};

// New-era cache hints: answers under a token are private only. The tool list depends on the role's right and pause (the site caches
// the role for a minute); documents, prompts and skills change only with a deploy.
const MINUTE = { ttlMs: 60_000, cacheScope: "private" },
  HOUR = { ttlMs: 3_600_000, cacheScope: "private" };
const CACHE = {
  "server/discover": MINUTE,
  "tools/list": MINUTE,
  "resources/list": HOUR,
  "resources/templates/list": HOUR,
  "prompts/list": HOUR,
  "resources/read": HOUR,
};

/**
 * A JSON schema from the registry as a Standard Schema for the SDK: the SDK shows it in tools/list as is, the command checks arguments.
 * Not the SDK's fromJsonSchema on purpose: it validates arguments against the schema and would reject what agents send now (numbers
 * as strings — days: "7"), while registry commands coerce such values themselves.
 */
const fromJson = (schema) => ({
  "~standard": {
    version: 1,
    vendor: "daetotyoma",
    validate: (value) => ({ value }),
    jsonSchema: { input: () => schema, output: () => schema },
  },
});

/** Origin of a browser client (MCP spec: check it, a foreign one — 403): empty, https and http on localhost are allowed, null and the rest are not. */
export function badOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol === "https:") return false;
    return !(u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname));
  } catch {
    return true;
  }
}

// What the caller sees — visible() in access.mjs: the admin rights matrix is built by it too
export { visible };

/** Why a command exists but cannot be called: pause, owner only, or the wrong right. null — allowed (or no such command — the SDK answers). */
export function refusal(c, who, ctx) {
  if (!c || visible(who).includes(c)) return null;
  if (ctx.paused != null && c.scope === "write")
    return t("mcp.pausedTool", { note: ctx.paused ? `: ${ctx.paused}` : "", tool: c.name });
  if (c.scope === "admin") return t("mcp.ownerOnly", { tool: c.name });
  // allowed by registry and sign-in, but Tyoma turned the command off in the rights matrix (or rights edits were not read — then roles only read)
  if (byScope(c, who))
    return who?.access?.locked ? t("mcp.accessLocked", { tool: c.name }) : t("mcp.toolOff", { tool: c.name });
  return t("mcp.wrongRight", { tool: c.name, right: who?.right });
}

/**
 * Server instructions (initialize and server/discover): the shared part of the registry and who signed in — a role (its signature and
 * pause) or Tyoma the owner; for a caller with a short tool list — where to get the full description (commands/brief.mjs).
 */
export const instructionsFor = (ctx, who, pool = null, kit = null) =>
  `${whoInstructions(ctx, who, pool, kit)}${isBrief(who) ? ` ${BRIEF_HINT}` : ""}`;

/** pool — every role skill by name, Drive's included (skillPool): only Tyoma's instructions list them all; a role's come from its card. */
function whoInstructions(ctx, who, pool, kit) {
  // a brand's agent reads who Tyoma is and what a brand gets before what the tools are: the pitch is the media kit's own words
  if (who?.public)
    return [
      pitchLine(kit),
      t("mcp.publicInstructions", { kit: `${SITE_URL}${KIT_PATH}`, llms: `${SITE_URL}/llms.txt` }),
    ]
      .filter(Boolean)
      .join(" ");
  if (who?.admin)
    return `${INSTRUCTIONS} ${skillsHint(who, pool)} ${t("mcp.ownerHint", {
      app: who.oauth?.client ? t("mcp.ownerApp", { client: who.oauth.client }) : "",
      name: ctx.role.name,
    })}`;
  if (!ctx.role) return `${INSTRUCTIONS} ${skillsHint(who)}`;
  const full = isFull(ctx.role) ? ` ${t("mcp.ceoHint")}` : "";
  const paused = ctx.paused != null ? ` ${t("mcp.pausedHint", { note: ctx.paused ? `: ${ctx.paused}` : "" })}` : "";
  return `${INSTRUCTIONS} ${skillsHint(who)} ${t("mcp.roleHint", { name: ctx.role.name, kind: ctx.role.kind })}${full}${paused}`;
}

// ---------- Confirmations of irreversible commands (a question mid-work, MRTR) ----------
// A command with a confirm field in the registry (delete a link, fire a role, change a token, remove a department, disconnect OAuth,
// let a routine run) in the new era first answers with a yes/no question (elicitation as a form) and a signed requestState; only a
// retry with «yes» runs. The signature is the SDK's HMAC (createRequestStateCodec) with a key from the admin password plus a label:
// no new secret. The state is bound to the caller, the command and the argument hash and lives 10 minutes. The client fills in «yes»:
// this protects against an agent's mistake in an honest client (Claude Code and claude.ai ask the human), not against a foreign client —
// the server cuts rights by token anyway. The old era has no mid-work questions (without a session the answer has nowhere to go): the
// command runs as before, the client asks permission itself by destructiveHint.
const confirmSchema = () => ({
  type: "object",
  properties: { confirm: { type: "boolean", title: t("mcp.confirmYes"), default: false } },
  required: ["confirm"],
});
const STATE_TTL_S = 600;
const encoder = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
let keyMemo = null; // { secret, key } — key derived once per isolate

/**
 * What the requestState signing key is derived from: the site signing key ADMIN_SESSION_KEY (the same as for the sign-in cookie; the
 * HKDF label separates the purpose). Until it is set — from the admin password, as before (docs/ARCHITECTURE.md, phase 1: remove the
 * password branch once the key exists).
 */
export const stateSecret = (env) => String(env?.ADMIN_SESSION_KEY || env?.DASHBOARD_PASSWORD || "");

/** requestState signing key: HKDF-SHA256 from the secret with a purpose label (32 bytes — the SDK minimum). */
export async function stateKey(secret) {
  if (keyMemo?.secret === secret) return keyMemo.key;
  const base = await crypto.subtle.importKey("raw", encoder.encode(String(secret)), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("daetotyoma"), info: encoder.encode("mcp-request-state") },
    base,
    256,
  );
  keyMemo = { secret, key: new Uint8Array(bits) };
  return keyMemo.key;
}

/** Hash of the call arguments: a confirmed retry must carry the same arguments as the question. */
const argsDigest = async (name, args) =>
  hex(await crypto.subtle.digest("SHA-256", encoder.encode(`${name}\0${JSON.stringify(args ?? {})}`)));

/** Question for a command with confirm: null — no confirmation needed (old era or a safe action), else a tool result, or undefined — run. */
async function confirmation(c, args, sctx, codec) {
  const question = codec && c.confirm ? c.confirm(args || {}) : null;
  if (!question) return undefined;
  const digest = await argsDigest(c.name, args);
  const state = sctx.mcpReq.requestState?.();
  const answer = inputResponse(sctx.mcpReq.inputResponses, "confirm");
  if (state?.tool === c.name && state.args === digest && answer.kind === "elicit") {
    if (answer.action === "accept" && answer.content?.confirm === true) return undefined;
    return {
      content: [
        {
          type: "text",
          text: t("mcp.notConfirmed", {
            title: c.title,
            why:
              answer.action === "accept"
                ? t("mcp.answerNo")
                : answer.action === "decline"
                  ? t("mcp.declined")
                  : t("mcp.cancelled"),
          }),
        },
      ],
      isError: true,
    };
  }
  return inputRequired({
    inputRequests: { confirm: inputRequired.elicit({ message: question, requestedSchema: confirmSchema() }) },
    requestState: await codec.mint({ tool: c.name, args: digest }, sctx),
  });
}

const asObject = (d) => (d && typeof d === "object" && !Array.isArray(d) ? d : { value: d });

/** The _meta key of a tool result holding the command's refusal code: { code, params }. */
export const ERROR_META = "daetotyoma.com/error";
/** Command answer ({ ok, data, error, summary }) → tool result: text (summary + JSON) and structuredContent; an error — isError. */
function toolResult(c, r) {
  if (!r.ok)
    return {
      content: [{ type: "text", text: r.error || t("mcp.failed", { title: c.title }) }],
      isError: true,
      // refusal code and parameters for the machine (the phrase above is for the model and the human)
      ...(r.code ? { _meta: { [ERROR_META]: { code: r.code, params: r.params || {} } } } : {}),
    };
  const data = asObject(r.data);
  const json = JSON.stringify(data);
  return { content: [{ type: "text", text: r.summary ? `${r.summary}\n\n${json}` : json }], structuredContent: data };
}

/** tools/call: the command result as text (summary + JSON) and structuredContent; a command error is isError, not a protocol error. */
export async function callTool(c, ctx, args) {
  return toolResult(c, await run(c.name, ctx, args && typeof args === "object" ? args : {}));
}

// ---------- Tasks (extension io.modelcontextprotocol/tasks) ----------
// A long command (task field in the registry: refresh, traffic_sync, sync_links) for a new-era client that declared tasks does not wait:
// the go worker creates a task and runs the same call in a Workflow (workers/go/src/tasks.mjs), the client gets resultType "task" and
// asks tasks/get; the result is shaped by the same task.finish as a plain call. Someone else's task — «no such». Without the extension
// or without Workflow — at once.
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const TASK_TTL_MS = 3 * 24 * 60 * 60 * 1000,
  POLL_MS = 5000;
const iso = (ms) => new Date(ms).toISOString();
const taskOf = (t) => ({
  taskId: t.id,
  status: t.status,
  createdAt: iso(t.created_at),
  lastUpdatedAt: iso(t.updated_at),
  ttlMs: TASK_TTL_MS,
  pollIntervalMs: POLL_MS,
});
const anyParams = {
  "~standard": {
    version: 1,
    vendor: "daetotyoma",
    validate: (value) => ({ value: value && typeof value === "object" ? value : {} }),
  },
};

/** Whether the client declared tasks in this request (new era: capabilities come in the _meta of every request). */
const wantsTasks = (sctx, server) =>
  !!(sctx.mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities())?.extensions?.[
    TASKS_EXTENSION
  ];

/** Create a task at the go worker; null — Workflow unavailable (the command runs at once). */
async function startTask(c, ctx, args, principal) {
  const call = c.task.call(args || {});
  if (!call) return null; // a part of the command the edge does itself (task.local): it runs at once
  const r = await ctx.callGo("/api/mcp-tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ who: principal, command: c.name, call }),
  });
  return r.status === 201 && r.data?.task ? { ...taskOf(r.data.task), resultType: "task" } : null;
}

/** A task at the go worker by id — own only; otherwise -32602 «no such». */
async function ownTask(ctx, principal, id, action = "") {
  const path = `/api/mcp-tasks/${encodeURIComponent(String(id || ""))}${action ? `/${action}` : ""}?who=${encodeURIComponent(principal)}`;
  const r = await ctx.callGo(path, action ? { method: "POST" } : {});
  if (r.status === 404 || r.status === 400) throw new ProtocolError(-32602, t("mcp.noTask", { id }));
  if (!r.data?.task)
    throw new ProtocolError(
      -32603,
      t("mcp.tasksDown", { reason: r.data?.error || t("mcp.goAnswered", { status: r.status || t("mcp.noLink") }) }),
    );
  return r.data.task;
}

/** tasks/get: status; a finished one has the tool result (the same task.finish and summary as a plain call) or an error. */
function taskView(task, ctx) {
  const base = taskOf(task);
  if (task.status === "failed") return { ...base, error: { code: -32603, message: task.error || t("mcp.stepFailed") } };
  if (task.status !== "completed") return base;
  const c = command(task.command);
  if (!c?.task) return { ...base, result: { content: [{ type: "text", text: JSON.stringify(task.output ?? null) }] } };
  const r = c.task.finish(task.output || { ok: false, status: 0, data: null, error: t("mcp.noOutput") }, {});
  let summary = "";
  try {
    summary = r.ok && c.summary ? c.summary(r.data, ctx) : "";
  } catch {
    summary = "";
  }
  return { ...base, result: toolResult(c, { ...r, summary }) };
}

/**
 * The caller's skills for the SDK extension: shared ones and its role's (Tyoma — all), others' as nonexistent. Built once per
 * request. A file of another role's skill is read by its address only by ceo and a controller (readsAnySkill); the list is the same.
 */
function skillSource(ctx, who) {
  let loaded = null;
  const load = () =>
    (loaded ||= Promise.all([servedDocs(ctx), roleSkillTexts(ctx)])
      .then(([docs, roles]) => buildSkills(docs, roles))
      .then((built) => ({ built, seen: visibleSkills(built, who) })));
  return {
    list: async () => ({ skills: (await load()).seen.entries }),
    get: async (uri) => (await load()).seen.entries.find((e) => e.uri === uri),
    read: async (uri) => {
      const { built, seen } = await load();
      const f = seen.files.get(uri) ?? (readsAnySkill(who) ? built.files.get(uri) : undefined);
      return f ? { text: f.text, mimeType: f.mimeType } : undefined;
    },
  };
}

// ---------- MCP app windows (MCP Apps, extension io.modelcontextprotocol/ui) ----------
// A command with an app field (growth, board, link) has _meta.ui.resourceUri in tools/list: a host that supports windows (claude.ai,
// Claude Desktop) reads ui://daetotyoma/<name>.html and shows the tool result in a window; others see plain text. The window HTML is
// built by the site build (src/pages/admin/mcp-apps.json.ts from src/mcp-apps/). Windows are a resource template: they are not in
// resources/list, so the roles' list stays clean. Host CSP is the default (no network or external files): only the host gives data.
const uiUri = (name) => `ui://daetotyoma/${name}.html`;

function registerWindows(server, ctx) {
  server.server.registerCapabilities({ extensions: { [UI_EXTENSION]: {} } });
  server.registerResource(
    "windows",
    new ResourceTemplate("ui://daetotyoma/{name}.html", { list: undefined }),
    {
      title: t("mcp.windows"),
      description: t("mcp.windowsText"),
      mimeType: RESOURCE_MIME_TYPE,
    },
    async (uri, vars) => {
      const app = (await ctx.assets("/admin/mcp-apps.json"))?.apps?.[String(vars.name)];
      if (!app) throw new ProtocolError(-32602, t("mcp.noWindow", { uri: uri.href }));
      return {
        contents: [
          { uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: app.html, _meta: { ui: { prefersBorder: true } } },
        ],
      };
    },
  );
}

// ---------- Prompt argument completion (completion/complete) and progress of long commands ----------
/** Prompt argument options by input prefix: periods and limits from registry descriptions, a video — short link names of videos (command links). */
const COMPLETE = {
  days: async () => ["7", "30", "90", "365"],
  limit: async () => ["50", "100", "200"],
  video: async (value, ctx) => {
    const r = await run("links", ctx, { q: value || "", limit: 40 });
    return (r.ok ? r.data?.links || [] : [])
      .map((l) => l.slug)
      .filter((slug) => slug.includes("/"))
      .slice(0, 20);
  },
};

/** Prompt argument schema for the SDK: strings from the registry, known arguments get prefix completion. */
function promptArgs(p, ctx) {
  return z.object(
    Object.fromEntries(
      (p.arguments || []).map((a) => {
        const values = COMPLETE[a.name];
        const base = z.string().describe(a.description);
        // completable on the string itself, .optional() outside: the SDK looks for completions on the inner schema
        const field = values
          ? completable(base, async (value) =>
              (await values(value, ctx)).filter((x) => a.name === "video" || String(x).startsWith(value || "")),
            )
          : base;
        return [a.name, a.required ? field : field.optional()];
      }),
    ),
  );
}

/**
 * Progress, when the client gave a progressToken and did not ask for a task. A long command (task field) — «started» and «done»; any
 * command can report progress itself through ctx.progress(progress, total, message) — that is how ask waits. In the new era the first
 * notification turns the answer into an SSE stream with keep-alive, so a long call is not cut midway; the old era (JSON) has none.
 */
async function withProgress(c, sctx, ctx, work) {
  const token = sctx.mcpReq._meta?.progressToken;
  if (token == null) return work(ctx);
  const say = (progress, total, message) =>
    sctx.mcpReq
      .notify({ method: "notifications/progress", params: { progressToken: token, progress, total, message } })
      .catch(() => {});
  const withSay = { ...ctx, progress: say };
  if (!c.task) return work(withSay);
  await say(0, 1, t("mcp.started", { title: c.title }));
  const result = await work(withSay);
  await say(1, 1, t("mcp.done", { title: c.title }));
  return result;
}

/**
 * Asks to a role: the go worker returns them and marks them shown (POST /api/board/ask/seen) — so the addressee's running session
 * learns of the question in the answer to any of its calls, and no second session has to wake it (workers/go/src/ask.mjs). Called
 * after the command, so the answer to the question does not come back with the same line. Not for the owner; a worker failure —
 * empty: the tool answer matters more.
 */
async function waitingOn(ctx, who) {
  if (!who?.id || who.admin || who.kind === "owner") return [];
  try {
    const r = await ctx.callGo("/api/board/ask/seen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor_id: who.id }),
    });
    return Array.isArray(r?.data?.asks) ? r.data.asks : [];
  } catch {
    return [];
  }
}
/** The «waiting on you» line for a tool answer: who, about what (the question text is data), where to answer. */
export const waitingBanner = (asks) =>
  t("mcp.waitingHtml", {
    asks: asks
      .map((a) =>
        t("mcp.waitingAsk", {
          id: a.id,
          from: a.from,
          thread: a.thread ? ` ${t("mcp.waitingThread", { thread: a.thread })}` : "",
          text: a.text,
        }),
      )
      .join("; "),
  });

/**
 * A tool call goes to the go worker's counter (workers/go/src/mcpcalls.mjs): who, what, with an error or not. In the background
 * (ctx.defer — Pages waitUntil): the tool answer does not wait for it, and a counter failure does not break the call — only a log line
 * (call() does not throw).
 */
export function countCall(ctx, tool, actor, ok) {
  const sent = ctx
    .callGo("/api/mcp-calls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, actor, ok }),
    })
    .then((r) => {
      if (!r.ok) console.warn(`счётчик MCP: ${tool} не записан (${r.status}${r.error ? `, ${r.error}` : ""})`);
    });
  ctx.defer?.(sent);
}

/** The server for the caller: tools by its right, documents, prompts and skills from the registry; in the new era — confirmations. */
export async function serverFor({ who, ctx }, era = "modern") {
  const principal = who.id || who.kind || "mcp";
  const codec =
    era === "modern"
      ? createRequestStateCodec({
          key: await stateKey(stateSecret(ctx.env)),
          ttlSeconds: STATE_TTL_S,
          bind: (sctx) => `${principal}\0${sctx.mcpReq.method}`,
        })
      : null;
  // a brand's agent meets the entry for requests, not the team's analytics server
  const server = new McpServer(who?.public ? { ...SERVER, title: t("mcp.publicTitle") } : SERVER, {
    instructions: instructionsFor(
      ctx,
      who,
      who?.admin ? await skillPool(ctx) : null,
      who?.public ? await ctx.assets(KIT_PATH) : null,
    ),
    cacheHints: CACHE,
    ...(codec ? { requestState: { verify: codec.verify } } : {}),
    inputRequired: { legacyShim: false },
  });
  const brief = isBrief(who); // short tool list: the experiment of commands/brief.mjs
  for (const c of visible(who)) {
    const register = c.app
      ? (name, config, cb) =>
          registerAppTool(server, name, { ...config, _meta: { ui: { resourceUri: uiUri(c.app) } } }, cb)
      : (name, config, cb) => server.registerTool(name, config, cb);
    register(
      c.name,
      {
        title: c.title,
        description: listedDescription(c, brief),
        inputSchema: fromJson(c.input),
        annotations: {
          title: c.title,
          readOnlyHint: c.scope === "read" || c.readOnly === true,
          destructiveHint: !!c.confirm,
          idempotentHint: c.scope === "read" || c.readOnly === true,
          openWorldHint: false,
        },
      },
      async (args, sctx) => {
        const asked = await confirmation(c, args, sctx, codec);
        if (asked) return asked;
        if (codec && c.task && wantsTasks(sctx, server)) {
          const task = await startTask(c, ctx, args, principal);
          if (task) {
            countCall(ctx, c.name, principal, true);
            return task;
          } // the call starts a task; its result is in tasks/get
        }
        let result;
        try {
          result = await withProgress(c, sctx, ctx, (runCtx) => callTool(c, runCtx, args));
        } catch (e) {
          countCall(ctx, c.name, principal, false);
          throw e;
        }
        countCall(ctx, c.name, principal, !result?.isError);
        // a refusal in short mode points at the rules the list left out
        if (brief && result?.isError && c.name !== "tool_help" && Array.isArray(result.content))
          result = { ...result, content: [...result.content, { type: "text", text: briefPointer(c.name) }] };
        const waiting = await waitingOn(ctx, who); // also marks the questions shown; catchup and start return them in waiting_on_me anyway
        if (!waiting.length || c.name === "catchup" || c.name === "start" || !Array.isArray(result?.content))
          return result;
        return { ...result, content: [...result.content, { type: "text", text: waitingBanner(waiting) }] };
      },
    );
  }
  // the public entry gives tools only: no documents, prompts, skills or windows of the team
  if (who.public) return server;
  if (codec) {
    // tasks only in the new era (the extension comes in the _meta of every request)
    server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });
    server.server.setRequestHandler("tasks/get", { params: anyParams }, async (params) =>
      taskView(await ownTask(ctx, principal, params.taskId), ctx),
    );
    // we have no mid-task questions: answers to them are accepted and skipped, per the spec
    server.server.setRequestHandler("tasks/update", { params: anyParams }, async (params) => {
      await ownTask(ctx, principal, params.taskId);
      return {};
    });
    server.server.setRequestHandler("tasks/cancel", { params: anyParams }, async (params) => {
      await ownTask(ctx, principal, params.taskId, "cancel");
      return {};
    });
  }
  for (const r of RESOURCES) {
    server.registerResource(
      r.name,
      r.uri,
      { title: r.title, description: r.description, mimeType: r.mimeType },
      async () => {
        const doc = (await servedDocs(ctx))?.docs?.[r.key];
        return {
          contents: [{ uri: r.uri, mimeType: r.mimeType, text: doc?.text || t("mcp.notInBuild", { file: r.file }) }],
        };
      },
    );
  }
  for (const r of LIVE_RESOURCES) {
    server.registerResource(
      r.name,
      r.uri,
      { title: r.title, description: r.description, mimeType: r.mimeType },
      async () => ({ contents: [{ uri: r.uri, mimeType: r.mimeType, text: await r.read(ctx) }] }),
    );
  }
  // Full description of every tool: what the short list leaves out. A template, so resources/list stays as it was.
  server.registerResource(
    "tool-docs",
    new ResourceTemplate(TOOL_DOC_TEMPLATE, { list: undefined }),
    {
      title: t("mcp.toolDocs"),
      description: t("mcp.toolDocsText"),
      mimeType: "text/markdown",
    },
    async (uri, vars) => {
      const c = command(String(vars.name));
      if (!c) throw new ProtocolError(-32602, t("mcp.noTool", { name: String(vars.name) }));
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: toolDoc(c) }] };
    },
  );
  for (const p of PROMPTS) {
    server.registerPrompt(
      p.name,
      {
        title: p.title,
        description: p.description,
        ...(p.arguments?.length ? { argsSchema: promptArgs(p, ctx) } : {}),
      },
      (args) => ({
        description: p.description,
        messages: [{ role: "user", content: { type: "text", text: p.text(args || {}) } }],
      }),
    );
  }
  new SkillsExtension({ source: skillSource(ctx, who), cacheHint: HOUR, onWarning: () => {} }).attach(server);
  registerWindows(server, ctx);
  return server;
}

const factory = ({ authInfo, era }) => serverFor(authInfo.extra, era);
const modern = createMcpHandler(factory, { legacy: "reject" });

/** Old era: the same server over the SDK transport without sessions, the answer is JSON (not a stream), as before the SDK. */
async function legacy(request, options) {
  const server = await factory({ ...options, era: "legacy" });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, options);
  } finally {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  }
}

/**
 * One MCP request after the front door: body is the parsed body, who and ctx — who signed in. Accept is extended to what the SDK
 * transport requires (application/json and text/event-stream): routine agents send curl without Accept, and they get JSON anyway.
 */
export async function serve(request, body, who, ctx) {
  const headers = new Headers(request.headers);
  const accept = headers.get("accept") || "";
  if (!accept.includes("application/json") || !accept.includes("text/event-stream"))
    headers.set("accept", "application/json, text/event-stream");
  const req = new Request(request.url, { method: "POST", headers, body: JSON.stringify(body) });
  const options = {
    authInfo: { token: "mcp", clientId: who.id || who.kind || "mcp", scopes: ["mcp"], extra: { who, ctx } },
    parsedBody: body,
  };
  return (await isLegacyRequest(req, body)) ? legacy(req, options) : modern.fetch(req, options);
}
