// Team documents on Google Drive: the registry commands doc_put · doc_get · doc_list (functions/_lib/commands/docs.mjs).
// The social worker (docs.mjs there) is a stub of callSocial: the contract is the paths, the body and the shape of the answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS, run } from "../functions/_lib/commands.mjs";
import { DOC_ID_RE } from "../functions/_lib/commands/docs.mjs";

const ID = "1AbCdEfGhIjKlMnOpQrStUv";
const DOC = {
  doc_id: ID,
  name: "plan.md",
  mimeType: "text/markdown",
  webViewLink: `https://docs.example/${ID}`,
  modifiedTime: "2026-12-16T07:00:00Z",
};

/** A context with a stub of callSocial that records the calls. */
function ctxOf(answer, role = { id: "astro-dev" }) {
  const calls = [];
  return {
    calls,
    role,
    // the go worker's answer about the caller's Drive reach: a worker reads and writes its own folder
    callGo: async () => ({
      ok: true,
      status: 200,
      data: { ok: true, read: [role?.id], search: [role?.id], write: [role?.id] },
    }),
    callSocial: async (path, init = {}) => {
      calls.push({ path, init, body: init.body ? JSON.parse(init.body) : null });
      return typeof answer === "function" ? answer(path, init) : answer;
    },
  };
}
const reply = (data, status = 200) => ({ ok: status < 400, status, data });
const by = Object.fromEntries(COMMANDS.filter((c) => c.name.startsWith("doc_")).map((c) => [c.name, c]));

test("registry: three doc commands, rights read, read and write, not admin, short briefs", () => {
  assert.deepEqual(Object.keys(by).sort(), ["doc_get", "doc_list", "doc_put"]);
  assert.deepEqual([by.doc_get.scope, by.doc_list.scope, by.doc_put.scope], ["read", "read", "write"]);
  assert.deepEqual(by.doc_put.input.required, ["name"]);
  assert.deepEqual(by.doc_get.input.required, ["doc_id"]);
  assert.ok(Object.values(by).every((c) => c.brief.length <= 200 && c.title && c.description));
});

test("doc_put: the body goes to /docs/put with the role signature, the answer is the file", async () => {
  const ctx = ctxOf(reply(DOC));
  const r = await run("doc_put", ctx, { name: "plan.md", text: "hello", note_id: 3303, doc_id: ID });
  assert.equal(r.ok, true);
  assert.equal(r.data.webViewLink, DOC.webViewLink);
  assert.equal(ctx.calls[0].path, "/docs/put");
  assert.equal(ctx.calls[0].init.method, "POST");
  assert.deepEqual(ctx.calls[0].body, {
    name: "plan.md",
    text: "hello",
    note_id: 3303,
    doc_id: ID,
    folder: "astro-dev",
    actor_id: "astro-dev",
  });
  assert.match(r.summary, /plan\.md/);
});

test("doc_put: no role — refusal without a call; a malformed doc_id never reaches the worker", async () => {
  const none = ctxOf(reply(DOC), null);
  assert.equal((await run("doc_put", none, { name: "a.md", text: "x" })).code, "no_role");
  assert.equal(none.calls.length, 0);
  const ctx = ctxOf(reply(DOC));
  const r = await run("doc_put", ctx, { name: "a.md", text: "x", doc_id: "https://drive.google.com/file/d/abc/view" });
  assert.equal(r.code, "doc_id_invalid");
  assert.equal(ctx.calls.length, 0);
});

test("doc_put: a coded refusal of the worker comes out as its code and phrase", async () => {
  const ctx = ctxOf(reply({ error: "files.too_big", params: { max_mb: 10 } }, 400));
  const r = await run("doc_put", ctx, { name: "a.md", text: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "files.too_big");
});

test("doc_get: only a plain Drive id goes out — a link, a path, a query, root, a short id are refused at the edge", async () => {
  for (const bad of [
    "root",
    "../x",
    `${ID}&supportsAllDrives=true`,
    `${ID}/export`,
    "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view",
    "short",
    "",
    42,
    undefined,
  ]) {
    const ctx = ctxOf(reply(DOC));
    const r = await run("doc_get", ctx, { doc_id: bad });
    assert.equal(r.code, "doc_id_invalid", String(bad));
    assert.equal(ctx.calls.length, 0, String(bad));
  }
  assert.ok(DOC_ID_RE.test(ID));
});

test("doc_get: asks /docs/get for that id and hands the text on", async () => {
  const ctx = ctxOf(reply({ ...DOC, text: "# plan" }));
  const r = await run("doc_get", ctx, { doc_id: ID });
  assert.equal(r.ok, true);
  assert.equal(r.data.text, "# plan");
  assert.equal(ctx.calls[0].path, "/docs/get");
  assert.equal(ctx.calls[0].init.method, "POST");
  assert.equal(ctx.calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(ctx.calls[0].body, { doc_id: ID, allow: { roles: ["astro-dev"] } });
});

test("doc_get: a file outside the team folder is the worker's refusal; an answer about another file is not passed on", async () => {
  const refused = await run("doc_get", ctxOf(reply({ error: "docs.not_registered", params: { id: ID } }, 403)), {
    doc_id: ID,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code === "doc_mismatch", false);
  const other = await run("doc_get", ctxOf(reply({ ...DOC, doc_id: "ZZZZZZZZZZZZZZZZZZZZZZ", text: "secret" })), {
    doc_id: ID,
  });
  assert.equal(other.ok, false);
  assert.equal(other.code, "doc_mismatch");
  assert.equal(other.data?.text, undefined);
});

test("doc_list: limit is clamped to 1..100 and the list comes from /docs/list", async () => {
  const seen = [];
  const ctx = ctxOf(
    (path, init) => (seen.push([path, init.method, JSON.parse(init.body).limit]), reply({ files: [DOC] })),
  );
  const r = await run("doc_list", ctx, { limit: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.data.files.length, 1);
  await run("doc_list", ctx, { limit: 0 });
  await run("doc_list", ctx, { limit: -3 });
  await run("doc_list", ctx, {});
  assert.deepEqual(
    seen,
    [100, 50, 1, 50].map((n) => ["/docs/list", "POST", n]), // each call also names the caller's own folder
  );
});

test("doc_list: the worker did not answer — a reason, not an empty list", async () => {
  const r = await run("doc_list", ctxOf({ ok: false, status: 503, data: null }), {});
  assert.equal(r.ok, false);
});
