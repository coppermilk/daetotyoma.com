// Воркер social.daetotyoma.com: вход через TikTok, Instagram и Pinterest, хранение токенов в KV, ежедневное
// продление и свежие ленты для сборки сайта: /login/<platform>, /callback/<platform>, /<platform>/feed.json, /status.
// Секреты — только в секретах воркера (wrangler secret), см. README.md рядом.

import { normalizeInstagram, normalizePinterest } from "./lib.mjs";

const PLATFORMS = ["tiktok", "instagram", "pinterest"];
const TT_TOKEN = "https://open.tiktokapis.com/v2/oauth/token/";
const TT_API = "https://open.tiktokapis.com/v2";
const TT_SCOPES = ["user.info.basic", "user.info.stats", "video.list"];
const TT_VIDEO_FIELDS = "id,title,video_description,create_time,cover_image_url,share_url,embed_link,duration,width,height,view_count,like_count,comment_count,share_count";
const TT_USER_FIELDS = "open_id,display_name,avatar_url,follower_count,likes_count,video_count";
const TT_MAX_PAGES = 50; // по 20 роликов, до 1000
const IG_GRAPH = "https://graph.facebook.com";
const IG_VERSION = "v27.0";
const IG_SCOPES = ["instagram_basic", "instagram_manage_insights"]; // права в конфигурации Unified login (нужен и business_management)
const IG_MEDIA_FIELDS = "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
const IG_MAX_MEDIA = 200;      // сколько постов забирать
const IG_MAX_INSIGHTS = 100; // у скольких свежих роликов спрашивать просмотры (пакетами по 50, один запрос на пакет)
const PIN_API = "https://api.pinterest.com/v5";
const PIN_SCOPES = ["user_accounts:read", "boards:read", "pins:read"];
const PIN_MAX_BOARDS = 25;
const PIN_MAX_PINS = 50;
const DAY = 86_400_000;

const siteUrl = (env) => (env.SITE_URL || "https://daetotyoma.com").replace(/\/$/, "");
const selfUrl = (env, request) => (env.SELF_URL || new URL(request.url).origin).replace(/\/$/, "");
const redirectUri = (env, request, platform) => `${selfUrl(env, request)}/callback/${platform}`;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (status, title, text, env) =>
  new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><body style="font:18px/1.55 system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 20px;color:#18181b">
<h1 style="font-size:28px">${esc(title)}</h1><p>${text}</p><p><a href="${esc(siteUrl(env))}/">На сайт</a></p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": "social_state=; Path=/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax" } },
  );

const kvGet = (env, key) => env.SOCIAL.get(key, "json");
const kvPut = (env, key, value) => env.SOCIAL.put(key, JSON.stringify(value));
const setStatus = (env, platform, status) => kvPut(env, `${platform}:status`, { at: new Date().toISOString(), ...status });

async function fetchJson(url, init = {}) {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || data.error_description || data.message || data.error || res.status;
    throw new Error(`${new URL(url).pathname}: ${msg}`);
  }
  return data;
}

// ---------- TikTok (Login Kit + Display API v2) ----------

function ttAuthorizeUrl(env, request, state) {
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.search = new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, scope: TT_SCOPES.join(","), response_type: "code", redirect_uri: redirectUri(env, request, "tiktok"), state }).toString();
  return url.toString();
}

async function ttToken(env, params) {
  const res = await fetch(TT_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, client_secret: env.TIKTOK_CLIENT_SECRET, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || !data.access_token) {
    const hint = data.error === "invalid_client" ? " Проверьте, что TIKTOK_CLIENT_KEY и TIKTOK_CLIENT_SECRET из одного окружения приложения TikTok (Sandbox или Production)." : "";
    throw new Error(`TikTok token: ${data.error || res.status} ${data.error_description || ""}`.trim() + hint);
  }
  const now = Date.now();
  return {
    access_token: data.access_token,
    expires_at: now + (data.expires_in || 86400) * 1000,
    refresh_token: data.refresh_token,
    refresh_expires_at: now + (data.refresh_expires_in || 365 * 86400) * 1000,
    open_id: data.open_id,
    scope: data.scope || "",
    updated_at: new Date(now).toISOString(),
  };
}

const ttExchange = (env, request, code) => ttToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri(env, request, "tiktok") });

