// Воркер social.daetotyoma.com: вход через TikTok, Instagram, Pinterest и YouTube, хранение токенов в KV, ежедневное
// продление и свежие ленты для сборки сайта: /login/<platform>, /callback/<platform>, /<platform>/feed.json, /status.
// Секреты — только в секретах воркера (wrangler secret), см. README.md рядом.

import { normalizeInstagram, normalizePinterest } from "./lib.mjs";

const PLATFORMS = ["tiktok", "instagram", "pinterest", "youtube"];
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
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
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

// ---------- YouTube (Data API v3 + Analytics API, вход через Google) ----------
// Публичное (видео и Shorts со счётчиками) — в /youtube/feed.json для сайта, только публичные видео.
// Закрытая аналитика (время просмотра, удержание, источники, аудитория) — в KV youtube:analytics,
// наружу только через /dashboard и /youtube/analytics.json под паролем DASHBOARD_PASSWORD.

const YT_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const YT_TOKEN = "https://oauth2.googleapis.com/token";
const YT_API = "https://www.googleapis.com/youtube/v3";
const YT_ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
const YT_SCOPES = ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"];
const YT_MAX_VIDEOS = 500; // сколько загрузок разбирать (по 50 за запрос)
const YT_RETENTION_VIDEOS = 6; // кривые удержания у стольких свежих публикаций
const YT_DAYS = 90; // дневной график

function ytAuthorizeUrl(env, request, state) {
  const url = new URL(YT_AUTH);
  url.search = new URLSearchParams({
    client_id: env.YOUTUBE_CLIENT_ID,
    redirect_uri: redirectUri(env, request, "youtube"),
    response_type: "code",
    scope: YT_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  }).toString();
  return url.toString();
}

async function ytToken(env, params) {
  const r = await fetchJson(YT_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.YOUTUBE_CLIENT_ID, client_secret: env.YOUTUBE_CLIENT_SECRET, ...params }),
  });
  const now = Date.now();
  return { access_token: r.access_token, expires_at: now + (r.expires_in || 3600) * 1000, refresh_token: r.refresh_token || null, scope: r.scope || "", updated_at: new Date(now).toISOString() };
}

