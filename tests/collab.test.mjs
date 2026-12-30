// A brand agent's collaboration request (task 883): the cleaning shared by the edge and the inbox, the public entry /mcp/collab with its
// limits, and what the signed-in side does not see. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanRequest,
  callBody,
  EXAMPLE,
  FIELDS,
  KIT_PATH,
  COLLAB_PATH,
  REGISTRY_NAME,
  PER_CONTACT_DAY,
  PER_IP_DAY,
  PER_DAY,
} from "../shared/collab.mjs";
import { SITE_URL } from "../shared/site.mjs";
import fs from "node:fs";
import { validateMessage, handleInbox, INBOX_KINDS } from "../workers/go/src/inbox.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { visible, PUBLIC, whoOfRole } from "../functions/_lib/access.mjs";
import { t } from "../shared/phrases/admin.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const GOOD = { brand: "Acme", product: "Acme Cola", contact: "buyer@acme.example" };
/** A media kit as the build writes it, cut to what the entry quotes. */
const KIT = {
  name: "Tyoma",
  handle: "@da_eto_tyoma",
  what: "sketches about wizards",
  highlights: ["one fact with a number 7", "another fact"],
  formats: [{ title: "A sketch", text: "The product is a part of the joke." }],
  en: { what: "the same in English" },
};

test("cleaning: required fields, limits, contact shape, unknown fields dropped, whitespace and control characters collapsed", () => {
  assert.deepEqual(cleanRequest(GOOD), { ok: true, request: GOOD });
  const messy = cleanRequest({ ...GOOD, brand: "  Acme\u0000\n\t Inc  ", format: " reel ", extra: "x", admin: true });
  assert.deepEqual(messy.request, { ...GOOD, brand: "Acme Inc", format: "reel" });
  for (const field of ["brand", "product", "contact"])
    assert.deepEqual(cleanRequest({ ...GOOD, [field]: "  " }), { ok: false, field, reason: "missing" }, field);
  assert.deepEqual(
    cleanRequest({ ...GOOD, product: 5 }),
    { ok: false, field: "product", reason: "missing" },
    "not text",
  );
  assert.deepEqual(cleanRequest(null), { ok: false, field: "brand", reason: "missing" });
  assert.deepEqual(
    cleanRequest({ ...GOOD, budget: "x".repeat(FIELDS.budget.max) }).ok,
    true,
    "exactly the limit passes",
  );
  assert.deepEqual(cleanRequest({ ...GOOD, budget: "x".repeat(FIELDS.budget.max + 1) }), {
    ok: false,
    field: "budget",
    reason: "too_long",
  });
  for (const contact of ["not a contact", "a@b", "@ab", "two@@x.example", "<a@b.example>"])
    assert.deepEqual(cleanRequest({ ...GOOD, contact }), { ok: false, field: "contact", reason: "contact" }, contact);
  assert.equal(cleanRequest({ ...GOOD, contact: "@brand_agent" }).ok, true, "a Telegram username is a contact");
});

test("inbox kind: the worker cleans a request again and refuses a bad one with a code", () => {
  assert.ok(INBOX_KINDS["collab-request"], "the kind is allowed");
  const stored = validateMessage({ body: { v: 1, ...GOOD, junk: "x" } }, "site", "collab-request");
  assert.equal(stored.ok, true);
  assert.deepEqual(JSON.parse(stored.message.body), { v: 1, ...GOOD });
  const bad = validateMessage({ body: { v: 1, ...GOOD, contact: "nope" } }, "site", "collab-request");
  assert.deepEqual(
    [bad.status, bad.error, bad.params],
    [400, "inbox.collab_invalid", { field: "contact", reason: "contact" }],
  );
});

test("visibility: only the public caller sees the media kit and collab_request; no role and not the owner", () => {
  assert.deepEqual(
    visible(PUBLIC).map((c) => c.name),
    ["media_kit", "collab_request"],
  );
  const role = { id: "ceo", name: "ceo", kind: "ceo", state: "active", right: "write" };
  assert.ok(!visible(whoOfRole(role)).some((c) => c.scope === "public"));
  assert.ok(!visible(whoOfRole({ id: "admin", kind: "owner", state: "active" })).some((c) => c.scope === "public"));
  assert.ok(COMMANDS.find((c) => c.name === "collab_request")?.scope === "public");
});