// Access-токен живёт сутки; refresh-токен (год) TikTok меняет при каждом продлении и старый сразу отзывает — сохраняем сразу.
async function ttRefreshIfNeeded(env, tokens) {
  const now = Date.now();
  if (tokens.expires_at - now > 3_600_000) return tokens;
  if (!tokens.refresh_token || (tokens.refresh_expires_at && tokens.refresh_expires_at <= now)) throw new Error("Токен TikTok истёк: откройте /login/tiktok ещё раз");
  const fresh = await ttToken(env, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  await kvPut(env, "tiktok:tokens", fresh);
  return fresh;
}

async function ttApi(url, token, body) {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.error?.code && data.error.code !== "ok")) throw new Error(`TikTok API ${new URL(url).pathname}: ${res.status} ${data.error?.code || ""} ${data.error?.message || ""}`.trim());
  return data.data || {};
}

// Лента в «сыром» виде Display API — в этом формате её ждёт сборка сайта (scripts/fetch-tiktok.mjs → buildData)
async function ttFeed(token) {
  const videos = [];
  let cursor;
  for (let page = 0; page < TT_MAX_PAGES; page++) {
    const data = await ttApi(`${TT_API}/video/list/?fields=${TT_VIDEO_FIELDS}`, token, { max_count: 20, ...(cursor ? { cursor } : {}) });
    videos.push(...(data.videos || []));
    if (!data.has_more || !data.cursor) break;
    cursor = data.cursor;
  }
  const { user } = await ttApi(`${TT_API}/user/info/?fields=${TT_USER_FIELDS}`, token);
  return { fetched_at: new Date().toISOString(), user: user || null, videos };
}

// ---------- Instagram (Instagram API with Unified login) ----------
// С конца октября 2026 новые приложения Meta получают только Unified login: вход через диалог Facebook Login for
// Business с конфигурацией (config_id), можно войти и логином Instagram. Конфигурация выдаёт системный токен
// (business integration system user) без срока действия; запросы идут на graph.facebook.com с явным id аккаунта.

const IG_METRICS = "views,likes,comments,shares,saved";

const igUrl = (path, params) => `${IG_GRAPH}/${IG_VERSION}/${path}?${new URLSearchParams(params)}`;

// appsecret_proof: HMAC-SHA256 токена ключом App secret — Meta принимает его всегда и требует, если в приложении
// включено «Require app secret».
async function igProof(env, token) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.INSTAGRAM_APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const igAuth = async (env, token) => ({ access_token: token, appsecret_proof: await igProof(env, token) });

function igAuthorizeUrl(env, request, state) {
  const url = new URL("https://www.facebook.com/dialog/oauth");
  const params = { client_id: env.INSTAGRAM_APP_ID, redirect_uri: redirectUri(env, request, "instagram"), response_type: "code", state, prompt: "login" };
  // config_id задаёт права и активы (аккаунт Instagram); без него — обычный вход Facebook со списком прав
  if (env.INSTAGRAM_CONFIG_ID) Object.assign(params, { config_id: env.INSTAGRAM_CONFIG_ID, override_default_response_type: "true" });
  else params.scope = IG_SCOPES.join(",");
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}

// Токен пользователя (если конфигурация выдаёт его вместо системного) меняем на длинный, 60 дней
async function igLongLived(env, token) {
  const r = await fetchJson(igUrl("oauth/access_token", { grant_type: "fb_exchange_token", client_id: env.INSTAGRAM_APP_ID, client_secret: env.INSTAGRAM_APP_SECRET, fb_exchange_token: token }));
  return { access_token: r.access_token, expires_at: r.expires_in ? Date.now() + r.expires_in * 1000 : null };
}

