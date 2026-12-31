import { test } from "node:test";
import assert from "node:assert/strict";
import { compactJson, nosniffJson, prettyJson } from "../workers/go/src/json-response.mjs";

const shape = async (res) => ({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });

const PRIVATE = { "cache-control": "no-store", "content-type": "application/json; charset=utf-8" };

test("a pretty answer is indented, not cached, 200 by default", async () => {
  assert.deepEqual(await shape(prettyJson({ a: 1 })), { status: 200, headers: PRIVATE, body: '{\n "a": 1\n}' });
});

test("a compact answer keeps the status and has no indentation", async () => {
  assert.deepEqual(await shape(compactJson({ a: 1 }, 403)), { status: 403, headers: PRIVATE, body: '{"a":1}' });
});

test("a nosniff answer adds the header and nothing else", async () => {
  const headers = { ...PRIVATE, "x-content-type-options": "nosniff" };
  assert.deepEqual(await shape(nosniffJson([], 404)), { status: 404, headers, body: "[]" });
});
