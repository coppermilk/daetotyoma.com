// Воркер social.daetotyoma.com: вход через TikTok, Instagram, Pinterest и YouTube, хранение токенов в KV, ежедневное
// продление и свежие фиды для сборки сайта: /login/<platform>, /callback/<platform>, /<platform>/feed.json, /status.
// Секреты — только в секретах воркера (wrangler secret), см. README.md рядом.

import {
  normalizeInstagram,
  normalizePinterest,
  pinStats,
  pinEmptyReason,
  pinPages,
  pinAnalyticsQueue,
  pinAnalyticsStop,
  PIN_STATS_DAYS,
  PIN_PAGE_SIZE,
  parseSlots,
  inSlot,
  parseTelegramPage,
  tgNumber,
  parseInsightsBatch,
  insightsVerdict,
  appendLog,
  filterLog,
  LOG_MAX,
  pickCaptionTrack,
  captionQueue,
  refreshBusy,
  tokenDates,
  ytIsShort,
} from "./lib.mjs";
// Единый источник истины для цифр (shared/metrics.mjs в корне репозитория): те же формулы подписчиков и просмотров, что у сайта
import { historyPoint, NETWORK_IDS } from "../../../shared/metrics.mjs";
import { FEED_NETWORKS, networkName } from "../../../shared/networks.mjs";
import { BUILD } from "./build-info.mjs";
import {
  handleAutopost,
  checkDrive,
  driveLine,
  readQueue,
  readSettings,
  patchItem,
  DRIVE_SCOPE,
  DRIVE_KEY,
} from "./autopost.mjs";
import { publishDue, fileResponse, YT_UPLOAD_SCOPE, PIN_WRITE_SCOPE } from "./publish.mjs";
import {
  THREADS_KEY,
  threadsConfigured,
  threadsAuthorizeUrl,
  threadsExchange,
  threadsRefreshIfNeeded,
} from "./threads.mjs";
import { AUTOCOMMENT_NETWORKS, COMMENT_SCOPES, decide, remember, logEntry } from "./autocomment.mjs";
import { videoEvents, queueFresh, flushFresh, tickEvents, shouldLogError } from "./events.mjs";
// Банк автокомментария — данные, не код (#110/#111): правит и включает Тёма через PR в data/comment-bank.json
import COMMENT_BANK from "../../../data/comment-bank.json";
import { SITE_URL, SOCIAL_URL, LINK_DOMAIN, TELEGRAM_CHANNEL } from "../../../shared/site.mjs";
import {
  LOCK_SECONDS,
  passwordMatches,
  keyMatches,
  passwordLoginLine,
  cacheFailStore,
  countedGate,
} from "../../../shared/auth.mjs";
import { loginQuery, loginUrl } from "../../../shared/connections.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";
// A refusal is a code with parameters (shared/refusal.mjs); the phrase is put together at the edge. This worker writes for a
// person itself in a few places — the pages of a login, the message of «Обновить», the lines of the journal it composes from
// several reasons — and there it takes the phrase from the catalog (said).
import { refuse, Refused, refusalOf } from "../../../shared/refusal.mjs";
import { phraseOf as said, say } from "../../../shared/phrases/refusals.mjs";

const PLATFORMS = ["tiktok", "instagram", "pinterest", "youtube"];
const TT_TOKEN = "https://open.tiktokapis.com/v2/oauth/token/";
const TT_API = "https://open.tiktokapis.com/v2";
const TT_SCOPES = ["user.info.basic", "user.info.stats", "video.list"];
const TT_VIDEO_FIELDS =
  "id,title,video_description,create_time,cover_image_url,share_url,embed_link,duration,width,height,view_count,like_count,comment_count,share_count";
const TT_USER_FIELDS = "open_id,display_name,avatar_url,follower_count,likes_count,video_count";
const TT_MAX_PAGES = 50; // по 20 роликов, до 1000
const IG_GRAPH = "https://graph.facebook.com";
const IG_VERSION = "v27.0";
const IG_SCOPES = ["instagram_basic", "instagram_manage_insights", "instagram_manage_comments"]; // права в конфигурации Unified login (нужен и business_management); manage_comments — автокомментарий
const IG_MEDIA_FIELDS =
  "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
const IG_MAX_MEDIA = 200; // сколько постов забирать
const IG_MAX_INSIGHTS = 100; // у скольких свежих роликов спрашивать просмотры (пакетами по 50, один запрос на пакет)
const PIN_API = "https://api.pinterest.com/v5";
const PIN_SCOPES = ["user_accounts:read", "boards:read", "pins:read"];
// /login/pinterest?publish=1 — тот же вход плюс право создавать пины (автопостинг, publish.mjs); обычный вход прав на запись не просит.
const PIN_ANALYTICS_PINS = 80; // у стольких пинов за прогон спрашивается аналитика (по запросу на пин: показы, сохранения, клики, видео-просмотры за 90 дней). Потолок — лимит API приложения Pinterest в trial access: ночь 29.11.2026 упёрлась в «exceeded your rate limit» примерно на 85-м запросе подряд (из 182 пинов обновились 84). При 182 пинах каждый пин обновляется раз в 2–3 ночи; очередь — pinAnalyticsQueue (сначала без цифр, потом самые старые), цифры копятся в KV pinterest:analytics
const DAY = 86_400_000;

const redirectUri = (platform) => `${SOCIAL_URL}/callback/${platform}`; // адреса обратного вызова записаны в приложениях сетей — всегда адрес воркера

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (status, title, text, env) =>
  new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><body style="font:18px/1.55 system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 20px;color:#18181b">
<h1 style="font-size:28px">${esc(title)}</h1><p>${text}</p><p><a href="${esc(SITE_URL)}/">${say("social.page_to_site")}</a></p></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Set-Cookie": "social_state=; Path=/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
      },
    },
  );

const kvGet = (env, key) => env.SOCIAL.get(key, "json");
const kvPut = (env, key, value) => env.SOCIAL.put(key, JSON.stringify(value));
// Статус сети и запись в журнал синхронизаций (кольцо на LOG_MAX событий в KV sync:log): ни один сбой не теряется, даже если
// следующая синхронизация прошла — журнал отдаёт /log.json, читают команда feeds_log и «Фиды → Журнал» админки сайта
async function setStatus(env, platform, status) {
  const at = new Date().toISOString();
  await kvPut(env, `${platform}:status`, { at, ...status });
  await logEvent(env, { at, platform, ...status });
}
async function logEvent(env, entry) {
  try {
    await kvPut(env, "sync:log", appendLog((await kvGet(env, "sync:log")) || [], entry));
  } catch (err) {
    console.error("sync:log:", err.message);
  }
}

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
  url.search = new URLSearchParams({
    client_key: env.TIKTOK_CLIENT_KEY,
    scope: TT_SCOPES.join(","),
    response_type: "code",
    redirect_uri: redirectUri("tiktok"),
    state,
  }).toString();
  return url.toString();
}

async function ttToken(env, params) {
  const res = await fetch(TT_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      ...params,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || !data.access_token) {
    const message = `TikTok token: ${data.error || res.status} ${data.error_description || ""}`.trim();
    // a key and a secret from different environments: our hint follows TikTok's own words
    if (data.error === "invalid_client") throw new Refused("social.tiktok_invalid_client", { message });
    throw new Error(message);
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

const ttExchange = (env, request, code) =>
  ttToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri("tiktok") });

// Access-токен живёт сутки; refresh-токен (год) TikTok меняет при каждом продлении и старый сразу отзывает — сохраняем сразу.
async function ttRefreshIfNeeded(env, tokens) {
  const now = Date.now();
  if (tokens.expires_at - now > 3_600_000) return tokens;
  if (!tokens.refresh_token || (tokens.refresh_expires_at && tokens.refresh_expires_at <= now))
    throw new Refused("social.tiktok_token_expired");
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
  if (!res.ok || (data.error?.code && data.error.code !== "ok"))
    throw new Error(
      `TikTok API ${new URL(url).pathname}: ${res.status} ${data.error?.code || ""} ${data.error?.message || ""}`.trim(),
    );
  return data.data || {};
}

