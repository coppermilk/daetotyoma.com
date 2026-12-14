// Вход Threads для автопостинга (№427, PR B): у Threads свой OAuth и свои токены, вход Meta от Instagram к нему не подходит.
// Короткий токен (час) сразу меняется на долгий (60 дней); долгий продлевается ещё на 60 дней, пока не истёк и ему больше суток, —
// продлевает каждая публикация и ночной запуск воркера. Ленту Threads воркер не читает: вход нужен только публикации.
// Чистые функции: сеть — через fetchImpl, запись токена — через save (index.mjs кладёт его в KV THREADS_KEY).
// A refusal is a code with parameters (shared/refusal.mjs): Refused; the phrase is in the catalog of refusals, area threads.
import { Refused } from "../../../shared/refusal.mjs";

export const THREADS_KEY = "threads:tokens";
export const THREADS_SCOPES = ["threads_basic", "threads_content_publish"];
export const THREADS_GRAPH = "https://graph.threads.net";
const AUTHORIZE = "https://threads.net/oauth/authorize";
const DAY = 86_400_000;
const REFRESH_LEFT = 30 * DAY; // продлеваем, когда до конца меньше
const REFRESH_AGE = DAY; // Threads продлевает только токен старше суток

/** Заведены ли в воркере ключи приложения Threads (оба): без них вход не начать. */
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
 * Код входа → долгий токен и аккаунт: { access_token, user_id, username, expires_at, obtained_at, updated_at }.
 * id аккаунта берём строкой из /me: в ответе обмена кода он числом длиннее, чем JSON держит без потери цифр.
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
 * Токен, годный для запроса: продлённый, если пора. Истёк — отказ кодом (войти заново). Сбой продления не мешает работе,
 * пока токен жив: попробуем в следующий раз.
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
