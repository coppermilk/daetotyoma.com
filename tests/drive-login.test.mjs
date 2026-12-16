// The team documents' own Google sign-in (/login/drive, task 720): scope, KV key, callback, and that the YouTube sign-in is untouched.
// The worker runs whole, Google is a fetch stub. Run: npm test.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import docsPhrases from "../shared/phrases/ru/refusals/docs.mjs";
import { allowJsonImports } from "./setup/json-imports.mjs";

allowJsonImports();
const { default: social, internalFetch: internal } = await import("../workers/social/src/index.mjs");
const { DRIVE_FILE, DOCS_TOKENS_KEY } = await import("../workers/social/src/docs.mjs");

const SOCIAL = "https://social.daetotyoma.com";
const YT_LOGIN_SCOPES = ["youtube.readonly", "yt-analytics.readonly"].map(
  (s) => `https://www.googleapis.com/auth/${s}`,
);
const ctx = { waitUntil: () => {} };
const kv = (seed = {}) => {
  const data = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    data,
    get: async (k, type) => (data.has(k) ? (type === "json" ? JSON.parse(data.get(k)) : data.get(k)) : null),
    put: async (k, v) => void data.set(k, String(v)),
    delete: async (k) => void data.delete(k),
    list: async () => ({ keys: [...data.keys()].map((name) => ({ name })), list_complete: true }),
  };
};
const env = (seed) => ({
  DASHBOARD_PASSWORD: "secret",
  YOUTUBE_CLIENT_ID: "cid",
  YOUTUBE_CLIENT_SECRET: "csecret",
  SOCIAL: kv(seed),
});
const stored = (e, key) => JSON.parse(e.SOCIAL.data.get(key) ?? "null");
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Start a login through the internal entry, the way the site's admin does. */
async function start(e, network, query = "") {
  const res = await internal(
    new Request(`${SOCIAL}/login/start`, { method: "POST", body: JSON.stringify({ network, query }) }),
    e,
    ctx,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  return { url: new URL(body.location), state: body.state };
}

test("/login/drive: only drive.file, no granted rights mixed in, refresh token asked", async () => {
  const { url, state } = await start(env(), "drive");
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("scope"), DRIVE_FILE);
  assert.equal(url.searchParams.get("include_granted_scopes"), "false");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("redirect_uri"), `${SOCIAL}/callback/drive`);
  assert.match(state, /^drive\.[a-f0-9]{32}$/);
});

test("/login/youtube?drive=1 asks for YouTube and drive.readonly, never drive.file", async () => {
  const { url } = await start(env(), "youtube", "?drive=1");
  const scopes = url.searchParams.get("scope").split(" ");
  assert.ok(scopes.includes("https://www.googleapis.com/auth/drive.readonly"));
  assert.ok(!scopes.includes(DRIVE_FILE));
  for (const s of YT_LOGIN_SCOPES) assert.ok(scopes.includes(s), s);
});

test("/callback/drive: the token goes to drive:tokens with refresh and scope; youtube:tokens is not touched", async () => {
  const youtube = { access_token: "yt-access", refresh_token: "yt-refresh", scope: "yt", expires_at: 1 };
  const e = env({ "youtube:tokens": youtube });
  const { state } = await start(e, "drive");
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), new URLSearchParams(init.body)]);
    return Response.json({
      access_token: "dr-access",
      refresh_token: "dr-refresh",
      expires_in: 3600,
      scope: DRIVE_FILE,
    });
  };
  const res = await social.fetch(
    new Request(`${SOCIAL}/callback/drive?code=abc&state=${state}`, { headers: { cookie: `social_state=${state}` } }),
    e,
    ctx,
  );
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes(docsPhrases.login_granted));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].get("redirect_uri"), `${SOCIAL}/callback/drive`);
  const saved = stored(e, DOCS_TOKENS_KEY);
  assert.equal(DOCS_TOKENS_KEY, "drive:tokens");
  assert.deepEqual([saved.access_token, saved.refresh_token, saved.scope], ["dr-access", "dr-refresh", DRIVE_FILE]);
  assert.ok(saved.expires_at > Date.now());
  assert.deepEqual(stored(e, "youtube:tokens"), youtube, "the YouTube sign-in is exactly as it was");
});

test("/callback/drive: no refresh token — refused, nothing saved; a foreign state — refused", async () => {
  const e = env();
  const { state } = await start(e, "drive");
  globalThis.fetch = async () => Response.json({ access_token: "a", expires_in: 3600, scope: DRIVE_FILE });
  const res = await social.fetch(
    new Request(`${SOCIAL}/callback/drive?code=abc&state=${state}`, { headers: { cookie: `social_state=${state}` } }),
    e,
    ctx,
  );
  assert.equal(res.status, 500);
  assert.equal(stored(e, DOCS_TOKENS_KEY), null);
  const stale = await social.fetch(
    new Request(`${SOCIAL}/callback/drive?code=abc&state=drive.x`, { headers: { cookie: `social_state=youtube.y` } }),
    e,
    ctx,
  );
  assert.equal(stale.status, 400);
});

test("/callback/drive: Google answered without drive.file — the page says the right is missing", async () => {
  const e = env();
  const { state } = await start(e, "drive");
  globalThis.fetch = async () =>
    Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: "openid" });
  const res = await social.fetch(
    new Request(`${SOCIAL}/callback/drive?code=abc&state=${state}`, { headers: { cookie: `social_state=${state}` } }),
    e,
    ctx,
  );
  assert.ok((await res.text()).includes(docsPhrases.login_missing));
});

test("doc_put takes the drive:tokens sign-in, ignores youtube:tokens, and refreshes into drive:tokens", async () => {
  const youtube = {
    access_token: "yt-access",
    refresh_token: "yt-refresh",
    scope: `${DRIVE_FILE}`,
    expires_at: Date.now() + 3_600_000,
  };
  const expired = { access_token: "old", refresh_token: "dr-refresh", scope: DRIVE_FILE, expires_at: 1 };
  const e = env({ "youtube:tokens": youtube, [DOCS_TOKENS_KEY]: expired });
  const bearers = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u === "https://oauth2.googleapis.com/token")
      return Response.json({ access_token: "fresh", expires_in: 3600, scope: DRIVE_FILE });
    bearers.push(init.headers?.Authorization);
    if (u.includes("/upload/"))
      return Response.json({ id: "FileId1234567890", name: "a.md", mimeType: "text/markdown" });
    return Response.json({ id: "FolderId1234567890" });
  };
  const res = await internal(
    new Request(`${SOCIAL}/docs/put`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "a", text: "x", note_id: 720 }),
    }),
    e,
    ctx,
  );
  assert.equal(res.status, 201);
  assert.ok(bearers.length >= 2 && bearers.every((b) => b === "Bearer fresh"), JSON.stringify(bearers));
  assert.equal(stored(e, DOCS_TOKENS_KEY).access_token, "fresh");
  assert.equal(stored(e, DOCS_TOKENS_KEY).refresh_token, "dr-refresh");
  assert.deepEqual(stored(e, "youtube:tokens"), youtube);
});

test("docs without the drive sign-in: not connected, even if YouTube is signed in with drive.file", async () => {
  const e = env({
    "youtube:tokens": { access_token: "a", refresh_token: "r", scope: DRIVE_FILE, expires_at: Date.now() + 3_600_000 },
  });
  const res = await internal(
    new Request(`${SOCIAL}/docs/list`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
    e,
    ctx,
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "docs.google_not_connected");
});