// Какой аккаунт Instagram выдан токену: сначала права с привязкой к активам (debug_token → granular_scopes),
// потом связанные с бизнес-портфолио и со страницами аккаунты. Первый, что отвечает на запрос профиля, — наш.
async function igDiscoverAccount(env, token) {
  const auth = await igAuth(env, token);
  const ids = [];
  const tried = [];
  const attempt = async (label, fn) => {
    try {
      ids.push(...(await fn()).filter(Boolean).map(String));
    } catch (err) {
      tried.push(`${label}: ${err.message}`);
    }
  };
  let diag = "";
  if (env.INSTAGRAM_USER_ID) ids.push(String(env.INSTAGRAM_USER_ID));
  await attempt("me/assigned_instagram_accounts", async () => ((await fetchJson(igUrl("me/assigned_instagram_accounts", { fields: "id", ...auth }))).data || []).map((a) => a.id));
  await attempt("debug_token", async () => {
    const d = (await fetchJson(igUrl("debug_token", { input_token: token, access_token: `${env.INSTAGRAM_APP_ID}|${env.INSTAGRAM_APP_SECRET}` }))).data || {};
    const granular = d.granular_scopes || [];
    diag = `токен ${d.type || "?"}, права: ${(d.scopes || []).join(",") || "нет"}, активы: ${granular.map((g) => `${g.scope}×${(g.target_ids || []).length}`).join(",") || "нет"}`;
    return granular.filter((g) => String(g.scope).startsWith("instagram_")).flatMap((g) => g.target_ids || []);
  });
  if (!ids.length) {
    await attempt("me/accounts", async () => ((await fetchJson(igUrl("me/accounts", { fields: "instagram_business_account{id}", ...auth }))).data || []).map((p) => p.instagram_business_account?.id));
  }
  if (!ids.length) {
    await attempt("business", async () => {
      const me = await fetchJson(igUrl("me", { fields: "client_business_id", ...auth }));
      if (!me.client_business_id) return [];
      const found = [];
      for (const edge of ["owned_instagram_accounts", "instagram_accounts"]) {
        try {
          found.push(...((await fetchJson(igUrl(`${me.client_business_id}/${edge}`, { fields: "id", ...auth }))).data || []).map((a) => a.id));
        } catch (err) {
          tried.push(`${edge}: ${err.message}`);
        }
        if (found.length) break;
      }
      return found;
    });
  }
  for (const id of [...new Set(ids)]) {
    try {
      const user = await fetchJson(igUrl(id, { fields: "id,username", ...auth }));
      if (user.id) return String(user.id);
    } catch (err) {
      tried.push(`${id}: ${err.message}`);
    }
  }
  throw new Error(`Не нашёл аккаунт Instagram в выданном доступе (${[diag, ...tried].filter(Boolean).join("; ") || "аккаунт не выбран"}). Войдите ещё раз и отметьте аккаунт Instagram; он должен быть в бизнес-портфолио приложения`);
}

async function igExchange(env, request, code) {
  const r = await fetchJson(igUrl("oauth/access_token", { client_id: env.INSTAGRAM_APP_ID, client_secret: env.INSTAGRAM_APP_SECRET, redirect_uri: redirectUri(env, request, "instagram"), code }));
  const now = Date.now();
  let token = { access_token: r.access_token, expires_at: r.expires_in ? now + r.expires_in * 1000 : null };
  if (token.expires_at && token.expires_at - now < 7 * DAY) {
    try {
      token = await igLongLived(env, token.access_token);
    } catch (err) {
      // остаётся короткий токен: ночная синхронизация попросит войти снова, когда он истечёт
    }
  }
  const user_id = await igDiscoverAccount(env, token.access_token);
  return { ...token, obtained_at: now, user_id, login: "unified", updated_at: new Date(now).toISOString() };
}

// Системный токен Unified login не истекает (expires_at: null). Токен пользователя продлеваем, когда до конца меньше 30 дней.
async function igRefreshIfNeeded(env, tokens) {
  const now = Date.now();
  if (!tokens.expires_at || tokens.expires_at - now > 30 * DAY) return tokens;
  if (tokens.expires_at <= now) throw new Error("Токен Instagram истёк: откройте /login/instagram ещё раз");
  try {
    const fresh = { ...tokens, ...(await igLongLived(env, tokens.access_token)), obtained_at: now, updated_at: new Date(now).toISOString() };
    await kvPut(env, "instagram:tokens", fresh);
    return fresh;
  } catch (err) {
    return tokens;
  }
}

// Просмотры есть только в insights: спрашиваем пакетным запросом Graph API (до 50 роликов в одном запросе)
async function igInsights(auth, videos) {
  const out = {};
  for (let i = 0; i < videos.length; i += 50) {
    const chunk = videos.slice(i, i + 50);
    let res = [];
    try {
      res = await fetchJson(`${IG_GRAPH}/${IG_VERSION}/`, {
        method: "POST",
        body: new URLSearchParams({ ...auth, include_headers: "false", batch: JSON.stringify(chunk.map((m) => ({ method: "GET", relative_url: `${m.id}/insights?metric=${IG_METRICS}` }))) }),
      });
    } catch (err) {
      res = [];
    }
    chunk.forEach((m, k) => {
      let data = [];
      try {
        if (res[k]?.code === 200) data = JSON.parse(res[k].body).data || [];
      } catch (err) {
        data = [];
      }
      out[m.id] = Object.fromEntries(data.map((d) => [d.name, d.values?.[0]?.value ?? d.total_value?.value ?? null]));
    });
  }
  return out;
}

