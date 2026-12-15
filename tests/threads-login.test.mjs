// Threads sign-in for autopost: the sign-in address, exchanging the code for a long-lived token, renewal. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  threadsConfigured,
  threadsAuthorizeUrl,
  threadsExchange,
  threadsRefreshIfNeeded,
  THREADS_SCOPES,
} from "../workers/social/src/threads.mjs";

const ENV = { THREADS_APP_ID: "app-1", THREADS_APP_SECRET: "shh" };
const REDIRECT = "https://social.example/callback/threads";
const NOW = Date.parse("2026-12-02T12:00:00Z");
const DAY = 86_400_000;
/** A fake network: routes — [[address piece, answer]], calls — what was asked. */
function net(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push([String(url), init]);
    const hit = routes.find(([part]) => String(url).includes(part));
    if (!hit) throw new Error(`no answer for ${url}`);
    return hit[1]();
  };
  return { fetchImpl, calls };
}

test("app keys: sign-in starts only with both", () => {
  assert.equal(threadsConfigured(ENV), true);
  assert.equal(threadsConfigured({ THREADS_APP_ID: "app-1" }), false);
  assert.equal(threadsConfigured({}), false);
});

test("sign-in address: the app, the worker's redirect address, read and publish rights, state", () => {
  const url = new URL(threadsAuthorizeUrl(ENV, REDIRECT, "threads.abc"));
  assert.equal(url.origin + url.pathname, "https://threads.net/oauth/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: "app-1",
    redirect_uri: REDIRECT,
    scope: "threads_basic,threads_content_publish",
    response_type: "code",
    state: "threads.abc",
  });
  assert.ok(THREADS_SCOPES.includes("threads_content_publish"));
  assert.ok(!url.href.includes("shh"), "the app secret does not get into the sign-in address");
});

test("code exchange: a short token → a long one for 60 days, the account as a string from /me", async () => {
  const { fetchImpl, calls } = net([
    ["/oauth/access_token", () => Response.json({ access_token: "SHORT", user_id: 17841400000000000 })],
    ["/access_token?", () => Response.json({ access_token: "LONG", token_type: "bearer", expires_in: 5_184_000 })],
    ["/v1.0/me?", () => Response.json({ id: "17841400000000001", username: "da_eto_tyoma" })],
  ]);
  const t = await threadsExchange(ENV, REDIRECT, "CODE", { fetchImpl, now: NOW });
  assert.deepEqual(t, {
    access_token: "LONG",
    user_id: "17841400000000001",
    username: "da_eto_tyoma",
    expires_at: NOW + 60 * DAY,
    obtained_at: NOW,
    updated_at: "2026-12-02T12:00:00.000Z",
  });
  const first = Object.fromEntries(calls[0][1].body);
  assert.deepEqual(
    [calls[0][1].method, first.grant_type, first.code, first.redirect_uri, first.client_secret],
    ["POST", "authorization_code", "CODE", REDIRECT, "shh"],
  );
  assert.ok(calls[1][0].includes("grant_type=th_exchange_token") && calls[1][0].includes("access_token=SHORT"));
  assert.ok(calls[2][0].includes("access_token=LONG"), "the account is asked with the long token");
});

test("code exchange: a network refusal is an error in its words; no long token, no sign-in", async () => {
  const refused = net([
    [
      "/oauth/access_token",
      () => Response.json({ error_type: "OAuthException", error_message: "Invalid code" }, { status: 400 }),
    ],
  ]);
  await assert.rejects(threadsExchange(ENV, REDIRECT, "BAD", { fetchImpl: refused.fetchImpl, now: NOW }), {
    code: "threads.code_exchange_failed",
    params: { message: "Invalid code" },
  });
  const noLong = net([
    ["/oauth/access_token", () => Response.json({ access_token: "SHORT" })],
    ["/access_token?", () => Response.json({ error: { message: "secret mismatch" } }, { status: 400 })],
  ]);
  await assert.rejects(threadsExchange(ENV, REDIRECT, "CODE", { fetchImpl: noLong.fetchImpl, now: NOW }), {
    code: "threads.long_token_failed",
    params: { message: "secret mismatch" },
  });
});

test("refresh: a fresh token is left alone; under 30 days left — 60 more and a save; younger than a day — too early", async () => {
  const token = (left, age) => ({
    access_token: "OLD",
    user_id: "1",
    username: "da_eto_tyoma",
    expires_at: NOW + left * DAY,
    obtained_at: NOW - age * DAY,
  });
  const { fetchImpl, calls } = net([
    ["/refresh_access_token", () => Response.json({ access_token: "NEW", expires_in: 5_184_000 })],
  ]);
  const saved = [];
  const opts = {
    fetchImpl,
    now: NOW,
    save: async (t) => {
      saved.push(t);
    },
  };
  assert.equal((await threadsRefreshIfNeeded(token(45, 15), opts)).access_token, "OLD");
  assert.equal((await threadsRefreshIfNeeded(token(20, 0.5), opts)).access_token, "OLD");
  assert.equal(calls.length, 0);
  const fresh = await threadsRefreshIfNeeded(token(20, 40), opts);
  assert.deepEqual(
    [fresh.access_token, fresh.expires_at, fresh.obtained_at, fresh.user_id],
    ["NEW", NOW + 60 * DAY, NOW, "1"],
  );
  assert.deepEqual(saved, [fresh]);
  assert.ok(calls[0][0].includes("grant_type=th_refresh_token") && calls[0][0].includes("access_token=OLD"));
});

test("refresh: a network failure does not stop work while the token lives; an expired one — «sign in again»", async () => {
  const down = net([["/refresh_access_token", () => Response.json({ error: { message: "boom" } }, { status: 500 })]]);
  const live = { access_token: "OLD", expires_at: NOW + 5 * DAY, obtained_at: NOW - 55 * DAY };
  assert.equal(await threadsRefreshIfNeeded(live, { fetchImpl: down.fetchImpl, now: NOW }), live);
  await assert.rejects(
    threadsRefreshIfNeeded({ ...live, expires_at: NOW - 1 }, { fetchImpl: down.fetchImpl, now: NOW }),
    { code: "threads.login_expired" },
  );
});
