// Общий код функций TikTok для daetotyoma.com.
//
// Хранилище Netlify Blobs "tiktok":
//   tokens  — access/refresh токены (TikTok меняет refresh_token при каждом обновлении,
//             поэтому он живёт здесь, а не в переменных окружения)
//   owner   — open_id аккаунта, который первым дал доступ (чужой вход его не перезапишет)
//   feed    — последний список роликов и статистика аккаунта (читает плагин сборки)
//   status  — время и итог последней синхронизации

import { getStore } from "@netlify/blobs";

export const SITE_URL = (process.env.TIKTOK_SITE_URL || "https://daetotyoma.com").replace(/\/$/, "");
export const REDIRECT_URI = `${SITE_URL}/.netlify/functions/tiktok-callback`;
// Client key публичный: он и так виден в ссылке входа TikTok. Секрет — только в TIKTOK_CLIENT_SECRET.
export const CLIENT_KEY = process.env.TIKTOK_CLIENT_KEY || "sbawz7ysgezefudlgw";
export const SCOPES = ["user.info.basic", "user.info.stats", "video.list"];

const AUTHORIZE_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const VIDEO_LIST_URL = "https://open.tiktokapis.com/v2/video/list/";
const USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/";
const VIDEO_FIELDS = [
  "id", "title", "video_description", "create_time", "cover_image_url", "share_url",
  "embed_link", "duration", "width", "height",
  "view_count", "like_count", "comment_count", "share_count",
].join(",");
const USER_FIELDS = ["open_id", "display_name", "avatar_url", "follower_count", "likes_count", "video_count"].join(",");
const MAX_PAGES = 50; // до 1000 роликов

export const store = () => getStore("tiktok");

export function authorizeUrl(state) {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_key: CLIENT_KEY,
    scope: SCOPES.join(","),
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    state,
  }).toString();
  return url.toString();
}

async function tokenRequest(params) {
  const secret = process.env.TIKTOK_CLIENT_SECRET;
  if (!secret) throw new Error("В Netlify не задана переменная TIKTOK_CLIENT_SECRET");
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({ client_key: CLIENT_KEY, client_secret: secret, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || !data.access_token) {
    // invalid_client — ключ и секрет из разных приложений/окружений TikTok (Sandbox и Production различаются) или
    // переменные Netlify поменяли без нового деплоя.
    const hint = data.error === "invalid_client"
      ? ` Сейчас используется client key ${CLIENT_KEY.slice(0, 6)}…: TIKTOK_CLIENT_SECRET должен быть из того же окружения приложения TikTok (например, Sandbox → Credentials). Надёжнее задать обе переменные, TIKTOK_CLIENT_KEY и TIKTOK_CLIENT_SECRET, с одного экрана. После смены переменных Netlify нужен новый деплой (Deploys → Trigger deploy).`
      : "";
    throw new Error(`TikTok token: ${data.error || res.status} ${data.error_description || ""}`.trim() + hint);
  }
  const now = Date.now();
  return {
    access_token: data.access_token,
    access_expires_at: now + (data.expires_in || 0) * 1000,
    refresh_token: data.refresh_token,
    refresh_expires_at: now + (data.refresh_expires_in || 0) * 1000,
    open_id: data.open_id,
    scope: data.scope || "",
    updated_at: new Date(now).toISOString(),
  };
}

export const exchangeCode = (code) =>
  tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI });

// Обновляет токены и сразу сохраняет: старый refresh_token после этого TikTok уже не примет.
export async function refreshAndSave(s = store()) {
  const saved = await s.get("tokens", { type: "json", consistency: "strong" });
  if (!saved?.refresh_token) throw new Error("Нет токенов: Тёме нужно один раз открыть /.netlify/functions/tiktok-login");
  try {
    const fresh = await tokenRequest({ grant_type: "refresh_token", refresh_token: saved.refresh_token });
    await s.setJSON("tokens", fresh);
    return fresh;
  } catch (err) {
    // Если параллельный вызов успел обновить токен — берём его.
    const again = await s.get("tokens", { type: "json", consistency: "strong" });
    if (again && again.refresh_token !== saved.refresh_token && again.access_expires_at > Date.now() + 60_000) return again;
    throw err;
  }
}

async function api(url, accessToken, body) {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.error?.code && data.error.code !== "ok")) {
    throw new Error(`TikTok API ${new URL(url).pathname}: ${res.status} ${data.error?.code || ""} ${data.error?.message || ""}`.trim());
  }
  return data.data || {};
}

export async function fetchFeed(accessToken) {
  const videos = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await api(`${VIDEO_LIST_URL}?fields=${VIDEO_FIELDS}`, accessToken, { max_count: 20, ...(cursor ? { cursor } : {}) });
    videos.push(...(data.videos || []));
    if (!data.has_more || !data.cursor) break;
    cursor = data.cursor;
  }
  const { user } = await api(`${USER_INFO_URL}?fields=${USER_FIELDS}`, accessToken);
  return { fetched_at: new Date().toISOString(), user: user || null, videos };
}

export async function saveFeed(s, feed) {
  await s.setJSON("feed", feed);
}

export async function setStatus(s, status) {
  await s.setJSON("status", { at: new Date().toISOString(), ...status });
}

export async function triggerBuild(title) {
  const hook = process.env.BUILD_HOOK_URL;
  if (!hook) {
    console.warn("BUILD_HOOK_URL не задан — пересборку не запускаю");
    return false;
  }
  const res = await fetch(`${hook}${hook.includes("?") ? "&" : "?"}trigger_title=${encodeURIComponent(title)}`, { method: "POST" });
  return res.ok;
}
