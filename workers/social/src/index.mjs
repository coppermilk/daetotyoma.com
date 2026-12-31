// The social.daetotyoma.com worker: sign-in with TikTok, Instagram, Pinterest and YouTube, token storage in KV, daily
// renewal and fresh feeds for the site build: /login/<platform>, /callback/<platform>, /<platform>/feed.json, /status.
// Secrets live only in the worker's secrets (wrangler secret), see README.md next to it.

import { handleDocs, DRIVE_FILE, DOCS_TOKENS_KEY } from "./docs.mjs";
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
// The one source of truth for numbers (shared/metrics.mjs at the repository root): the same follower and view formulas as the site
import { historyPoint, NETWORK_IDS, itemsOf } from "../../../shared/metrics.mjs";
import { thresholdIn } from "../../../shared/announce-ready.mjs";
import ANNOUNCE from "../../../data/announce.json";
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
import {
  AUTOCOMMENT_NETWORKS,
  COMMENT_SCOPES,
  QUEUE_MAX,
  addText,
  clearWait,
  decide,
  logEntry,
  markWait,
  remember,
  recent,
} from "./autocomment.mjs";
import { videoEvents, queueFresh, flushFresh, tickEvents, shouldLogError } from "./events.mjs";
// The autocomment bank is data, not code: Tyoma edits and enables it through a PR to data/comment-bank.json
import DOCS_DATA from "../../../data/docs.json";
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
const TT_MAX_PAGES = 50; // 20 videos per page, up to 1000
const IG_GRAPH = "https://graph.facebook.com";
const IG_VERSION = "v27.0";
const IG_SCOPES = ["instagram_basic", "instagram_manage_insights", "instagram_manage_comments"]; // rights in the Unified login configuration (business_management is needed too); manage_comments — autocomment
const IG_MEDIA_FIELDS =
  "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
const IG_MAX_MEDIA = 200; // how many posts to fetch
const IG_MAX_INSIGHTS = 100; // how many fresh videos to ask views for (in batches of 50, one request per batch)
const PIN_API = "https://api.pinterest.com/v5";
const PIN_SCOPES = ["user_accounts:read", "boards:read", "pins:read"];
// /login/pinterest?publish=1 — the same sign-in plus the right to create pins (autoposting, publish.mjs); the normal
// sign-in does not ask for write rights.
const PIN_ANALYTICS_PINS = 80; // how many pins get analytics per pass (one request per pin: impressions, saves, clicks, video views for 90 days). The
// ceiling is the Pinterest app API limit in trial access: a night once hit "exceeded your rate limit" at about the 85th
// request in a row. With 182 pins each pin is refreshed every 2–3 nights; the queue is pinAnalyticsQueue (first those
// without numbers, then the oldest), numbers accumulate in KV pinterest:analytics
const DAY = 86_400_000;

const redirectUri = (platform) => `${SOCIAL_URL}/callback/${platform}`; // callback addresses are registered in the networks' apps — always the worker's address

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
// Network status and a sync journal entry (a ring of LOG_MAX events in KV sync:log): no failure is lost even if the next
// sync succeeded — the journal is served at /log.json, read by the feeds_log command and the site admin's «Фиды → Журнал»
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

// The access token lives a day; TikTok replaces the refresh token (a year) on every renewal and revokes the old one at
// once — save it at once.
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

// The feed in the "raw" Display API shape — the site build expects it in this format (scripts/fetch-feeds.mjs)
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
// New Meta apps get only Unified login: sign-in through the Facebook Login for Business dialog with a configuration
// (config_id); the Instagram login works too. The configuration issues a system token (business integration system
// user) without expiry; requests go to graph.facebook.com with an explicit account id.

const IG_METRICS = "views,likes,comments,shares,saved";

const igUrl = (path, params) => `${IG_GRAPH}/${IG_VERSION}/${path}?${new URLSearchParams(params)}`;

// appsecret_proof: HMAC-SHA256 of the token keyed with the App secret — Meta always accepts it and requires it if the app
// has «Require app secret» on.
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
  // config_id sets the rights and assets (the Instagram account); without it — the normal Facebook sign-in with a rights list
  if (env.INSTAGRAM_CONFIG_ID)
    Object.assign(params, { config_id: env.INSTAGRAM_CONFIG_ID, override_default_response_type: "true" });
  else params.scope = IG_SCOPES.join(",");
  url.search = new URLSearchParams(params).toString();
  return url.toString();
}

// A user token (if the configuration issues one instead of a system token) is exchanged for a long one, 60 days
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

// Rights granted to the token (debug_token → scopes): shown in the network status so that a missing
// instagram_manage_insights is visible at once (Meta once started answering «(#10) Application does not have permission»
// to all insights). Error — null.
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
// Which Instagram account the token was granted: first the rights bound to assets (debug_token → granular_scopes), then
// the accounts linked to the business portfolio and to pages. The first that answers the profile request is ours.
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
      // the short token stays: the nightly sync will ask to sign in again when it expires
    }
  }
  const user_id = await igDiscoverAccount(env, token.access_token);
  return { ...token, obtained_at: now, user_id, login: "unified", updated_at: new Date(now).toISOString() };
}

// The Unified login system token does not expire (expires_at: null). A user token is extended when less than 30 days are
// left.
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

