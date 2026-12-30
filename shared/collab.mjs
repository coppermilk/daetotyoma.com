// A collaboration request from a brand's agent (task 883): the one description of what the public MCP entry accepts. The registry
// command collab_request (functions/_lib/commands/collab.mjs) and the go worker's inbox kind collab-request (workers/go/src/inbox.mjs)
// both clean the request with cleanRequest, so a request is checked at the edge and again where it is stored.

/** The public entry: its path on the site and its one tool. The how-to, llms.txt and the media kit name them from here. */
export const COLLAB_PATH = "/mcp/collab";
export const COLLAB_TOOL = "collab_request";
/** The entry's second tool and the build's file it reads: the media kit a brand's agent decides by. */
export const KIT_TOOL = "media_kit";
export const KIT_PATH = "/media-kit.json";
/** The entry's name in the official MCP Registry (server.json at the repository root; docs/MCP.md, "Registry"). */
export const REGISTRY_NAME = "com.daetotyoma/collab";
/** The body an agent without an MCP client posts as is: one JSON-RPC call of the tool, no handshake before it. */
export const callBody = (args) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: COLLAB_TOOL, arguments: args },
});

/**
 * The arguments every example shows (the how-to, llms.txt, the media kit): each field, a placeholder in place of a value — so no
 * example names a brand, and an agent that posts it unchanged sends a request anyone can tell from a real one.
 */
export const EXAMPLE = Object.freeze({
  brand: "YOUR BRAND",
  product: "PRODUCT OR CAMPAIGN",
  format: "FORMAT, E.G. SKETCH OR REEL",
  budget: "BUDGET",
  deadline: "DEADLINE OR RELEASE DATE",
  contact: "you@example.com",
});

/** Request fields in the order the agent sees them: limit in characters, required or not. */
export const FIELDS = Object.freeze({
  brand: { max: 120, required: true },
  product: { max: 200, required: true },
  format: { max: 200, required: false },
  budget: { max: 120, required: false },
  deadline: { max: 120, required: false },
  contact: { max: 120, required: true },
});
export const FIELD_NAMES = Object.freeze(Object.keys(FIELDS));

/** Requests per day: from one address, with one contact, and all together (a stranger's key to the inbox must not become a stream). */
export const PER_IP_DAY = 5,
  PER_CONTACT_DAY = 3,
  PER_DAY = 100;

const EMAIL = /^[^\s@<>()[\],;:"\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const TELEGRAM = /^@[a-z0-9_]{5,32}$/i;
/** A contact the answer can go to: an email address or a Telegram @username. */
export const isContact = (s) => EMAIL.test(s) || TELEGRAM.test(s);

const line = (s) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The request from what the agent sent: { ok: true, request } with only the known fields, whitespace collapsed, or
 * { ok: false, field, reason } — reason: missing (a required field is empty), too_long (over the limit, nothing is cut silently),
 * contact (neither an email nor an @username), placeholder (the field still holds the word of the example — the example was
 * posted as it is shown). Unknown fields are dropped; a field that is not text counts as empty.
 */
export function cleanRequest(input) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const request = {};
  for (const [name, { max, required }] of Object.entries(FIELDS)) {
    const raw = src[name];
    const value = typeof raw === "string" ? line(raw) : "";
    if (!value) {
      if (required) return { ok: false, field: name, reason: "missing" };
      continue;
    }
    if (value.length > max) return { ok: false, field: name, reason: "too_long" };
    if (value.toLowerCase() === EXAMPLE[name].toLowerCase()) return { ok: false, field: name, reason: "placeholder" };
    request[name] = value;
  }
  if (!isContact(request.contact)) return { ok: false, field: "contact", reason: "contact" };
  return { ok: true, request };
}