const ytGet = (token, url, params) => fetchJson(`${url}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });

async function ytExchange(env, request, code) {
  const t = await ytToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri(env, request, "youtube") });
  if (!t.refresh_token) throw new Error("Google не выдал постоянный доступ (refresh-токен): откройте /login/youtube ещё раз");
  const ch = (await ytGet(t.access_token, `${YT_API}/channels`, { part: "id", mine: "true" })).items?.[0];
  if (!ch) throw new Error("У этого аккаунта Google нет канала YouTube: при входе выберите аккаунт или бренд-аккаунт канала Тёмы");
  return { ...t, channel_id: ch.id };
}

// Access-токен Google живёт час, refresh-токен — пока его не отзовут (приложение в режиме In production).
async function ytRefreshIfNeeded(env, tokens) {
  if (tokens.expires_at - Date.now() > 5 * 60_000) return tokens;
  let fresh;
  try {
    fresh = await ytToken(env, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  } catch (err) {
    if (/invalid_grant|expired|revoked/i.test(err.message)) throw new Error("Доступ к YouTube отозван или истёк: откройте /login/youtube ещё раз");
    throw err;
  }
  fresh = { ...tokens, ...fresh, refresh_token: fresh.refresh_token || tokens.refresh_token };
  await kvPut(env, "youtube:tokens", fresh);
  return fresh;
}

const ytNum = (x) => (x == null || x === "" ? null : Number(x));
const ytSeconds = (iso) => {
  const m = String(iso || "").match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null;
};
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

async function ytReport(token, params) {
  const r = await ytGet(token, YT_ANALYTICS, { ids: "channel==MINE", ...params });
  const cols = (r.columnHeaders || []).map((c) => c.name);
  return (r.rows || []).map((row) => Object.fromEntries(row.map((v, i) => [cols[i], v])));
}

async function ytFeed(env, tokens) {
  const token = tokens.access_token;
  const ch = (await ytGet(token, `${YT_API}/channels`, { part: "snippet,statistics,contentDetails", mine: "true" })).items?.[0];
  if (!ch) throw new Error("Канал YouTube не найден");
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  const ids = [];
  let pageToken = "";
  while (uploads && ids.length < YT_MAX_VIDEOS) {
    const r = await ytGet(token, `${YT_API}/playlistItems`, { part: "contentDetails", playlistId: uploads, maxResults: "50", ...(pageToken ? { pageToken } : {}) });
    ids.push(...(r.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean));
    pageToken = r.nextPageToken || "";
    if (!pageToken) break;
  }
  // Длинные видео канала — служебный плейлист UULF; всё остальное до 3 минут считаем Shorts
  const longIds = new Set();
  if (uploads?.startsWith("UU")) {
    try {
      let pt = "";
      for (let i = 0; i < 4; i++) {
        const r = await ytGet(token, `${YT_API}/playlistItems`, { part: "contentDetails", playlistId: `UULF${uploads.slice(2)}`, maxResults: "50", ...(pt ? { pageToken: pt } : {}) });
        for (const it of r.items || []) longIds.add(it.contentDetails?.videoId);
        pt = r.nextPageToken || "";
        if (!pt) break;
      }
    } catch (err) {
      // у канала без длинных видео этого плейлиста нет
    }
  }
  const videos = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await ytGet(token, `${YT_API}/videos`, { part: "snippet,statistics,contentDetails,status", id: ids.slice(i, i + 50).join(","), maxResults: "50" });
    videos.push(...(r.items || []));
  }
  const items = videos
    .map((v) => {
      const seconds = ytSeconds(v.contentDetails?.duration);
      const short = seconds != null && seconds > 0 && seconds <= 180 && !longIds.has(v.id);
      const th = v.snippet?.thumbnails || {};
      return {
        id: v.id,
        title: v.snippet?.title || "",
        published_at: v.snippet?.publishedAt || null,
        seconds,
        short,
        privacy: v.status?.privacyStatus || "public",
        thumbnail: (th.maxres || th.standard || th.high || th.medium || th.default || {}).url || null,
        url: short ? `https://www.youtube.com/shorts/${v.id}` : `https://www.youtube.com/watch?v=${v.id}`,
        views: ytNum(v.statistics?.viewCount),
        likes: ytNum(v.statistics?.likeCount),
        comments: ytNum(v.statistics?.commentCount),
      };
    })
    .sort((a, b) => String(b.published_at || "").localeCompare(String(a.published_at || "")));
  const sn = ch.snippet || {};
  const channel = {
    id: ch.id,
    title: sn.title || "",
    handle: sn.customUrl || null,
    thumbnail: sn.thumbnails?.high?.url || sn.thumbnails?.default?.url || null,
    subscribers: ch.statistics?.hiddenSubscriberCount ? null : ytNum(ch.statistics?.subscriberCount),
    views: ytNum(ch.statistics?.viewCount),
    videos: ytNum(ch.statistics?.videoCount),
    created_at: sn.publishedAt || null,
  };
  await kvPut(env, "youtube:analytics", await ytAnalytics(token, channel, items));
  // На сайт — только публичные видео и без служебных полей
  const publicItems = items.filter((i) => i.privacy === "public").map(({ privacy, ...rest }) => rest);
  return { fetched_at: new Date().toISOString(), channel, items: publicItems };
}

async function ytAnalytics(token, channel, items) {
  const end = Date.now() - DAY; // за сегодня данных ещё нет
  const endDate = ymd(end);
  const start28 = ymd(end - 27 * DAY);
  const startDays = ymd(end - (YT_DAYS - 1) * DAY);
  const lifetime = (channel.created_at || "2005-04-23").slice(0, 10);
  const out = { fetched_at: new Date().toISOString(), channel, period: { start: start28, end: endDate, days_from: startDays }, errors: {} };
  const run = async (key, params) => {
    try {
      out[key] = await ytReport(token, { endDate, ...params });
    } catch (err) {
      out[key] = [];
      out.errors[key] = err.message;
    }
  };
  await run("daily", { startDate: startDays, dimensions: "day", metrics: "views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost,likes,comments,shares", sort: "day" });
  await run("videos", { startDate: lifetime, dimensions: "video", metrics: "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained", sort: "-views", maxResults: "200" });
  await run("traffic", { startDate: start28, dimensions: "insightTrafficSourceType", metrics: "views,estimatedMinutesWatched", sort: "-views" });
  await run("devices", { startDate: start28, dimensions: "deviceType", metrics: "views,estimatedMinutesWatched", sort: "-views" });
  await run("countries", { startDate: start28, dimensions: "country", metrics: "views,estimatedMinutesWatched", sort: "-views", maxResults: "15" });
  await run("demographics", { startDate: start28, dimensions: "ageGroup,gender", metrics: "viewerPercentage", sort: "gender,ageGroup" });
  await run("subscribed", { startDate: start28, dimensions: "subscribedStatus", metrics: "views,estimatedMinutesWatched,averageViewDuration" });
  await run("content_types", { startDate: start28, dimensions: "creatorContentType", metrics: "views,estimatedMinutesWatched,averageViewDuration,subscribersGained" });
  await run("impressions", { startDate: start28, dimensions: "video", metrics: "videoThumbnailImpressions,videoThumbnailImpressionsClickRate", sort: "-videoThumbnailImpressions", maxResults: "50" });
  out.retention = {};
  for (const v of items.filter((i) => i.seconds > 0).slice(0, YT_RETENTION_VIDEOS)) {
    try {
      out.retention[v.id] = await ytReport(token, { startDate: lifetime, endDate, dimensions: "elapsedVideoTimeRatio", metrics: "audienceWatchRatio", filters: `video==${v.id}` });
    } catch (err) {
      out.errors[`retention ${v.id}`] = err.message;
    }
  }
  out.items = Object.fromEntries(items.map((i) => [i.id, { title: i.title, short: i.short, privacy: i.privacy, published_at: i.published_at, seconds: i.seconds, thumbnail: i.thumbnail, url: i.url, views: i.views, likes: i.likes, comments: i.comments }]));
  return out;
}