async function igFeed(env, tokens) {
  const auth = await igAuth(env, tokens.access_token);
  const id = tokens.user_id;
  const user = await fetchJson(igUrl(id, { fields: "id,username,name,followers_count,media_count", ...auth }));
  const media = [];
  let next = igUrl(`${id}/media`, { fields: IG_MEDIA_FIELDS, limit: "50", ...auth });
  while (next && media.length < IG_MAX_MEDIA) {
    const pageData = await fetchJson(next);
    media.push(...(pageData.data || []));
    next = pageData.paging?.next || null;
    if (next) {
      const u = new URL(next);
      for (const [k, v] of Object.entries(auth)) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
      next = u.toString();
    }
  }
  const insights = await igInsights(auth, media.filter((m) => m.media_type === "VIDEO").slice(0, IG_MAX_INSIGHTS));
  return normalizeInstagram(user, media, insights);
}

// ---------- Pinterest (API v5) ----------

function pinAuthorizeUrl(env, request, state) {
  const url = new URL("https://www.pinterest.com/oauth/");
  url.search = new URLSearchParams({ client_id: env.PINTEREST_APP_ID, redirect_uri: redirectUri(env, request, "pinterest"), response_type: "code", scope: PIN_SCOPES.join(","), state }).toString();
  return url.toString();
}

async function pinToken(env, params) {
  const basic = btoa(`${env.PINTEREST_APP_ID}:${env.PINTEREST_APP_SECRET}`);
  const r = await fetchJson(`${PIN_API}/oauth/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const now = Date.now();
  return {
    access_token: r.access_token,
    expires_at: now + (r.expires_in || 30 * 86400) * 1000,
    refresh_token: r.refresh_token || params.refresh_token || null,
    refresh_expires_at: r.refresh_token_expires_in ? now + r.refresh_token_expires_in * 1000 : null,
    updated_at: new Date(now).toISOString(),
  };
}

const pinExchange = (env, request, code) => pinToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri(env, request, "pinterest") });

// Access-токен живёт 30 дней: продлеваем, когда осталось меньше 7; refresh-токен живёт год — потом снова /login/pinterest.
async function pinRefreshIfNeeded(env, tokens) {
  const now = Date.now();
  if (tokens.expires_at - now > 7 * DAY) return tokens;
  if (!tokens.refresh_token || (tokens.refresh_expires_at && tokens.refresh_expires_at <= now)) throw new Error("Токен Pinterest истёк: откройте /login/pinterest ещё раз");
  const fresh = await pinToken(env, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, scope: PIN_SCOPES.join(",") });
  if (!fresh.refresh_expires_at) fresh.refresh_expires_at = tokens.refresh_expires_at;
  await kvPut(env, "pinterest:tokens", fresh);
  return fresh;
}

async function pinFeed(token) {
  const get = (path, params = {}) => fetchJson(`${PIN_API}/${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });
  const user = await get("user_account");
  const boards = (await get("boards", { page_size: String(PIN_MAX_BOARDS) })).items || [];
  const pinsByBoard = {};
  for (const b of boards.slice(0, PIN_MAX_BOARDS)) {
    pinsByBoard[b.id] = (await get(`boards/${b.id}/pins`, { page_size: String(PIN_MAX_PINS) })).items || [];
  }
  return normalizePinterest(user, boards, pinsByBoard);
}

// ---------- общее ----------

const adapters = {
  tiktok: { authorizeUrl: ttAuthorizeUrl, exchange: ttExchange, refresh: ttRefreshIfNeeded, feed: (t) => ttFeed(t.access_token), owner: (t) => t.open_id, scopeOk: (t) => t.scope.includes("video.list") },
  instagram: { authorizeUrl: igAuthorizeUrl, exchange: igExchange, refresh: igRefreshIfNeeded, feed: (t, env) => igFeed(env, t), owner: (t) => t.user_id, scopeOk: () => true },
  pinterest: { authorizeUrl: pinAuthorizeUrl, exchange: pinExchange, refresh: pinRefreshIfNeeded, feed: (t) => pinFeed(t.access_token), owner: async (t) => (await pinFeed(t.access_token)).user?.username || "pinterest", scopeOk: () => true },
};
const feedCount = (feed) => feed.items?.length ?? feed.videos?.length ?? (feed.boards || []).reduce((s, b) => s + b.pins.length, 0);
const PLATFORM_NAME = { tiktok: "TikTok", instagram: "Instagram", pinterest: "Pinterest" };

async function syncPlatform(env, platform, source) {
  const adapter = adapters[platform];
  let tokens = await kvGet(env, `${platform}:tokens`);
  if (!tokens) return { ok: false, source, error: `Не подключено: откройте /login/${platform}` };
  try {
    tokens = await adapter.refresh(env, tokens);
    const feed = await adapter.feed(tokens, env);
    await kvPut(env, `${platform}:feed`, feed);
    const status = { ok: true, source, items: feedCount(feed) };
    await setStatus(env, platform, status);
    return status;
  } catch (err) {
    const status = { ok: false, source, error: err.message };
    await setStatus(env, platform, status);
    return status;
  }
}