// Views exist only in insights: a Graph API batch request per IG_BATCH videos, one retry on a batch failure. Errors are not
// swallowed (views once silently vanished on all reels): they are returned next to the result → feed.insights, the
// network status, the journal, and a feed without a single view while the previous views were alive does not overwrite
// the previous one (insightsVerdict in syncPlatform)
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
      if (u.origin !== new URL(IG_GRAPH).origin) break; // the token and appsecret_proof are appended only to Graph API addresses
      for (const [k, v] of Object.entries(auth)) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
      next = u.toString();
    }
  }
  const asked = media.filter((m) => m.media_type === "VIDEO").slice(0, IG_MAX_INSIGHTS);
  const { out: insights, errors } = await igInsights(auth, asked);
  const feed = normalizeInstagram(user, media, insights);
  // The insights result is in the feed: how many videos were asked for views, how many answered, what Graph API said
  // (without tokens)
  feed.insights = { asked: asked.length, got: asked.filter((m) => insights[m.id]?.views != null).length, errors };
  feed.account = await igAccount(auth, id); // account insights — for the site admin's «Обзор» and the funnel in «Поведение»
  return feed;
}

// Account insights: reach, profile views, bio link clicks and followers by day for 30 days, follower demographics.
// Each metric is a separate request: Meta removes metrics without warning, a failure of one must not bring down the rest
// (errors go to errors, as in the YouTube analytics). The instagram_manage_insights right is already in IG_SCOPES.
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
  // Meta gives reach and follower_count by day (values); profile_views and website_clicks only as a period total
  // (metric_type=total_value)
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
      out.totals[metric] = values.reduce((s, v) => s + (v.n || 0), 0); // follower_count by day is the day's gain, the total is the period's gain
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

// The access token lives 30 days: extend when less than 7 are left; the refresh token lives a year — then /login/pinterest
// again.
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

// All boards and all pins of each board — page by page (bookmark, PIN_PAGE_SIZE each), with pin_metrics: 90 days and
// lifetime right in the list. Video views exist only in pins/{id}/analytics (a window of up to 90 days): per pass
// PIN_ANALYTICS_PINS pins by the pinAnalyticsQueue (the ceiling is the Pinterest trial access API limit), numbers
// accumulate in KV pinterest:analytics (as_of — the day of measurement).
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
    // pin_metrics=true: numbers for 90 days and all time for each pin right in the list — without a separate request.
    // If Pinterest refuses this parameter — an error in errors, the list is taken as before, without numbers: the feed does
    // not fail because of it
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
      } else errors.push({ empty: r }); // a 200 without numbers goes to errors too, with the answer's shape (pinEmptyReason)
    } catch (err) {
      errors.push(err.message);
      // Hit the limit (Pinterest API or the worker's subrequests): asking further is useless — the remaining pins come next
      // night
      if (pinAnalyticsStop(err.message)) break;
    }
  }
  // The cache keeps only pins that are in the feed (a deleted pin leaves the cache; an incomplete list — nothing is cleaned)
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
    more, // pins in the feed, list pages per pass; more — hit the page limit
    with_stats: pins.filter((p) => p.stats).length, // with 90-day numbers from any source (analytics now or earlier, the list's pin_metrics)
    from_analytics: pins.filter((p) => kept[p.id]).length, // of them — from pins/{id}/analytics (including past nights, the pin's as_of)
    from_list: pins.filter((p) => p.stats && !kept[p.id]).length, // only from the list's pin_metrics (without video views)
    with_lifetime: pins.filter((p) => p.lifetime).length, // with all-time numbers (the list's lifetime_metrics)
    errors: [...counts.values()].map(({ e, n }) =>
      typeof e === "string" ? (n > 1 ? `${e} ×${n}` : e) : pinEmptyReason(e.empty, n),
    ),
  };
  return feed;
}

// ---------- YouTube (Data API v3 + Analytics API, sign-in through Google) ----------
// Public data (videos and Shorts with counters) goes to /youtube/feed.json for the site, only public videos.
// Closed analytics (watch time, retention, sources, audience) goes to KV youtube:analytics,
// out only through /youtube/analytics.json behind the DASHBOARD_PASSWORD (the site admin's «YouTube» section).

const YT_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const YT_TOKEN = "https://oauth2.googleapis.com/token";
const YT_API = "https://www.googleapis.com/youtube/v3";
const YT_ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];
// Google gives subtitles (captions.list and captions.download) only with the youtube.force-ssl right — the same one the
// autocomment needs: the /login/youtube?comments=1 sign-in grants it. It is optional: the feed does not require it
// (scopeOk checks only YT_SCOPES); without it ytCaptionsSync writes "no right" to the status and spends nothing.
const YT_CAPTIONS_SCOPE = COMMENT_SCOPES.youtube;
const YT_MAX_VIDEOS = 500; // how many uploads to parse (50 per request)
const YT_RETENTION_VIDEOS = 6; // retention curves for this many fresh publications
const YT_DAYS = 90; // daily chart

// /login/youtube?comments=1 — the same sign-in plus the right to comment as the channel (youtube.force-ssl, autocomment).
// The feed does not require it: scopeOk checks only YT_SCOPES, and the autocomment checks the comment right itself.
// /login/youtube?drive=1 — the same sign-in plus reading Google Drive (DRIVE_SCOPE): with it autoposting picks up new
// videos from the video library folder itself (autopost.mjs, checkDrive). Also optional; Google keeps the rights granted
// earlier itself (include_granted_scopes). The team documents have their own sign-in, /login/drive (driveAuthorizeUrl):
// Google refuses drive.file together with the granted YouTube rights (invalid_request, task 720).
// /login/youtube?upload=1 — the same sign-in plus the right to upload videos (YT_UPLOAD_SCOPE): with it autoposting
// publishes Shorts (publish.mjs). Optional, like the other two.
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