/** The Pages function and the go inbox in one process: a fetch to the worker goes straight to handleInbox on the test database. */
async function stack() {
  const db = await migratedEnv();
  const kv = new Map();
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ADMIN_KV: {
      get: async (k) => kv.get(k) ?? null,
      put: async (k, v) => {
        await Promise.resolve(); // a real KV write is asynchronous: parallel requests interleave here
        kv.set(k, v);
      },
      delete: async (k) => void kv.delete(k),
      list: async ({ prefix = "", limit = 1000 } = {}) => ({
        keys: [...kv.keys()]
          .filter((k) => k.startsWith(prefix))
          .slice(0, limit)
          .map((name) => ({ name })),
      }),
    },
    // the build's files: the media kit is the one the entry reads
    ASSETS: {
      fetch: async (url) =>
        new URL(String(url.url ?? url)).pathname === KIT_PATH ? Response.json(KIT) : new Response("", { status: 404 }),
    },
  };
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    if (url.origin !== "https://go.test") return real(input, init);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[1] === "mcp-calls") return Response.json({ ok: true }, { status: 201 }); // the call counter is not under test
    return handleInbox(
      new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
      db,
      url,
      parts,
    );
  };
  return {
    pages,
    kv,
    restore: () => (globalThis.fetch = real),
    inbox: (kind) =>
      handleInbox(
        new Request(`https://go.test/api/inbox/${kind}?limit=50`),
        db,
        new URL(`https://go.test/api/inbox/${kind}?limit=50`),
        ["api", "inbox", kind],
      ).then((r) => r.json()),
  };
}

const rpc = async (onRequest, env, body, headers = {}) => {
  const res = await onRequest({
    request: new Request("https://daetotyoma.com/mcp/collab", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers },
      body: JSON.stringify(body),
    }),
    env,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const call = (args, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "collab_request", arguments: args },
});

test(
  "public entry: list shows the two tools, a request is accepted into the inbox, extras dropped, the answer promises no terms",
  { skip },
  async () => {
    const s = await stack();
    try {
      const { onRequest } = await import("../functions/mcp/collab.js");
      const list = await rpc(onRequest, s.pages, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      assert.equal(list.status, 200);
      assert.deepEqual(
        list.json.result.tools.map((x) => x.name),
        ["media_kit", "collab_request"],
      );
      const r = await rpc(onRequest, s.pages, call({ ...GOOD, budget: "5000 EUR", role: "ceo", token: "x" }));
      assert.equal(r.status, 200);
      assert.ok(!r.json.result.isError, JSON.stringify(r.json));
      assert.equal(r.json.result.structuredContent.accepted, true);
      assert.ok(r.json.result.content[0].text.includes(t("registry.collab_request.answer")));
      assert.doesNotMatch(r.json.result.content[0].text, /\d/, "no terms promised");
      const { history } = await s.inbox("collab-request");
      assert.equal(history.length, 1);
      assert.deepEqual(history[0].body, { v: 1, ...GOOD, budget: "5000 EUR" });
    } finally {
      s.restore();
    }
  },
);

test(
  "public entry: garbage is refused with the field named and nothing is stored; other protocol methods and tools are closed",
  { skip },
  async () => {
    const s = await stack();
    try {
      const { onRequest } = await import("../functions/mcp/collab.js");
      const bad = await rpc(onRequest, s.pages, call({ ...GOOD, contact: "nope" }));
      assert.equal(bad.json.result.isError, true);
      assert.match(bad.json.result.content[0].text, /contact/);
      assert.equal((await s.inbox("collab-request")).history.length, 0);
      for (const method of ["resources/list", "resources/read", "prompts/list", "skills/list", "tasks/get"]) {
        const closed = await rpc(onRequest, s.pages, { jsonrpc: "2.0", id: 2, method });
        assert.equal(closed.json.error?.code, -32601, method);
      }
      const other = await rpc(onRequest, s.pages, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "board", arguments: {} },
      });
      assert.equal(other.json.error?.code, -32602);
      assert.equal((await rpc(onRequest, s.pages, [call(GOOD)])).json.error?.code, -32601, "a batch is closed");
      const huge = await rpc(onRequest, s.pages, call({ ...GOOD, product: "x".repeat(20_000) }));
      assert.equal(huge.json.error?.code, -32600);
      const foreign = await rpc(onRequest, s.pages, call(GOOD), { Origin: "null" });
      assert.equal(foreign.status, 403);
    } finally {
      s.restore();
    }
  },
);