// ---------- закрытый дашборд ----------

function dashAuthorized(env, request) {
  if (!env.DASHBOARD_PASSWORD) return false;
  const m = (request.headers.get("authorization") || "").match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return false;
  let given;
  try {
    const raw = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    given = raw.slice(raw.indexOf(58) + 1); // всё после первого «:» — пароль, имя любое
  } catch (err) {
    return false;
  }
  const want = new TextEncoder().encode(env.DASHBOARD_PASSWORD);
  let diff = given.length ^ want.length;
  for (let i = 0; i < Math.max(given.length, want.length); i++) diff |= (given[i] || 0) ^ (want[i] || 0);
  return diff === 0;
}

const safeEqual = (a, b) => {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
};

// Ленты и /status: если задан секрет FEED_TOKEN, нужен заголовок Authorization: Bearer <FEED_TOKEN> (его шлёт сборка сайта,
// переменная SOCIAL_FEED_TOKEN на Pages) или пароль дашборда. Без секрета — открыто, как раньше.
function feedAuthorized(env, request) {
  if (!env.FEED_TOKEN) return true;
  const m = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (m && safeEqual(m[1].trim(), env.FEED_TOKEN)) return true;
  return dashAuthorized(env, request);
}
const feedDenied = () => json({ error: "unauthorized" }, 401, { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' });

const DASH_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff" };

// Перебор пароля: после FAIL_LIMIT неверных попыток с одного IP — отказ 429 на LOCK_SECONDS (счётчик в KV, живёт столько же).
// Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру (без заголовка) попыткой не является.
const FAIL_LIMIT = 10, LOCK_SECONDS = 3600;
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
async function dashGate(env, request) {
  const key = `auth:${clientIp(request)}`;
  const rec = (await kvGet(env, key)) || { n: 0, until: 0 };
  if (rec.until > Date.now()) return json({ error: "too many attempts" }, 429, { "Retry-After": String(LOCK_SECONDS) });
  if (dashAuthorized(env, request)) return null;
  if (request.headers.get("authorization")) {
    rec.n += 1;
    if (rec.n >= FAIL_LIMIT) { rec.until = Date.now() + LOCK_SECONDS * 1000; rec.n = 0; }
    await env.SOCIAL.put(key, JSON.stringify(rec), { expirationTtl: LOCK_SECONDS });
  }
  return dashDenied(env);
}

const dashDenied = (env) =>
  env.DASHBOARD_PASSWORD
    ? new Response("Нужен пароль", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"', "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } })
    : new Response("Задайте секрет DASHBOARD_PASSWORD в настройках воркера", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

const YT_TRAFFIC = {
  ADVERTISING: "Реклама", ANNOTATION: "Аннотации", CAMPAIGN_CARD: "Карточки", END_SCREEN: "Конечные заставки", EXT_URL: "Внешние сайты и приложения",
  HASHTAGS: "Хештеги", LIVE_REDIRECT: "Перенаправления трансляций", NO_LINK_EMBEDDED: "Встроенный плеер", NO_LINK_OTHER: "Прямые и неизвестные",
  NOTIFICATION: "Уведомления", PLAYLIST: "Плейлисты", PRODUCT_PAGE: "Страницы товаров", PROMOTED: "Продвижение", RELATED_VIDEO: "Похожие видео",
  SHORTS: "Лента Shorts", SHORTS_CONTENT_LINKS: "Ссылки из Shorts", SOUND_PAGE: "Страницы звуков", SUBSCRIBER: "Главная и подписки",
  VIDEO_REMIXES: "Ремиксы", YT_CHANNEL: "Страницы каналов", YT_OTHER_PAGE: "Другие страницы YouTube", YT_PLAYLIST_PAGE: "Страницы плейлистов", YT_SEARCH: "Поиск YouTube",
};
const YT_DEVICES = { MOBILE: "Телефон", DESKTOP: "Компьютер", TABLET: "Планшет", TV: "Телевизор", GAME_CONSOLE: "Игровая приставка", UNKNOWN_PLATFORM: "Неизвестно" };
const YT_CONTENT = { SHORTS: "Shorts", VIDEO_ON_DEMAND: "Видео", LIVE_STREAM: "Трансляции", STORY: "Истории", UNSPECIFIED: "Другое" };
const YT_SUBSCRIBED = { SUBSCRIBED: "Подписчики", UNSUBSCRIBED: "Не подписаны" };
const YT_GENDER = { female: "Женщины", male: "Мужчины", user_specified: "Другое" };

const fmtN = (n) => (n == null || n === "" || Number.isNaN(+n) ? "—" : new Intl.NumberFormat("ru-RU").format(Math.round(+n)));
const fmtPct = (x) => (x == null || Number.isNaN(+x) ? "—" : `${(+x).toFixed(1).replace(".", ",")}%`);
const fmtDur = (s) => {
  if (s == null || Number.isNaN(+s)) return "—";
  const t = Math.round(+s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
const sumBy = (rows, key) => (rows || []).reduce((s, r) => s + (+r[key] || 0), 0);
const deltaTag = (cur, prev) => {
  if (!prev) return "";
  const p = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  return ` <span class="${p >= 0 ? "up" : "down"}">${p >= 0 ? "+" : ""}${p}%</span>`;
};
const countryName = (code) => {
  try {
    return new Intl.DisplayNames(["ru"], { type: "region" }).of(code) || code;
  } catch (err) {
    return code;
  }
};

function svgBars(rows, key, color) {
  const vals = rows.map((r) => +r[key] || 0);
  const max = Math.max(1, ...vals);
  const w = 900, h = 140, bw = w / Math.max(1, vals.length);
  const bars = vals
    .map((v, i) => {
      const bh = (v / max) * h;
      return `<rect x="${(i * bw).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${Math.max(1, bw - 1.5).toFixed(1)}" height="${bh.toFixed(1)}" fill="${color}"><title>${esc(rows[i].day || "")}: ${fmtN(v)}</title></rect>`;
    })
    .join("");
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img">${bars}</svg>`;
}

function svgRetention(rows) {
  const pts = rows.map((r) => [+r.elapsedVideoTimeRatio || 0, +r.audienceWatchRatio || 0]).sort((a, b) => a[0] - b[0]);
  if (!pts.length) return '<p class="muted">нет данных</p>';
  const w = 300, h = 90, maxY = Math.max(1, ...pts.map((p) => p[1]));
  const y = (v) => (h - (v / maxY) * h).toFixed(1);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${(p[0] * w).toFixed(1)},${y(p[1])}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><line x1="0" x2="${w}" y1="${y(1)}" y2="${y(1)}" class="ref"/><path d="${d}"/></svg>`;
}

function shareTable(rows, nameOf, key = "views") {
  if (!rows?.length) return '<p class="muted">нет данных</p>';
  const total = sumBy(rows, key) || 1;
  return `<table class="share">${rows
    .map((r) => {
      const v = +r[key] || 0;
      return `<tr><td>${esc(nameOf(r))}</td><td class="bar"><span style="width:${((v / total) * 100).toFixed(1)}%"></span></td><td class="num">${fmtN(v)}</td><td class="num muted">${fmtPct((v / total) * 100)}</td></tr>`;
    })
    .join("")}</table>`;
}

function videoRows(list, a, impressions) {
  return list
    .map(({ id, stats }) => {
      const it = a.items?.[id] || {};
      const imp = impressions[id] || {};
      const title = it.title || id;
      const badge = it.short ? '<span class="tag">Shorts</span>' : "";
      const priv = it.privacy && it.privacy !== "public" ? ` <span class="tag muted">${esc(it.privacy)}</span>` : "";
      return `<tr>
<td class="thumb">${it.thumbnail ? `<img src="${esc(it.thumbnail)}" alt="" loading="lazy">` : ""}</td>
<td><a href="${esc(it.url || `https://www.youtube.com/watch?v=${id}`)}" target="_blank" rel="noopener">${esc(title)}</a> ${badge}${priv}<div class="muted">${esc((it.published_at || "").slice(0, 10))} · ${fmtDur(it.seconds)}</div></td>
<td class="num">${fmtN(stats.views ?? it.views)}</td><td class="num">${fmtN(stats.estimatedMinutesWatched != null ? stats.estimatedMinutesWatched / 60 : null)}</td>
<td class="num">${fmtDur(stats.averageViewDuration)}</td><td class="num">${fmtPct(stats.averageViewPercentage)}</td>
<td class="num">${fmtN(stats.likes ?? it.likes)}</td><td class="num">${fmtN(stats.comments ?? it.comments)}</td><td class="num">${fmtN(stats.shares)}</td>
<td class="num">${fmtN(stats.subscribersGained)}</td><td class="num">${fmtN(imp.videoThumbnailImpressions)}</td><td class="num">${fmtPct(imp.videoThumbnailImpressionsClickRate)}</td>
</tr>`;
    })
    .join("");
}

const VIDEO_HEAD = "<tr><th></th><th>Публикация</th><th>Просмотры</th><th>Часы</th><th>Ср. просмотр</th><th>Досмотр</th><th>Лайки</th><th>Комм.</th><th>Репосты</th><th>+Подп.</th><th>Показы¹</th><th>CTR¹</th></tr>";

const DASH_CSS = `
:root{--fg:#18181b;--muted:#71717a;--line:#e4e4e7;--bg:#fafafa;--card:#fff;--acc:#2563eb;--up:#15803d;--down:#b91c1c}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:1180px;margin:0 auto;padding:28px 18px 60px}h1{font-size:26px;margin:0 0 4px}h2{font-size:18px;margin:0 0 12px}
.muted{color:var(--muted)}.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:14px 0}.kpi b{display:block;font-size:24px}
.kpi span{color:var(--muted);font-size:13px}.up{color:var(--up)}.down{color:var(--down)}.cols{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(340px,1fr))}
.chart{width:100%;height:140px;display:block}.spark{width:100%;height:90px;display:block}.spark path{fill:none;stroke:var(--acc);stroke-width:2}.spark .ref{stroke:var(--line);stroke-dasharray:4 4}
table{width:100%;border-collapse:collapse}th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{font-size:12px;color:var(--muted);font-weight:600}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.share td:first-child{min-width:150px}.share .bar{width:32%}.share .bar span{display:block;height:8px;border-radius:4px;background:var(--acc);margin-top:7px}
.thumb img{width:96px;height:54px;object-fit:cover;border-radius:6px;display:block}.tag{font-size:11px;border:1px solid var(--line);border-radius:6px;padding:0 5px}
.scroll{overflow-x:auto}a{color:var(--acc);text-decoration:none}a:hover{text-decoration:underline}.ret{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.ret p{margin:0 0 6px;font-size:13px}.err{font-size:13px;color:var(--muted)}
`;

// Блок «Данные сайта»: состояние лент по сетям и кнопки «Обновить» (POST /refresh, тот же пароль)
function dataBlock(statuses, message) {
  const rows = PLATFORMS.map((p) => {
    const st = statuses[p];
    const when = st?.at ? esc(st.at.replace("T", " ").slice(0, 16)) + " UTC" : "—";
    const state = !st ? "не подключено" : st.ok ? `ок, элементов: ${fmtN(st.items)}` : `ошибка: ${esc(st.error || "")}`;
    return `<tr><td>${PLATFORM_NAME[p]}</td><td>${state}</td><td class="num">${when}</td><td><form method="post" action="/refresh"><button name="platform" value="${p}">Обновить</button></form></td></tr>`;
  }).join("");
  return `<div class="card"><h2>Данные сайта</h2>${message ? `<p class="msg">${esc(message)}</p>` : ""}
<table><tr><th>Сеть</th><th>Последняя синхронизация</th><th class="num">Когда</th><th></th></tr>${rows}</table>
<form method="post" action="/refresh" class="all"><button name="platform" value="all">Обновить все данные и пересобрать сайт</button>
<span class="muted">Забирает свежие ленты у всех подключённых сетей и запускает сборку сайта (deploy hook). Обычно 1–3 минуты.</span></form></div>`;
}

function ytDashboardPage(a, status, statuses = {}, message = "") {
  const shell = (body) => new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Дашборд — daetotyoma.com</title><style>${DASH_CSS}
button{font:inherit;padding:6px 12px;border:1px solid var(--acc);border-radius:6px;background:var(--acc);color:#fff;cursor:pointer}button:hover{opacity:.9}.all{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:12px}.msg{padding:8px 10px;border-radius:6px;background:#eef2ff}
</style><body><main>${dataBlock(statuses, message)}${body}</main></body></html>`, { headers: DASH_HEADERS });
  if (!a) return shell(`<h1>YouTube ещё не подключён</h1><p>Откройте <a href="/login/youtube">/login/youtube</a> и войдите аккаунтом канала.</p>${status?.error ? `<p class="err">${esc(status.error)}</p>` : ""}`);
  const ch = a.channel || {};
  const daily = a.daily || [];
  const cur = daily.slice(-28), prev = daily.slice(-56, -28);
  const k = (rows) => {
    const views = sumBy(rows, "views"), minutes = sumBy(rows, "estimatedMinutesWatched");
    return { views, hours: minutes / 60, avg: views ? (minutes * 60) / views : null, subs: sumBy(rows, "subscribersGained") - sumBy(rows, "subscribersLost"), likes: sumBy(rows, "likes"), comments: sumBy(rows, "comments"), shares: sumBy(rows, "shares") };
  };
  const c = k(cur), p = k(prev);
  const kpi = (label, val, cv, pv) => `<div class="card kpi"><span>${label}</span><b>${val}</b>${prev.length >= 28 ? `<span>к прошлым 28 дням:${deltaTag(cv, pv) || " —"}</span>` : ""}</div>`;
  const impressions = Object.fromEntries((a.impressions || []).map((r) => [r.video, r]));
  const statsById = Object.fromEntries((a.videos || []).map((r) => [r.video, r]));
  const top = (a.videos || []).slice(0, 25).map((r) => ({ id: r.video, stats: r }));
  const recent = Object.entries(a.items || {})
    .sort((x, y) => String(y[1].published_at || "").localeCompare(String(x[1].published_at || "")))
    .slice(0, 20)
    .map(([id]) => ({ id, stats: statsById[id] || {} }));
  const ages = [...new Set((a.demographics || []).map((r) => r.ageGroup))].sort();
  const genders = [...new Set((a.demographics || []).map((r) => r.gender))];
  const demo = ages.length
    ? `<table><tr><th>Возраст</th>${genders.map((g) => `<th class="num">${esc(YT_GENDER[g] || g)}</th>`).join("")}</tr>${ages
        .map((age) => `<tr><td>${esc(String(age).replace("age", "").replace("-", "–"))}</td>${genders.map((g) => `<td class="num">${fmtPct((a.demographics.find((r) => r.ageGroup === age && r.gender === g) || {}).viewerPercentage)}</td>`).join("")}</tr>`)
        .join("")}</table>`
    : '<p class="muted">нет данных (YouTube показывает аудиторию только при достаточном числе зрителей)</p>';
  const retention = Object.entries(a.retention || {})
    .map(([id, rows]) => `<div><p><a href="${esc(a.items?.[id]?.url || "#")}" target="_blank" rel="noopener">${esc(a.items?.[id]?.title || id)}</a></p>${svgRetention(rows)}</div>`)
    .join("");
  const errors = Object.entries(a.errors || {});
  return shell(`
<h1>${esc(ch.title || "YouTube")}</h1>
<p class="muted">${esc(ch.handle || "")} · подписчиков ${fmtN(ch.subscribers)} · просмотров всего ${fmtN(ch.views)} · видео ${fmtN(ch.videos)}<br>
Данные от ${esc((a.fetched_at || "").replace("T", " ").slice(0, 16))} UTC, последние 28 дней: ${esc(a.period?.start || "")} — ${esc(a.period?.end || "")}. <a href="/youtube/analytics.json">JSON</a></p>
<div class="grid">
${kpi("Просмотры", fmtN(c.views), c.views, p.views)}
${kpi("Часы просмотра", fmtN(c.hours), c.hours, p.hours)}
${kpi("Средний просмотр", fmtDur(c.avg), c.avg || 0, p.avg || 0)}
${kpi("Подписчики (+/−)", `${c.subs >= 0 ? "+" : ""}${fmtN(c.subs)}`, c.subs, p.subs)}
${kpi("Лайки", fmtN(c.likes), c.likes, p.likes)}
${kpi("Репосты", fmtN(c.shares), c.shares, p.shares)}
</div>
<div class="card"><h2>Просмотры по дням, ${daily.length} дн.</h2>${svgBars(daily, "views", "#2563eb")}<h2 style="margin-top:14px">Часы просмотра</h2>${svgBars(daily.map((r) => ({ ...r, hours: (+r.estimatedMinutesWatched || 0) / 60 })), "hours", "#7c3aed")}</div>
<div class="cols">
<div class="card"><h2>Откуда приходят зрители</h2>${shareTable(a.traffic, (r) => YT_TRAFFIC[r.insightTrafficSourceType] || r.insightTrafficSourceType)}</div>
<div class="card"><h2>Shorts и видео</h2>${shareTable(a.content_types, (r) => YT_CONTENT[r.creatorContentType] || r.creatorContentType)}
<h2 style="margin-top:14px">Подписчики и нет</h2>${shareTable(a.subscribed, (r) => YT_SUBSCRIBED[r.subscribedStatus] || r.subscribedStatus)}</div>
<div class="card"><h2>Устройства</h2>${shareTable(a.devices, (r) => YT_DEVICES[r.deviceType] || r.deviceType)}</div>
<div class="card"><h2>Страны</h2>${shareTable(a.countries, (r) => countryName(r.country))}</div>
<div class="card"><h2>Возраст и пол зрителей, %</h2>${demo}</div>
</div>
<div class="card"><h2>Удержание: какая доля зрителей смотрит каждый момент</h2><p class="muted">Пунктир — 100%. Выше линии — пересматривают.</p><div class="ret">${retention || '<p class="muted">нет данных</p>'}</div></div>
<div class="card scroll"><h2>Последние публикации (статистика за всё время)</h2><table>${VIDEO_HEAD}${videoRows(recent, a, impressions)}</table></div>
<div class="card scroll"><h2>Топ по просмотрам за всё время</h2><table>${VIDEO_HEAD}${videoRows(top, a, impressions)}</table>
<p class="muted">¹ Показы обложки и CTR — за последние 28 дней, если YouTube отдаёт их через API.</p></div>
${errors.length ? `<div class="card"><h2>Не удалось получить</h2>${errors.map(([key, msg]) => `<p class="err"><b>${esc(key)}</b>: ${esc(msg)}</p>`).join("")}</div>` : ""}
`);
}

// ---------- расписание ----------
// У каждого запуска по расписанию свой лимит внешних запросов, поэтому сети разнесены по трём запускам;
// последний просит сайт пересобраться, если хоть одна сеть обновилась за сутки.
const CRON_GROUPS = { "0 3 * * *": ["tiktok", "instagram"], "10 3 * * *": ["pinterest"], "20 3 * * *": ["youtube"] };
const CRON_LAST = "20 3 * * *";

// ---------- общее ----------

const adapters = {
  tiktok: { authorizeUrl: ttAuthorizeUrl, exchange: ttExchange, refresh: ttRefreshIfNeeded, feed: (t) => ttFeed(t.access_token), owner: (t) => t.open_id, scopeOk: (t) => t.scope.includes("video.list") },
  instagram: { authorizeUrl: igAuthorizeUrl, exchange: igExchange, refresh: igRefreshIfNeeded, feed: (t, env) => igFeed(env, t), owner: (t) => t.user_id, scopeOk: () => true },
  pinterest: { authorizeUrl: pinAuthorizeUrl, exchange: pinExchange, refresh: pinRefreshIfNeeded, feed: (t) => pinFeed(t.access_token), owner: async (t) => (await pinFeed(t.access_token)).user?.username || "pinterest", scopeOk: () => true },
  youtube: { authorizeUrl: ytAuthorizeUrl, exchange: ytExchange, refresh: ytRefreshIfNeeded, feed: (t, env) => ytFeed(env, t), owner: (t) => t.channel_id, scopeOk: (t) => YT_SCOPES.every((s) => t.scope.includes(s)) },
};
const feedCount = (feed) => feed.items?.length ?? feed.videos?.length ?? (feed.boards || []).reduce((s, b) => s + b.pins.length, 0);
const PLATFORM_NAME = { tiktok: "TikTok", instagram: "Instagram", pinterest: "Pinterest", youtube: "YouTube" };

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
    // Кнопка «Обновить» на дашборде и на странице /admin/ сайта: синхронизировать сеть (или все) и пересобрать сайт
    if (head === "refresh") {
      if (request.method !== "POST") return json({ error: "method" }, 405);
      const gate = await dashGate(env, request);
      if (gate) return gate;
      // Формы только с дашборда (same-origin) и с сайта (same-site: daetotyoma.com → social.daetotyoma.com); чужим сайтам — нет
      const site = request.headers.get("sec-fetch-site");
      if (site && !["same-origin", "same-site", "none"].includes(site)) return json({ error: "cross-site" }, 403);
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin && origin !== selfUrl(env, request) && origin !== siteUrl(env)) return json({ error: "origin" }, 403);
      const form = await request.formData().catch(() => null);
      const which = form?.get("platform") || "all";
      const targets = which === "all" ? PLATFORMS : PLATFORMS.includes(which) ? [which] : [];
      if (!targets.length) return json({ error: "platform" }, 400);
      const last = await kvGet(env, "refresh:last");
      let message;
      if (last && Date.now() - Date.parse(last.at) < 60_000) {
        message = "Обновление уже запускали меньше минуты назад — подождите.";
      } else {
        await kvPut(env, "refresh:last", { at: new Date().toISOString(), targets });
        const results = [];
        for (const p of targets) {
          const st = await syncPlatform(env, p, "manual");
          results.push(`${PLATFORM_NAME[p]}: ${st.ok ? `ок (${st.items})` : st.error}`);
        }
        const deployed = results.some((r) => r.includes("ок (")) ? await triggerDeploy(env, `manual refresh: ${targets.join(",")}`) : false;
        message = `${results.join("; ")}. ${deployed ? "Сайт пересобирается." : env.DEPLOY_HOOK_URL ? "Пересборка не запущена." : "Пересборка не настроена: нет секрета DEPLOY_HOOK_URL."}`;
      }
      // Обратно туда, откуда нажали: на /admin/ сайта (поле return=admin) или на дашборд
      const back = form?.get("return") === "admin" ? `${siteUrl(env)}/admin/` : "/dashboard";
      return new Response(null, { status: 303, headers: { Location: `${back}?msg=${encodeURIComponent(message)}`, "Cache-Control": "no-store" } });
    }
    if (request.method !== "GET") return json({ error: "method" }, 405);
    if (!head) return Response.redirect(`${siteUrl(env)}/`, 302);
    if (head === "status") {
      if (!feedAuthorized(env, request)) return feedDenied();
      const out = {};
      for (const p of PLATFORMS) out[p] = (await kvGet(env, `${p}:status`)) || { ok: false, error: `Не подключено: откройте /login/${p}` };
      return json(out);
    }
    // Закрытая аналитика YouTube: только с паролем DASHBOARD_PASSWORD (имя пользователя любое)
    if (head === "dashboard" || (head === "youtube" && tail === "analytics.json")) {
      const gate = await dashGate(env, request);
      if (gate) return gate;
      const analytics = await kvGet(env, "youtube:analytics");
      if (head === "youtube") return analytics ? json(analytics) : json({ error: "not connected" }, 404);
      const statuses = Object.fromEntries(await Promise.all(PLATFORMS.map(async (p) => [p, await kvGet(env, `${p}:status`)])));
      return ytDashboardPage(analytics, statuses.youtube, statuses, url.searchParams.get("msg") || "");
    }
    if (head === "login" && PLATFORMS.includes(tail)) return handleLogin(env, request, tail);
    if (head === "callback" && PLATFORMS.includes(tail)) return handleCallback(env, request, tail, ctx);
    if (PLATFORMS.includes(head) && tail === "feed.json") {
      if (!feedAuthorized(env, request)) return feedDenied();
      const feed = await kvGet(env, `${head}:feed`);
      return feed ? json(feed, 200, { "Cache-Control": "public, max-age=300" }) : json({ error: "not connected" }, 404);
    }
    return json({ error: "not found" }, 404);
  },

  // Каждое утро: продлить токены, забрать свежие ленты, попросить сайт пересобраться
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const group = CRON_GROUPS[event.cron] || PLATFORMS;
      for (const p of group) await syncPlatform(env, p, "daily");
      if (event.cron === CRON_LAST || !CRON_GROUPS[event.cron]) {
        const statuses = await Promise.all(PLATFORMS.map((p) => kvGet(env, `${p}:status`)));
        if (statuses.some((s) => s?.ok && Date.now() - Date.parse(s.at) < DAY)) await triggerDeploy(env, "daily social refresh");
      }
    })());
  },
};
