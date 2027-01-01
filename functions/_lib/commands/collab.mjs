// Registry command — a brand agent's collaboration request (task 883). The only command open without a token: scope "public",
// reached through /mcp/collab (functions/mcp/collab.js); no role sees it in /mcp. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { t } from "../../../shared/phrases/admin.mjs";
import {
  cleanRequest,
  FIELD_NAMES,
  KIT_PATH,
  KIT_TOOL,
  PER_IP_DAY,
  PER_CONTACT_DAY,
  PER_DAY,
} from "../../../shared/collab.mjs";
import { ok } from "./core.mjs";
import { problem } from "./errors.mjs";

const INBOX_PATH = "/api/inbox/site/collab-request";
const DAY_TTL_S = 2 * 24 * 3600;

const sha = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** Today's counters of the limits: the key holds no address or contact, only a short hash of it. */
async function counters(ctx, request, day) {
  const ip = ctx.client.ip || "unknown";
  return [
    { key: `collab:${day}:all`, max: PER_DAY, code: "collab_limit_day" },
    { key: `collab:${day}:ip:${await sha(ip)}`, max: PER_IP_DAY, code: "collab_limit_ip" },
    {
      key: `collab:${day}:contact:${await sha(request.contact.toLowerCase())}`,
      max: PER_CONTACT_DAY,
      code: "collab_limit_contact",
    },
  ];
}

/**
 * Takes one request from each of today's limits: null — taken, else the refusal of the first limit that is spent.
 * KV has no atomic increment, so a counter value read and written back lets parallel requests all pass. Instead every request
 * writes its own marker key under the counter's prefix and then counts the markers: the ones over the maximum withdraw their
 * markers and are refused (a refused request is not counted). Parallel requests can at worst all withdraw, never all pass.
 */
async function takeLimits(ctx, request) {
  const kv = ctx.env.ADMIN_KV;
  const list = await counters(ctx, request, new Date().toISOString().slice(0, 10));
  const id = crypto.randomUUID();
  const markers = list.map((c) => `${c.key}:${id}`);
  await Promise.all(markers.map((m) => kv.put(m, "1", { expirationTtl: DAY_TTL_S })));
  const taken = await Promise.all(
    list.map(async (c) => (await kv.list({ prefix: `${c.key}:`, limit: c.max + 1 })).keys.length),
  );
  const spent = list.find((c, i) => taken[i] > c.max);
  if (!spent) return null;
  await Promise.all(markers.map((m) => kv.delete(m)));
  return problem(spent.code, { max: spent.max });
}

/**
 * Where an accepted request goes. Today — the board's inbox (kind collab-request, read with the inbox command); the letter to the
 * site address replaces this one function later without touching the command. The text is a stranger's: stored as data, shown escaped.
 */
async function deliver(ctx, request) {
  const r = await ctx.callGo(INBOX_PATH, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Inbox-Sender": "machine" },
    body: JSON.stringify({ host: "mcp-collab", sent_at: new Date().toISOString(), body: { v: 1, ...request } }),
  });
  if (r.ok && r.data?.message) return null;
  // the cause is for the log: a stranger gets no names of workers or storages
  console.warn(
    `collab_request: the inbox did not take the request (${r.status ?? "no status"}${r.error ? `, ${r.error}` : ""})`,
  );
  return problem("collab_unavailable");
}

export const commands = [
  {
    // what a brand's agent decides by, in the same server it sends the request through: the build's media kit as it is
    // (numbers from the single source of truth, formats, cases, terms). Nothing is computed here.
    name: KIT_TOOL,
    scope: "public",
    readOnly: true,
    ui: { caller: "agent" },
    schema: z.object({}),
    run: async (ctx) => {
      const kit = await ctx.assets(KIT_PATH);
      return kit ? ok(kit) : problem("kit_unavailable");
    },
    summary: (d) => d.what,
  },
  {
    name: "collab_request",
    scope: "public",
    ui: { caller: "agent" },
    schema: z.object({
      brand: z.string().describe(t("fields.collab_request.brand")),
      product: z.string().describe(t("fields.collab_request.product")),
      format: z.string().describe(t("fields.collab_request.format")).optional(),
      budget: z.string().describe(t("fields.collab_request.budget")).optional(),
      deadline: z.string().describe(t("fields.collab_request.deadline")).optional(),
      contact: z.string().describe(t("fields.collab_request.contact")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.env.ADMIN_KV) return problem("collab_unavailable");
      const clean = cleanRequest(input);
      if (!clean.ok) return problem(`collab_${clean.reason}`, { field: clean.field });
      const limited = await takeLimits(ctx, clean.request);
      if (limited) return limited;
      const failed = await deliver(ctx, clean.request);
      if (failed) return failed;
      return ok({
        accepted: true,
        fields: FIELD_NAMES.filter((f) => clean.request[f]),
        message: t("registry.collab_request.answer"),
      });
    },
    summary: (d) => d.message,
  },
];