test(
  "public entry: limits — per contact, per address and per day; a refused request is not counted twice",
  { skip },
  async () => {
    const s = await stack();
    try {
      const { onRequest } = await import("../functions/mcp/collab.js");
      const send = (args, ip) => rpc(onRequest, s.pages, call(args), { "cf-connecting-ip": ip });
      for (let i = 0; i < PER_CONTACT_DAY; i++)
        assert.ok(!(await send(GOOD, `198.51.100.${i + 1}`)).json.result.isError);
      const fourth = await send(GOOD, "198.51.100.50");
      assert.equal(fourth.json.result.isError, true, "the same contact, a new address");
      assert.equal((await s.inbox("collab-request")).history.length, PER_CONTACT_DAY);
      for (let i = 0; i < PER_IP_DAY; i++)
        assert.ok(
          !(await send({ ...GOOD, contact: `b${i}@x.example` }, "192.0.2.9")).json.result.isError,
          `request ${i + 1} from one address`,
        );
      const sixth = await send({ ...GOOD, contact: "late@x.example" }, "192.0.2.9");
      assert.equal(sixth.json.result.isError, true, "the same address, a new contact");
      assert.ok(PER_DAY > PER_IP_DAY + PER_CONTACT_DAY);
      // stored counters hold hashes, not addresses or contacts
      assert.ok(
        [...s.kv.keys()].every((k) => !/192\.0\.2|x\.example|acme/i.test(k)),
        [...s.kv.keys()].join(),
      );
    } finally {
      s.restore();
    }
  },
);

test("public entry: parallel requests from one address, contact or day never pass the limits", { skip }, async () => {
  const s = await stack();
  try {
    const { onRequest } = await import("../functions/mcp/collab.js");
    const send = (args, ip) => rpc(onRequest, s.pages, call(args), { "cf-connecting-ip": ip });
    const accepted = (rs) => rs.filter((r) => !r.json.result.isError).length;
    const byAddress = await Promise.all(
      Array.from({ length: 20 }, (_, i) => send({ ...GOOD, contact: `p${i}@x.example` }, "192.0.2.77")),
    );
    assert.ok(accepted(byAddress) <= PER_IP_DAY, `one address: ${accepted(byAddress)} accepted`);
    const byContact = await Promise.all(Array.from({ length: 20 }, (_, i) => send(GOOD, `198.51.100.${i + 100}`)));
    assert.ok(accepted(byContact) <= PER_CONTACT_DAY, `one contact: ${accepted(byContact)} accepted`);
    const stored = (await s.inbox("collab-request")).history.length;
    assert.equal(stored, accepted(byAddress) + accepted(byContact), "what was accepted is what was stored");
    // withdrawn markers leave the counters free: the next sequential request is judged on what really was taken
    const markers = [...s.kv.keys()].filter((k) => k.includes(":ip:")).length;
    assert.equal(markers, accepted(byAddress) + accepted(byContact), "refused requests leave no marker");
  } finally {
    s.restore();
  }
});

test(
  "public entry: without storage for the counters the request is refused, not accepted without limits",
  { skip },
  async () => {
    const s = await stack();
    try {
      const { onRequest } = await import("../functions/mcp/collab.js");
      const { ADMIN_KV, ...noKv } = s.pages;
      const r = await rpc(onRequest, noKv, call(GOOD));
      assert.equal(r.json.result.isError, true);
      assert.doesNotMatch(r.json.result.content[0].text, /KV|ADMIN|go\b/i, "no internal names to a stranger");
    } finally {
      s.restore();
    }
  },
);

test(
  "public entry: opening the address tells an agent how to post, and the example it shows is a request the entry accepts",
  { skip },
  async () => {
    const s = await stack();
    try {
      const { onRequest } = await import("../functions/mcp/collab.js");
      const { COLLAB_URL } = await import("../functions/_lib/collab-howto.mjs");
      const get = (accept) =>
        onRequest({
          request: new Request("https://daetotyoma.com/mcp/collab", { headers: accept ? { Accept: accept } : {} }),
          env: s.pages,
        });
      const page = await get("text/html");
      assert.equal(page.status, 200);
      assert.match(page.headers.get("content-type"), /^text\/plain/);
      const how = await page.text();
      for (const [name, { max }] of Object.entries(FIELDS)) {
        assert.ok(how.includes(`- ${name} (`), `the field ${name} is described`);
        assert.ok(how.includes(String(max)), `the limit of ${name} is named`);
      }
      assert.ok(how.includes(`curl -X POST ${COLLAB_URL}`), "a command to copy");
      assert.ok(
        how.includes(String(PER_IP_DAY)) && how.includes(String(PER_CONTACT_DAY)),
        "the limits are the command's",
      );
      // the body shown is posted as is: no handshake, no headers but the content type
      const shown = JSON.parse(how.slice(how.indexOf("{"), how.indexOf("\n}\n") + 2));
      assert.deepEqual(shown, callBody(EXAMPLE));
      // posted unchanged, the example is refused by the field that still holds its placeholder: no task for Tyoma out of a copy
      const copy = await rpc(onRequest, s.pages, shown);
      assert.equal(copy.json.result.isError, true);
      assert.ok(copy.json.result.content[0].text.includes(t("errors.collab_placeholder", { field: "brand" })));
      // with the placeholders replaced, the same body is a request
      const args = Object.fromEntries(Object.keys(EXAMPLE).map((name) => [name, GOOD[name] ?? `${name} of ours`]));
      const sent = await rpc(onRequest, s.pages, { ...shown, params: { ...shown.params, arguments: args } });
      assert.equal(sent.json.result.structuredContent.accepted, true, JSON.stringify(sent.json));
      assert.deepEqual(cleanRequest({ ...GOOD, contact: EXAMPLE.contact.toUpperCase() }), {
        ok: false,
        field: "contact",
        reason: "placeholder",
      });
      // a client that asks for a stream still gets the protocol's answer
      assert.equal((await get("text/event-stream")).status, 405);
    } finally {
      s.restore();
    }
  },
);