/**
 * /login/drive — the team documents' own Google sign-in: ONLY drive.file, nothing granted earlier is mixed in
 * (include_granted_scopes=false: Google refuses drive.file together with the YouTube rights already granted, task 720).
 * The token goes to KV DOCS_TOKENS_KEY, never to youtube:tokens, so this login cannot break the YouTube feed.
 */
function driveAuthorizeUrl(env, _request, state) {
  const url = new URL(YT_AUTH);
  url.search = new URLSearchParams({
    client_id: env.YOUTUBE_CLIENT_ID,
    redirect_uri: redirectUri("drive"),
    response_type: "code",
    scope: DRIVE_FILE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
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

// A Google access token lives an hour, the refresh token until it is revoked (the app is in In production mode).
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

// Same as ytRefreshIfNeeded, but for the documents' token: the refresh result goes back to drive:tokens.
async function driveRefreshIfNeeded(env, tokens) {
  if (tokens.expires_at - Date.now() > 5 * 60_000) return tokens;
  let fresh;
  try {
    fresh = await ytToken(env, { grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  } catch (err) {
    if (/invalid_grant|expired|revoked/i.test(err.message)) throw new Refused("social.youtube_access_revoked");
    throw err;
  }
  fresh = { ...tokens, ...fresh, refresh_token: fresh.refresh_token || tokens.refresh_token };
  await kvPut(env, DOCS_TOKENS_KEY, fresh);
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
  // Only public videos go to the site, and without service fields
  const publicItems = items.filter((i) => i.privacy === "public").map(({ privacy, ...rest }) => rest);
  return { fetched_at: new Date().toISOString(), channel, items: publicItems };
}

// ---------- YouTube subtitles: video text for the site when the NAS has none (docs/SUBTITLES.md) ----------
// KV key youtube:captions — { fetched_at, status, items: { <video id>: { status, checked_at, track_id, kind, language, updated, vtt } } };
// out — /youtube/captions.json (open, like the feeds), only public videos from youtube:feed. Per run —
// CAPTIONS_PER_RUN videos (default 30, at most 36). The ceiling is held by the YouTube Data API quota, not Cloudflare
// (10,000 subrequests per run on the paid Workers plan): 250 units per video (captions.list 50 + download 200), 36 videos
// — 9,000 of the daily 10,000, the rest is the feed and the daily fresh-video checks. The backfill of the whole channel
// runs by itself within a week, after that only new and fresh ones.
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
      // the same track unchanged — do not download again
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
      // the quota ran out — no point going further in this run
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
  // videos no longer in the public feed (deleted, made private) are neither served nor stored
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
  const end = Date.now() - DAY; // no data for today yet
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

// ---------- closed dashboard ----------

const dashAuthorized = (env, request) => passwordMatches(request, env.DASHBOARD_PASSWORD);

// Password brute force: after FAIL_LIMIT wrong attempts from one IP — a 429 refusal for LOCK_SECONDS (the numbers and the
// counter step are in shared/auth.mjs, the same for the site and both workers). The counter is in the Cloudflare cache of
// this data center: it does not spend the daily KV write quota, which any brute force from an address pool would
// otherwise burn, breaking the nightly write of feeds and tokens. Only requests with an Authorization header count: the
// first 401 to a browser (without the header) is not an attempt. The network limit on 401 is a WAF Rate limiting rule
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

// ---------- schedule ----------
// The night is one run at 03:00 UTC (the account is on the paid Workers plan: 10,000 subrequests per run instead of 50,
// 15 minutes for a nightly cron): all networks in turn, then YouTube subtitles (from the fresh feed), then a site rebuild
// if at least one network updated within a day.
const NIGHTLY_CRON = "0 3 * * *";
const NIGHTLY = ["tiktok", "instagram", "telegram", "pinterest", "youtube"];
// Fresh videos by the publishing schedule (docs/ANNOUNCE.md): in the window (FRESH_SLOTS in FRESH_TZ, plus
// FRESH_WATCH_HOURS after it) every five minutes, the rest of the time once an hour the worker looks at the first page of
// each network; a new id → a full sync of the network and a site rebuild, so that the posts feed and «Контент» update a
// few minutes after the video comes out.
// Weekdays by name: Cloudflare counts them from 1 = Sunday, so "1,4" ran the five-minute check on Sundays and Wednesdays
// and the Monday and Thursday videos were found only by the hourly run (task 595).
const FRESH_CRON = "*/5 15-20 * * MON,THU"; // UTC with margin for winter and summer time; inSlot checks the exact window in Vienna time
/** Whether a cron is the five-minute fresh check: by its minute and hour fields, however the weekdays are spelled back to us. */
export const isFreshCron = (cron) => String(cron).startsWith("*/5 15-20 ");
const HOURLY_CRON = "0 * * * *";

// ---------- shared ----------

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
const PLATFORM_NAME = Object.fromEntries(FEED_NETWORKS.map((n) => [n.id, n.name])); // network reference — shared/networks.mjs
const ALL_FEEDS = [...PLATFORMS, "telegram"]; // Telegram — without sign-in: the channel's public web version

// ---------- Telegram: public channel, no keys or sign-in (t.me/s/<channel>; the channel from data/links.json via shared/site.mjs) ----------
// Pages of ~20 posts back — TELEGRAM_PAGES (default 10 ≈ 200 posts: a marketer needs all the channel's live links, not
// only fresh ones); LINK_DOMAIN (shared/site.mjs) — the short link domain, by which post links get the short (trackable)
// flag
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

// Followers by day: after each successful sync — a point for today (up to two years), to see growth in the site admin.
// Both numbers of a point follow the formulas of the one source of truth (shared/metrics.mjs → historyPoint): followers
// from the feed (TikTok's feed is raw, follower_count) and the sum of the feed's video views; Pinterest and Telegram have
// no views. So the gains in «Рост» are computed from the same values the site shows (YouTube channel.views is no longer
// used — it is a different value).
/** History point for today: n — followers, v — total views (if any); up to 730 points, in the feed — the history field. */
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
      // Reel views are a separate insights request: without them the feed is "alive", but the site loses Instagram in the top and
      // the numbers. No views on a single video while the previous feed had them — that is a failure, not life: the previous
      // feed and history stay, the status is an error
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
      // the token's rights go to the status; with «(#10)» it is visible at once which right is missing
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
      // account insights (follower demographics, reach, bio link clicks) are closed data: a separate key, served only by
      // /instagram/account.json behind the password; the open feed does not have them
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

/** The first page of a network's feed — only ids: cheap, so it can be asked often. */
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
    const ids = (r.items || []).map((i) => i.contentDetails?.videoId).filter(Boolean);
    if (!ids.length) return [];
    // The uploads playlist also lists private and unlisted videos, but the feed keeps only public ones (ytFeed): without
    // this filter such a video would be "new" on every hourly check and rebuild the site each time.
    const status = await ytGet(token, `${YT_API}/videos`, { part: "status", id: ids.join(","), maxResults: "20" });
    return (status.items || []).filter((v) => (v.status?.privacyStatus || "public") === "public").map((v) => v.id);
  }
  return [];
}

// ---------- The channel's autocomment under a new video (decisions — autocomment.mjs) ----------

/** A network's feed videos in one shape for the decision: id, publication time, address. For Instagram only reels. */
function commentVideos(platform, feed) {
  if (platform === "youtube")
    return (feed?.items || []).map((i) => ({ id: String(i.id), published_at: i.published_at, url: i.url }));
  if (platform === "instagram")
    return (feed?.items || [])
      .filter((i) => i.type === "REELS")
      .map((i) => ({ id: String(i.id), published_at: i.timestamp, url: i.permalink }));
  return [];
}

/** Whether the token has the right to comment as the owner (without it — dry-run only). */
async function canComment(env, platform, tokens) {
  if (platform === "youtube")
    return String(tokens.scope || "")
      .split(/\s+/)
      .includes(COMMENT_SCOPES.youtube);
  if (platform === "instagram")
    return ((await igScopes(env, tokens.access_token)) || []).includes(COMMENT_SCOPES.instagram);
  return false;
}

/** Publish a comment from the channel's account; return the comment id. None of the networks allows pinning through the API. */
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
 * Walk a network's videos and decide on each: publish, dry-run or skip — each decision goes to the journal (platform
 * autocomment). dry = true — dry-run only, even if everything is on (the preview in /autocomment.json).
 */
async function autoComment(env, platform, tokens, ids, { source = "fresh", dry = false, log = true } = {}) {
  if (!AUTOCOMMENT_NETWORKS.includes(platform)) return [];
  const feed = await kvGet(env, `${platform}:feed`);
  const byId = new Map(commentVideos(platform, feed).map((v) => [v.id, v]));
  const key = `autocomment:${platform}`;
  const allowed = await canComment(env, platform, tokens).catch(() => false);
  const out = [];
  // the oldest video first: the queue "the next video" goes to the one that came out first
  const videos = ids
    .map((id) => byId.get(String(id)))
    .filter(Boolean) // not a video (photo, private video) — skip silently
    .sort((a, b) => Date.parse(a.published_at || "") - Date.parse(b.published_at || ""));
  for (const video of videos) {
    const at = new Date().toISOString();
    // fresh memory for each video: a role may have put an own text in since the start of the run
    let state = (await kvGet(env, key)) || {};
    // the preview decides on an old video too (age does not matter: it does not publish anyway) and does not wait for a text
    let decision = decide({
      network: platform,
      bank: COMMENT_BANK,
      state,
      video,
      canComment: allowed,
      ...(dry ? { maxAgeHours: Infinity, holdMinutes: 0 } : {}),
    });
    if (dry && decision.action === "post")
      decision = { ...decision, action: "dry-run", reason: refuse("social.preview_no_post") };
    let error = null; // the network's own words, or our refusal: { error, params }
    let quiet = false; // a repeated wait is not written to the journal again
    const catchup = source === "catchup"; // an hourly sweep: only post, wait and error are journaled, never dry-run or skip
    if (decision.action === "post") {
      try {
        const commentId = await postComment(env, platform, tokens, video.id, decision.text);
        state = remember((await kvGet(env, key)) || state, video.id, decision, at, { comment_id: commentId });
        await kvPut(env, key, state);
      } catch (err) {
        error = refusalOf(err);
        // a failed post is not retried by the waiting mark: the video is already in the feed, as before
        const cur = (await kvGet(env, key)) || state;
        if (cur.waiting?.[video.id]) await kvPut(env, key, clearWait(cur, video.id));
      }
    } else if (!dry) {
      // waiting for an own text: the first time is remembered (the retry of the check goes by this mark); any other
      // decision ends the waiting
      if (decision.action === "wait") {
        quiet = Boolean(state.waiting?.[video.id]);
        if (!quiet) await kvPut(env, key, markWait(state, video.id, at));
      } else if (state.waiting?.[video.id]) await kvPut(env, key, clearWait(state, video.id));
    }
    const entry = logEntry({ network: platform, video, decision, at, error, source });
    if (catchup && !error && !["post", "wait"].includes(decision.action)) quiet = true;
    if (log && !quiet) await logEvent(env, entry);
    out.push({
      video,
      action: error ? "error" : decision.action,
      reason: decision.reason,
      source: decision.source ?? null,
      question: decision.question?.n ?? null,
      text: decision.text ?? null,
      ...(error ?? {}),
    });
  }
  return out;
}

/**
 * Videos that wait for an own text (state.waiting) get their decision again: the bank's text goes out when HOLD_MINUTES
 * have passed, an own text — as soon as it is there. Called by every fresh check, so no cron of its own.
 */
async function retryWaiting(env, platform, tokens) {
  const state = (await kvGet(env, `autocomment:${platform}`)) || {};
  const ids = Object.keys(state.waiting || {});
  if (ids.length) await autoComment(env, platform, tokens, ids, { source: "wait" });
}

const CATCHUP_HOURS = 24; // narrower than FRESH_MAX_HOURS: the sweep must not comment on old videos

/**
 * A video that got into the feed without passing the fresh check (a manual sync ran first) has no decision yet: give
 * every feed video younger than CATCHUP_HOURS that is neither done nor waiting its decision. One comment per video stays
 * (decide looks at state.done).
 */
async function catchupComments(env, platform, tokens) {
  const state = (await kvGet(env, `autocomment:${platform}`)) || {};
  const since = Date.now() - CATCHUP_HOURS * 3600_000;
  const ids = commentVideos(platform, await kvGet(env, `${platform}:feed`))
    .filter((v) => Date.parse(v.published_at || "") >= since && !state.done?.[v.id] && !state.waiting?.[v.id])
    .map((v) => v.id);
  if (ids.length) await autoComment(env, platform, tokens, ids, { source: "catchup" });
}

// ---------- "video came out" events for go (events.mjs): wake audience-head at once, not on the hourly cycle ----------
const eventsKv = (env) => ({ get: (k) => kvGet(env, k), put: (k, v) => kvPut(env, k, v) });
/** Send the fresh:pending queue to go; an error is not thrown — it goes to the journal once (until its text changes), the video stays in the queue. */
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
/** go's check ("no TG post 10 minutes later"): after freshCheck in the publishing window and once an hour. A go failure does not affect the worker. */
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

/**
 * Whether some video's `wait_hours` threshold (data/announce.json) passed since the previous check. The check time is kept
 * in KV, so two runs in one hour (slot + hourly) do not rebuild twice and a missed hour is not lost (at most 2 h back).
 */
async function postThresholdPassed(env, now = Date.now()) {
  const last = Number(await kvGet(env, "ready:checked")) || now - 3_600_000;
  const window = { from: Math.max(last, now - 2 * 3_600_000), to: now };
  await kvPut(env, "ready:checked", now);
  for (const net of ["tiktok", "youtube", "instagram"]) {
    const feed = await kvGet(env, `${net}:feed`);
    if (itemsOf(net, feed).some((v) => thresholdIn(v.at, ANNOUNCE.wait_hours, window))) return true;
  }
  return false;
}

/** Whether there are new videos: compare the first page of each network with the feed in KV; new → sync of the network and a site rebuild. */
async function freshCheck(env, reason) {
  const found = [],
    errors = [];
  let tried = new Set(); // events this run has already sent: nothing to repeat in the same run
  for (const p of PLATFORMS) {
    let tokens = await kvGet(env, `${p}:tokens`);
    if (!tokens) continue;
    try {
      tokens = await adapters[p].refresh(env, tokens);
      // a video that waits for an own text is decided again before anything else
      await retryWaiting(env, p, tokens).catch((err) =>
        errors.push(say("social.autocomment_failed", { network: PLATFORM_NAME[p], reason: said(refusalOf(err)) })),
      );
      await catchupComments(env, p, tokens).catch((err) =>
        errors.push(say("social.autocomment_failed", { network: PLATFORM_NAME[p], reason: said(refusalOf(err)) })),
      );
      const known = new Set(feedIds(p, await kvGet(env, `${p}:feed`)));
      const fresh = (await firstPageIds(env, p, tokens)).filter((id) => !known.has(id));
      if (!fresh.length) continue;
      const st = await syncPlatform(env, p, reason);
      if (st.ok) found.push(`${PLATFORM_NAME[p]} +${fresh.length}`);
      else errors.push(`${PLATFORM_NAME[p]}: ${said(st)}`);
      // tell go first (before the autocomment: it goes to the network and may take time); title and time from the just synced
      // feed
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
  await sendFreshEvents(env, tried); // the queue's tail: what did not go out in the previous run (go did not answer)
  let deployed = found.length ? await triggerDeploy(env, `fresh: ${found.join(", ")}`) : false;
  // a post waiting for the other networks turns ready by time alone: without a rebuild it would not appear on the site
  if (!deployed && (await postThresholdPassed(env))) deployed = await triggerDeploy(env, "ready: post threshold");
  const record = { at: new Date().toISOString(), reason, found, errors, deployed };
  await kvPut(env, "fresh:last", record);
  // to the journal only when something was found or broke (empty hourly checks do not clutter the journal)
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

// ---------- autoposting: picking up new videos from Google Drive (autopost.mjs) ----------
/** The worker's Google sign-in for Drive: a fresh token and its rights; Google not connected — null. */
async function googleAccess(env) {
  const tokens = await kvGet(env, "youtube:tokens");
  if (!tokens) return null;
  const fresh = await ytRefreshIfNeeded(env, tokens);
  return { token: fresh.access_token, scope: fresh.scope || "" };
}
/** The documents' Google sign-in (/login/drive, KV drive:tokens): a fresh token and its rights; not signed in — null. */
async function docsAccess(env) {
  const tokens = await kvGet(env, DOCS_TOKENS_KEY);
  if (!tokens) return null;
  const fresh = await driveRefreshIfNeeded(env, tokens);
  return { token: fresh.access_token, scope: fresh.scope || "" };
}
/** The Drive check goes to the journal (platform autopost) when something came or broke in a new way: the same error every hour does not clutter the journal. */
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

// ---------- autoposting: publishing to the networks (publish.mjs) ----------
const FB_PAGE_SCOPE = "pages_manage_posts";
/** Whether the network sign-ins have the publish right — for the queue page, without requests to the networks: Google's
 *  rights are in the token, Meta's are written to the Instagram status by every sync (igScopes). null — not known yet. */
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
/** Pinterest sign-in for publishing: the token (extended if it is time) and its rights; not connected — null. */
async function pinterestAccess(env) {
  const tokens = await kvGet(env, "pinterest:tokens");
  if (!tokens) return null;
  const fresh = await pinRefreshIfNeeded(env, tokens);
  return { token: fresh.access_token, scope: fresh.scope || "" };
}
/** Threads sign-in for publishing: the account and a token extended if it is time; not connected — null, expired — an error in words. */
async function threadsAccess(env) {
  const tokens = await kvGet(env, THREADS_KEY);
  if (!tokens) return null;
  const fresh = await threadsRefreshIfNeeded(tokens, { save: (t) => kvPut(env, THREADS_KEY, t) });
  return { user_id: fresh.user_id, token: fresh.access_token };
}
/** Instagram sign-in for publishing: the account, the request signature and the token's rights; not connected — null. */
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
 * The Facebook page for Reels: its id comes from the Meta sign-in rights (which pages got pages_manage_posts), the page
 * token from the page itself. The sign-in is the same as Instagram's: there is no separate Facebook sign-in. No sign-in —
 * null, no right — a coded refusal { error, params }.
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
/** Publishing of whatever's time has come; the result goes to the journal (platform autopost): what came out, with links, and what did not. */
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
  // a Google sign-in with ?drive=1 is marked in the state: the sign-in result will say whether the Drive right was granted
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

/** The code from the callback address — { code }; the network refused or the state did not match this sign-in's cookie — { refused: page }. */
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
 * Threads sign-in: the shared handleCallback does not fit a network without a feed (it syncs the feed). The token goes to
 * KV, the account is bound to the first one who signed in, as with the other networks; the result goes to the journal
 * (platform threads).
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

/**
 * The documents' Google sign-in callback: exchange the code, keep the token in drive:tokens (refresh included), say
 * which rights Google granted. Nothing else is touched: youtube:tokens and the feed stay as they are.
 */
/** The result line of the /login/drive page: the right to write Drive files, by the scope in Google's answer. */
const docsLine = (scope) =>
  String(scope || "")
    .split(/\s+/)
    .includes(DRIVE_FILE)
    ? say("docs.login_granted")
    : say("docs.login_missing");

async function handleDriveCallback(env, request) {
  const { code, refused } = callbackCode(env, request, "drive");
  if (refused) return refused;
  let tokens;
  try {
    tokens = await ytToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri("drive") });
    if (!tokens.refresh_token) throw new Refused("social.google_no_refresh_token");
  } catch (err) {
    return page(500, say("social.login_failed_title"), esc(said(refusalOf(err))), env);
  }
  await kvPut(env, DOCS_TOKENS_KEY, tokens);
  await setStatus(env, "drive", { ok: true, source: "login" });
  return page(200, say("social.connected_title"), docsLine(tokens.scope), env);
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
  // Bound to the first account: someone else's sign-in overwrites nothing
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
  // The «Обновить» button in the site admin (daetotyoma.com/admin): sync a network (or all) and rebuild the site
  if (head === "refresh") {
    // Refusals go to the journal too (platform refresh): a button pressed in the admin must not vanish without a trace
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
    // Forms only same-origin; the site function calls server-to-server (without Sec-Fetch-Site). same-site is not let in: it
    // is any subdomain of the zone, including the shortener's wildcard route, and the browser fills in the saved password
    // itself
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
    // The sync runs under ctx.waitUntil: if the site stopped waiting for the answer (its function has a timeout), the work
    // still runs to the end, the status and journal are written, the result goes to refresh:last and /status (the refresh
    // field)
    // the message is a line put together here: a part per network (its warning or its refusal said), then the rebuild
    const work = (async () => {
      const results = [];
      let synced = false;
      for (const p of targets) {
        // a manual sync that brings a new video tells go too: after it the fresh check sees no new id, and the «video is
        // out» event would never be sent (17.12: TikTok synced by the button at 16:07, no event). Old videos are cut by age.
        const known = new Set(feedIds(p, await kvGet(env, `${p}:feed`)));
        const st = await syncPlatform(env, p, "manual");
        const network = PLATFORM_NAME[p];
        if (st.ok) synced = true;
        if (st.ok && known.size) {
          const feed = await kvGet(env, `${p}:feed`);
          const fresh = feedIds(p, feed).filter((id) => !known.has(id));
          if (fresh.length)
            await queueFresh(eventsKv(env), videoEvents(p, feed, fresh))
              .then(() => sendFreshEvents(env, new Set()))
              .catch((err) => console.log(`fresh events (manual): ${err.message}`));
        }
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
  // Autoposting, stage 1: the queue and a copy of the video from Google Drive in R2 — only with the admin password
  // (autopost.mjs)
  if (head === "autopost") {
    // the video file for a network that fetches it itself (Meta): without a password, by the entry's one-time key
    // (publish.mjs)
    const file = url.pathname.match(/^\/autopost\/file\/([a-z0-9-]{1,40})\/([a-f0-9]{32})$/);
    if (file && ["GET", "HEAD"].includes(request.method))
      return fileResponse(env, await readQueue(env), file[1], file[2], request);
    const gate = await closed({ machine: true });
    if (gate) return gate;
    return handleAutopost(env, request, tail, ctx, json, fetch, autopostDeps(env));
  }
  // Team documents on Google Drive (docs.mjs): machine entry only, behind the same gate as the autopost writes
  if (head === "docs") {
    const gate = await closed({ machine: true });
    if (gate) return gate;
    return handleDocs(env, request, tail, json, fetch, {
      google: () => docsAccess(env),
      reader: () => googleAccess(env),
      folderName: DOCS_DATA.folder_name,
      skillsFolderName: DOCS_DATA.skills_folder_name,
      textsFolderName: DOCS_DATA.texts_folder_name,
    });
  }
  // An own text of the channel's autocomment from a role (registry command autocomment_text, machine entry only): with
  // video_id — for that video, without — in the queue "the next video of the network". Only a checked text is stored.
  if (head === "autocomment" && tail === "text") {
    if (request.method !== "POST") return json(refuse("socialcomment.text_method"), 405);
    const gate = await closed({ machine: true });
    if (gate) return gate;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return json(refuse("socialcomment.text_bad_body"), 400);
    const network = String(body.network ?? "");
    if (!AUTOCOMMENT_NETWORKS.includes(network))
      return json(refuse("socialcomment.network_unsupported", { network }), 400);
    if (!(await kvGet(env, `${network}:tokens`)))
      return json(refuse("socialcomment.text_not_connected", { network }), 409);
    const key = `autocomment:${network}`;
    const at = new Date().toISOString();
    const added = addText((await kvGet(env, key)) || {}, { network, text: body.text, video_id: body.video_id }, at);
    if (!added.ok) return json(added.reason, 400);
    await kvPut(env, key, added.state);
    const text = added.where === "video" ? added.state.custom[body.video_id].text : added.state.queue.at(-1).text;
    const where =
      added.where === "video"
        ? say("socialcomment.where_video", { video: body.video_id })
        : say("socialcomment.where_queue", { queued: added.queued, max: QUEUE_MAX });
    await logEvent(env, {
      at,
      platform: "autocomment",
      source: "text",
      ok: true,
      items: 0,
      note: say("socialcomment.text_added", { network, where, text }),
    });
    return json({
      ok: true,
      network,
      where: added.where,
      video_id: added.where === "video" ? body.video_id : null,
      queued: added.queued,
      max: QUEUE_MAX,
      text,
    });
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
    if (network === "drive") return json(loginStart(env, asked, "drive", driveAuthorizeUrl), 200, noStore);
    if (!PLATFORMS.includes(network)) return json(refuse("social.no_login_network"), 400, noStore);
    return json(loginStart(env, asked, network), 200, noStore);
  }
  if (request.method !== "GET") return json({ error: "method" }, 405);
  if (!head) return Response.redirect(`${SITE_URL}/`, 302);
  // Which version is deployed: commit and build time (scripts/build-info.mjs), the Cloudflare version id — for the site
  // admin's «Версии»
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
      // token — only dates (when to sign in again) for the site admin's «Подключения»; the token itself does not go out
      out[p] = st
        ? { ...st, token: tokenDates(p, await kvGet(env, `${p}:tokens`)) }
        : { ok: false, ...refuse("social.not_connected", { platform: p }) };
    }
    out.telegram = (await kvGet(env, "telegram:status")) || { ok: false, ...refuse("social.telegram_not_synced") };
    out.fresh = (await kvGet(env, "fresh:last")) || null; // the last fresh-video check (freshCheck)
    out.refresh = (await kvGet(env, "refresh:last")) || null; // the last manual refresh by the button: when, what came out, whether the site was rebuilt
    out.captions = (await kvGet(env, "youtube:captions"))?.status || null; // the last YouTube subtitles pass (ytCaptionsSync)
    // Numbers by the same formulas as on the site (shared/metrics.mjs): followers and views of each feed at the moment of its
    // sync
    out.metrics = {};
    for (const p of NETWORK_IDS) {
      const feed = await kvGet(env, `${p}:feed`);
      if (feed) out.metrics[p] = { ...historyPoint(p, feed), fetched_at: feed.fetched_at ?? null };
    }
    return json(out);
  }
  // Sync journal: ?days= (up to 90), ?platform= (network, fresh, deploy), ?limit= (up to LOG_MAX); newest on top, open,
  // like /status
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
  // Autocomment, only with the password: the bank, flags, the token's right, the network's memory and a dry-run decision
  // on the latest video. ?log=1 — write the dry-run decisions to the journal (feeds_log, platform autocomment). Nothing is
  // ever published here.
  if (head === "autocomment.json") {
    const gate = await closed({ machine: true });
    if (gate) return gate;
    const out = {
      generated_at: new Date().toISOString(),
      frames: COMMENT_BANK.frames || [],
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
          last: recent(state),
          used: state.used || {},
          queue: (state.queue || []).map((x) => x.text),
          custom: Object.fromEntries(Object.entries(state.custom || {}).map(([id, x]) => [id, x.text])),
          waiting: Object.keys(state.waiting || {}),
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
  // Closed YouTube analytics: only with the DASHBOARD_PASSWORD (any user name)
  if (head === "youtube" && tail === "analytics.json") {
    const gate = await closed({ machine: true });
    if (gate) return gate;
    const analytics = await kvGet(env, "youtube:analytics");
    return analytics ? json(analytics) : json({ error: "not connected" }, 404);
  }
  // Subtitles of public YouTube videos (ytCaptionsSync): open, like the feeds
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
  // Closed Instagram account insights (follower demographics, reach, bio link clicks): only with the password, as for YouTube
  if (head === "instagram" && tail === "account.json") {
    const gate = await closed({ machine: true, buildRead: true });
    if (gate) return gate;
    const account = await kvGet(env, "instagram:account");
    return account ? json(account) : json({ error: "not connected" }, 404);
  }
  // Signing in to a network only with the admin password: otherwise the first comer would connect their own account and
  // the site would build with someone else's feed.
  // The callback has no password: its proof is the one-time state cookie that only this sign-in issues.
  if (head === "login" && PLATFORMS.includes(tail)) {
    const gate = await humanLogin(tail);
    if (gate) return gate;
    return handleLogin(env, request, tail);
  }
  if (head === "callback" && PLATFORMS.includes(tail)) return handleCallback(env, request, tail, ctx);
  // Google Drive for the team documents — its own sign-in (docs.mjs), no feed, so not in PLATFORMS
  if (head === "login" && tail === "drive") {
    const gate = await humanLogin("drive");
    if (gate) return gate;
    return handleLogin(env, request, "drive", driveAuthorizeUrl);
  }
  if (head === "callback" && tail === "drive") return handleDriveCallback(env, request);
  // Threads — sign-in only for publishing (threads.mjs): no feed, so not in PLATFORMS
  if (head === "login" && tail === "threads") {
    const gate = await humanLogin("threads");
    if (gate) return gate;
    if (!threadsConfigured(env)) return page(500, say("social.threads_off_title"), say("social.threads_off"), env);
    return handleLogin(env, request, "threads", threadsAuthorize);
  }
  if (head === "callback" && tail === "threads") return handleThreadsCallback(env, request);
  if (ALL_FEEDS.includes(head) && tail === "feed.json") {
    const feed = await kvGet(env, `${head}:feed`);
    if (feed?.account) delete feed.account; // account insights — only in /instagram/account.json behind the password (the feed until the next sync)
    return feed ? json(feed, 200, { "Cache-Control": "public, max-age=300" }) : json({ error: "not connected" }, 404);
  }
  return json({ error: "not found" }, 404);
}

/** Entry for calls through the service binding (class Internal in main.mjs). Not reachable from the internet. */
export const internalFetch = (request, env, ctx) => serve(request, env, ctx, true);

export default {
  fetch: (request, env, ctx) => serve(request, env, ctx),

  // Every morning: renew tokens, fetch fresh feeds, ask the site to rebuild
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        if (event.cron === FRESH_CRON || isFreshCron(event.cron)) {
          const slots = parseSlots(env.FRESH_SLOTS || "mon,thu 17:00-18:00");
          if (inSlot(slots, new Date(), env.FRESH_TZ || TIME_ZONE, Number(env.FRESH_WATCH_HOURS) || 3)) {
            await freshCheck(env, "slot");
            await eventsTick(env);
          }
          return;
        }
        if (event.cron === HOURLY_CRON) {
          await freshCheck(env, "hourly");
          await eventsTick(env); // and once an hour outside the window: a video may come out off schedule
          // once an hour — new Drive folder files into the autopost queue; its own catch: a Drive failure does not affect the
          // fresh-video check
          await driveCheck(env, "hourly").catch((err) => console.log(`autopost drive: ${err.message}`));
          // and there too — publishing videos whose time has come; a retry after an error — in an hour, on the next run
          await publishCheck(env).catch((err) => console.log(`autopost publish: ${err.message}`));
          return;
        }
        // the nightly run — all networks, subtitles, rebuild; any other cron (e.g. a manual test) — the same without Telegram
        for (const p of event.cron === NIGHTLY_CRON ? NIGHTLY : PLATFORMS) await syncPlatform(env, p, "daily");
        await ytCaptionsSync(env).catch((err) => console.log(`captions: ${err.message}`));
        // the Threads sign-in lives 60 days and is extended only by a request: extend it in weeks without publications too
        await threadsAccess(env).catch((err) => console.log(`threads: ${err.message}`));
        const statuses = await Promise.all(PLATFORMS.map((p) => kvGet(env, `${p}:status`)));
        if (statuses.some((s) => s?.ok && Date.now() - Date.parse(s.at) < DAY))
          await triggerDeploy(env, "daily social refresh");
      })(),
    );
  },
};
