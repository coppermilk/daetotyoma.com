// The rest of protocol 2026-07-28 on the MCP server (functions/_lib/mcp-server.mjs): prompt argument completion (completion/complete) —
// periods, limits and video link names; progress of a long command as an SSE stream when the client gave a progressToken and did not
// ask for a task; prompt arguments in the list are the same as in the registry. The go worker is a replaced fetch. Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleTeam, tokenHash } from "../workers/go/src/team.mjs";
import { onRequest as mcp } from "../functions/mcp.js";
import { forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { PROMPTS } from "../functions/_lib/commands.mjs";

const ORIGIN = "https://daetotyoma.com";
const GO = "https://go.test";
const SOCIAL = "https://social.test";
const V = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": V,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const LINKS = [
  { slug: "tiktok/gm2mptz", note: "TikTok · клубника", url: "https://www.tiktok.com/x" },
  { slug: "youtube/ab12cd3", note: "YouTube", url: "https://youtube.com/x" },
  { slug: "telegram", note: "Профиль", url: "https://t.me/x" },
];

let goEnv, env;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const href = String(typeof input === "string" ? input : input.url);
  if (href.startsWith(SOCIAL))
    return new Response('{"message":"Фиды обновлены"}', { headers: { "Content-Type": "application/json" } });
  if (!href.startsWith(GO)) return realFetch(input, init);
  const url = new URL(href);
  if (url.pathname === "/api/links")
    return new Response(JSON.stringify({ generated_at: "x", links: LINKS }), {
      headers: { "Content-Type": "application/json" },
    });
  return handleTeam(
    new Request(url, { method: init.method || "GET", headers: init.headers, body: init.body }),
    goEnv,
    url,
    url.pathname.split("/").filter(Boolean),
  );
};

beforeEach(async () => {
  goEnv = await migratedEnv();
  goEnv.DASHBOARD_PASSWORD = "pw";
  const at = new Date().toISOString();
  await goEnv.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES ('analyst', 'Аналитик', 'worker', 'active', ?1, ?2, ?2)",
  )
    .bind(await tokenHash("dt_analyst"), at)
    .run();
  env = {
    DASHBOARD_PASSWORD: "pw",
    GO_URL: GO,
    SOCIAL_URL: SOCIAL,
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: { fetch: async () => new Response('{"docs":{}}', { headers: { "Content-Type": "application/json" } }) },
  };
  forgetRoles();
});

async function modern(method, params = {}, name) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: "Bearer dt_analyst",
    "MCP-Protocol-Version": V,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
  return mcp({
    request: new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { ...params, _meta: { ...META, ...(params._meta || {}) } },
      }),
    }),
    env,
  });
}

test("prompts: arguments in the list match the registry (name, description, required)", async () => {
  const listed = (await (await modern("prompts/list")).json()).result.prompts;
  for (const p of PROMPTS) {
    const got = listed.find((x) => x.name === p.name);
    assert.deepEqual(
      (got.arguments || []).map((a) => [a.name, a.description, !!a.required]),
      (p.arguments || []).map((a) => [a.name, a.description, !!a.required]),
      p.name,
    );
  }
  const prompt = (
    await (
      await modern("prompts/get", { name: "video_review", arguments: { video: "tiktok/gm2mptz" } }, "video_review")
    ).json()
  ).result;
  assert.match(prompt.messages[0].content.text, /tiktok\/gm2mptz/);
});

test("completion/complete: period and limit by the input prefix, video by video link names (no profiles)", async () => {
  const ask = async (name, arg, value) =>
    (
      await (
        await modern("completion/complete", { ref: { type: "ref/prompt", name }, argument: { name: arg, value } })
      ).json()
    ).result?.completion?.values;
  assert.deepEqual(await ask("weekly_report", "days", "3"), ["30", "365"]);
  assert.deepEqual(await ask("telegram_relink", "limit", ""), ["50", "100", "200"]);
  assert.deepEqual(await ask("video_review", "video", "tik"), ["tiktok/gm2mptz"]);
  assert.deepEqual(
    await ask("video_review", "video", ""),
    ["tiktok/gm2mptz", "youtube/ab12cd3"],
    "the telegram profile is not a video",
  );
});

test("progress: a long command with progressToken answers as a stream — started, done, then the result; without a token, JSON", async () => {
  const res = await modern("tools/call", { name: "refresh", arguments: {}, _meta: { progressToken: "p1" } }, "refresh");
  assert.equal(res.headers.get("content-type")?.split(";")[0], "text/event-stream");
  const events = (await res.text())
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)));
  const progress = events
    .filter((e) => e.method === "notifications/progress")
    .map((e) => [e.params.progressToken, e.params.progress, e.params.total]);
  assert.deepEqual(progress, [
    ["p1", 0, 1],
    ["p1", 1, 1],
  ]);
  assert.match(events.at(-1).result.content[0].text, /Фиды обновлены/);
  const plain = await modern("tools/call", { name: "refresh", arguments: {} }, "refresh");
  assert.equal(plain.headers.get("content-type")?.split(";")[0], "application/json");
  const quick = await modern("tools/call", { name: "team", arguments: {}, _meta: { progressToken: "p2" } }, "team");
  assert.equal(
    quick.headers.get("content-type")?.split(";")[0],
    "application/json",
    "a fast command needs no progress",
  );
});