test("public entry: the greeting and the refusal send a brand's agent nowhere it cannot go", { skip }, async () => {
  const s = await stack();
  try {
    const { onRequest } = await import("../functions/mcp/collab.js");
    const hello = await rpc(onRequest, s.pages, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "brand", version: "1" } },
    });
    const { serverInfo, instructions } = hello.json.result;
    assert.equal(serverInfo.title, t("mcp.publicTitle"));
    assert.doesNotMatch(instructions, /tool_help|docs:\/\//, "no tool or resource the entry does not have");
    const list = await rpc(onRequest, s.pages, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.deepEqual(
      list.json.result.tools.map((x) => x.description),
      [t("commands.media_kit.description"), t("commands.collab_request.description")],
    );
    const bad = await rpc(onRequest, s.pages, call({ ...GOOD, brand: "" }));
    assert.equal(bad.json.result.isError, true);
    assert.doesNotMatch(JSON.stringify(bad.json.result.content), /tool_help/);
  } finally {
    s.restore();
  }
});

test(
  "public entry: the media kit is one call away, and the greeting and the how-to open with its words",
  { skip },
  async () => {
    const s = await stack();
    try {
      const { onRequest } = await import("../functions/mcp/collab.js");
      const kit = await rpc(onRequest, s.pages, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "media_kit", arguments: {} },
      });
      assert.deepEqual(
        kit.json.result.structuredContent,
        KIT,
        "the kit as the build wrote it: nothing computed on the way",
      );
      const list = await rpc(onRequest, s.pages, { jsonrpc: "2.0", id: 2, method: "tools/list" });
      const about = Object.fromEntries(list.json.result.tools.map((x) => [x.name, x.annotations]));
      assert.equal(about.media_kit.readOnlyHint, true);
      assert.equal(about.collab_request.readOnlyHint, false);
      const hello = await rpc(onRequest, s.pages, {
        jsonrpc: "2.0",
        id: 3,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "brand", version: "1" } },
      });
      const said = hello.json.result.instructions;
      for (const word of [KIT.what, ...KIT.highlights, KIT.en.what]) assert.ok(said.includes(word), word);
      assert.ok(said.indexOf(KIT.what) < said.indexOf("collab_request"), "why to write comes before how");
      const page = await onRequest({ request: new Request("https://daetotyoma.com/mcp/collab"), env: s.pages });
      const how = await page.text();
      for (const word of [KIT.what, ...KIT.highlights, KIT.formats[0].text, KIT.en.what])
        assert.ok(how.includes(word), word);
      assert.ok(how.indexOf(KIT.highlights[0]) < how.indexOf("curl -X POST"));
      // no kit in the build: the entry still answers, with the how-to alone
      const bare = await onRequest({
        request: new Request("https://daetotyoma.com/mcp/collab"),
        env: { ...s.pages, ASSETS: { fetch: async () => new Response("", { status: 404 }) } },
      });
      assert.equal(bare.status, 200);
      assert.ok((await bare.text()).includes("curl -X POST"));
    } finally {
      s.restore();
    }
  },
);

test("registry: server.json names this entry and fits the registry's limits", () => {
  const server = JSON.parse(fs.readFileSync(new URL("../server.json", import.meta.url), "utf8"));
  assert.equal(server.name, REGISTRY_NAME);
  assert.deepEqual(server.remotes, [{ type: "streamable-http", url: `${SITE_URL}${COLLAB_PATH}` }]);
  assert.ok(server.title.length <= 100 && server.description.length <= 100, "the registry cuts neither");
  assert.doesNotMatch(`${server.title} ${server.description}`, /\d/, "no numbers outside the single source of truth");
  assert.match(server.version, /^\d+\.\d+\.\d+$/);
  // the domain proof the registry reads to let this name be published
  const proof = fs.readFileSync(new URL("../public/.well-known/mcp-registry-auth", import.meta.url), "utf8");
  for (const line of proof.trim().split("\n")) assert.match(line, /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]{43}=$/);
});