// Фид в «сыром» виде Display API — в этом формате его ждёт сборка сайта (scripts/fetch-feeds.mjs)
async function ttFeed(token) {
  const videos = [];
  let cursor;
  for (let page = 0; page < TT_MAX_PAGES; page++) {
    const data = await ttApi(`${TT_API}/video/list/?fields=${TT_VIDEO_FIELDS}`, token, {
      max_count: 20,
      ...(cursor ? { cursor } : {}),
    });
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
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.INSTAGRAM_APP_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const igAuth = async (env, token) => ({ access_token: token, appsecret_proof: await igProof(env, token) });

function igAuthorizeUrl(env, request, state) {
  const url = new URL("https://www.facebook.com/dialog/oauth");
  const params = {
    client_id: env.INSTAGRAM_APP_ID,
    redirect_uri: redirectUri("instagram"),
    response_type: "code",
    state,
    prompt: "login",
  };
  // config_id задаёт права и активы (аккаунт Instagram); без него — обычный вход Facebook со списком прав
  if (env.INSTAGRAM_CONFIG_ID)
    Object.assign(params, { config_id: env.INSTAGRAM_CONFIG_ID, override_default_response_type: "true" });
  else params.scope = IG_SCOPES.join(",");
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}

// Токен пользователя (если конфигурация выдаёт его вместо системного) меняем на длинный, 60 дней
async function igLongLived(env, token) {
  const r = await fetchJson(
    igUrl("oauth/access_token", {
      grant_type: "fb_exchange_token",
      client_id: env.INSTAGRAM_APP_ID,
      client_secret: env.INSTAGRAM_APP_SECRET,
      fb_exchange_token: token,
    }),
  );
  return { access_token: r.access_token, expires_at: r.expires_in ? Date.now() + r.expires_in * 1000 : null };
}

// Права, выданные токену (debug_token → scopes): показываются в статусе сети, чтобы пропажу instagram_manage_insights было
// видно сразу (23.11.2026 Meta начала отвечать «(#10) Application does not have permission» на все insights). Ошибка — null.
async function igScopes(env, token) {
  try {
    const d =
      (
        await fetchJson(
          igUrl("debug_token", {
            input_token: token,
            access_token: `${env.INSTAGRAM_APP_ID}|${env.INSTAGRAM_APP_SECRET}`,
          }),
        )
      ).data || {};
    return Array.isArray(d.scopes) ? d.scopes : null;
  } catch {
    return null;
  }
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
  await attempt("me/assigned_instagram_accounts", async () =>
    ((await fetchJson(igUrl("me/assigned_instagram_accounts", { fields: "id", ...auth }))).data || []).map((a) => a.id),
  );
  await attempt("debug_token", async () => {
    const d =
      (
        await fetchJson(
          igUrl("debug_token", {
            input_token: token,
            access_token: `${env.INSTAGRAM_APP_ID}|${env.INSTAGRAM_APP_SECRET}`,
          }),
        )
      ).data || {};
    const granular = d.granular_scopes || [];
    const type = d.type || "?",
      scopes = (d.scopes || []).join(","),
      assets = granular.map((g) => `${g.scope}×${(g.target_ids || []).length}`).join(",");
    diag =
      scopes && assets
        ? say("social.token_diag", { type, scopes, assets })
        : scopes
          ? say("social.token_diag_no_assets", { type, scopes })
          : assets
            ? say("social.token_diag_no_scopes", { type, assets })
            : say("social.token_diag_empty", { type });
    return granular.filter((g) => String(g.scope).startsWith("instagram_")).flatMap((g) => g.target_ids || []);
  });
  if (!ids.length) {
    await attempt("me/accounts", async () =>
      ((await fetchJson(igUrl("me/accounts", { fields: "instagram_business_account{id}", ...auth }))).data || []).map(
        (p) => p.instagram_business_account?.id,
      ),
    );
  }
  if (!ids.length) {
    await attempt("business", async () => {
      const me = await fetchJson(igUrl("me", { fields: "client_business_id", ...auth }));
      if (!me.client_business_id) return [];
      const found = [];
      for (const edge of ["owned_instagram_accounts", "instagram_accounts"]) {
        try {
          found.push(
            ...((await fetchJson(igUrl(`${me.client_business_id}/${edge}`, { fields: "id", ...auth }))).data || []).map(
              (a) => a.id,
            ),
          );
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
  // The line goes only to the page of the login (handleCallback), which this worker renders itself: put together here from the
  // phrases of what the token holds and what the attempts answered.
  const details = [diag, ...tried].filter(Boolean).join("; ");
  throw new Error(
    details ? say("social.instagram_account_not_found", { details }) : say("social.instagram_account_not_chosen"),
  );
}

async function igExchange(env, request, code) {
  const r = await fetchJson(
    igUrl("oauth/access_token", {
      client_id: env.INSTAGRAM_APP_ID,
      client_secret: env.INSTAGRAM_APP_SECRET,
      redirect_uri: redirectUri("instagram"),
      code,
    }),
  );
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
  if (tokens.expires_at <= now) throw new Refused("social.instagram_token_expired");
  try {
    const fresh = {
      ...tokens,
      ...(await igLongLived(env, tokens.access_token)),
      obtained_at: now,
      updated_at: new Date(now).toISOString(),
    };
    await kvPut(env, "instagram:tokens", fresh);
    return fresh;
  } catch (err) {
    return tokens;
  }
}

// Просмотры есть только в insights: пакетный запрос Graph API по IG_BATCH роликов, один повтор при сбое пакета. Ошибки не
// глотаются (23.11.2026 просмотры молча пропали у всех рилсов): возвращаются рядом с результатом → feed.insights, статус сети,
// журнал, а фид без единого просмотра при живых прошлых просмотрах не перезаписывает прошлый (insightsVerdict в syncPlatform)
const IG_BATCH = 25;
async function igInsights(auth, videos) {
  const out = {},
    errors = [];
  for (let i = 0; i < videos.length; i += IG_BATCH) {
    const chunk = videos.slice(i, i + IG_BATCH);
    const batch = JSON.stringify(
      chunk.map((m) => ({ method: "GET", relative_url: `${m.id}/insights?metric=${IG_METRICS}` })),
    );
    let res = null;
    for (let attempt = 0; attempt < 2 && !res; attempt++) {
      try {
        res = await fetchJson(`${IG_GRAPH}/${IG_VERSION}/`, {
          method: "POST",
          body: new URLSearchParams({ ...auth, include_headers: "false", batch }),
        });
      } catch (err) {
        if (attempt)
          errors.push(refuse("social.insights_batch_failed", { batch: i / IG_BATCH + 1, message: err.message }));
        else await new Promise((r) => setTimeout(r, 2000));
      }
    }
    const parsed = parseInsightsBatch(chunk, res);
    Object.assign(out, parsed.out);
    errors.push(...parsed.errors);
  }
  return { out, errors };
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
      if (u.origin !== new URL(IG_GRAPH).origin) break; // токен и appsecret_proof дописываем только к адресам Graph API
      for (const [k, v] of Object.entries(auth)) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
      next = u.toString();
    }
  }
  const asked = media.filter((m) => m.media_type === "VIDEO").slice(0, IG_MAX_INSIGHTS);
  const { out: insights, errors } = await igInsights(auth, asked);
  const feed = normalizeInstagram(user, media, insights);
  // Итог insights — в фиде: у скольких роликов спросили просмотры, у скольких получили, что ответил Graph API (без токенов)
  feed.insights = { asked: asked.length, got: asked.filter((m) => insights[m.id]?.views != null).length, errors };
  feed.account = await igAccount(auth, id); // инсайты аккаунта — для «Обзора» и воронки в «Поведении» админки сайта
  return feed;
}

// Инсайты аккаунта: охват, просмотры профиля, клики по ссылке в био и подписчики по дням за 30 дней, демография подписчиков.
// Каждая метрика — отдельным запросом: Meta снимает метрики без предупреждения, сбой одной не должен ронять остальные
// (ошибки — в errors, как у аналитики YouTube). Право instagram_manage_insights уже в IG_SCOPES.
async function igAccount(auth, id) {
  const until = Math.floor(Date.now() / 1000),
    since = until - 30 * 86400;
  const out = {
    since: new Date(since * 1000).toISOString().slice(0, 10),
    until: new Date(until * 1000).toISOString().slice(0, 10),
    daily: {},
    totals: {},
    demographics: {},
    errors: {},
  };
  // reach и follower_count Meta отдаёт по дням (values); profile_views и website_clicks — только итогом за период (metric_type=total_value)
  for (const metric of ["reach", "follower_count"]) {
    try {
      const d = await fetchJson(
        igUrl(`${id}/insights`, { metric, period: "day", since: String(since), until: String(until), ...auth }),
      );
      const values = (d.data?.[0]?.values || []).map((v) => ({
        d: String(v.end_time || "").slice(0, 10),
        n: v.value ?? null,
      }));
      out.daily[metric] = values;
      out.totals[metric] = values.reduce((s, v) => s + (v.n || 0), 0); // follower_count по дням — прирост за день, итог — прирост за период
    } catch (err) {
      out.errors[metric] = err.message;
    }
  }
  for (const metric of ["profile_views", "website_clicks"]) {
    try {
      const d = await fetchJson(
        igUrl(`${id}/insights`, {
          metric,
          period: "day",
          metric_type: "total_value",
          since: String(since),
          until: String(until),
          ...auth,
        }),
      );
      out.daily[metric] = [];
      out.totals[metric] = d.data?.[0]?.total_value?.value ?? null;
    } catch (err) {
      out.errors[metric] = err.message;
    }
  }
  for (const breakdown of ["age", "gender", "country", "city"]) {
    try {
      const d = await fetchJson(
        igUrl(`${id}/insights`, {
          metric: "follower_demographics",
          period: "lifetime",
          metric_type: "total_value",
          breakdown,
          ...auth,
        }),
      );
      const results = d.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
      out.demographics[breakdown] = results
        .map((r) => ({ key: (r.dimension_values || []).join(", "), n: r.value }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 15);
    } catch (err) {
      out.errors[`demographics_${breakdown}`] = err.message;
    }
  }
  return out;
}

// ---------- Pinterest (API v5) ----------

function pinAuthorizeUrl(env, request, state) {
  const url = new URL("https://www.pinterest.com/oauth/");
  url.search = new URLSearchParams({
    client_id: env.PINTEREST_APP_ID,
    redirect_uri: redirectUri("pinterest"),
    response_type: "code",
    scope: [...PIN_SCOPES, ...(new URL(request.url).searchParams.get("publish") === "1" ? [PIN_WRITE_SCOPE] : [])].join(
      ",",
    ),
    state,
  }).toString();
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
    scope: r.scope || params.scope || null,
    updated_at: new Date(now).toISOString(),
  };
}

const pinExchange = (env, request, code) =>
  pinToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri("pinterest") });

// Access-токен живёт 30 дней: продлеваем, когда осталось меньше 7; refresh-токен живёт год — потом снова /login/pinterest.
async function pinRefreshIfNeeded(env, tokens) {
  const now = Date.now();
  if (tokens.expires_at - now > 7 * DAY) return tokens;
  if (!tokens.refresh_token || (tokens.refresh_expires_at && tokens.refresh_expires_at <= now))
    throw new Refused("social.pinterest_token_expired");
  const fresh = await pinToken(env, {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    scope: tokens.scope || PIN_SCOPES.join(","),
  });
  if (!fresh.refresh_expires_at) fresh.refresh_expires_at = tokens.refresh_expires_at;
  await kvPut(env, "pinterest:tokens", fresh);
  return fresh;
}

// Все доски и все пины каждой доски — по страницам (bookmark, по PIN_PAGE_SIZE), с pin_metrics: 90 дней и lifetime прямо в
// списке. Видео-просмотры есть только в pins/{id}/analytics (окно до 90 дней): за прогон — PIN_ANALYTICS_PINS пинов по очереди
// pinAnalyticsQueue (потолок — лимит API trial access Pinterest), цифры копятся в KV pinterest:analytics (as_of — день замера).
async function pinFeed(token, env = null) {
  const get = (path, params = {}) =>
    fetchJson(`${PIN_API}/${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });
  const page = { page_size: String(PIN_PAGE_SIZE) };
  const user = await get("user_account");
  const boardList = await pinPages(get, "boards", page);
  const boards = boardList.items;
  const pinsByBoard = {},
    errors = [];
  let pages = boardList.pages,
    more = boardList.more;
  for (const b of boards) {
    // pin_metrics=true: цифры за 90 дней и за всё время у каждого пина прямо в списке — без отдельного запроса.
    // Откажет Pinterest в этом параметре — ошибка в errors, список берётся как раньше, без цифр: фид из-за неё не падает
    let list;
    try {
      list = await pinPages(get, `boards/${b.id}/pins`, { ...page, pin_metrics: "true" });
    } catch (err) {
      errors.push(`pin_metrics: ${err.message}`);
      list = await pinPages(get, `boards/${b.id}/pins`, page);
    }
    pinsByBoard[b.id] = list.items;
    pages += list.pages;
    more ||= list.more;
  }
  const all = [
    ...new Map(
      Object.values(pinsByBoard)
        .flat()
        .filter((p) => p.id)
        .map((p) => [String(p.id), p]),
    ).values(),
  ];
  const cache = (env && (await kvGet(env, "pinterest:analytics"))?.items) || {};
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  const end = Date.now(),
    start = end - (PIN_STATS_DAYS - 1) * 86_400_000;
  let asked = 0,
    got = 0;
  for (const p of pinAnalyticsQueue(all, cache, PIN_ANALYTICS_PINS, end)) {
    asked++;
    try {
      const r = await get(`pins/${p.id}/analytics`, {
        start_date: day(start),
        end_date: day(end),
        metric_types: "IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK,VIDEO_MRC_VIEW",
      });
      const s = pinStats(r);
      if (s) {
        cache[String(p.id)] = { ...s, as_of: day(end) };
        got++;
      } else errors.push({ empty: r }); // 200 без цифр — тоже в errors, с формой ответа (pinEmptyReason)
    } catch (err) {
      errors.push(err.message);
      // Упёрлись в лимит (API Pinterest или подзапросов воркера): дальше спрашивать бесполезно — остальные пины придут следующей ночью
      if (pinAnalyticsStop(err.message)) break;
    }
  }
  // В кэше — только пины, что есть в фиде (удалённый пин уходит из кэша; список неполный — ничего не чистим)
  const ids = new Set(all.map((p) => String(p.id)));
  const kept = more ? cache : Object.fromEntries(Object.entries(cache).filter(([id]) => ids.has(id)));
  if (env) await kvPut(env, "pinterest:analytics", { updated_at: new Date(end).toISOString(), items: kept });
  const feed = normalizePinterest(user, boards, pinsByBoard, kept, end);
  // equal errors are counted (×N): the network's words as a string, an answer without numbers by its shape (coded words)
  const counts = new Map();
  for (const e of errors) {
    const key = typeof e === "string" ? e : JSON.stringify(pinEmptyReason(e.empty));
    counts.set(key, { e, n: (counts.get(key)?.n || 0) + 1 });
  }
  const pins = feed.boards.flatMap((b) => b.pins);
  feed.analytics = {
    asked,
    got,
    days: PIN_STATS_DAYS,
    pins: pins.length,
    pages,
    more, // пинов в фиде, страниц списков за прогон; more — упёрлись в предел страниц
    with_stats: pins.filter((p) => p.stats).length, // с цифрами за 90 дней из любого источника (analytics сейчас или раньше, pin_metrics списка)
    from_analytics: pins.filter((p) => kept[p.id]).length, // из них — из pins/{id}/analytics (в том числе прошлых ночей, as_of у пина)
    from_list: pins.filter((p) => p.stats && !kept[p.id]).length, // только из pin_metrics списка (без видео-просмотров)
    with_lifetime: pins.filter((p) => p.lifetime).length, // с цифрами за всё время (lifetime_metrics списка)
    errors: [...counts.values()].map(({ e, n }) =>
      typeof e === "string" ? (n > 1 ? `${e} ×${n}` : e) : pinEmptyReason(e.empty, n),
    ),
  };
  return feed;
}

// ---------- YouTube (Data API v3 + Analytics API, вход через Google) ----------
// Публичное (видео и Shorts со счётчиками) — в /youtube/feed.json для сайта, только публичные видео.
// Закрытая аналитика (время просмотра, удержание, источники, аудитория) — в KV youtube:analytics,
// наружу только через /youtube/analytics.json под паролем DASHBOARD_PASSWORD (раздел «YouTube» админки сайта).

const YT_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const YT_TOKEN = "https://oauth2.googleapis.com/token";
const YT_API = "https://www.googleapis.com/youtube/v3";
const YT_ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];
// Субтитры (captions.list и captions.download) Google отдаёт только с правом youtube.force-ssl — тем же, что нужно автокомментарию:
// его даёт вход /login/youtube?comments=1. Оно необязательное: фид его не требует (scopeOk — только YT_SCOPES); без него
// ytCaptionsSync пишет в статус «нет права» и ничего не тратит.
const YT_CAPTIONS_SCOPE = COMMENT_SCOPES.youtube;
const YT_MAX_VIDEOS = 500; // сколько загрузок разбирать (по 50 за запрос)
const YT_RETENTION_VIDEOS = 6; // кривые удержания у стольких свежих публикаций
const YT_DAYS = 90; // дневной график

// /login/youtube?comments=1 — тот же вход плюс право на комментарий от канала (youtube.force-ssl, автокомментарий #111).
// Фид его не требует: scopeOk проверяет только YT_SCOPES, а право на комментарий автокомментарий проверяет сам.
// /login/youtube?drive=1 — тот же вход плюс чтение Google Диска (DRIVE_SCOPE): по нему автопостинг сам забирает новые ролики из
// папки видеобиблиотеки (autopost.mjs, checkDrive). Тоже необязательное; выданные раньше права Google сохраняет сам
// (include_granted_scopes).
// /login/youtube?upload=1 — тот же вход плюс право загружать видео (YT_UPLOAD_SCOPE): по нему автопостинг публикует Shorts
// (publish.mjs). Необязательное, как и два других.
function ytAuthorizeUrl(env, request, state) {
  const url = new URL(YT_AUTH);
  const asked = new URL(request.url).searchParams;
  const comments = asked.get("comments") === "1",
    drive = asked.get("drive") === "1",
    upload = asked.get("upload") === "1";
  url.search = new URLSearchParams({
    client_id: env.YOUTUBE_CLIENT_ID,
    redirect_uri: redirectUri("youtube"),
    response_type: "code",
    scope: [
      ...YT_SCOPES,
      ...(comments ? [COMMENT_SCOPES.youtube] : []),
      ...(drive ? [DRIVE_SCOPE] : []),
      ...(upload ? [YT_UPLOAD_SCOPE] : []),
    ].join(" "),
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
    body: new URLSearchParams({
      client_id: env.YOUTUBE_CLIENT_ID,
      client_secret: env.YOUTUBE_CLIENT_SECRET,
      ...params,
    }),
  });
  const now = Date.now();
  return {
    access_token: r.access_token,
    expires_at: now + (r.expires_in || 3600) * 1000,
    refresh_token: r.refresh_token || null,
    scope: r.scope || "",
    updated_at: new Date(now).toISOString(),
  };
}

const ytGet = (token, url, params) =>
  fetchJson(`${url}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });

async function ytExchange(env, request, code) {
  const t = await ytToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri("youtube") });
  if (!t.refresh_token) throw new Refused("social.google_no_refresh_token");
  const ch = (await ytGet(t.access_token, `${YT_API}/channels`, { part: "id", mine: "true" })).items?.[0];
  if (!ch) throw new Refused("social.youtube_no_channel");
  return { ...t, channel_id: ch.id };
}

// Access-токен Google живёт час, refresh-токен — пока его не отзовут (приложение в режиме In production).
async function ytRefreshIfNeeded(env, tokens) {
  if (tokens.expires_at - Date.now() > 5 * 60_000) return tokens;
  let fresh;
  try {
    fresh = await ytToken(env, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  } catch (err) {
    if (/invalid_grant|expired|revoked/i.test(err.message)) throw new Refused("social.youtube_access_revoked");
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
  const ch = (await ytGet(token, `${YT_API}/channels`, { part: "snippet,statistics,contentDetails", mine: "true" }))
    .items?.[0];
  if (!ch) throw new Refused("social.youtube_channel_not_found");
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  const ids = [];
  let pageToken = "";
  while (uploads && ids.length < YT_MAX_VIDEOS) {
    const r = await ytGet(token, `${YT_API}/playlistItems`, {
      part: "contentDetails",
      playlistId: uploads,
      maxResults: "50",
      ...(pageToken ? { pageToken } : {}),
    });
    ids.push(...(r.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean));
    pageToken = r.nextPageToken || "";
    if (!pageToken) break;
  }
  const videos = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await ytGet(token, `${YT_API}/videos`, {
      part: "snippet,statistics,contentDetails,status",
      id: ids.slice(i, i + 50).join(","),
      maxResults: "50",
    });
    videos.push(...(r.items || []));
  }
  const items = videos
    .map((v) => {
      const seconds = ytSeconds(v.contentDetails?.duration);
      const short = ytIsShort(seconds);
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

// ---------- субтитры YouTube: текст роликов для сайта, когда его нет с NAS (docs/SUBTITLES.md) ----------
// Ключ KV youtube:captions — { fetched_at, status, items: { <id ролика>: { status, checked_at, track_id, kind, language, updated, vtt } } };
// наружу — /youtube/captions.json (как фиды — открыто), только публичные ролики из youtube:feed. За запуск —
// CAPTIONS_PER_RUN роликов (по умолчанию 30, не больше 36). Потолок держит квота YouTube Data API, а не Cloudflare (на платном плане
// Workers 10 000 подзапросов на запуск): 250 единиц на ролик (captions.list 50 + download 200), 36 роликов — 9 000 из дневных 10 000,
// остальное — фид и дневные проверки свежих роликов. Бекфил всего канала идёт сам за неделю, дальше — только новые и свежие.
async function ytCaptionsSync(env) {
  const at = new Date().toISOString();
  const prev = (await kvGet(env, "youtube:captions")) || { items: {} };
  const save = (status, items = prev.items) =>
    kvPut(env, "youtube:captions", { fetched_at: at, status: { at, ...status }, items });
  let tokens = await kvGet(env, "youtube:tokens");
  if (!tokens) return save({ ok: false, ...refuse("social.youtube_not_connected") });
  if (!String(tokens.scope || "").includes(YT_CAPTIONS_SCOPE))
    return save({ ok: false, ...refuse("social.captions_scope_missing") });
  const feed = await kvGet(env, "youtube:feed");
  const videos = feed?.items || [];
  const queue = captionQueue(videos, prev, Date.now(), {
    limit: Math.min(Math.max(Number(env.CAPTIONS_PER_RUN) || 30, 1), 36),
  });
  const items = { ...prev.items };
  const counts = { checked: 0, ok: 0, none: 0, error: 0 };
  try {
    tokens = await ytRefreshIfNeeded(env, tokens);
  } catch (err) {
    return save({ ok: false, ...refusalOf(err) });
  }
  for (const v of queue) {
    counts.checked++;
    const was = items[v.id] || {};
    try {
      const list = await ytGet(tokens.access_token, `${YT_API}/captions`, { part: "snippet", videoId: v.id });
      const track = pickCaptionTrack(list.items);
      if (!track) {
        items[v.id] = { status: "none", checked_at: at };
        counts.none++;
        continue;
      }
      const sn = track.snippet;
      // та же дорожка без изменений — не скачиваем заново
      if (was.status === "ok" && was.track_id === track.id && was.updated === sn.lastUpdated) {
        items[v.id] = { ...was, checked_at: at };
        counts.ok++;
        continue;
      }
      const res = await fetch(`${YT_API}/captions/${encodeURIComponent(track.id)}?tfmt=vtt`, {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok)
        throw res.status === 403
          ? new Refused("social.captions_download_closed")
          : new Error(`captions.download ${res.status}`);
      const vtt = (await res.text()).slice(0, 400_000);
      items[v.id] = {
        status: "ok",
        checked_at: at,
        track_id: track.id,
        kind: String(sn.trackKind || "").toLowerCase(),
        language: sn.language || null,
        updated: sn.lastUpdated || null,
        vtt,
      };
      counts.ok++;
    } catch (err) {
      // квота кончилась — дальше в этом запуске смысла нет
      const failure = refusalOf(err);
      items[v.id] = {
        ...was,
        status: was.status === "ok" ? "ok" : "error",
        checked_at: at,
        error: failure.error.slice(0, 300),
        ...(failure.params ? { params: failure.params } : {}),
      };
      counts.error++;
      if (/quota/i.test(err.message)) break;
    }
  }
  // ролики, которых больше нет в публичном фиде (удалены, закрыты), не отдаём и не храним
  const live = new Set(videos.map((v) => v.id));
  for (const id of Object.keys(items)) if (!live.has(id)) delete items[id];
  const ready = Object.values(items).filter((x) => x.status === "ok").length;
  await save(
    {
      ok: counts.error === 0 || counts.ok > 0,
      ...counts,
      ready,
      videos: videos.length,
      waiting: videos.length - ready,
    },
    items,
  );
  return { ok: true, ...counts, ready };
}

async function ytAnalytics(token, channel, items) {
  const end = Date.now() - DAY; // за сегодня данных ещё нет
  const endDate = ymd(end);
  const start28 = ymd(end - 27 * DAY);
  const startDays = ymd(end - (YT_DAYS - 1) * DAY);
  const lifetime = (channel.created_at || "2005-04-23").slice(0, 10);
  const out = {
    fetched_at: new Date().toISOString(),
    channel,
    period: { start: start28, end: endDate, days_from: startDays },
    errors: {},
  };
  const run = async (key, params) => {
    try {
      out[key] = await ytReport(token, { endDate, ...params });
    } catch (err) {
      out[key] = [];
      out.errors[key] = err.message;
    }
  };
  await run("daily", {
    startDate: startDays,
    dimensions: "day",
    metrics:
      "views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost,likes,comments,shares",
    sort: "day",
  });
  await run("videos", {
    startDate: lifetime,
    dimensions: "video",
    metrics:
      "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained",
    sort: "-views",
    maxResults: "200",
  });
  await run("traffic", {
    startDate: start28,
    dimensions: "insightTrafficSourceType",
    metrics: "views,estimatedMinutesWatched",
    sort: "-views",
  });
  await run("devices", {
    startDate: start28,
    dimensions: "deviceType",
    metrics: "views,estimatedMinutesWatched",
    sort: "-views",
  });
  await run("countries", {
    startDate: start28,
    dimensions: "country",
    metrics: "views,estimatedMinutesWatched",
    sort: "-views",
    maxResults: "15",
  });
  await run("demographics", {
    startDate: start28,
    dimensions: "ageGroup,gender",
    metrics: "viewerPercentage",
    sort: "gender,ageGroup",
  });
  await run("subscribed", {
    startDate: start28,
    dimensions: "subscribedStatus",
    metrics: "views,estimatedMinutesWatched,averageViewDuration",
  });
  await run("content_types", {
    startDate: start28,
    dimensions: "creatorContentType",
    metrics: "views,estimatedMinutesWatched,averageViewDuration,subscribersGained",
  });
  await run("impressions", {
    startDate: start28,
    dimensions: "video",
    metrics: "videoThumbnailImpressions,videoThumbnailImpressionsClickRate",
    sort: "-videoThumbnailImpressions",
    maxResults: "50",
  });
  out.retention = {};
  for (const v of items.filter((i) => i.seconds > 0).slice(0, YT_RETENTION_VIDEOS)) {
    try {
      out.retention[v.id] = await ytReport(token, {
        startDate: lifetime,
        endDate,
        dimensions: "elapsedVideoTimeRatio",
        metrics: "audienceWatchRatio",
        filters: `video==${v.id}`,
      });
    } catch (err) {
      out.errors[`retention ${v.id}`] = err.message;
    }
  }
  out.items = Object.fromEntries(
    items.map((i) => [
      i.id,
      {
        title: i.title,
        short: i.short,
        privacy: i.privacy,
        published_at: i.published_at,
        seconds: i.seconds,
        thumbnail: i.thumbnail,
        url: i.url,
        views: i.views,
        likes: i.likes,
        comments: i.comments,
      },
    ]),
  );
  return out;
}

// ---------- закрытый дашборд ----------

const dashAuthorized = (env, request) => passwordMatches(request, env.DASHBOARD_PASSWORD);

// Перебор пароля: после FAIL_LIMIT неверных попыток с одного IP — отказ 429 на LOCK_SECONDS (числа и шаг счётчика — shared/auth.mjs,
// одни на сайт и оба воркера). Счётчик — в кэше Cloudflare этого дата-центра: он не тратит суточную квоту записей KV, которую
// иначе выжигал бы любой перебор с пула адресов и ронял бы ночную запись лент и токенов. Считаются только запросы с заголовком
// Authorization: первый ответ 401 браузеру (без заголовка) попыткой не является. Сетевой лимит на 401 — правило WAF Rate limiting
// (docs/SECURITY.md).
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
const FAILS = cacheFailStore("social-throttle");
async function dashGate(env, request) {
  const g = await countedGate(FAILS, clientIp(request), () => dashAuthorized(env, request), {
    attempted: !!request.headers.get("authorization"),
  });
  if (g.locked) return json({ error: "too many attempts" }, 429, { "Retry-After": String(LOCK_SECONDS) });
  if (g.ok) console.log(passwordLoginLine(request)); // the evidence for API_PASSWORD=off (shared/auth.mjs)
  return g.ok ? null : dashDenied(env);
}

const dashDenied = (env) =>
  env.DASHBOARD_PASSWORD
    ? new Response(say("social.password_needed"), {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"',
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        },
      })
    : new Response(say("social.password_not_set"), {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });

// ---------- расписание ----------
// Ночь — один запуск в 03:00 UTC (решение Тёмы 28.11.2026: аккаунт на платном плане Workers, 10 000 подзапросов на запуск вместо 50,
// 15 минут на ночной крон): все сети по очереди, затем субтитры YouTube (по свежему фиду), затем пересборка сайта, если хоть одна сеть
// обновилась за сутки. До этого сети были разнесены по трём запускам (03:00, 03:10, 03:20) — из-за 50 подзапросов бесплатного плана.
const NIGHTLY_CRON = "0 3 * * *";
const NIGHTLY = ["tiktok", "instagram", "telegram", "pinterest", "youtube"];
// Свежие ролики по расписанию публикаций (docs/ANNOUNCE.md): в окне (FRESH_SLOTS по FRESH_TZ, плюс FRESH_WATCH_HOURS после него)
// каждые пять минут, в остальное время раз в час воркер смотрит первую страницу каждой сети; новый id → полная синхронизация
// сети и пересборка сайта, чтобы фид постов и «Контент» обновились через несколько минут после выхода ролика.
const FRESH_CRON = "*/5 15-20 * * 1,4"; // UTC с запасом на зимнее и летнее время; точное окно по Вене проверяет inSlot
const HOURLY_CRON = "0 * * * *";

// ---------- общее ----------

const adapters = {
  tiktok: {
    authorizeUrl: ttAuthorizeUrl,
    exchange: ttExchange,
    refresh: ttRefreshIfNeeded,
    feed: (t) => ttFeed(t.access_token),
    owner: (t) => t.open_id,
    scopeOk: (t) => t.scope.includes("video.list"),
  },
  instagram: {
    authorizeUrl: igAuthorizeUrl,
    exchange: igExchange,
    refresh: igRefreshIfNeeded,
    feed: (t, env) => igFeed(env, t),
    owner: (t) => t.user_id,
    scopeOk: () => true,
  },
  pinterest: {
    authorizeUrl: pinAuthorizeUrl,
    exchange: pinExchange,
    refresh: pinRefreshIfNeeded,
    feed: (t, env) => pinFeed(t.access_token, env),
    owner: async (t) => (await pinFeed(t.access_token)).user?.username || "pinterest",
    scopeOk: () => true,
  },
  youtube: {
    authorizeUrl: ytAuthorizeUrl,
    exchange: ytExchange,
    refresh: ytRefreshIfNeeded,
    feed: (t, env) => ytFeed(env, t),
    owner: (t) => t.channel_id,
    scopeOk: (t) => YT_SCOPES.every((s) => t.scope.includes(s)),
  },
};
const feedCount = (feed) =>
  feed.items?.length ?? feed.videos?.length ?? (feed.boards || []).reduce((s, b) => s + b.pins.length, 0);
const PLATFORM_NAME = Object.fromEntries(FEED_NETWORKS.map((n) => [n.id, n.name])); // справочник сетей — shared/networks.mjs
const ALL_FEEDS = [...PLATFORMS, "telegram"]; // Telegram — без входа: публичная веб-версия канала

// ---------- Telegram: публичный канал, без ключей и входа (t.me/s/<канал>; канал — из data/links.json через shared/site.mjs) ----------
// Страниц по ~20 постов назад — TELEGRAM_PAGES (по умолчанию 10 ≈ 200 постов: маркетологу нужны все живые ссылки канала, не только
// свежие); LINK_DOMAIN (shared/site.mjs) — домен коротких ссылок, по нему у ссылок постов ставится флаг short (трекабельная)
async function tgFeed(env) {
  const channel = TELEGRAM_CHANNEL;
  if (!channel) throw new Refused("social.telegram_channel_missing");
  const base = (env.TELEGRAM_BASE || "https://t.me").replace(/\/$/, "");
  const pages = Math.min(Math.max(Number(env.TELEGRAM_PAGES) || 10, 1), 30);
  const opts = { linkDomain: LINK_DOMAIN };
  const all = new Map();
  let subscribers = null,
    url = `${base}/s/${channel}`;
  for (let i = 0; i < pages && url; i++) {
    const res = await fetch(url, {
      headers: { "accept-language": "ru,en;q=0.8", "user-agent": "Mozilla/5.0 (compatible; daetotyoma-social/1.0)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Refused("social.telegram_answered", { status: res.status });
    const { subscribers: subs, posts, more } = parseTelegramPage(await res.text(), channel, opts);
    if (subs != null && subscribers == null) subscribers = subs;
    let added = 0;
    for (const p of posts)
      if (!all.has(p.id)) {
        all.set(p.id, p);
        added++;
      }
    if (!added || !posts.length) break;
    const oldest = Math.min(...posts.map((p) => p.id));
    url = more ? (more.startsWith("http") ? more : base + more) : `${base}/s/${channel}?before=${oldest}`;
  }
  const posts = [...all.values()]
    .sort((a, b) => b.id - a.id)
    .map((p) => ({
      id: p.id,
      date: p.date,
      text: p.text,
      html: p.html,
      links: p.links,
      video: p.video,
      photos: p.photos.length,
      views: tgNumber(p.views),
      reactions: p.reactions,
      ...(p.poll ? { poll: p.poll } : {}),
      url: p.url,
    }));
  return { fetched_at: new Date().toISOString(), channel, url: `https://t.me/${channel}`, subscribers, posts };
}

// Подписчики по дням: после каждой удачной синхронизации — точка на сегодня (до двух лет), чтобы видеть рост в админке сайта.
// Оба числа точки — по формулам единого источника истины (shared/metrics.mjs → historyPoint): подписчики из фида (у TikTok
// фид сырой, follower_count) и сумма просмотров роликов фида; у Pinterest и Telegram просмотров нет. Так приросты в «Росте»
// считаются от тех же величин, что показывает сайт (channel.views YouTube больше не используется — это другая величина).
/** Точка истории на сегодня: n — подписчики, v — суммарные просмотры (если есть); до 730 точек, в фиде — поле history. */
async function appendHistory(env, platform, n, v = null) {
  const hist = (await kvGet(env, `${platform}:history`)) || [];
  if (n == null) return hist;
  const d = new Date().toISOString().slice(0, 10);
  const out = [...hist.filter((h) => h.d !== d), { d, n, ...(v != null ? { v } : {}) }]
    .sort((a, b) => a.d.localeCompare(b.d))
    .slice(-730);
  await kvPut(env, `${platform}:history`, out);
  return out;
}

/** Coded words and nothing else ({ error: code, params }): not a line, not a third party's words. */
const isWords = (x) => !!x && typeof x === "object";
/** The `warning` of a status: one warning as it is (coded words reach the site as their line), several — their line. */
const warningOf = (warnings) => (warnings.length === 1 ? warnings[0] : warnings.map((w) => said(w)).join("; "));

async function syncPlatform(env, platform, source) {
  const t0 = Date.now();
  if (platform === "telegram") {
    try {
      const feed = await tgFeed(env);
      feed.history = await appendHistory(env, platform, historyPoint(platform, feed).n);
      await kvPut(env, "telegram:feed", feed);
      const status = { ok: true, source, items: feed.posts.length, ms: Date.now() - t0 };
      await setStatus(env, platform, status);
      return status;
    } catch (err) {
      const status = { ok: false, source, ...refusalOf(err), ms: Date.now() - t0 };
      await setStatus(env, platform, status);
      return status;
    }
  }
  const adapter = adapters[platform];
  let tokens = await kvGet(env, `${platform}:tokens`);
  if (!tokens) return { ok: false, source, ...refuse("social.not_connected", { platform }) };
  try {
    tokens = await adapter.refresh(env, tokens);
    const feed = await adapter.feed(tokens, env);
    // Warnings are coded words { error, params } (shared/refusal.mjs), or a line already put together here (a list of errors
    // that holds words of ours); the status gets one of them as it is, or the line of all of them (warningOf).
    const warnings = [];
    let scopes = null;
    if (
      platform === "pinterest" &&
      feed.analytics &&
      feed.analytics.asked &&
      !feed.analytics.got &&
      !feed.analytics.with_stats
    ) {
      const { asked, errors } = feed.analytics;
      const listed = errors.map((e) => said(e)).join("; ");
      const pins = refuse("social.pins_no_numbers_errors", { asked, errors: listed });
      warnings.push(
        !errors.length ? refuse("social.pins_no_numbers", { asked }) : errors.some(isWords) ? said(pins) : pins,
      );
    }
    if (platform === "instagram") {
      // Просмотры рилсов — отдельный запрос insights: без них фид «живой», но сайт теряет Instagram в топе и в цифрах. Нет просмотров
      // ни у одного ролика, а в прошлом фиде были — это сбой, а не жизнь: прошлый фид и история остаются, статус — ошибка
      const verdict = insightsVerdict(feed, await kvGet(env, "instagram:feed"));
      if (verdict.fatal)
        throw typeof verdict.error === "string"
          ? new Error(verdict.error)
          : new Refused(verdict.error.error, verdict.error.params);
      if (verdict.warning) warnings.push(verdict.warning);
      const accErrors = Object.entries(feed.account?.errors || {});
      if (accErrors.length)
        warnings.push(
          refuse("social.account_insights_failed", { errors: accErrors.map(([k, v]) => `${k} — ${v}`).join("; ") }),
        );
      // права токена — в статус; при «(#10)» сразу видно, какого права не хватает
      // («(#10)» is Meta's words inside a warning: looked for in its line, coded or not)
      scopes = await igScopes(env, tokens.access_token);
      if (scopes && warnings.some((w) => String(said(w)).includes("(#10)"))) {
        const granted = scopes.join(", ");
        warnings.push(
          !granted
            ? refuse("social.token_scopes_none")
            : scopes.includes("instagram_manage_insights") || scopes.includes("instagram_business_manage_insights")
              ? refuse("social.token_scopes", { scopes: granted })
              : refuse("social.token_scopes_no_insights", { scopes: granted }),
        );
      }
    }
    const point = historyPoint(platform, feed);
    feed.history = await appendHistory(env, platform, point.n, point.v);
    if (feed.account) {
      // инсайты аккаунта (демография подписчиков, охват, клики по ссылке в био) — закрытые данные: отдельный ключ, отдаётся
      // только /instagram/account.json под паролем; в открытой ленте их нет
      await kvPut(env, `${platform}:account`, {
        fetched_at: feed.fetched_at,
        user: feed.user,
        history: feed.history,
        account: feed.account,
      });
      delete feed.account;
    }
    await kvPut(env, `${platform}:feed`, feed);
    const status = {
      ok: true,
      source,
      items: feedCount(feed),
      ms: Date.now() - t0,
      ...(warnings.length ? { warning: warningOf(warnings) } : {}),
      ...(scopes ? { scopes } : {}),
    };
    await setStatus(env, platform, status);
    return status;
  } catch (err) {
    const status = { ok: false, source, ...refusalOf(err), ms: Date.now() - t0 };
    await setStatus(env, platform, status);
    return status;
  }
}

const feedIds = (platform, feed) =>
  platform === "tiktok"
    ? (feed?.videos || []).map((v) => String(v.id))
    : platform === "pinterest"
      ? (feed?.boards || []).flatMap((b) => (b.pins || []).map((x) => String(x.id)))
      : (feed?.items || []).map((i) => String(i.id));

/** Первая страница фида сети — только id: дёшево, чтобы спрашивать часто. */
async function firstPageIds(env, platform, tokens) {
  if (platform === "tiktok") {
    const d = await ttApi(`${TT_API}/video/list/?fields=id`, tokens.access_token, { max_count: 20 });
    return (d.videos || []).map((v) => String(v.id));
  }
  if (platform === "instagram") {
    const auth = await igAuth(env, tokens.access_token);
    const d = await fetchJson(igUrl(`${tokens.user_id}/media`, { fields: "id", limit: "20", ...auth }));
    return (d.data || []).map((m) => String(m.id));
  }
  if (platform === "pinterest") {
    const d = await fetchJson(`${PIN_API}/pins?${new URLSearchParams({ page_size: "25" })}`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    return (d.items || []).map((x) => String(x.id));
  }
  if (platform === "youtube") {
    const token = tokens.access_token;
    const ch = (await ytGet(token, `${YT_API}/channels`, { part: "contentDetails", mine: "true" })).items?.[0];
    const uploads = ch?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) return [];
    const r = await ytGet(token, `${YT_API}/playlistItems`, {
      part: "contentDetails",
      playlistId: uploads,
      maxResults: "20",
    });
    return (r.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  }
  return [];
}

// ---------- Автокомментарий канала под новым роликом (#111; решения — autocomment.mjs) ----------

/** Ролики сети из фида в одном виде для решения: id, время публикации, адрес. У Instagram — только рилсы. */
function commentVideos(platform, feed) {
  if (platform === "youtube")
    return (feed?.items || []).map((i) => ({ id: String(i.id), published_at: i.published_at, url: i.url }));
  if (platform === "instagram")
    return (feed?.items || [])
      .filter((i) => i.type === "REELS")
      .map((i) => ({ id: String(i.id), published_at: i.timestamp, url: i.permalink }));
  return [];
}

/** Есть ли у токена право на комментарий от владельца (без права — только пробный режим). */
async function canComment(env, platform, tokens) {
  if (platform === "youtube")
    return String(tokens.scope || "")
      .split(/\s+/)
      .includes(COMMENT_SCOPES.youtube);
  if (platform === "instagram")
    return ((await igScopes(env, tokens.access_token)) || []).includes(COMMENT_SCOPES.instagram);
  return false;
}

/** Опубликовать комментарий от аккаунта канала; вернуть id комментария. Закрепить через API нельзя ни в одной из сетей. */
async function postComment(env, platform, tokens, videoId, text) {
  if (platform === "youtube") {
    const r = await fetchJson(`${YT_API}/commentThreads?part=snippet`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        snippet: { channelId: tokens.channel_id, videoId, topLevelComment: { snippet: { textOriginal: text } } },
      }),
    });
    return r.id || null;
  }
  if (platform === "instagram") {
    const r = await fetchJson(
      igUrl(`${videoId}/comments`, { message: text, ...(await igAuth(env, tokens.access_token)) }),
      { method: "POST" },
    );
    return r.id || null;
  }
  throw new Refused("socialcomment.network_unsupported", { network: platform });
}

/**
 * Пройти по роликам сети и решить по каждому: опубликовать, пробный режим или пропуск — каждое решение в журнал
 * (platform autocomment). dry = true — только пробный режим, даже если всё включено (просмотр в /autocomment.json).
 */
async function autoComment(env, platform, tokens, ids, { source = "fresh", dry = false, log = true } = {}) {
  if (!AUTOCOMMENT_NETWORKS.includes(platform)) return [];
  const feed = await kvGet(env, `${platform}:feed`);
  const byId = new Map(commentVideos(platform, feed).map((v) => [v.id, v]));
  const key = `autocomment:${platform}`;
  let state = (await kvGet(env, key)) || {};
  const allowed = await canComment(env, platform, tokens).catch(() => false);
  const out = [];
  for (const id of ids) {
    const video = byId.get(String(id));
    if (!video) continue; // не ролик (фото, приватное видео) — молча мимо
    const at = new Date().toISOString();
    // просмотр решает и по старому ролику (возраст не важен: всё равно не публикует)
    let decision = decide({
      network: platform,
      bank: COMMENT_BANK,
      state,
      video,
      canComment: allowed,
      ...(dry ? { maxAgeHours: Infinity } : {}),
    });
    if (dry && decision.action === "post")
      decision = { ...decision, action: "dry-run", reason: refuse("social.preview_no_post") };
    let error = null; // the network's own words, or our refusal: { error, params }
    if (decision.action === "post") {
      try {
        const commentId = await postComment(env, platform, tokens, video.id, decision.text);
        state = remember(state, video.id, decision.question, at, { comment_id: commentId });
        await kvPut(env, key, state);
      } catch (err) {
        error = refusalOf(err);
      }
    }
    const entry = logEntry({ network: platform, video, decision, at, error, source });
    if (log) await logEvent(env, entry);
    out.push({
      video,
      action: error ? "error" : decision.action,
      reason: decision.reason,
      question: decision.question?.n ?? null,
      text: decision.text ?? null,
      ...(error ?? {}),
    });
  }
  return out;
}

// ---------- события «ролик вышел» для go (events.mjs, №595/№598): будильник audience-head сразу, а не часовым циклом ----------
const eventsKv = (env) => ({ get: (k) => kvGet(env, k), put: (k, v) => kvPut(env, k, v) });
/** Отправить очередь fresh:pending в go; ошибка не бросается — один раз (пока текст не изменился) попадает в журнал, ролик остаётся в очереди. */
async function sendFreshEvents(env, skip) {
  try {
    const kv = eventsKv(env),
      r = await flushFresh(env, kv, { skip });
    const error = r.errors.length
      ? say("social.fresh_events_undelivered", { errors: r.errors.map((e) => `${e.event}: ${said(e)}`).join("; ") })
      : null;
    if (await shouldLogError(kv, error))
      await logEvent(env, { at: new Date().toISOString(), platform: "fresh", source: "events", ok: false, error });
    return r.tried;
  } catch (err) {
    console.log(`fresh events: ${err.message}`);
    return new Set();
  }
}
/** Контроль go («через 10 минут поста в TG нет»): после freshCheck в окне публикаций и раз в час. Сбой go работу воркера не трогает. */
async function eventsTick(env) {
  try {
    const r = await tickEvents(env),
      kv = eventsKv(env),
      error = r.ok ? null : say("social.events_tick_failed", { reason: said(r) });
    if (await shouldLogError(kv, error))
      await logEvent(env, { at: new Date().toISOString(), platform: "fresh", source: "events-tick", ok: false, error });
  } catch (err) {
    console.log(`events tick: ${err.message}`);
  }
}

/** Есть ли новые ролики: сравнить первую страницу каждой сети с фидом в KV; новые → синхронизация сети и пересборка сайта. */
async function freshCheck(env, reason) {
  const found = [],
    errors = [];
  let tried = new Set(); // события, которые этот запуск уже отправлял: повторять их в тот же запуск нечего
  for (const p of PLATFORMS) {
    let tokens = await kvGet(env, `${p}:tokens`);
    if (!tokens) continue;
    try {
      tokens = await adapters[p].refresh(env, tokens);
      const known = new Set(feedIds(p, await kvGet(env, `${p}:feed`)));
      const fresh = (await firstPageIds(env, p, tokens)).filter((id) => !known.has(id));
      if (!fresh.length) continue;
      const st = await syncPlatform(env, p, reason);
      if (st.ok) found.push(`${PLATFORM_NAME[p]} +${fresh.length}`);
      else errors.push(`${PLATFORM_NAME[p]}: ${said(st)}`);
      // сначала сообщить go (до автокомментария: он ходит в сеть и может занять время), название и время — из только что синхронизированного фида
      if (st.ok) {
        const queued = await queueFresh(eventsKv(env), videoEvents(p, await kvGet(env, `${p}:feed`), fresh)).then(
          () => true,
          (err) => {
            console.log(`fresh events: ${err.message}`);
            return false;
          },
        );
        if (queued) tried = new Set([...tried, ...(await sendFreshEvents(env, tried))]);
      }
      if (st.ok)
        await autoComment(env, p, tokens, fresh, { source: reason }).catch((err) =>
          errors.push(say("social.autocomment_failed", { network: PLATFORM_NAME[p], reason: said(refusalOf(err)) })),
        );
    } catch (err) {
      errors.push(`${PLATFORM_NAME[p]}: ${said(refusalOf(err))}`);
    }
  }
  await sendFreshEvents(env, tried); // хвост очереди: что не ушло в прошлый запуск (go не отвечал)
  const deployed = found.length ? await triggerDeploy(env, `fresh: ${found.join(", ")}`) : false;
  const record = { at: new Date().toISOString(), reason, found, errors, deployed };
  await kvPut(env, "fresh:last", record);
  // в журнал — только когда что-то нашлось или сломалось (пустые ежечасные проверки журнал не засоряют)
  if (found.length || errors.length)
    await logEvent(env, {
      at: record.at,
      platform: "fresh",
      source: reason,
      ok: !errors.length,
      items: found.length,
      ...(found.length ? { note: refuse("social.fresh_found", { found: found.join(", ") }) } : {}),
      ...(errors.length ? { error: errors.join("; ") } : {}),
    });
  return record;
}

// ---------- автопостинг: подхват новых роликов с Google Диска (autopost.mjs) ----------
/** Вход Google воркера для Диска: свежий токен и его права; Google не подключён — null. */
async function googleAccess(env) {
  const tokens = await kvGet(env, "youtube:tokens");
  if (!tokens) return null;
  const fresh = await ytRefreshIfNeeded(env, tokens);
  return { token: fresh.access_token, scope: fresh.scope || "" };
}
/** Проверка Диска — в журнал (platform autopost), когда что-то пришло или сломалось по-новому: одна и та же ошибка каждый час журнал не засоряет. */
async function logDriveCheck(env, last, prev = null) {
  // the same refusal is the same code with the same parameters
  const same =
    last.error === prev?.error && JSON.stringify(last.params ?? null) === JSON.stringify(prev?.params ?? null);
  if (!last.added.length && (last.ok || same)) return;
  await logEvent(env, {
    at: last.at,
    platform: "autopost",
    source: last.reason,
    ok: last.ok,
    items: last.added.length,
    ...(last.added.length ? { note: refuse("social.drive_queued", { files: last.added.join(", ") }) } : {}),
    ...(last.error ? { error: last.error, ...(last.params ? { params: last.params } : {}) } : {}),
  });
}
const autopostDeps = (env) => ({
  google: () => googleAccess(env),
  scope: async () => (await kvGet(env, "youtube:tokens"))?.scope ?? null,
  publishAccess: () => publishAccess(env),
  log: (last) => logDriveCheck(env, last),
});
async function driveCheck(env, reason) {
  const prev = (await kvGet(env, DRIVE_KEY))?.last || null;
  const last = await checkDrive(env, { google: () => googleAccess(env), reason });
  if (!last.idle) await logDriveCheck(env, last, prev);
}

// ---------- автопостинг: публикация в сети (publish.mjs) ----------
const FB_PAGE_SCOPE = "pages_manage_posts";
/** Есть ли у входов сетей право публикации — для страницы очереди, без запросов в сети: права Google лежат в токене, права Meta
 *  записывает в статус Instagram каждая синхронизация (igScopes). null — ещё неизвестно. */
async function publishAccess(env) {
  const google = (await kvGet(env, "youtube:tokens"))?.scope ?? null;
  const meta = (await kvGet(env, "instagram:status"))?.scopes ?? null;
  const threads = await kvGet(env, THREADS_KEY);
  const pin = await kvGet(env, "pinterest:tokens");
  return {
    youtube: google == null ? null : google.includes(YT_UPLOAD_SCOPE),
    instagram: meta ? meta.includes("instagram_content_publish") : null,
    facebook: meta ? meta.includes(FB_PAGE_SCOPE) : null,
    threads: !!threads && threads.expires_at > Date.now(),
    pinterest: pin ? String(pin.scope || "").includes(PIN_WRITE_SCOPE) : null,
  };
}
/** Вход Pinterest для публикации: токен (продлённый, если пора) и его права; не подключён — null. */
async function pinterestAccess(env) {
  const tokens = await kvGet(env, "pinterest:tokens");
  if (!tokens) return null;
  const fresh = await pinRefreshIfNeeded(env, tokens);
  return { token: fresh.access_token, scope: fresh.scope || "" };
}
/** Вход Threads для публикации: аккаунт и токен, продлённый, если пора; не подключён — null, истёк — ошибка словами. */
async function threadsAccess(env) {
  const tokens = await kvGet(env, THREADS_KEY);
  if (!tokens) return null;
  const fresh = await threadsRefreshIfNeeded(tokens, { save: (t) => kvPut(env, THREADS_KEY, t) });
  return { user_id: fresh.user_id, token: fresh.access_token };
}
/** Вход Instagram для публикации: аккаунт, подпись запросов и права токена; не подключён — null. */
async function instagramAccess(env) {
  const tokens = await kvGet(env, "instagram:tokens");
  if (!tokens) return null;
  const fresh = await igRefreshIfNeeded(env, tokens);
  return {
    user_id: fresh.user_id,
    auth: await igAuth(env, fresh.access_token),
    scopes: await igScopes(env, fresh.access_token),
  };
}
/**
 * Страница Facebook для Reels: её id — из прав входа Meta (к каким страницам выдано pages_manage_posts), токен страницы — у
 * самой страницы. Вход тот же, что у Instagram: отдельного входа Facebook нет. Нет входа — null, нет права — отказ кодом { error, params }.
 */
async function facebookAccess(env) {
  const tokens = await kvGet(env, "instagram:tokens");
  if (!tokens) return null;
  const user = await igRefreshIfNeeded(env, tokens);
  const debug =
    (
      await fetchJson(
        igUrl("debug_token", {
          input_token: user.access_token,
          access_token: `${env.INSTAGRAM_APP_ID}|${env.INSTAGRAM_APP_SECRET}`,
        }),
      )
    ).data || {};
  const pageId = (debug.granular_scopes || []).find((g) => g.scope === FB_PAGE_SCOPE)?.target_ids?.[0];
  if (!pageId) return refuse("social.facebook_page_scope_missing", { scope: FB_PAGE_SCOPE });
  const page = await fetchJson(igUrl(pageId, { fields: "access_token", ...(await igAuth(env, user.access_token)) }));
  if (!page.access_token) return refuse("social.facebook_page_token_missing");
  return { id: String(pageId), token: page.access_token, auth: await igAuth(env, page.access_token) };
}
/** Публикация того, чьё время пришло; итог — в журнал (platform autopost): что вышло со ссылками и что не вышло. */
async function publishCheck(env) {
  return publishDue(env, {
    read: () => readQueue(env),
    patch: (id, patch) => patchItem(env, id, patch),
    settings: () => readSettings(env),
    access: {
      google: () => googleAccess(env),
      instagram: () => instagramAccess(env),
      facebook: () => facebookAccess(env),
      threads: () => threadsAccess(env),
      pinterest: () => pinterestAccess(env),
    },
    fileUrl: (item) => `${SOCIAL_URL}/autopost/file/${item.id}/${item.file_token}`,
    log: (out) =>
      logEvent(env, {
        at: new Date().toISOString(),
        platform: "autopost",
        source: "publish",
        ok: out.ok,
        items: out.published.length,
        ...(out.published.length
          ? {
              note: refuse("social.published", {
                posts: out.published.map((p) => `${networkName(p.network)} ${p.url || p.id}`).join(", "),
              }),
            }
          : {}),
        ...(out.errors.length ? { error: out.errors.join("; ") } : {}),
      }),
  });
}

async function triggerDeploy(env, title) {
  if (!env.DEPLOY_HOOK_URL) return false;
  const at = new Date().toISOString();
  try {
    const res = await fetch(env.DEPLOY_HOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trigger_title: title }),
    });
    await logEvent(env, {
      at,
      platform: "deploy",
      source: title,
      ok: res.ok,
      ...(res.ok ? {} : refuse("social.deploy_hook_answered", { status: res.status })),
    });
    return res.ok;
  } catch (err) {
    await logEvent(env, { at, platform: "deploy", source: title, ok: false, error: `deploy hook: ${err.message}` });
    return false;
  }
}

const STATE_SECONDS = 600; // how long the state cookie of a login lives
/** The start of a login: where to send the browser and the one-time state the callback will look for in the cookie. */
function loginStart(env, request, platform, authorizeUrl = adapters[platform].authorizeUrl) {
  // вход Google с ?drive=1 помечен в состоянии: итог входа скажет, выдано ли право Диска
  const state = `${platform}.${platform === "youtube" && new URL(request.url).searchParams.get("drive") === "1" ? "drive." : ""}${crypto.randomUUID().replace(/-/g, "")}`;
  return { location: authorizeUrl(env, request, state), state, max_age: STATE_SECONDS };
}
const threadsAuthorize = (e, _request, state) => threadsAuthorizeUrl(e, redirectUri("threads"), state);
async function handleLogin(env, request, platform, authorizeUrl = adapters[platform].authorizeUrl) {
  const { location, state } = loginStart(env, request, platform, authorizeUrl);
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      "Set-Cookie": `social_state=${state}; Path=/callback; Max-Age=${STATE_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}

/** Код из адреса обратного вызова — { code }; сеть отказала или состояние не совпало с кукой этого входа — { refused: страница }. */
function callbackCode(env, request, platform) {
  const params = new URL(request.url).searchParams;
  if (params.get("error")) {
    return {
      refused: page(
        400,
        say("social.access_denied_title"),
        say("social.access_denied", {
          message: esc(params.get("error_description") || params.get("error_message") || params.get("error")),
          login: loginUrl(platform),
        }),
        env,
      ),
    };
  }
  const cookieState = (request.headers.get("cookie") || "").match(/(?:^|;\s*)social_state=([^;]+)/)?.[1];
  if (
    !params.get("code") ||
    !cookieState ||
    cookieState !== params.get("state") ||
    !cookieState.startsWith(`${platform}.`)
  ) {
    return {
      refused: page(400, say("social.link_stale_title"), say("social.link_stale", { login: loginUrl(platform) }), env),
    };
  }
  return { code: params.get("code") };
}

/**
 * Вход Threads: сети без ленты общий handleCallback не подходит (он синхронизирует фид). Токен — в KV, аккаунт привязан к первому
 * вошедшему, как у остальных сетей; итог — в журнал (platform threads).
 */
async function handleThreadsCallback(env, request) {
  const { code, refused } = callbackCode(env, request, "threads");
  if (refused) return refused;
  let tokens;
  try {
    tokens = await threadsExchange(env, redirectUri("threads"), code);
  } catch (err) {
    return page(500, say("social.login_failed_title"), esc(said(refusalOf(err))), env);
  }
  const owner = await kvGet(env, "threads:owner");
  if (owner && owner.id !== tokens.user_id)
    return page(403, say("social.other_account_title"), say("social.other_account"), env);
  if (!owner) await kvPut(env, "threads:owner", { id: tokens.user_id, at: new Date().toISOString() });
  await kvPut(env, THREADS_KEY, tokens);
  await setStatus(env, "threads", { ok: true, source: "login", account: tokens.username });
  return page(
    200,
    say("social.connected_title"),
    tokens.username
      ? say("social.threads_connected", { username: esc(tokens.username) })
      : say("social.threads_connected_anonymous"),
    env,
  );
}

async function handleCallback(env, request, platform, ctx) {
  const adapter = adapters[platform];
  const { code, refused } = callbackCode(env, request, platform);
  if (refused) return refused;
  let tokens;
  try {
    tokens = await adapter.exchange(env, request, code);
  } catch (err) {
    return page(500, say("social.login_failed_title"), esc(said(refusalOf(err))), env);
  }
  // Привязка к первому аккаунту: чужой вход ничего не перезапишет
  let ownerId;
  try {
    ownerId = await adapter.owner(tokens);
  } catch (err) {
    return page(500, say("social.login_failed_title"), esc(said(refusalOf(err))), env);
  }
  if (!adapter.scopeOk(tokens)) {
    return page(
      400,
      say("social.scope_missing_title"),
      say("social.scope_missing", { login: loginUrl(platform) }),
      env,
    );
  }
  const owner = await kvGet(env, `${platform}:owner`);
  if (owner && owner.id !== ownerId) {
    return page(403, say("social.other_account_title"), say("social.other_account"), env);
  }
  if (!owner) await kvPut(env, `${platform}:owner`, { id: ownerId, at: new Date().toISOString() });
  await kvPut(env, `${platform}:tokens`, tokens);
  const status = await syncPlatform(env, platform, "login");
  if (!status.ok)
    return page(500, say("social.feed_missing_title"), say("social.feed_missing", { reason: esc(said(status)) }), env);
  ctx.waitUntil(triggerDeploy(env, `${platform} connected`));
  const asked = platform === "youtube" && (request.headers.get("cookie") || "").includes("social_state=youtube.drive.");
  const drive = asked ? ` ${driveLine(tokens.scope)}` : "";
  return page(
    200,
    say("social.connected_title"),
    `${say("social.connected_items", { network: PLATFORM_NAME[platform], items: status.items })}${drive} ${say("social.connected_rebuild")}`,
    env,
  );
}

/**
 * All requests. `internal` — the call came through the Internal entrypoint (service binding from the site): the closed
 * addresses answer without the password and without the brute-force counter; from the internet it is always false.
 */
async function serve(request, env, ctx, internal = false) {
  const url = new URL(request.url);
  const [, head, tail] = url.pathname.split("/");
  // Closed addresses: the password from outside, nothing for our own callers. `machine` — an address only machines
  // call (the site, the build): once the site uses the binding, API_PASSWORD=off closes it for the password.
  const closed = async ({ machine = false, buildRead = false } = {}) => {
    if (internal) return null;
    if (buildRead && request.method === "GET" && keyMatches(request, env.BUILD_KEY)) return null;
    if (machine && env.API_PASSWORD === "off")
      return json({ error: "unauthorized" }, 401, { "Cache-Control": "no-store" });
    return dashGate(env, request);
  };
  // A person's login address at this worker. While the worker still takes the password, it works as before. Once the
  // password is off here (API_PASSWORD=off, or the secret is gone), the only start of a login is the admin's address:
  // the browser is sent there, and the admin comes back through /login/start. `from=admin` marks a browser the admin
  // itself sent here because the site has no binding — then there is nowhere to send it, and the page says so.
  const humanLogin = async (network) => {
    if (internal) return null;
    if (env.API_PASSWORD !== "off" && env.DASHBOARD_PASSWORD) return dashGate(env, request);
    if (url.searchParams.get("from") === "admin")
      return page(503, say("social.login_off_title"), say("social.login_off"), env);
    return new Response(null, {
      status: 302,
      headers: { Location: `${loginUrl(network)}${loginQuery(url.searchParams)}`, "Cache-Control": "no-store" },
    });
  };
  // Кнопка «Обновить» в админке сайта (daetotyoma.com/admin): синхронизировать сеть (или все) и пересобрать сайт
  if (head === "refresh") {
    // Отказы тоже в журнал (platform refresh): нажатая в админке кнопка не должна пропадать бесследно
    // why: an English error word ("method") or a refusal with a code ({ error, params })
    const refused = async (why, status, extra = {}) => {
      const body = typeof why === "string" ? { error: why } : why;
      await logEvent(env, { at: new Date().toISOString(), platform: "refresh", source: "manual", ok: false, ...body });
      return json(body, status, extra);
    };
    if (request.method !== "POST") return refused("method", 405);
    const gate = await closed({ machine: true });
    if (gate)
      return refused(
        gate.status === 429 ? refuse("social.refresh_locked") : refuse("social.refresh_password_rejected"),
        gate.status,
        Object.fromEntries(gate.headers),
      );
    // Формы только same-origin; функция сайта ходит сервер-сервер (без Sec-Fetch-Site). same-site не пускаем: это любой поддомен
    // зоны, в том числе wildcard-маршрут сокращателя, а браузер подставляет сохранённый пароль сам
    const site = request.headers.get("sec-fetch-site");
    if (site && !["same-origin", "none"].includes(site)) return refused("cross-site", 403);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin && origin !== SITE_URL) return refused("origin", 403);
    const form = await request.formData().catch(() => null);
    const which = form?.get("platform") || "all";
    const targets = which === "all" ? ALL_FEEDS : ALL_FEEDS.includes(which) ? [which] : [];
    if (!targets.length) return refused("platform", 400);
    const last = await kvGet(env, "refresh:last");
    if (refreshBusy(last, targets)) return json({ ok: true, message: refuse("social.refresh_busy", { at: last.at }) });
    const at = new Date().toISOString();
    await kvPut(env, "refresh:last", { at, targets, results: null, deployed: null });
    // Синхронизация идёт под ctx.waitUntil: если сайт перестал ждать ответа (у его функции таймаут), работа всё равно
    // доходит до конца, статус и журнал записываются, итог — в refresh:last и в /status (поле refresh)
    // the message is a line put together here: a part per network (its warning or its refusal said), then the rebuild
    const work = (async () => {
      const results = [];
      let synced = false;
      for (const p of targets) {
        const st = await syncPlatform(env, p, "manual");
        const network = PLATFORM_NAME[p];
        if (st.ok) synced = true;
        results.push(
          !st.ok
            ? `${network}: ${said(st)}`
            : st.warning
              ? say("social.refresh_synced_warning", { network, items: st.items, warning: said(st.warning) })
              : say("social.refresh_synced", { network, items: st.items }),
        );
      }
      const deployed = synced ? await triggerDeploy(env, `manual refresh: ${targets.join(",")}`) : false;
      const rebuild = deployed
        ? say("social.refresh_deploying")
        : env.DEPLOY_HOOK_URL
          ? say("social.refresh_not_started")
          : say("social.refresh_no_hook");
      const message = `${results.join("; ")}. ${rebuild}`;
      await kvPut(env, "refresh:last", {
        at,
        targets,
        results,
        deployed,
        message,
        finished_at: new Date().toISOString(),
      });
      return message;
    })();
    ctx.waitUntil(work);
    return json({ ok: true, message: await work });
  }
  // Автопостинг, этап 1 (№374): очередь и копия ролика с Google Диска в R2 — только с паролем админки (autopost.mjs)
  if (head === "autopost") {
    // файл ролика для сети, которая забирает его сама (Meta): без пароля, по одноразовому ключу записи (publish.mjs)
    const file = url.pathname.match(/^\/autopost\/file\/([a-z0-9-]{1,40})\/([a-f0-9]{32})$/);
    if (file && ["GET", "HEAD"].includes(request.method))
      return fileResponse(env, await readQueue(env), file[1], file[2], request);
    const gate = await closed({ machine: true });
    if (gate) return gate;
    return handleAutopost(env, request, tail, ctx, json, fetch, autopostDeps(env));
  }
  // The start of a login for the site (internal entry only, POST { network, query }): the admin, under its own login, asks
  // where to send the browser and which state to put into the cookie — the person never types a password at this worker.
  // From the internet the address does not exist.
  if (head === "login" && tail === "start") {
    if (!internal) return json({ error: "not found" }, 404);
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = (await request.json().catch(() => null)) || {};
    const network = String(body.network || "");
    const asked = new Request(
      `${SOCIAL_URL}/login/${network}${loginQuery(new URLSearchParams(String(body.query || "")))}`,
    );
    const noStore = { "Cache-Control": "no-store" };
    if (network === "threads")
      return threadsConfigured(env)
        ? json(loginStart(env, asked, "threads", threadsAuthorize), 200, noStore)
        : json(refuse("social.threads_not_configured"), 409, noStore);
    if (!PLATFORMS.includes(network)) return json(refuse("social.no_login_network"), 400, noStore);
    return json(loginStart(env, asked, network), 200, noStore);
  }
  if (request.method !== "GET") return json({ error: "method" }, 405);
  if (!head) return Response.redirect(`${SITE_URL}/`, 302);
  // Какая версия стоит: коммит и время сборки (scripts/build-info.mjs), id версии Cloudflare — для «Версий» в админке сайта
  if (head === "version.json")
    return json(
      {
        project: "daetotyoma-social",
        host: "workers",
        ...BUILD,
        version_id: env.CF_VERSION_METADATA?.id ?? null,
        version_tag: env.CF_VERSION_METADATA?.tag ?? null,
        checked_at: new Date().toISOString(),
      },
      200,
      { "Access-Control-Allow-Origin": "*" },
    );
  if (head === "status") {
    const out = {};
    for (const p of PLATFORMS) {
      const st = await kvGet(env, `${p}:status`);
      // token — только даты (когда войти заново) для «Подключений» в админке сайта; сам токен наружу не идёт
      out[p] = st
        ? { ...st, token: tokenDates(p, await kvGet(env, `${p}:tokens`)) }
        : { ok: false, ...refuse("social.not_connected", { platform: p }) };
    }
    out.telegram = (await kvGet(env, "telegram:status")) || { ok: false, ...refuse("social.telegram_not_synced") };
    out.fresh = (await kvGet(env, "fresh:last")) || null; // последняя проверка свежих роликов (freshCheck)
    out.refresh = (await kvGet(env, "refresh:last")) || null; // последнее ручное обновление кнопкой: когда, что вышло, пересобран ли сайт
    out.captions = (await kvGet(env, "youtube:captions"))?.status || null; // последний сбор субтитров YouTube (ytCaptionsSync)
    // Цифры по тем же формулам, что на сайте (shared/metrics.mjs): подписчики и просмотры каждого фида на момент его синхронизации
    out.metrics = {};
    for (const p of NETWORK_IDS) {
      const feed = await kvGet(env, `${p}:feed`);
      if (feed) out.metrics[p] = { ...historyPoint(p, feed), fetched_at: feed.fetched_at ?? null };
    }
    return json(out);
  }
  // Журнал синхронизаций: ?days= (до 90), ?platform= (сеть, fresh, deploy), ?limit= (до LOG_MAX); новые сверху, открыт, как и /status
  if (head === "log.json") {
    const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 7, 1), 90);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), LOG_MAX);
    const platform = url.searchParams.get("platform") || null;
    const events = filterLog((await kvGet(env, "sync:log")) || [], { days, platform, limit });
    return json({
      generated_at: new Date().toISOString(),
      days,
      platform,
      count: events.length,
      errors: events.filter((e) => !e.ok).length,
      warnings: events.filter((e) => e.ok && e.warning).length,
      events,
    });
  }
  // Автокомментарий (#111), только с паролем: банк, флаги, право токена, память сети и пробное решение по последнему ролику.
  // ?log=1 — записать пробные решения в журнал (feeds_log, platform autocomment). Здесь никогда не публикуется.
  if (head === "autocomment.json") {
    const gate = await closed({ machine: true });
    if (gate) return gate;
    const out = {
      generated_at: new Date().toISOString(),
      frame: COMMENT_BANK.frame,
      questions: (COMMENT_BANK.questions || []).length,
      repeat_days: COMMENT_BANK.repeat_days,
      networks: {},
    };
    for (const p of AUTOCOMMENT_NETWORKS) {
      let tokens = await kvGet(env, `${p}:tokens`);
      if (!tokens) {
        out.networks[p] = { connected: false };
        continue;
      }
      try {
        tokens = await adapters[p].refresh(env, tokens);
        const latest = commentVideos(p, await kvGet(env, `${p}:feed`))[0];
        const state = (await kvGet(env, `autocomment:${p}`)) || {};
        out.networks[p] = {
          connected: true,
          enabled: COMMENT_BANK.enabled?.[p] === true,
          can_comment: await canComment(env, p, tokens).catch(() => false),
          commented: Object.keys(state.done || {}).length,
          used: state.used || {},
          preview: latest
            ? (
                await autoComment(env, p, tokens, [latest.id], {
                  source: "preview",
                  dry: true,
                  log: url.searchParams.get("log") === "1",
                })
              )[0] || null
            : null,
        };
      } catch (err) {
        out.networks[p] = { connected: true, ...refusalOf(err) };
      }
    }
    return json(out);
  }
  // Закрытая аналитика YouTube: только с паролем DASHBOARD_PASSWORD (имя пользователя любое)
  if (head === "youtube" && tail === "analytics.json") {
    const gate = await closed({ machine: true });
    if (gate) return gate;
    const analytics = await kvGet(env, "youtube:analytics");
    return analytics ? json(analytics) : json({ error: "not connected" }, 404);
  }
  // Субтитры публичных роликов YouTube (ytCaptionsSync): как фиды — открыто (FEED_TOKEN убран 24.11.2026)
  if (head === "youtube" && tail === "captions.json") {
    const caps = await kvGet(env, "youtube:captions");
    if (!caps) return json({ error: "not synced" }, 404);
    const items = Object.fromEntries(
      Object.entries(caps.items || {})
        .filter(([, x]) => x.status === "ok")
        .map(([id, { error, params, ...x }]) => [id, x]),
    );
    return json({ fetched_at: caps.fetched_at, status: caps.status, items }, 200, {
      "Cache-Control": "public, max-age=300",
    });
  }
  // Закрытые инсайты аккаунта Instagram (демография подписчиков, охват, клики по ссылке в био): только с паролем, как у YouTube
  if (head === "instagram" && tail === "account.json") {
    const gate = await closed({ machine: true, buildRead: true });
    if (gate) return gate;
    const account = await kvGet(env, "instagram:account");
    return account ? json(account) : json({ error: "not connected" }, 404);
  }
  // Вход в сеть — только с паролем админки: иначе первый пришедший подключил бы свой аккаунт и сайт собрался бы с чужой лентой.
  // Callback без пароля: его доказательство — одноразовая кука состояния, которую выдаёт только этот вход.
  if (head === "login" && PLATFORMS.includes(tail)) {
    const gate = await humanLogin(tail);
    if (gate) return gate;
    return handleLogin(env, request, tail);
  }
  if (head === "callback" && PLATFORMS.includes(tail)) return handleCallback(env, request, tail, ctx);
  // Threads — вход только для публикации (threads.mjs): ленты нет, поэтому не в PLATFORMS
  if (head === "login" && tail === "threads") {
    const gate = await humanLogin("threads");
    if (gate) return gate;
    if (!threadsConfigured(env)) return page(500, say("social.threads_off_title"), say("social.threads_off"), env);
    return handleLogin(env, request, "threads", threadsAuthorize);
  }
  if (head === "callback" && tail === "threads") return handleThreadsCallback(env, request);
  if (ALL_FEEDS.includes(head) && tail === "feed.json") {
    const feed = await kvGet(env, `${head}:feed`);
    if (feed?.account) delete feed.account; // инсайты аккаунта — только в /instagram/account.json под паролем (лента до пересинхронизации)
    return feed ? json(feed, 200, { "Cache-Control": "public, max-age=300" }) : json({ error: "not connected" }, 404);
  }
  return json({ error: "not found" }, 404);
}

/** Entry for calls through the service binding (class Internal in main.mjs). Not reachable from the internet. */
export const internalFetch = (request, env, ctx) => serve(request, env, ctx, true);

export default {
  fetch: (request, env, ctx) => serve(request, env, ctx),

  // Каждое утро: продлить токены, забрать свежие фиды, попросить сайт пересобраться
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        if (event.cron === FRESH_CRON) {
          const slots = parseSlots(env.FRESH_SLOTS || "mon,thu 17:00-18:00");
          if (inSlot(slots, new Date(), env.FRESH_TZ || TIME_ZONE, Number(env.FRESH_WATCH_HOURS) || 3)) {
            await freshCheck(env, "slot");
            await eventsTick(env);
          }
          return;
        }
        if (event.cron === HOURLY_CRON) {
          await freshCheck(env, "hourly");
          await eventsTick(env); // и раз в час вне окна: ролик мог выйти не по расписанию
          // раз в час — новые файлы папки Диска в очередь автопостинга; свой catch: сбой Диска не трогает проверку свежих роликов
          await driveCheck(env, "hourly").catch((err) => console.log(`autopost drive: ${err.message}`));
          // и там же — публикация роликов, чьё время пришло; повтор после ошибки — через час, следующим запуском
          await publishCheck(env).catch((err) => console.log(`autopost publish: ${err.message}`));
          return;
        }
        // ночной запуск — все сети, субтитры, пересборка; любой другой cron (например, ручной тест) — то же без Telegram
        for (const p of event.cron === NIGHTLY_CRON ? NIGHTLY : PLATFORMS) await syncPlatform(env, p, "daily");
        await ytCaptionsSync(env).catch((err) => console.log(`captions: ${err.message}`));
        // вход Threads живёт 60 дней и продлевается только запросом: продлеваем и в недели без публикаций
        await threadsAccess(env).catch((err) => console.log(`threads: ${err.message}`));
        const statuses = await Promise.all(PLATFORMS.map((p) => kvGet(env, `${p}:status`)));
        if (statuses.some((s) => s?.ok && Date.now() - Date.parse(s.at) < DAY))
          await triggerDeploy(env, "daily social refresh");
      })(),
    );
  },
};