async function triggerDeploy(env, title) {
  if (!env.DEPLOY_HOOK_URL) return false;
  try {
    const res = await fetch(env.DEPLOY_HOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trigger_title: title }) });
    return res.ok;
  } catch {
    return false;
  }
}

async function handleLogin(env, request, platform) {
  const adapter = adapters[platform];
  const state = `${platform}.${crypto.randomUUID().replace(/-/g, "")}`;
  return new Response(null, {
    status: 302,
    headers: {
      Location: adapter.authorizeUrl(env, request, state),
      "Set-Cookie": `social_state=${state}; Path=/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}

async function handleCallback(env, request, platform, ctx) {
  const adapter = adapters[platform];
  const params = new URL(request.url).searchParams;
  if (params.get("error")) {
    return page(400, "Доступ не выдан", `Сервис ответил: ${esc(params.get("error_description") || params.get("error_message") || params.get("error"))}. Можно попробовать ещё раз: <a href="/login/${platform}">войти снова</a>.`, env);
  }
  const cookieState = (request.headers.get("cookie") || "").match(/(?:^|;\s*)social_state=([^;]+)/)?.[1];
  if (!params.get("code") || !cookieState || cookieState !== params.get("state") || !cookieState.startsWith(`${platform}.`)) {
    return page(400, "Ссылка устарела", `Начните заново: <a href="/login/${platform}">войти снова</a>.`, env);
  }
  let tokens;
  try {
    tokens = await adapter.exchange(env, request, params.get("code"));
  } catch (err) {
    return page(500, "Не получилось", esc(err.message), env);
  }
  // Привязка к первому аккаунту: чужой вход ничего не перезапишет
  let ownerId;
  try {
    ownerId = await adapter.owner(tokens);
  } catch (err) {
    return page(500, "Не получилось", esc(err.message), env);
  }
  if (!adapter.scopeOk(tokens)) {
    return page(400, "Не хватает разрешения", `Сервис не выдал доступ к списку публикаций. <a href="/login/${platform}">Войдите ещё раз</a> и оставьте все галочки.`, env);
  }
  const owner = await kvGet(env, `${platform}:owner`);
  if (owner && owner.id !== ownerId) {
    return page(403, "Это другой аккаунт", `Сайт уже подключён к аккаунту Тёмы. Чтобы сменить аккаунт, удалите ключ ${platform}:owner в KV воркера.`, env);
  }
  if (!owner) await kvPut(env, `${platform}:owner`, { id: ownerId, at: new Date().toISOString() });
  await kvPut(env, `${platform}:tokens`, tokens);
  const status = await syncPlatform(env, platform, "login");
  if (!status.ok) return page(500, "Подключено, но лента не получена", `${esc(status.error)}. Токен сохранён, попробуем снова ночью.`, env);
  ctx.waitUntil(triggerDeploy(env, `${platform} connected`));
  return page(200, "Готово ✅", `${PLATFORM_NAME[platform]} подключён, элементов в ленте: ${status.items}. Сайт пересоберётся сам, если настроен deploy hook; дальше лента обновляется каждое утро.`, env);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const [, head, tail] = url.pathname.split("/");
    if (request.method !== "GET") return json({ error: "method" }, 405);
    if (!head) return Response.redirect(`${siteUrl(env)}/`, 302);
    if (head === "status") {
      const out = {};
      for (const p of PLATFORMS) out[p] = (await kvGet(env, `${p}:status`)) || { ok: false, error: `Не подключено: откройте /login/${p}` };
      return json(out);
    }
    if (head === "login" && PLATFORMS.includes(tail)) return handleLogin(env, request, tail);
    if (head === "callback" && PLATFORMS.includes(tail)) return handleCallback(env, request, tail, ctx);
    if (PLATFORMS.includes(head) && tail === "feed.json") {
      const feed = await kvGet(env, `${head}:feed`);
      return feed ? json(feed, 200, { "Cache-Control": "public, max-age=300" }) : json({ error: "not connected" }, 404);
    }
    return json({ error: "not found" }, 404);
  },

  // Каждое утро: продлить токены, забрать свежие ленты, попросить сайт пересобраться
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const results = await Promise.all(PLATFORMS.map((p) => syncPlatform(env, p, "daily")));
      if (results.some((r) => r.ok)) await triggerDeploy(env, "daily social refresh");
    })());
  },
};
