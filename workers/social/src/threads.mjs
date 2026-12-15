// Threads sign-in for autoposting: Threads has its own OAuth and tokens, the Meta sign-in from Instagram does not fit it.
// A short token (an hour) is exchanged at once for a long one (60 days); the long one is extended for another 60 days
// while it has not expired and is over a day old — every publication and the worker's nightly run extend it. The worker
// does not read the Threads feed: the sign-in is needed only for publishing.
// Pure functions: network via fetchImpl, saving the token via save (index.mjs puts it in KV THREADS_KEY).
// A refusal is a code with parameters (shared/refusal.mjs): Refused; the phrase is in the catalog of refusals, area threads.
import { Refused } from "../../../shared/refusal.mjs";

export const THREADS_KEY = "threads:tokens";
export const THREADS_SCOPES = ["threads_basic", "threads_content_publish"];
export const THREADS_GRAPH = "https://graph.threads.net";
const AUTHORIZE = "https://threads.net/oauth/authorize";
const DAY = 86_400_000;
const REFRESH_LEFT = 30 * DAY; // extend when less than this is left
const REFRESH_AGE = DAY; // Threads extends only a token older than a day

/** Whether both Threads app keys are set in the worker: without them the sign-in cannot start. */
export const threadsConfigured = (env) => !!(env.THREADS_APP_ID && env.THREADS_APP_SECRET);

export function threadsAuthorizeUrl(env, redirect, state) {
  return `${AUTHORIZE}?${new URLSearchParams({ client_id: env.THREADS_APP_ID, redirect_uri: redirect, scope: THREADS_SCOPES.join(","), response_type: "code", state })}`;
}

/** Steps of the login: the code of the refusal when Threads named the reason (its words are a parameter) and when only the
 *  status of the answer came. */
const STEP = {
  exchange: ["threads.code_exchange_failed", "threads.code_exchange_status"],
  long_token: ["threads.long_token_failed", "threads.long_token_status"],
  account: ["threads.account_failed", "threads.account_status"],
  refresh: ["threads.refresh_failed", "threads.refresh_status"],
};
async function ask(fetchImpl, step, url, init) {
  const res = await fetchImpl(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const message = data.error?.message || data.error_message || data.error_description;
    throw message
      ? new Refused(step[0], { message: String(message).slice(0, 300) })
      : new Refused(step[1], { status: res.status });
  }
  return data;
}
const expiry = (r, now) => now + (Number(r.expires_in) || 60 * 86_400) * 1000;

/**
 * Sign-in code → long token and account: { access_token, user_id, username, expires_at, obtained_at, updated_at }.
 * The account id is taken as a string from /me: in the code exchange response it is a number longer than JSON holds
 * without losing digits.
 */
export async function threadsExchange(env, redirect, code, { fetchImpl = fetch, now = Date.now() } = {}) {
  const short = await ask(fetchImpl, STEP.exchange, `${THREADS_GRAPH}/oauth/access_token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.THREADS_APP_ID,
      client_secret: env.THREADS_APP_SECRET,
      grant_type: "authorization_code",
      redirect_uri: redirect,
      code,
    }),
  });
  if (!short.access_token) throw new Refused("threads.no_token");
  const long = await ask(
    fetchImpl,
    STEP.long_token,
    `${THREADS_GRAPH}/access_token?${new URLSearchParams({ grant_type: "th_exchange_token", client_secret: env.THREADS_APP_SECRET, access_token: short.access_token })}`,
  );
  if (!long.access_token) throw new Refused("threads.no_long_token");
  const me = await ask(
    fetchImpl,
    STEP.account,
    `${THREADS_GRAPH}/v1.0/me?${new URLSearchParams({ fields: "id,username", access_token: long.access_token })}`,
  );
  if (!me.id) throw new Refused("threads.no_account");
  return {
    access_token: long.access_token,
    user_id: String(me.id),
    username: me.username || null,
    expires_at: expiry(long, now),
    obtained_at: now,
    updated_at: new Date(now).toISOString(),
  };
}

/**
 * A token fit for a request: extended if it is time. Expired — a coded refusal (sign in again). A failed extension does
 * not stop the work while the token is alive: we try again next time.
 */
export async function threadsRefreshIfNeeded(
  tokens,
  { fetchImpl = fetch, now = Date.now(), save = async () => {} } = {},
) {
  if (tokens.expires_at <= now) throw new Refused("threads.login_expired");
  if (tokens.expires_at - now > REFRESH_LEFT || now - tokens.obtained_at < REFRESH_AGE) return tokens;
  try {
    const r = await ask(
      fetchImpl,
      STEP.refresh,
      `${THREADS_GRAPH}/refresh_access_token?${new URLSearchParams({ grant_type: "th_refresh_token", access_token: tokens.access_token })}`,
    );
    if (!r.access_token) return tokens;
    const fresh = {
      ...tokens,
      access_token: r.access_token,
      expires_at: expiry(r, now),
      obtained_at: now,
      updated_at: new Date(now).toISOString(),
    };
    await save(fresh);
    return fresh;
  } catch {
    return tokens;
  }
}
