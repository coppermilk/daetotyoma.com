// Worker `go` — today this is the whole back office, not only the link shortener its name suggests (docs/ARCHITECTURE.md, issue 1):
//   hot path   — redirect of short links (GET /<name>) and the beacon (POST /e), public, no auth;
//   back office — the closed API under /api/*: links, behaviour and traffic archive, the team board, roles and hiring, the wake-up
//                 scheduler, OAuth for MCP, MCP tasks on Workflows, versions, Telegram posts and edits, limits, tokens, competitors;
//   cron       — one */15 trigger that fans out to every periodic job (wake, retention, traffic archive, upkeep).
// The split into `edge` (hot path) and `app` (back office) is phases 4–5 of that plan. Until then: keep the hot path free of
// back-office imports that can throw at module load, and document every /api route in README.md next to this file.
//
// Short links (see README.md next to this file).
//
// Click: GET /<name> → 302 to the address from the database. The response goes out at once, the click record is written after
// it (waitUntil), so the visitor sees no delay. What a click stores: time, country, region and city (Cloudflare resolves them),
// where it came from (referrer host and app: TikTok, Instagram, Telegram, YouTube…), device type and OS, browser language,
// a "bot" flag for messenger and search preview bots. The IP address, the full User-Agent and cookies are not stored.
// The worker has no admin of its own: the links section of the site admin (daetotyoma.com/admin/links) calls the API
// (/api/links, /api/links/<name>, /api/sync, /api/export.csv) with DASHBOARD_PASSWORD (Basic, any user name); the site build
// and bots use the same.
// A video link name is a pure function of network and id: the network folder and seven characters of a SHA-256 hash of
// "network:id" in an alphabet without look-alike characters — tiktok/k7mqz4x, youtube/f3nwp8q, instagram/zb5tx2m, pinterest/h9krd6e.
// Renaming a video, deleting its neighbours or losing the database changes nothing: names are derived again exactly, and an
// unknown name of this shape is found among the feed videos by the worker itself (resolveVideoSlug) and created; usually the
// link already exists — the hourly link upkeep (linksUpkeep) creates it. These addresses also work on the site itself:
// Old names from titles (tt-…, yt-…) get a hash main link on sync; names without clicks are deleted, names with clicks stay
// for history. Recovery: names are derived from ids again, plus POST /api/import for the /admin/links.json snapshot.
// A video link is "two-way": POST /api/links with a video address first looks for an existing link to that video (the
// address is parsed down to "network:id" — the unique source field), and creates one at once if there is none.
// POST /api/sync (the "create links for all videos" button) creates links for all videos from the social.daetotyoma.com feeds.

import { syncTraffic, readTraffic } from "./traffic.mjs";
import { SITE_URL, SOCIAL_URL, LINK_DOMAIN, PROFILES, PASS_HOSTS, isGoAddress } from "../../../shared/site.mjs";
import { networkName } from "../../../shared/networks.mjs";
import { NAME_RE } from "../../../shared/linknames.mjs";
import { NETWORKS } from "../../../shared/metrics.mjs";
import { pinNames, pinnedNames, nameTarget } from "./names.mjs";
import { handleEvents, behaviorStats, visitorEvents } from "./behavior.mjs";
import { handleBrief } from "./brief.mjs";
import { campaignOf } from "./campaign.mjs"; // placement tag from the address tail (cleaned of junk)
import { handleBoard, visitorCode } from "./board.mjs";
import { botOf, acceptLanguages } from "./bots.mjs";
import { hostingNet } from "./hosting.mjs";
import { overRate } from "./rate.mjs";
import { handleVersions, handleUpstream } from "./versions.mjs";
import { dmReplies, handleInbox } from "./inbox.mjs";
import { handleTgPosts, tgPostsTick } from "./tgposts.mjs";
import { handleTgEdits } from "./tgedits.mjs";
import { handleCompetitors } from "./competitors.mjs";
import { handlePostReviews } from "./postreview.mjs";
import { handleGrants } from "./grants.mjs";
import { handleTeam } from "./team.mjs";
import { handleOAuth, purgeOAuth } from "./oauth.mjs";
import { handleMcpTasks, purgeTasks } from "./tasks.mjs";
import { handleMcpCalls } from "./mcpcalls.mjs";
import { handleFiles, handleFileLink, purgeFiles } from "./files.mjs";
import { handleTokens } from "./tokens.mjs";
import { handleWake, sweep } from "./wake.mjs";
import { handleSignals } from "./events.mjs";
import { handleLimit } from "./limit.mjs";
import { refreshGateway } from "./gateway.mjs";
import { checkTelegramReactions } from "./tgreact.mjs";
import { checkConnections } from "./connections.mjs";
import { BUILD } from "./build-info.mjs";
import { LOCK_SECONDS, gate } from "./gate.mjs";
import { passwordMatches, keyMatches, passwordLoginLine } from "../../../shared/auth.mjs";
import { migrate } from "./schema.mjs";
import { purgeOld, purgeEventLog, clickDaysBySlug, clickDaysOf, clickDaysSince, dayOf } from "./retention.mjs";
import { postPlacement, inPost, syncPostLinks, checkLine, saveCheck, lastCheck } from "./postlinks.mjs";
import { TIME_ZONE } from "../../../shared/i18n.mjs";
import { viennaDay } from "../../../shared/days.mjs";
import { refuse } from "../../../shared/refusal.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/; // own name: Latin letters, digits, hyphen
const VIDEO_SLUG_RE = /^(tiktok|youtube|instagram|pinterest)\/[a-z0-9]{6,12}$/; // video name in the database: network folder and a hash of the id
const CODE_RE = /^[a-z0-9]{6,12}$/; // the video code itself; unique across the whole database
const WORD_RE = /^[a-z]{2,24}$/; // hint word before the code: anything
const isSlug = (s) => SLUG_RE.test(s) || VIDEO_SLUG_RE.test(s);
// Public form of a video name: only the code matters, the word before it is optional —
// https://tiktok.daetotyoma.com/n23x885. Any word or subdomain before it, or the bare code, is accepted: go.daetotyoma.com/n23x885,
// go.daetotyoma.com/youtube/n23x885 — all one code. The old forms (title names tt-…, /t/<id> addresses) are gone.
// Foreign addresses (source "url:…", brand-hash name amazon-e3cs) take the same form: https://amazon.daetotyoma.com/e3cs — any
// word in front reaches the worker through the wildcard route *.daetotyoma.com/* (DNS record "*", see wrangler.toml and docs/DEPLOY.md).
const FOREIGN_RE = /^([a-z0-9-]+)-([abcdefghjkmnpqrstuvwxyz23456789]{4})$/;
const FOREIGN_CODE_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{4}$/;
// Subdomains of other services (the site link./www., the feeds worker social.) are not link names: the wildcard route passes them to origin.
// A page of its own under a word name ("for links clearly about me — just revolut.daetotyoma.com"):
// a letters-only name of a foreign address (source "url:…") or a profile from PROFILES is publicly the subdomain root, like
// telegram.daetotyoma.com. Reserved words never become a subdomain root, even if a link with that name exists: an address like
// login.daetotyoma.com must lead to the site, not to a foreign page. A link with such a name works at go.daetotyoma.com/<name>.
export const ROOT_RESERVED = new Set([
  "admin",
  "api",
  "mcp",
  "dashboard",
  "board",
  "login",
  "logon",
  "signin",
  "signup",
  "auth",
  "oauth",
  "sso",
  "account",
  "accounts",
  "secure",
  "security",
  "verify",
  "password",
  "reset",
  "billing",
  "mail",
  "email",
  "webmail",
  "smtp",
  "imap",
  "pop",
  "mx",
  "ns",
  "dns",
  "cdn",
  "static",
  "assets",
  "dev",
  "staging",
  "preview",
  "test",
  "internal",
  "vpn",
  "status",
]);
/** A word that may be a subdomain root: a word name, not go, not another service's subdomain and not reserved. */
const rootWord = (env, w) => WORD_RE.test(w) && w !== "go" && !PASS_HOSTS.has(w) && !ROOT_RESERVED.has(w);
const isRootName = (env, slug, source = null) =>
  rootWord(env, slug) && (Boolean(profileUrl(slug)) || Boolean(source && source.startsWith("url:")));
/** The address of a page of our site if the link leads to one: daetotyoma.com/collabs/. Otherwise null. */
const sitePage = (target) => {
  try {
    const u = new URL(target);
    return u.hostname === LINK_DOMAIN || u.hostname === `www.${LINK_DOMAIN}`
      ? `${SITE_URL}${u.pathname}${u.search}`
      : null;
  } catch {
    return null;
  }
};
/** The brand word from a "brand-code" name: at-pinterest → pinterest (lookup is by code, the word is a hint). */
const brandWord = (brand) =>
  WORD_RE.test(brand)
    ? brand
    : brand
        .split("-")
        .filter((w) => WORD_RE.test(w))
        .pop() || null;
/**
 * The link address for people (the first word of the address is where the link leads; the service host go. is not shown):
 * a video — network and readable name (name) or code; a profile and a foreign address — the brand word; a link to a site page —
 * the page's own address. Others (an own name for a foreign address without a brand) have no public address — null; the link
 * still works at the old address.
 */
export const publicUrl = (env, slug, source = null, name = null, target = null) => {
  const v = slug.match(/^([a-z]+)\/([a-z0-9]+)$/);
  if (v) return `https://${v[1]}.${LINK_DOMAIN}/${name || v[2]}`;
  if (isRootName(env, slug, source)) return `https://${slug}.${LINK_DOMAIN}/`; // profile or own page: the word is the address
  const f = source && source.startsWith("url:") ? slug.match(FOREIGN_RE) : null;
  const brand = f && brandWord(f[1]);
  if (brand && rootWord(env, brand)) return `https://${brand}.${LINK_DOMAIN}/${f[2]}`;
  return sitePage(target);
};
// video networks (shared/metrics.mjs, kind video): subdomain before the readable video name
const VIDEO_NETS = new Set(
  Object.entries(NETWORKS)
    .filter(([, n]) => n.kind === "video")
    .map(([id]) => id),
);
const HASH_LEN = 7; // hash characters in a video name (more on collision)
// Clicks are kept 48 months, then folded into daily sums (retention.mjs, /privacy/ policy «Основание и срок хранения»).
const RESERVED = new Set(["api", "admin", "_admin", "robots.txt", "favicon.ico"]);
const RECENT = 50; // latest clicks on the link page
const SAMPLE = 5000; // how many clicks to analyse for the tables on the link page
const DAYS = 60; // daily chart on the link page
const TZ = TIME_ZONE;

const CLICK_COLS = [
  "ts",
  "slug",
  "country",
  "region",
  "city",
  "referrer",
  "app",
  "device",
  "os",
  "lang",
  "bot",
  "visitor",
  "browser",
  "os_version",
  "model",
  "isp",
  "asn",
  "tz",
  "continent",
  "ref_path",
  "campaign",
  "langs",
];
let schemaReady = null;
/** The schema is in schema.mjs; here only "once per worker instance", and after a failure — again with the next request. */
const ensureSchema = (env) =>
  (schemaReady ??= migrate(env).catch((err) => {
    schemaReady = null;
    throw err;
  }));

/** Background work (click record, cron) does not break the response but is not silent either: errors go to the worker log (Workers Logs, wrangler tail). */
const logError = (where) => (err) => console.error(`go: ${where}: ${err?.message || err}`);

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const weekdayIn = (iso) =>
  Math.max(
    0,
    WEEKDAYS.indexOf(new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: TZ }).format(new Date(iso))),
  );
const hourIn = (iso) =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: TZ }).format(new Date(iso)));

const text = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'",
};

// Password and token brute force — gate.mjs: the lock, the counter in auth_fail and its key (IP, or the site zone for its subrequests).
const tooMany = () => json({ error: "too many attempts" }, 429, { "Retry-After": String(LOCK_SECONDS) });
// the warning is a refusal with a code under its own field: the edge puts the phrase in there too
/** Warning in analytics answers while the salt secret is unset: without it visitor codes are not counted (board.mjs → visitorCode). */
const saltWarning = (env) => (env.VISITOR_SALT ? {} : { warning: refuse("go.salt_missing") });

// ---------- clicks ----------

const linkCache = new Map(); // slug → { url, at }: for a minute, so the database is not hit on every click
async function getLink(env, slug) {
  const hit = linkCache.get(slug);
  if (hit && Date.now() - hit.at < 60_000) return hit.url;
  const row = await env.DB.prepare("SELECT url FROM links WHERE slug = ?").bind(slug).first();
  const url = row?.url || null;
  if (url) linkCache.set(slug, { url, at: Date.now() }); // "no such link" is not cached: probing random names does not bloat memory
  return url;
}

export function sourceApp(ua, refHost) {
  if (/musical_ly|bytedancewebview|tiktok/i.test(ua) || /(^|\.)tiktok\.com$/.test(refHost)) return "tiktok";
  if (/instagram/i.test(ua) || /(^|\.)instagram\.com$/.test(refHost)) return "instagram";
  if (/fban|fbav|fb_iab/i.test(ua) || /(^|\.)facebook\.com$/.test(refHost)) return "facebook";
  if (/^t\.me$|(^|\.)telegram\.(org|me)$/.test(refHost) || /telegram/i.test(ua)) return "telegram";
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(refHost)) return "youtube";
  if (/(^|\.)pinterest\./.test(refHost)) return "pinterest";
  if (/(^|\.)(twitter|x)\.com$|^t\.co$/.test(refHost)) return "x";
  if (/(^|\.)vk\.(com|ru)$/.test(refHost)) return "vk";
  // AI assistants and search agents: ChatGPT, Perplexity, Gemini, Claude, Copilot, Alice, You.com; the host stays in ref
  if (
    /(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|gemini\.google\.com|claude\.ai|copilot\.microsoft\.com|you\.com|alice\.yandex\.(ru|com)|phind\.com)$/.test(
      refHost,
    )
  )
    return "ai";
  return refHost ? "web" : "direct";
}

/** Browser by User-Agent: «Chrome 130», «Safari 17», «TikTok (встроенный)». Order of checks matters: everyone pretends to be Chrome and Safari. */
function browserOf(ua) {
  const m = (re) => ua.match(re)?.[1];
  if (/musical_ly|bytedancewebview|tiktok/i.test(ua)) return "TikTok (встроенный)";
  if (/instagram/i.test(ua)) return "Instagram (встроенный)";
  if (/fban|fbav|fb_iab/i.test(ua)) return "Facebook (встроенный)";
  if (/telegram/i.test(ua)) return "Telegram (встроенный)";
  const v = (name, re) => {
    const x = m(re);
    return x ? `${name} ${x.split(".")[0]}` : name;
  };
  if (/edg(e|a|ios)?\//i.test(ua)) return v("Edge", /edg(?:e|a|ios)?\/(\d+)/i);
  if (/opr\/|opera/i.test(ua)) return v("Opera", /(?:opr|opera)\/(\d+)/i);
  if (/samsungbrowser/i.test(ua)) return v("Samsung", /samsungbrowser\/(\d+)/i);
  if (/yabrowser/i.test(ua)) return v("Яндекс", /yabrowser\/(\d+)/i);
  if (/firefox|fxios/i.test(ua)) return v("Firefox", /(?:firefox|fxios)\/(\d+)/i);
  if (/crios/i.test(ua)) return v("Chrome", /crios\/(\d+)/i);
  if (/chrome|chromium/i.test(ua) && !/wv\)/i.test(ua)) return v("Chrome", /chrom(?:e|ium)\/(\d+)/i);
  if (/wv\)/i.test(ua) || /; wv/i.test(ua)) return "WebView (встроенный)";
  if (/safari/i.test(ua)) return v("Safari", /version\/(\d+)/i);
  return ua ? "другой" : "неизвестно";
}
/** OS version: «iOS 17.5», «Android 14», «Windows 10/11», «macOS 10.15». */
function osVersionOf(ua) {
  let m;
  if ((m = ua.match(/(?:iphone|ipad|ipod).*? os (\d+)[._](\d+)/i))) return `iOS ${m[1]}.${m[2]}`;
  if ((m = ua.match(/android (\d+(?:\.\d+)?)/i))) return `Android ${m[1]}`;
  if ((m = ua.match(/windows nt (\d+\.\d+)/i))) return m[1] === "10.0" ? "Windows 10/11" : `Windows NT ${m[1]}`;
  if ((m = ua.match(/mac os x (\d+)[._](\d+)/i))) return `macOS ${m[1]}.${m[2]}`;
  if (/cros/i.test(ua)) return "ChromeOS";
  if (/linux/i.test(ua)) return "Linux";
  return null;
}
/** Device model as far as the User-Agent gives it: on Android the model code (SM-G991B, Pixel 8), on Apple only iPhone/iPad. */
function modelOf(ua) {
  if (/ipad/i.test(ua)) return "iPad";
  if (/iphone/i.test(ua)) return "iPhone";
  const m = ua.match(/android [^;)]*;\s*([^;)]+?)(?:\s+build\/|\)|;)/i);
  if (m) {
    const model = m[1].trim().replace(/^[a-z]{2}-[a-z]{2}$/i, "");
    if (model && !/^(k|wv|mobile)$/i.test(model)) return model.slice(0, 40);
  }
  return null;
}
/** Placement tag without a tail in the address (a short link carries no ?s=): the site page it was clicked on, by
 *  referrer. link.daetotyoma.com → links, daetotyoma.com/contact/ → contact, home → home; foreign sites — no tag. */
function placementOf(env, ref) {
  if (!ref) return null;
  const domain = LINK_DOMAIN,
    host = ref.hostname.toLowerCase();
  if (host === `link.${domain}`) return "links";
  if (host !== domain && host !== `www.${domain}`) return null;
  const p = ref.pathname.replace(/^\/+|\/+$/g, "");
  return p ? p.replace(/\//g, "-").slice(0, 40) : "home";
}
/** Visitor alias for a day: hash of salt, day, IP and User-Agent. The IP is not stored; the next day the same person has another code. */
const deviceOf = (ua) => (/ipad|tablet/i.test(ua) ? "tablet" : /mobi|iphone|android/i.test(ua) ? "phone" : "desktop");
const osOf = (ua) =>
  /iphone|ipad|ipod/i.test(ua)
    ? "iOS"
    : /android/i.test(ua)
      ? "Android"
      : /windows/i.test(ua)
        ? "Windows"
        : /mac os/i.test(ua)
          ? "macOS"
          : /linux/i.test(ua)
            ? "Linux"
            : "другое";
// Helpers for beacon events (behavior.mjs): the same visitor code, the same device and browser detection as for clicks
const EVENT_HELPERS = {
  isBot: (ua, acceptLanguage) => botOf(ua, acceptLanguage) === 1,
  visitorOf: (env, request, ua) => visitorOf(env, request, ua),
  ensureSchema: (env) => ensureSchema(env),
  deviceOf,
  osOf,
  browserOf: (ua) => browserOf(ua),
  sourceApp: (ua, refHost) => sourceApp(ua, refHost),
  campaignOf: (url) => campaignOf(url),
};
const visitorOf = (env, request, ua) => visitorCode(env, request.headers.get("cf-connecting-ip") || "", ua); // the formula is in board.mjs, shared with the board

export async function logClick(env, request, slug) {
  const ua = request.headers.get("user-agent") || "";
  const url = new URL(request.url);
  let refHost = "",
    refPath = null,
    refUrl = null;
  try {
    const ref = request.headers.get("referer");
    if (ref) {
      const r = new URL(ref);
      refUrl = r;
      refHost = r.hostname.replace(/^www\./, "");
      refPath = `${r.hostname}${r.pathname}`.replace(/\/$/, "").slice(0, 200);
    }
  } catch {
    refHost = "";
  }
  const cf = request.cf || {};
  const device = deviceOf(ua),
    os = osOf(ua);
  const accept = acceptLanguages(request.headers.get("accept-language"));
  const lang = accept[0]?.slice(0, 12) || null;
  const langs = accept.slice(0, 3).join(",").slice(0, 40) || null;
  // the rule is in bots.mjs; a click from a hosting network (hosting.mjs) or over 60 clicks a minute from one address is a robot too:
  // the row is written (clicks are not lost), but with bot=1
  const bot =
    botOf(ua, request.headers.get("accept-language")) ||
    (hostingNet(cf.asn, cf.asOrganization) ? 1 : 0) ||
    ((await overRate(request, "clicks")) ? 1 : 0);
  const visitor = bot ? null : await visitorOf(env, request, ua);
  // Telegram sends no referrer: a click without a source on a link from a channel post (not a profile — profiles are also in network bios) is telegram
  const seen = { app: sourceApp(ua, refHost), campaign: campaignOf(url) || placementOf(env, refUrl) };
  const { app, campaign } = postPlacement(
    seen,
    seen.app === "direct" &&
      !seen.campaign &&
      !profileUrl(slug) &&
      (await inPost(env, slug).catch((err) => {
        console.error(`go: чтение post_links для ${slug}: ${err?.message || err}`);
        return false;
      })),
  );
  await env.DB.prepare(`INSERT INTO clicks (${CLICK_COLS.join(", ")}) VALUES (${CLICK_COLS.map(() => "?").join(",")})`)
    .bind(
      new Date().toISOString(),
      slug,
      cf.country || null,
      cf.region || null,
      cf.city || null,
      refHost || null,
      app,
      device,
      os,
      lang,
      bot,
      visitor,
      browserOf(ua),
      osVersionOf(ua),
      modelOf(ua),
      cf.asOrganization ? String(cf.asOrganization).slice(0, 80) : null,
      cf.asn ? Number(cf.asn) : null,
      cf.timezone || null,
      cf.continent || null,
      refPath,
      campaign,
      langs,
    )
    .run();
}

/**
 * Where a name leads. A profile name (in PROFILES, i.e. in data/links.json) follows PROFILES even if the database holds another
 * address: change the profile in links.json and the row is updated on the first click; name, date and clicks stay, no manual create_link.
 */
async function linkTarget(env, slug) {
  const stored = await getLink(env, slug);
  const want = profileUrl(slug);
  if (!stored || !want || stored === new URL(want).href) return stored;
  // The visitor goes to the right profile either way: a write failure goes to the log, the next click updates the row
  const fail = logError(`профиль ${slug}: не обновить адрес на ${want}`);
  try {
    const row = await env.DB.prepare("SELECT note FROM links WHERE slug = ?").bind(slug).first();
    const r = await createLink(env, { url: want, slug, note: row?.note || `Профиль: ${slug}` });
    if (r.error) fail(r.error);
  } catch (err) {
    fail(err);
  }
  return want;
}

export async function redirect(request, env, ctx, slug) {
  await ensureSchema(env);
  const target = await linkTarget(env, slug);
  if (!target) return notFound(env);
  const to = new URL(target);
  for (const [k, v] of new URL(request.url).searchParams) to.searchParams.append(k, v); // ?utm… from the short link is passed on
  ctx.waitUntil(logClick(env, request, slug).catch(logError("запись перехода")));
  return new Response(null, {
    status: 302,
    headers: { Location: to.href, "Cache-Control": "no-store, private", "X-Robots-Tag": "noindex" },
  });
}

// An unknown link is the site's ordinary 404: the page is fetched from the site once an hour, styles, fonts and logo
// load from the site itself through <base>. If the site does not answer — a short fallback page.
// The fallback page is the worker's own words for a visitor: it says them (catalog of the area go).
const FALLBACK_404 = (
  env,
) => `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(say("go.page_404_title"))}</title>
<style>body{font-family:system-ui,sans-serif;background:#F6F1E9;color:#1C1517;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}a{color:#C8202A}</style>
<body><div><p>${esc(say("go.page_404_text"))}</p><p><a href="${esc(SITE_URL)}/">${esc(say("go.page_404_home"))}</a></p></div></body></html>`;
let site404 = { at: 0, html: "" };
async function siteNotFoundPage(env) {
  if (Date.now() - site404.at < 3_600_000 && site404.html) return site404.html;
  try {
    const res = await fetch(`${SITE_URL}/-/short-link-not-found`, {
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(4000),
    });
    const html = await res.text();
    if ((res.status === 404 || res.ok) && /<html/i.test(html) && html.length < 400_000) {
      site404 = { at: Date.now(), html: html.replace(/<head([^>]*)>/i, `<head$1><base href="${esc(SITE_URL)}/">`) };
      return site404.html;
    }
  } catch {
    /* the site did not answer — fallback page below */
  }
  return "";
}
const NOT_FOUND_HEADERS = (env) => ({
  ...PAGE_HEADERS,
  "Content-Security-Policy": `default-src 'none'; style-src ${SITE_URL} 'unsafe-inline'; script-src ${SITE_URL}; img-src ${SITE_URL} data:; font-src ${SITE_URL}; base-uri ${SITE_URL}; form-action 'none'; frame-ancestors 'none'`,
});
const notFound = async (env) =>
  new Response((await siteNotFoundPage(env)) || FALLBACK_404(env), { status: 404, headers: NOT_FOUND_HEADERS(env) });

// ---------- admin ----------

const authorized = (env, request) => passwordMatches(request, env.DASHBOARD_PASSWORD);

const slugOf = (s) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "");
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/** A short deterministic tail from a string (SHA-256 → 4 characters): names are restored identically. */
async function shortHash(str, len = 4) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)));
  return Array.from(bytes.slice(0, len), (b) => ALPHABET[b % 31]).join("");
}
/** A free name: the name itself, if taken — with a deterministic tail from the video key (not "-2", which depends on order). */
async function freeSlug(base, key, isTaken) {
  if (!RESERVED.has(base) && !(await isTaken(base))) return base;
  const tail = await shortHash(key);
  let slug = `${base.slice(0, 40 - tail.length - 1)}-${tail}`;
  for (let n = 2; RESERVED.has(slug) || (await isTaken(slug)); n++)
    slug = `${base.slice(0, 40 - tail.length - 3)}-${tail}${n}`;
  return slug;
}
/** Video name from network and id: tiktok/k7mqz4x. If the hash collides with ANOTHER video (about 1e-5 per thousand) — one character longer. */
const hashName = async (source, len = HASH_LEN) => `${source.split(":")[0]}/${await shortHash(source, len)}`;
async function videoSlug(env, source) {
  for (let len = HASH_LEN; len <= 12; len++) {
    const slug = await hashName(source, len);
    const row = await env.DB.prepare(
      "SELECT slug, source FROM links /* scan: links — строка на ссылку (сотни), не растёт с переходами */ WHERE slug = ?1 OR slug LIKE ?2",
    )
      .bind(slug, `%/${slug.split("/")[1]}`)
      .first();
    if (!row || row.source === source) return slug;
  }
  throw new Error("hash collision");
}
/** A video link by its code alone, whatever folder it is in (the word in front is a hint, not a key). */
const findByCode = (env, code) =>
  env.DB.prepare(
    "SELECT slug FROM links /* scan: links — строка на ссылку (сотни), не растёт с переходами */ WHERE slug LIKE ?",
  )
    .bind(`%/${code}`)
    .first()
    .then((r) => r?.slug || null);

/**
 * Find or create a link — "two-way". The address is parsed down to a video (network + id): if a link to that video exists,
 * it is returned (existing: true), whatever address form came in. If not, it is created at once: the name from the video title
 * (social feed or the network's oEmbed, otherwise from the id), the address canonical. Foreign addresses (a site, a channel, a
 * QR code on a poster) work too: the key is the address itself without tracking. An own name (slug) or reuse: false makes a separate
 * link to the same place (source is not duplicated; canonical in the answer is the main link's name).
 */
async function createLink(env, input) {
  let t;
  try {
    const raw = String(input.url || "").trim();
    if (!/^https?:\/\//i.test(raw)) throw new Error("protocol");
    if (isGoAddress(raw)) return refuse("go.go_host_address");
    t = parseTarget(await expandShort(raw));
  } catch {
    return refuse("go.url_invalid");
  }
  let slug = slugOf(input.slug);
  if (slug && (!isSlug(slug) || RESERVED.has(slug))) return refuse("go.slug_invalid");
  const main = await env.DB.prepare("SELECT slug, url, note, created_at FROM links WHERE source = ?")
    .bind(t.source)
    .first();
  const reuse = !slug && input.reuse !== false;
  // The main link already exists: for a foreign address any, for a video only of the hash form (an old tt-… is replaced by a hash one below)
  if (reuse && main && (!t.platform || VIDEO_SLUG_RE.test(main.slug)))
    return {
      slug: main.slug,
      url: main.url,
      note: main.note,
      created_at: main.created_at,
      source: t.source,
      existing: true,
    };
  const note =
    String(input.note || "")
      .trim()
      .slice(0, 120) ||
    main?.note ||
    (t.platform
      ? `${SOURCE_NAMES[t.platform]} · ${(await feedTitle(env, t.source).catch(() => null)) || t.id}`.slice(0, 120)
      : "");
  const replaces = reuse && main ? main.slug : null; // the old name keeps working, but without source: the hash one becomes the main link
  if (!slug)
    slug = t.platform
      ? await videoSlug(env, t.source)
      : await freeSlug(
          await suggestSlug(env, t),
          t.source,
          async (x) => !!(await env.DB.prepare("SELECT 1 FROM links WHERE slug = ?").bind(x).first()),
        );
  const exists = await env.DB.prepare("SELECT created_at, source FROM links WHERE slug = ?").bind(slug).first();
  const created_at = exists?.created_at || (replaces ? main.created_at : null) || new Date().toISOString();
  const isMain = !main || main.slug === slug || !!replaces; // a video has one main link; the rest (own name, reuse:false) have no source
  const stmts = [];
  if (replaces) stmts.push(env.DB.prepare("UPDATE links SET source = NULL WHERE slug = ?").bind(replaces));
  if (exists)
    stmts.push(
      env.DB.prepare("UPDATE links SET url = ?, note = ?, source = ? WHERE slug = ?").bind(
        t.canonical,
        note,
        isMain ? t.source : null,
        slug,
      ),
    );
  else
    stmts.push(
      env.DB.prepare("INSERT INTO links (slug, url, note, created_at, source) VALUES (?,?,?,?,?)").bind(
        slug,
        t.canonical,
        note,
        created_at,
        isMain ? t.source : null,
      ),
    );
  await env.DB.batch(stmts);
  linkCache.delete(slug);
  return {
    slug,
    url: t.canonical,
    note,
    created_at,
    source: isMain ? t.source : null,
    updated: !!exists,
    ...(main && !isMain ? { canonical: main.slug } : {}),
    ...(replaces ? { replaces } : {}),
  };
}

/** Is there already a link to this address (without creating one). */
async function findLink(env, raw) {
  // our own short address as it appears in a post (youtube.daetotyoma.com/ajjd) is the link itself, not an address to create a link to
  const slug = await addressSlug(env, raw);
  if (slug !== undefined)
    return {
      source: null,
      link: slug
        ? await env.DB.prepare("SELECT slug, url, note, created_at, source FROM links WHERE slug = ?")
            .bind(slug)
            .first()
        : null,
    };
  const t = parseTarget(await expandShort(raw));
  const row = await env.DB.prepare("SELECT slug, url, note, created_at, source FROM links WHERE source = ?")
    .bind(t.source)
    .first();
  return { source: t.source, link: row || null };
}

// ---------- video address: which network, which id, canonical form ----------
// One short link per video, whatever address form comes in: with or without utm, youtu.be and youtube.com/watch,
// instagram.com/reels/ and /reel/, at.pinterest.com and pinterest.com. The uniqueness key is source "network:id".

const TRACKING = /^(utm_|fbclid$|gclid$|igsh|igshid|si$|feature$|_r$|t$)/i;
const SHORT_HOSTS = /^(vm|vt)\.tiktok\.com$|^pin\.it$|^youtu\.be$/;

/** Parse an address: { platform, id, canonical, source }. For foreign addresses platform = null, source = "url:…" without tracking. */
function parseTarget(raw) {
  const u = new URL(raw);
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  const path = u.pathname;
  let m;
  if (/(^|\.)tiktok\.com$/.test(host) && (m = path.match(/\/video\/(\d{6,})/))) {
    const user = (path.match(/\/@([\w.-]+)\//) || [])[1] || "da_eto_tyoma";
    return {
      platform: "tiktok",
      id: m[1],
      canonical: `https://www.tiktok.com/@${user}/video/${m[1]}`,
      source: `tiktok:${m[1]}`,
    };
  }
  if (host === "youtu.be" && (m = path.match(/^\/([\w-]{11})/)))
    return {
      platform: "youtube",
      id: m[1],
      canonical: `https://www.youtube.com/watch?v=${m[1]}`,
      source: `youtube:${m[1]}`,
    };
  if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) {
    const id =
      (path.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/) || [])[1] ||
      (/^\/watch/.test(path) && /^[\w-]{11}$/.test(u.searchParams.get("v") || "") ? u.searchParams.get("v") : null);
    if (id)
      return {
        platform: "youtube",
        id,
        canonical: path.startsWith("/shorts/")
          ? `https://www.youtube.com/shorts/${id}`
          : `https://www.youtube.com/watch?v=${id}`,
        source: `youtube:${id}`,
      };
  }
  if (/(^|\.)instagram\.com$/.test(host) && (m = path.match(/^\/(reels?|p|tv)\/([\w-]+)/))) {
    const kind = m[1] === "p" ? "p" : "reel";
    return {
      platform: "instagram",
      id: m[2],
      canonical: `https://www.instagram.com/${kind}/${m[2]}/`,
      source: `instagram:${m[2]}`,
    };
  }
  if (/(^|\.)pinterest\.[a-z.]+$/.test(host) && (m = path.match(/^\/pin\/(\d{6,})/)))
    return {
      platform: "pinterest",
      id: m[1],
      canonical: `https://www.pinterest.com/pin/${m[1]}/`,
      source: `pinterest:${m[1]}`,
    };
  // foreign address (site, channel, page): the key is the address without tracking parameters and the trailing slash
  const clean = new URL(u.href);
  for (const k of [...clean.searchParams.keys()]) if (TRACKING.test(k)) clean.searchParams.delete(k);
  clean.hash = "";
  const key = `${clean.protocol}//${host}${clean.pathname.replace(/\/+$/, "")}${clean.search}`.toLowerCase();
  return { platform: null, id: null, canonical: u.href, source: `url:${key}` };
}

/** Short intermediary addresses (vm.tiktok.com, pin.it, youtu.be — the last one is parsed anyway): find out where they lead. */
async function expandShort(raw) {
  try {
    const u = new URL(raw);
    if (!SHORT_HOSTS.test(u.hostname) || u.hostname === "youtu.be") return raw;
    const res = await fetch(raw, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(4000) });
    const loc = res.headers.get("location");
    return loc && /^https?:/.test(loc) ? loc : raw;
  } catch {
    return raw;
  }
}

// ---------- video title for the link note: social feed (cached 10 minutes) ----------

let feedCache = { at: 0, titles: new Map() };
async function feedTitle(env, source) {
  if (Date.now() - feedCache.at > 600_000) {
    const { items } = await feedItems(env).catch(() => ({ items: [] }));
    feedCache = { at: Date.now(), titles: new Map(items.map((it) => [it.source, it.title])) };
  }
  return feedCache.titles.get(source) || null;
}
/**
 * Name for a foreign address (shop, channel, page, QR): brand from the host and 4 hash characters of the address — amazon-k7mq,
 * ozon-x2pw, t-me-h9kr. Deterministic and independent of creation order; the contents of the address cannot be guessed, so the
 * path does not go into the name — a readable name (mikrofon, afisha) is set with the own-name field. Videos are named by a hash
 * with the network folder (videoSlug), see the file header.
 */
async function suggestSlug(env, t) {
  const host = new URL(t.canonical).hostname.toLowerCase().replace(/^www\./, "");
  const labels = host.split(".");
  let brand = (labels.length > 1 ? labels.slice(0, -1) : labels)
    .join("-")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (brand.length < 2) brand = host.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "link";
  return `${brand.slice(0, 24)}-${await shortHash(t.source)}`;
}

// ---------- a link for every video: sync with the social worker feeds (hourly by cron, button and POST /api/sync — linksUpkeep) ----------

const SOURCE_NAMES = Object.fromEntries(
  ["tiktok", "youtube", "instagram", "pinterest"].map((id) => [id, networkName(id)]),
); // names come from the network directory (shared/networks.mjs)
/** Videos from the social.daetotyoma.com feeds in one format: { source, url, title, published }. */
async function feedItems(env) {
  const base = SOCIAL_URL;
  const get = async (p) => {
    try {
      const res = await fetch(`${base}/${p}/feed.json`, { signal: AbortSignal.timeout(15_000) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  };
  const [tt, yt, ig, pin] = await Promise.all(["tiktok", "youtube", "instagram", "pinterest"].map(get));
  const items = [];
  const seen = new Set();
  const push = (it) => {
    if (it.url && it.source && !seen.has(it.source)) {
      seen.add(it.source);
      items.push(it);
    }
  };
  // titles — what the worker proposes a readable name for a new video from (shared/linknames.mjs); the build does not compute names, it takes those issued by /api/links
  const add = (raw, titles, published) => {
    try {
      const t = parseTarget(raw);
      if (t.platform)
        push({ source: t.source, url: t.canonical, title: titles.find(Boolean) || "", titles, published });
    } catch {
      /* malformed address in a feed — skip */
    }
  };
  for (const v of tt?.videos || [])
    add(
      v.share_url || `https://www.tiktok.com/@da_eto_tyoma/video/${v.id}`,
      [v.title, v.video_description],
      v.create_time ? new Date(v.create_time * 1000).toISOString() : null,
    );
  for (const v of yt?.items || [])
    add(v.url || `https://www.youtube.com/watch?v=${v.id}`, [v.title], v.published_at || null);
  for (const i of ig?.items || [])
    if (i.permalink && (i.type === "REELS" || i.type === "VIDEO"))
      add(i.permalink, [i.title, i.caption], i.timestamp || null);
  for (const b of pin?.boards || [])
    for (const x of b.pins || [])
      add(x.url || `https://www.pinterest.com/pin/${x.id}/`, [x.title, x.description], x.created_at || null);
  return { items, feeds: { tiktok: !!tt, youtube: !!yt, instagram: !!ig, pinterest: !!pin } };
}

/**
 * Create a hash link for every video from the feeds (backfill), update address and note of existing ones. A video with an old name
 * (tt-…) gets a hash main link; the old name without clicks is deleted, with clicks it stays without source. Names never change after creation.
 */
async function syncFromFeeds(env) {
  await ensureSchema(env);
  const { items, feeds } = await feedItems(env);
  const existing = (
    await env.DB.prepare(
      "SELECT slug, url, note, source, created_at FROM links /* scan: синхронизация сверяет все ссылки (сотни строк) раз в час */",
    ).all()
  ).results;
  const bySource = new Map(existing.filter((l) => l.source).map((l) => [l.source, l]));
  const bySlug = new Map(existing.map((l) => [l.slug, l]));
  const byCode = new Map(existing.filter((l) => VIDEO_SLUG_RE.test(l.slug)).map((l) => [l.slug.split("/")[1], l]));
  const stmts = [];
  let created = 0,
    updated = 0,
    renamed = 0;
  for (const it of items) {
    const platform = it.source.split(":")[0];
    const note = `${SOURCE_NAMES[platform]} · ${it.title.replace(/\s+/g, " ").trim()}`.slice(0, 120);
    const old = bySource.get(it.source);
    if (old && VIDEO_SLUG_RE.test(old.slug)) {
      if (old.url !== it.url || old.note !== note) {
        updated++;
        stmts.push(env.DB.prepare("UPDATE links SET url = ?, note = ? WHERE slug = ?").bind(it.url, note, old.slug));
      }
      continue;
    }
    let slug = null;
    for (let len = HASH_LEN; len <= 12 && !slug; len++) {
      const candidate = await hashName(it.source, len);
      const row = bySlug.get(candidate) || byCode.get(candidate.split("/")[1]);
      if (!row || row.source === it.source) slug = candidate;
    }
    if (!slug) continue;
    if (old) {
      renamed++;
      stmts.push(env.DB.prepare("UPDATE links SET source = NULL WHERE slug = ?").bind(old.slug));
    }
    if (bySlug.has(slug))
      stmts.push(
        env.DB.prepare("UPDATE links SET url = ?, note = ?, source = ? WHERE slug = ?").bind(
          it.url,
          note,
          it.source,
          slug,
        ),
      );
    else {
      created++;
      stmts.push(
        env.DB.prepare("INSERT INTO links (slug, url, note, created_at, source) VALUES (?,?,?,?,?)").bind(
          slug,
          it.url,
          note,
          old?.created_at || it.published || new Date().toISOString(),
          it.source,
        ),
      );
    }
    bySlug.set(slug, { slug, url: it.url, note, source: it.source });
    byCode.set(slug.split("/")[1], { slug, source: it.source });
  }
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  // Old names from titles (tt-…, yt-…, ig-…, pin-…) for feed videos that never had a click are no longer needed;
  // names with clicks stay for history, clicks are removed only by the retention period (48 months, retention.mjs).
  const sources = new Set(items.map((it) => it.source));
  const stale = (
    await env.DB.prepare(
      "SELECT l.slug, l.url FROM links l /* scan: строка на ссылку (сотни), синхронизация — раз в час */ WHERE l.source IS NULL AND (l.slug LIKE 'tt-%' OR l.slug LIKE 'yt-%' OR l.slug LIKE 'ig-%' OR l.slug LIKE 'pin-%') AND NOT EXISTS (SELECT 1 FROM clicks c WHERE c.slug = l.slug)",
    ).all()
  ).results
    .filter((r) => {
      try {
        return sources.has(parseTarget(r.url)?.source);
      } catch {
        return false;
      }
    })
    .map((r) => r.slug);
  for (let i = 0; i < stale.length; i += 100)
    await env.DB.batch(
      stale.slice(i, i + 100).map((slug) => env.DB.prepare("DELETE FROM links WHERE slug = ?").bind(slug)),
    );
  linkCache.clear();
  const names = await pinNames(env, items);
  return {
    feeds,
    videos: items.length,
    created,
    renamed,
    updated,
    removed: stale.length,
    names: names.size,
    at: new Date().toISOString(),
  };
}

/**
 * Profiles and permanent addresses without the database: the PROFILES variable ("tiktok=https://…;telegram=https://…") sets names like
 * go.daetotyoma.com/tiktok that the site uses to link to networks (tracking the site's outgoing links with a ?s=page tag). An unknown
 * name from this list is created on the first click, so the links work on an empty database too.
 */
function profileUrl(slug) {
  return Object.hasOwn(PROFILES, slug) ? PROFILES[slug] : null;
}
async function resolveProfile(env, slug) {
  const url = profileUrl(slug);
  if (!url) return null;
  const r = await createLink(env, { url, slug, note: `Профиль: ${slug}` });
  return r.error ? null : r.slug;
}

/**
 * "code → video" cache for hash names. The full set lives HASH_TTL_MS (10 minutes); a miss on a code rereads the feeds at once,
 * but no more than once per MISS_REFRESH_MS (60 s) per isolate: a fresh video from a post opens from the first minute, while scanners
 * with made-up codes do not hammer the social worker. An empty feeds answer (social unavailable) does not wipe the previous set.
 * load(env) → Map(code → video).
 */
export const HASH_TTL_MS = 600_000,
  MISS_REFRESH_MS = 60_000;
export function makeHashCache(load, now = () => Date.now()) {
  let at = 0,
    map = new Map(),
    pending = null;
  const refresh = (env) =>
    (pending ??= (async () => {
      try {
        const next = await load(env);
        if (next.size || !map.size) map = next;
      } finally {
        at = now();
        pending = null;
      }
    })());
  return async (env, code) => {
    if (now() - at > HASH_TTL_MS) await refresh(env);
    if (!map.has(code) && now() - at >= MISS_REFRESH_MS) await refresh(env);
    return map.get(code) || null;
  };
}

/** An unknown name of the hash form: find the video among the feeds by its hash and create the link (names are restored without the database). */
const videoByCode = makeHashCache(async (env) => {
  const { items } = await feedItems(env).catch(() => ({ items: [] }));
  const map = new Map();
  for (const it of items)
    for (let len = HASH_LEN; len <= 12; len++) map.set((await hashName(it.source, len)).split("/")[1], it);
  return map;
});
async function resolveVideoSlug(env, code) {
  const it = await videoByCode(env, code);
  if (!it) return null;
  const r = await createLink(env, { url: it.url });
  return r.error ? null : r.slug;
}

/**
 * Readable video names: tiktok.daetotyoma.com/chernyy-pidzhak. A name is issued once and stored in link_names (names.mjs).
 * Issued on link sync, on the link list (the build fetches it for channel posts; feeds no more than once per PIN_EVERY_MS per
 * isolate) and on create_link of a video without a name (force).
 */
const PIN_EVERY_MS = HASH_TTL_MS;
let pinnedAt = 0;
async function namesNow(env, force = false) {
  if (!force && Date.now() - pinnedAt < PIN_EVERY_MS) return pinnedNames(env);
  const { items } = await feedItems(env).catch(() => ({ items: [] }));
  const names = await pinNames(env, items);
  if (items.length) pinnedAt = Date.now();
  return names;
}
/** The hash link of a video by its readable name; the click is recorded on it. No feed needed: the video address is stored with the name. */
async function resolveVideoName(env, net, name, create = true) {
  const row = await nameTarget(env, net, name);
  if (!row) return null;
  const main = await env.DB.prepare("SELECT slug FROM links WHERE source = ?").bind(row.source).first();
  if (main && VIDEO_SLUG_RE.test(main.slug)) return main.slug;
  if (!create) return null;
  const r = await createLink(env, { url: row.url });
  return r.error ? null : r.slug;
}

const LINK_ROWS_SQL = `SELECT l.slug, l.url, l.note, l.created_at, l.source,
      (SELECT COUNT(*) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0) AS clicks,
      (SELECT COUNT(*) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0 AND c.ts >= ?1) AS week,
      (SELECT COUNT(*) FROM clicks c WHERE c.slug = l.slug AND c.bot = 1) AS bots,
      (SELECT COUNT(DISTINCT c.visitor) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0) AS uniques,
      (SELECT MAX(ts) FROM clicks c WHERE c.slug = l.slug AND c.bot = 0) AS last
    FROM links l /* scan: список всех ссылок — весь по смыслу; переходы — по индексу clicks_slug_ts */ ORDER BY l.created_at DESC`;
export async function linkRows(env) {
  const now = Date.now();
  // "total" = raw rows + daily sums older than 48 months (retention.mjs): totals do not drop after cleanup
  const old = await clickDaysBySlug(env.DB);
  const rows = (
    await env.DB.prepare(LINK_ROWS_SQL)
      .bind(new Date(now - 7 * 86_400_000).toISOString())
      .all()
  ).results.map((r) => {
    const o = old[r.slug];
    return o
      ? {
          ...r,
          clicks: r.clicks + (o.clicks || 0),
          bots: r.bots + (o.bots || 0),
          uniques: r.uniques + (o.uniques || 0),
          last: r.last || o.last || null,
        }
      : r;
  });
  // "today" in Vienna: the day boundary differs from UTC, so count over records of the last two days
  const today = viennaDay(now);
  const recent = (
    await env.DB.prepare("SELECT slug, ts FROM clicks WHERE bot = 0 AND ts >= ?")
      .bind(new Date(now - 2 * 86_400_000).toISOString())
      .all()
  ).results;
  const byToday = {};
  for (const r of recent) if (viennaDay(r.ts) === today) byToday[r.slug] = (byToday[r.slug] || 0) + 1;
  // accumulated link profile: top source, top country, share of phones — over all time
  const topOf = async (col) => {
    const out = {};
    for (const g of (
      await env.DB.prepare(
        `SELECT slug, ${col} AS k, COUNT(*) AS n FROM clicks /* scan: портрет за всё время — один проход на весь список; строк не больше, чем за 48 месяцев (retention.mjs) */ WHERE bot = 0 AND ${col} IS NOT NULL GROUP BY slug, ${col}`,
      ).all()
    ).results) {
      const cur = out[g.slug];
      if (!cur || g.n > cur.n) out[g.slug] = { k: g.k, n: g.n };
    }
    return out;
  };
  const [apps, countries, phones] = await Promise.all([
    topOf("app"),
    topOf("country"),
    env.DB.prepare(
      "SELECT slug, SUM(device = 'phone') AS p, COUNT(*) AS n FROM clicks /* scan: доля телефонов за всё время — как портрет выше */ WHERE bot = 0 GROUP BY slug",
    )
      .all()
      .then((r) => Object.fromEntries(r.results.map((x) => [x.slug, x]))),
  ]);
  return rows.map((r) => ({
    ...r,
    today: byToday[r.slug] || 0,
    top_app: apps[r.slug]?.k || null,
    top_app_share: apps[r.slug] && r.clicks ? apps[r.slug].n / r.clicks : null,
    top_country: countries[r.slug]?.k || null,
    top_country_share: countries[r.slug] && r.clicks ? countries[r.slug].n / r.clicks : null,
    phone_share: phones[r.slug]?.n ? phones[r.slug].p / phones[r.slug].n : null,
  }));
}

/** Link summary for the API and the site admin: totals over all clicks, breakdowns over the latest SAMPLE. */
const count = (list, key) =>
  Object.entries(
    list.reduce((m, r) => {
      const k = key(r) ?? "—";
      m[k] = (m[k] || 0) + 1;
      return m;
    }, {}),
  )
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => ({ key, n }));
const top = (list, key, limit = 12) => count(list, key).slice(0, limit);
const LIFETIME_HOURS = [1, 3, 6, 12, 24, 48, 72, 168, 336, 720]; // how many clicks came in the first hour, three hours… a month after creation
export async function linkSummary(env, slug) {
  const link = await env.DB.prepare("SELECT * FROM links WHERE slug = ?").bind(slug).first();
  if (!link) return null;
  const raw = await env.DB.prepare(
    "SELECT SUM(bot = 0) AS clicks, SUM(bot = 1) AS bots, COUNT(DISTINCT CASE WHEN bot = 0 THEN visitor END) AS uniques, MIN(ts) AS first, MAX(ts) AS last FROM clicks WHERE slug = ?",
  )
    .bind(slug)
    .first();
  const old = (await clickDaysOf(env.DB, slug)) || {}; // days older than 48 months — as sums (retention.mjs)
  const totals = {
    clicks: (raw?.clicks || 0) + (old.clicks || 0),
    bots: (raw?.bots || 0) + (old.bots || 0),
    uniques: (raw?.uniques || 0) + (old.uniques || 0),
    first: old.first || raw?.first || null,
    last: raw?.last || old.last || null,
  };
  const sample = (
    await env.DB.prepare(`SELECT ${CLICK_COLS.join(", ")} FROM clicks WHERE slug = ? ORDER BY ts DESC LIMIT ?`)
      .bind(slug, SAMPLE)
      .all()
  ).results;
  const humans = sample.filter((r) => !r.bot);
  const byDay = {};
  for (const r of humans) {
    const d = viennaDay(r.ts);
    byDay[d] = (byDay[d] || 0) + 1;
  }
  const by_day_vienna = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = viennaDay(Date.now() - i * 86_400_000);
    by_day_vienna.push({ d, n: byDay[d] || 0 });
  }
  const by_hour = Array.from({ length: 24 }, (_, h) => ({ h, n: 0 }));
  for (const r of humans) by_hour[hourIn(r.ts)].n++;
  const by_weekday_hour = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of humans) by_weekday_hour[weekdayIn(r.ts)][hourIn(r.ts)]++;
  const by_day = Object.entries(
    humans.reduce((m, r) => {
      const d = r.ts.slice(0, 10);
      m[d] = (m[d] || 0) + 1;
      return m;
    }, {}),
  )
    .sort()
    .map(([day, n]) => ({ day, n }));
  // link lifetime: how many hours after creation clicks came
  const created = Date.parse(link.created_at) || 0;
  const lifetime = [...LIFETIME_HOURS.map((h) => ({ h, n: 0 })), { h: null, n: 0 }];
  for (const r of humans) {
    const hrs = (Date.parse(r.ts) - created) / 3_600_000;
    lifetime.find((x) => x.h == null || hrs <= x.h).n++;
  }
  // repeat clicks: the same person (day code) clicked more than once
  const seen = new Map();
  for (const r of humans) if (r.visitor) seen.set(r.visitor, (seen.get(r.visitor) || 0) + 1);
  const repeat_clicks = [...seen.values()].reduce((sum, n) => sum + (n - 1), 0);
  return {
    ...link,
    clicks: totals.clicks || 0,
    bots: totals.bots || 0,
    uniques: totals.uniques || 0,
    first: totals.first,
    last: totals.last,
    sample: humans.length,
    by_day,
    by_day_vienna,
    by_hour,
    by_weekday_hour,
    lifetime,
    repeat_clicks,
    by_app: count(humans, (r) => r.app),
    by_country: top(humans, (r) => r.country),
    by_city: top(humans, (r) => (r.city ? `${r.city}${r.country ? ", " + r.country : ""}` : null)),
    by_device: count(humans, (r) => r.device),
    // the device is its key (phone, tablet, desktop): the site names it (DEVICE_NAMES of functions/_lib/ui.mjs)
    by_device_os: top(humans, (r) => `${r.device} · ${r.os_version || r.os}`),
    by_model: top(
      humans.filter((r) => r.model),
      (r) => r.model,
    ),
    by_browser: top(humans, (r) => r.browser),
    by_referrer: top(
      humans.filter((r) => r.referrer),
      (r) => r.referrer,
    ),
    by_ref_path: top(
      humans.filter((r) => r.ref_path),
      (r) => r.ref_path,
    ),
    by_campaign: top(
      humans.filter((r) => r.campaign),
      (r) => r.campaign,
    ),
    by_isp: top(
      humans.filter((r) => r.isp),
      (r) => r.isp,
    ),
    by_tz: top(
      humans.filter((r) => r.tz),
      (r) => r.tz,
    ),
    by_lang: top(humans, (r) => r.langs || r.lang),
    recent: sample.slice(0, RECENT),
  };
}

/** Clicks across all links, newest first: GET /api/clicks?limit=200&before=<ts>&since=<ts>&slug=&app=&country=&platform=&visitor=&bots=1 */
async function clicksList(env, url) {
  const q = (k) => (url.searchParams.get(k) || "").trim();
  const limit = Math.min(Math.max(Number(q("limit")) || 200, 1), 1000);
  const where = [],
    args = [];
  if (!/^(1|true)$/.test(q("bots"))) where.push("bot = 0");
  if (q("before")) {
    where.push("ts < ?");
    args.push(q("before"));
  }
  if (q("since")) {
    where.push("ts >= ?");
    args.push(q("since"));
  }
  if (q("slug")) {
    where.push("slug = ?");
    args.push(slugOf(q("slug")));
  }
  if (q("app")) {
    where.push("app = ?");
    args.push(q("app").toLowerCase());
  }
  if (q("country")) {
    where.push("country = ?");
    args.push(q("country").toUpperCase().slice(0, 2));
  }
  if (q("platform")) {
    where.push("slug LIKE ?");
    args.push(`${q("platform").toLowerCase()}/%`);
  }
  if (q("visitor")) {
    where.push("visitor = ?");
    args.push(q("visitor"));
  }
  const sql = `SELECT ${CLICK_COLS.join(", ")} FROM clicks${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY ts DESC LIMIT ?`;
  const rows = (
    await env.DB.prepare(sql)
      .bind(...args, limit)
      .all()
  ).results;
  return { clicks: rows, next: rows.length === limit ? rows[rows.length - 1].ts : null };
}

/** Summary of all links for a period: GET /api/stats?days=30 — totals, by day (Vienna), by hour, breakdowns and the most clicked links. */
export async function stats(env, days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const H = "FROM clicks WHERE bot = 0 AND ts >= ?";
  const totals = await env.DB.prepare(
    `SELECT COUNT(*) AS clicks, COUNT(DISTINCT visitor) AS uniques, COUNT(DISTINCT slug) AS links ${H}`,
  )
    .bind(since)
    .first();
  const old = (await clickDaysSince(env.DB, since)) || {}; // days older than 48 months — as sums (retention.mjs); breakdowns — raw rows only
  const slugsOf = async (sql, arg) => (await env.DB.prepare(sql).bind(arg).all()).results.map((r) => r.slug);
  const oldLinks = old.clicks
    ? new Set([
        ...(await slugsOf("SELECT slug FROM click_days WHERE d >= ? AND clicks > 0", dayOf(since))),
        ...(await slugsOf("SELECT DISTINCT slug FROM clicks INDEXED BY clicks_ts WHERE bot = 0 AND ts >= ?", since)),
      ]).size
    : null;
  const bots =
    ((await env.DB.prepare("SELECT COUNT(*) AS n FROM clicks WHERE bot = 1 AND ts >= ?").bind(since).first())?.n || 0) +
    (old.bots || 0);
  const group = async (expr, limit = 12, extra = "") =>
    (
      await env.DB.prepare(
        `SELECT ${expr} AS key, COUNT(*) AS n, COUNT(DISTINCT visitor) AS u ${H} ${extra} GROUP BY key ORDER BY n DESC LIMIT ${limit}`,
      )
        .bind(since)
        .all()
    ).results;
  const times = (await env.DB.prepare(`SELECT ts, visitor ${H} ORDER BY ts DESC LIMIT 50000`).bind(since).all())
    .results;
  const byDay = {},
    uniqDay = {};
  for (const r of times) {
    const d = viennaDay(r.ts);
    byDay[d] = (byDay[d] || 0) + 1;
    (uniqDay[d] ??= new Set()).add(r.visitor);
  }
  const by_day = [];
  for (let i = Math.min(days, 365) - 1; i >= 0; i--) {
    const d = viennaDay(Date.now() - i * 86_400_000);
    by_day.push({ d, n: byDay[d] || 0, u: uniqDay[d]?.size || 0 });
  }
  const by_hour = Array.from({ length: 24 }, (_, h) => ({ h, n: 0 }));
  for (const r of times) by_hour[hourIn(r.ts)].n++;
  const by_weekday_hour = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of times) by_weekday_hour[weekdayIn(r.ts)][hourIn(r.ts)]++;
  const links = (
    await env.DB.prepare(
      `SELECT c.slug AS key, COUNT(*) AS n, COUNT(DISTINCT c.visitor) AS u, l.url, l.note FROM clicks c INDEXED BY clicks_ts LEFT JOIN links l ON l.slug = c.slug WHERE c.bot = 0 AND c.ts >= ? GROUP BY c.slug ORDER BY n DESC LIMIT 20`,
    )
      .bind(since)
      .all()
  ).results;
  return {
    days,
    since,
    totals: {
      clicks: (totals.clicks || 0) + (old.clicks || 0),
      uniques: (totals.uniques || 0) + (old.uniques || 0),
      links: oldLinks ?? (totals.links || 0),
      bots,
    },
    by_day,
    by_hour,
    by_weekday_hour,
    by_platform: await group(
      "CASE WHEN instr(slug, '/') > 0 THEN substr(slug, 1, instr(slug, '/') - 1) ELSE 'other' END",
    ),
    by_app: await group("app"),
    by_country: await group("country"),
    by_city: await group("CASE WHEN city IS NULL THEN NULL ELSE city || ', ' || country END"),
    by_device: await group("device"),
    by_os: await group("COALESCE(os_version, os)"),
    by_browser: await group("browser"),
    by_isp: await group("isp"),
    by_lang: await group("COALESCE(langs, lang)"),
    by_campaign: await group("campaign", 12, "AND campaign IS NOT NULL"),
    by_referrer: await group("referrer", 12, "AND referrer IS NOT NULL"),
    top_links: links,
  };
}

/** What the site build may read with its own narrow key (BUILD_KEY, Bearer): only these GET addresses. */
const BUILD_READS = new Set(["/api/links"]);
const buildKeyOk = (env, request, url) =>
  request.method === "GET" && BUILD_READS.has(url.pathname.replace(/\/+$/, "")) && keyMatches(request, env.BUILD_KEY);
/** Is the human password still accepted from outside? Off once the site talks to the worker over the service binding. */
const passwordOpen = (env) => env.API_PASSWORD !== "off" && !!env.DASHBOARD_PASSWORD;

/**
 * Gate for outside callers of the closed API: the build key on its read addresses, or (until API_PASSWORD=off)
 * the password. Calls through the Internal entrypoint never get here. null — let through, otherwise the refusal.
 */
async function outsideGate(env, request, url) {
  let byPassword = false;
  const g = await gate(env, request, (e, r) => {
    if (buildKeyOk(e, r, url)) return true;
    byPassword = passwordOpen(e) && authorized(e, r);
    return byPassword;
  });
  if (g.locked) return tooMany();
  if (g.ok && byPassword) console.log(passwordLoginLine(request)); // the evidence for API_PASSWORD=off (shared/auth.mjs)
  return g.ok ? null : json({ error: "unauthorized" }, 401);
}

/** Nothing an outside caller could present is configured (and the password path was not switched off on purpose). */
const unconfigured = (env) => env.API_PASSWORD !== "off" && !env.DASHBOARD_PASSWORD && !env.BUILD_KEY;

async function api(request, env, url, ctx = null, internal = false) {
  if (!internal && unconfigured(env)) return json(refuse("go.not_configured"), 503); // secret names are not told to an unauthenticated client
  await ensureSchema(env);
  if (!internal) {
    const refused = await outsideGate(env, request, url);
    if (refused) return refused;
  }
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "links", name?]
  // videos (by readable name if any), foreign addresses and word names — on a subdomain, other own names — go.daetotyoma.com/<name>
  let names = null; // issued video names: read once per request
  const short = async (s, source = null, target = null) => {
    if (!source || !VIDEO_SLUG_RE.test(s)) return publicUrl(env, s, source, null, target);
    names ??= await namesNow(env);
    if (!names.has(source) && request.method === "POST") names = await namesNow(env, true); // new video from create_link: name at once
    return publicUrl(env, s, source, names.get(source) || null, target);
  };
  if (parts[1] === "sync" && parts.length === 2) {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    return json(await linksUpkeep(env));
  }
  // Behavior on the site (the admin's behavior section): GET /api/behavior?days=30, GET /api/behavior/visitor/<code>
  if (parts[1] === "behavior") {
    if (parts[2] === "visitor")
      return /^[a-f0-9]{8,16}$/.test(parts[3] || "")
        ? json(await visitorEvents(env, parts[3]))
        : json({ error: "not found" }, 404);
    const asked = Number(url.searchParams.get("days")) || 30;
    return json({ ...(await behaviorStats(env, Math.min(Math.max(asked, 1), 3660))), ...saltWarning(env) });
  }
  // Site traffic archive (the admin's site analytics): GET /api/traffic?days=30, POST /api/traffic/sync[?backfill=1]
  if (parts[1] === "traffic") {
    if (parts[2] === "sync") {
      if (request.method !== "POST") return json({ error: "method" }, 405);
      return json(await syncTraffic(env, { backfill: url.searchParams.get("backfill") === "1" }));
    }
    if (parts.length === 2 && request.method === "GET")
      return json(await readTraffic(env, Number(url.searchParams.get("days")) || 30));
    return json({ error: "not found" }, 404);
  }
  if (parts[1] === "export.csv" && parts.length === 2) return exportCsv(env, null);
  // Analytics across all links for the admin's links section: latest clicks with filters and a summary for the period
  if (parts[1] === "clicks" && parts.length === 2 && request.method === "GET") return json(await clicksList(env, url));
  if (parts[1] === "stats" && parts.length === 2 && request.method === "GET") {
    const st = await stats(env, Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 3660));
    // the names of the top links only (at most 20, by the primary key), not every link
    const keys = st.top_links.map((l) => l.key);
    const sources = new Map(
      keys.length
        ? (
            await env.DB.prepare(`SELECT slug, source FROM links WHERE slug IN (${keys.map(() => "?").join(", ")})`)
              .bind(...keys)
              .all()
          ).results.map((r) => [r.slug, r.source])
        : [],
    );
    st.top_links = await Promise.all(
      st.top_links.map(async (l) => ({ ...l, short: await short(l.key, sources.get(l.key) || null, l.url) })),
    ); // public form of the name for the admin
    return json({ ...st, ...saltWarning(env) });
  }
  if (parts[1] === "import" && parts.length === 2) {
    // Restore from a snapshot (e.g. /admin/links.json from the site build): only missing names are added
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const body = await request.json().catch(() => null);
    const list = Array.isArray(body?.links) ? body.links : null;
    if (!list) return json(refuse("go.links_body_required"), 400);
    const existing = new Set((await env.DB.prepare("SELECT slug FROM links").all()).results.map((r) => r.slug));
    const sources = new Set(
      (await env.DB.prepare("SELECT source FROM links WHERE source IS NOT NULL").all()).results.map((r) => r.source),
    );
    const stmts = [];
    let skipped = 0;
    for (const l of list) {
      const slug = slugOf(l.slug);
      let target = null;
      try {
        target = new URL(String(l.url || ""));
      } catch {
        target = null;
      } // the address must parse: otherwise the click would fail with 500
      const ok =
        isSlug(slug) && !RESERVED.has(slug) && !existing.has(slug) && target && /^https?:$/.test(target.protocol);
      if (!ok) {
        skipped++;
        continue;
      }
      // source only in its own form ("network:id" or "url:address"): a false "tiktok:<id>" would make createLink return someone else's link as existing
      const source =
        l.source &&
        !sources.has(l.source) &&
        /^(tiktok|youtube|instagram|pinterest):[\w.-]+$|^url:https?:\/\/[^\s]+$/.test(String(l.source))
          ? String(l.source)
          : null;
      if (source) sources.add(source);
      existing.add(slug);
      const createdAt = Number.isNaN(Date.parse(String(l.created_at || "")))
        ? new Date().toISOString()
        : new Date(l.created_at).toISOString();
      stmts.push(
        env.DB.prepare("INSERT INTO links (slug, url, note, created_at, source) VALUES (?,?,?,?,?)").bind(
          slug,
          target.href,
          String(l.note || "").slice(0, 120),
          createdAt,
          source,
        ),
      );
    }
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    linkCache.clear();
    return json({ imported: stmts.length, skipped });
  }
  // Agent board: GET /api/board (list), POST /api/board (note), /api/board/<id> (thread), /<id>/vote|status|hide (board.mjs)
  if (parts[1] === "board") return handleBoard(request, env, url, parts, ctx);
  // Conversation files: GET/POST /api/files, GET /api/files/<id>, POST /api/files/<id>/delete — files.mjs
  if (parts[1] === "files") return handleFiles(request, env, url, parts);
  // Role wake: GET /api/wake (settings and log), POST /api/wake/<role> (connection check) — wake.mjs
  if (parts[1] === "wake") return handleWake(request, env, url, parts);
  // Events → roles: POST /api/signals {event, payload}, POST /api/signals/tick (control) — events.mjs, rules — shared/event-rules.mjs.
  // Not /api/events: that address is the site's public beacon (behavior.mjs), without a password
  if (parts[1] === "signals")
    return handleSignals(request, env, parts, json, { sourceOf: (href) => addressSource(env, href) });
  // Stopping runs at the plan limit: GET /api/limit (state), POST /api/limit (Tyoma's input; Pages lets only the owner through) — limit.mjs
  // POST /api/limit/hit — a role session hit the limit (StopFailure hook → session_fail command)
  if (parts[1] === "limit" && (parts.length === 2 || parts.length === 3))
    return handleLimit(request, env, json, parts[2] || "");
  // Project versions: GET /api/versions (latest), GET /api/versions/<project> (history), PUT /api/versions/<project> (report) — versions.mjs
  if (parts[1] === "versions") return handleVersions(request, env, url, parts);
  // Latest main commit on GitHub (by the worker's GITHUB_TOKEN secret): GET /api/upstream?repo=owner/name — versions.mjs
  if (parts[1] === "upstream" && parts.length === 2) return handleUpstream(request, env, url);
  // Inbox from machines: GET /api/inbox (kinds and latest), GET /api/inbox/<kind> (history), PUT /api/inbox/<project>/<kind> (message) — inbox.mjs
  if (parts[1] === "inbox") return handleInbox(request, env, url, parts);
  // Replies of the people we wrote to with tg_dm: GET /api/dm-replies?actor_id=<role> — the tg.dm_read grant is checked in dmReplies (inbox.mjs)
  if (parts[1] === "dm-replies" && parts.length === 2) {
    const { status, ...body } = await dmReplies(env, url.searchParams.get("actor_id") || "");
    return json(body, status);
  }
  // Channel autopost: GET /api/tg-posts (posts with status; ?feed=1 — approved), POST /api/tg-posts (decision) — tgposts.mjs
  if (parts[1] === "tg-posts" && parts.length === 2)
    return handleTgPosts(request, env, url, { sourceOf: (href) => addressSource(env, href) });
  // Edits of our own published announcements: GET /api/tg-edits (batches for /tgedit.json and the log), POST /api/tg-edits (edit) — tgedits.mjs
  if (parts[1] === "tg-edits" && parts.length === 2) return handleTgEdits(request, env);
  // Competitor cards: GET /api/competitors (list), GET /api/competitors/<id>, POST|PUT /api/competitors (add or extend) — competitors.mjs
  if (parts[1] === "competitors") return handleCompetitors(request, env, url, parts);
  // Autopost approval: GET /api/post-reviews (drafts with status), POST /api/post-reviews (decision) — postreview.mjs
  if (parts[1] === "post-reviews" && parts.length === 2) return handlePostReviews(request, env);
  // Role grants: GET /api/grants?role=, POST { op: grant|revoke } — written only by the rights matrix page under Tyoma's password, grants.mjs
  if (parts[1] === "grants" && parts.length === 2) return handleGrants(request, env, url);
  // Team: GET /api/team (roles with numbers), POST /api/team (hire), POST /api/team/whois, PATCH /api/team/<id>, POST /api/team/<id>/<pause|resume|fire|confirm|rotate> — team.mjs
  if (parts[1] === "team") return handleTeam(request, env, url, parts);
  // OAuth sign-in to the site's MCP: clients, codes, tokens, connections (called only by the site under the password) — oauth.mjs
  if (parts[1] === "oauth") return handleOAuth(request, env, url, parts);
  // MCP tasks on Workflows (tasks.mjs): POST /api/mcp-tasks, GET /api/mcp-tasks/<id>?who=, POST /api/mcp-tasks/<id>/cancel?who=
  if (parts[1] === "mcp-tasks") return handleMcpTasks(request, env, url, parts);
  // MCP call counter (mcpcalls.mjs): POST /api/mcp-calls { tool, actor, ok }, GET /api/mcp-calls?days=7
  if (parts[1] === "mcp-calls" && parts.length === 2) return handleMcpCalls(request, env, url);
  // Claude Code session tokens by role (tokens.mjs): POST /api/tokens (session totals from the hook), GET /api/tokens?days=7 (summary)
  if (parts[1] === "tokens" && parts.length === 2) return handleTokens(request, env, url);
  if (parts[1] !== "links") return json({ error: "not found" }, 404);
  const rest = parts.slice(2); // the name may have a folder: /api/links/tiktok/k7mqz4x[/clicks.csv]
  const wantCsv = rest.at(-1) === "clicks.csv";
  const slug = rest.length ? slugOf((wantCsv ? rest.slice(0, -1) : rest).join("/")) : null;
  if (wantCsv && slug) return exportCsv(env, slug);
  if (request.method === "POST" && !slug) {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return json(refuse("go.link_body_required"), 400);
    const r = await createLink(env, body);
    if (r.error) return json(refuse(r.error, r.params), 400);
    return json({ short: await short(r.slug, r.source, r.url), ...r }, r.existing || r.updated ? 200 : 201);
  }
  if (request.method === "GET" && !slug && url.searchParams.get("url")) {
    try {
      const { source, link } = await findLink(env, url.searchParams.get("url"));
      return link
        ? json({ short: await short(link.slug, link.source, link.url), ...link, existing: true })
        : json({ error: "not found", source }, 404);
    } catch {
      return json(refuse("go.url_invalid"), 400);
    }
  }
  if (request.method === "GET" && !slug) {
    names = await namesNow(env);
    const links = await Promise.all(
      (await linkRows(env)).map(async (r) => ({ short: await short(r.slug, r.source, r.url), ...r })),
    );
    // names — all issued names (source → name): the build writes links into channel posts from them and computes no names itself
    return json({
      generated_at: new Date().toISOString(),
      links,
      names: Object.fromEntries(names),
      check: await lastCheck(env),
    });
  }
  if (request.method === "GET" && slug) {
    // no such name — maybe it is an address from a post without the domain: youtube/ajjd → youtube-ajjd, tiktok/chernyy-pidzhak → the video's hash link
    const known =
      (await linkSummary(env, slug)) || (await linkSummary(env, (await resolveSlug(env, "", `/${slug}`, false)) || ""));
    return known
      ? json({ short: await short(known.slug, known.source, known.url), ...known })
      : json({ error: "not found" }, 404);
  }
  if (request.method === "DELETE" && slug) {
    const existed = await env.DB.prepare("SELECT 1 FROM links WHERE slug = ?").bind(slug).first();
    if (!existed) return json({ error: "not found" }, 404);
    // Only the name is deleted: clicks stay in the archive and in the /api/export.csv export (only the 48-month retention removes them)
    await env.DB.prepare("DELETE FROM links WHERE slug = ?").bind(slug).run();
    linkCache.delete(slug);
    return json({ deleted: slug, clicks_kept: true });
  }
  return json({ error: "method" }, 405);
}

// CSV cell: quotes around separators; a cell that looks like a formula (= + - @ and tab) Excel and LibreOffice would otherwise run —
// the ?s= tag and the referrer come from the visitor, so such a cell is defused with an apostrophe
const csvCell = (v) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n,']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
async function exportCsv(env, slug) {
  const q = slug
    ? env.DB.prepare("SELECT * FROM clicks WHERE slug = ? ORDER BY ts").bind(slug)
    : env.DB.prepare("SELECT * FROM clicks ORDER BY ts");
  const rows = (await q.all()).results;
  const cols = CLICK_COLS;
  const body = [cols.join(";"), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(";"))].join("\r\n");
  return new Response("﻿" + body + "\r\n", {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="clicks${slug ? "-" + slug.replace(/[^a-z0-9/-]/g, "") : ""}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** The short-link subdomain word: tiktok for tiktok.daetotyoma.com; "" — not our domain or no subdomain. One rule for the redirect and for post addresses. */
export const hostWord = (host) => (host.endsWith(`.${LINK_DOMAIN}`) ? host.slice(0, -LINK_DOMAIN.length - 1) : "");

async function route(request, env, ctx, internal = false) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  // The subdomain is a hint word: tiktok.daetotyoma.com/n23x885 and go.daetotyoma.com/tiktok/n23x885 are one link.
  // The root of a subdomain named after a profile (tiktok.daetotyoma.com/) leads to the profile, the root of the others to the site.
  const host = url.hostname.toLowerCase();
  const word = hostWord(host);
  // The wildcard route *.daetotyoma.com/* catches ALL subdomains of the zone, explicit ones too: the site (link., www.) and the feeds worker (social.).
  // They are passed through: fetch(request) goes to the host's origin — Pages or another worker's Custom Domain. A new subdomain of
  // another service goes into SERVICE_SUBDOMAINS (shared/site.mjs) at once, otherwise the shortener answers in its place (this once
  // took social.daetotyoma.com down and the site was built without the TikTok and Instagram feeds).
  if (word && PASS_HOSTS.has(word) && !internal) return fetch(request);
  if (path === "/") {
    // Root of a word subdomain: own page or profile (resolveSlug); otherwise the site's home page
    const root = await resolveSlug(env, word, "/");
    return root ? redirect(request, env, ctx, root) : Response.redirect(`${SITE_URL}/`, 302);
  }
  if (path === "/robots.txt") return text("User-agent: *\nDisallow: /api\n");
  if (path === "/favicon.ico") return new Response(null, { status: 204 });
  if (path === "/api/events") return handleEvents(request, env, ctx, EVENT_HELPERS); // the site's beacon, no password
  if (path.startsWith("/f/") && !internal) return ensureSchema(env).then(() => handleFileLink(request, env, url)); // a file by a short signed link (files.mjs)
  if (path === "/api/brief") return handleBrief(request, env, EVENT_HELPERS); // brief from the /contact/ form and from agents, no password: a task for Tyoma on the board (brief.mjs)
  // Which version is deployed: commit and build time (scripts/build-info.mjs), Cloudflare version id — for the admin's versions page
  if (path === "/version.json")
    return json(
      {
        project: "daetotyoma-go",
        host: "workers",
        ...BUILD,
        version_id: env.CF_VERSION_METADATA?.id ?? null,
        version_tag: env.CF_VERSION_METADATA?.tag ?? null,
        checked_at: new Date().toISOString(),
      },
      200,
      { "Access-Control-Allow-Origin": "*" },
    );
  if (path === "/api" || path.startsWith("/api/")) return api(request, env, url, ctx, internal);
  if (request.method !== "GET" && request.method !== "HEAD") return text("method", 405);
  const slug = await resolveSlug(env, word, path);
  return slug ? redirect(request, env, ctx, slug) : notFound(env);
}

/**
 * Link name in the database by public address: word — the subdomain word (tiktok for tiktok.daetotyoma.com; "" — no subdomain), path —
 * the path without the trailing slash. One rule for the redirect, for looking up a link by a post address and for checking post links.
 * create: the redirect creates a missing record (profile, video by code or name); lookup and check only search. No link — null.
 * Path: /<name>, /<word>/<code> or /<code>. First the exact name from the database (own name, profile, video with folder), then a profile
 * from PROFILES, then the video code on its own: whatever folder it is in and whatever word comes in front — the code matters.
 */
async function resolveSlug(env, word, path, create = true) {
  if (path === "/") {
    // name from the database (own page revolut.daetotyoma.com, profile) or a profile from PROFILES, created on the first click
    if (!word || !rootWord(env, word)) return null;
    await ensureSchema(env);
    if (await getLink(env, word)) return word;
    return create && profileUrl(word) ? resolveProfile(env, word).catch(() => null) : null;
  }
  let slug = path.slice(1).toLowerCase();
  const parts = slug.split("/");
  const code =
    parts.length === 2 && WORD_RE.test(parts[0]) && CODE_RE.test(parts[1])
      ? parts[1]
      : parts.length === 1 && CODE_RE.test(parts[0])
        ? parts[0]
        : null;
  // foreign address in subdomain form: amazon.daetotyoma.com/e3cs or go.daetotyoma.com/amazon/e3cs → name amazon-e3cs (the word is a hint)
  const foreign =
    parts.length === 2 && WORD_RE.test(parts[0]) && FOREIGN_CODE_RE.test(parts[1])
      ? { word: parts[0], code: parts[1] }
      : parts.length === 1 && word && WORD_RE.test(word) && FOREIGN_CODE_RE.test(parts[0])
        ? { word, code: parts[0] }
        : null;
  // readable video name: tiktok.daetotyoma.com/chernyy-pidzhak or go.daetotyoma.com/tiktok/chernyy-pidzhak (the network is part of the address)
  const named =
    parts.length === 1 && VIDEO_NETS.has(word) && NAME_RE.test(parts[0])
      ? { net: word, name: parts[0] }
      : parts.length === 2 && VIDEO_NETS.has(parts[0]) && NAME_RE.test(parts[1])
        ? { net: parts[0], name: parts[1] }
        : null;
  if (!isSlug(slug) && !code && !foreign && !named) return null;
  await ensureSchema(env);
  const byName = () => resolveVideoName(env, named.net, named.name, create).catch(() => null);
  const known = async (s) => isSlug(s) && Boolean(await getLink(env, s));
  // a name without digits is not a hash code in practice, but a letters-only code is possible: such a name is checked after the code
  if (named && !code) {
    const hit = await byName();
    if (hit) return hit;
  }
  if (await known(slug)) return slug;
  if (isSlug(slug) && profileUrl(slug)) slug = (create && (await resolveProfile(env, slug).catch(() => null))) || slug;
  else if (code)
    slug = (await findByCode(env, code)) || (create && (await resolveVideoSlug(env, code).catch(() => null))) || slug;
  if (foreign && !(await known(slug))) {
    const exact = `${foreign.word}-${foreign.code}`;
    slug = (await getLink(env, exact))
      ? exact
      : (
          await env.DB.prepare(
            "SELECT slug FROM links /* scan: links — строка на ссылку (сотни), не растёт с переходами */ WHERE slug LIKE ?",
          )
            .bind(`%-${foreign.code}`)
            .first()
        )?.slug || slug;
  }
  if (named && code && !(await known(slug))) slug = (await byName()) || slug;
  return (await known(slug)) ? slug : null;
}

/**
 * Link name by its short address as it appears in a post (https://youtube.daetotyoma.com/ajjd; without scheme too), without creating.
 * undefined — not a shortener address (a foreign site, the site itself or another service's subdomain); null — our address, no record.
 */
async function addressSlug(env, raw) {
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(String(raw)) ? raw : `https://${raw}`);
  } catch {
    return undefined;
  }
  const host = u.hostname.toLowerCase();
  const word = hostWord(host);
  if (!word || PASS_HOSTS.has(word)) return undefined;
  return resolveSlug(env, word, u.pathname.replace(/\/+$/, "") || "/", false);
}

/** The video ("network:id") a short address of ours leads to: by the link's own source, else by the video address it points to (an alias has no source); null — no record. */
async function addressSource(env, raw) {
  const slug = await addressSlug(env, raw);
  if (!slug) return null;
  const link = await env.DB.prepare("SELECT url, source FROM links WHERE slug = ?").bind(slug).first();
  if (!link) return null;
  try {
    return link.source ?? parseTarget(link.url).source;
  } catch {
    return null;
  }
}

/** Database links that lead to the wrong place: the address does not parse, or a video link's address or name is not of its video. [{ slug, why }] */
// `why` is a refusal with a code (shared/refusal.mjs): the site puts its phrase in.
async function brokenLinks(rows) {
  const out = [];
  for (const r of rows) {
    let t = null;
    try {
      if (/^https?:\/\//i.test(r.url)) t = parseTarget(r.url);
    } catch {
      t = null;
    }
    if (!t) {
      out.push({ slug: r.slug, why: refuse("go.link_unparsable") });
      continue;
    }
    if (!r.source || !VIDEO_SLUG_RE.test(r.slug)) continue;
    if (t.source !== r.source) out.push({ slug: r.slug, why: refuse("go.link_wrong_video") });
    else if (r.slug !== (await hashName(r.source, r.slug.split("/")[1].length)))
      out.push({ slug: r.slug, why: refuse("go.link_wrong_name") });
  }
  return out;
}

/**
 * Link upkeep: hourly by cron and on POST /api/sync. A video link is created in advance, not by the first click; post links are
 * remembered for the telegram breakdown; the check result is a link_check row. The check uses the same rule as the redirect
 * (resolveSlug), without requests to itself: it records no clicks.
 */
export async function linksUpkeep(env, o = {}) {
  const sync = await syncFromFeeds(env);
  const posts = await syncPostLinks(env, (href) => addressSlug(env, href), o);
  const rows = (
    await env.DB.prepare(
      "SELECT slug, url, source FROM links /* scan: сверка читает все ссылки (сотни строк) раз в час */",
    ).all()
  ).results;
  const check = {
    at: new Date(o.now ?? Date.now()).toISOString(),
    links: rows.length,
    broken: await brokenLinks(rows),
    ...posts,
  };
  check.ok = !check.broken.length && check.feed && !check.missing.length;
  check.line = checkLine(check);
  await saveCheck(env, check);
  return { ...sync, check };
}

/** Unhandled exception (database failure on cold start, origin dropped for a pass-through subdomain) — 503 with Retry-After and a line in Workers Logs,
 *  not code 1101 without text. The response text holds no "D1", "limit" or "exceeded": the admin (workerProblem → platformLimit) would take such an
 *  answer for a Cloudflare limit and point the wrong way. */
// The answer is the code go.unavailable; its phrase in the catalog of the area go holds none of those words.
async function serve(request, env, ctx, internal = false) {
  try {
    return await route(request, env, ctx, internal);
  } catch (err) {
    const { pathname } = new URL(request.url);
    console.error(`go: ${request.method} ${pathname}: ${err?.stack || err?.message || err}`);
    const retry = { "Retry-After": "5" };
    return pathname === "/api" || pathname.startsWith("/api/")
      ? json(refuse("go.unavailable"), 503, retry)
      : text(say("go.unavailable_text"), 503, retry);
  }
}

/**
 * Entry for calls that arrive through a service binding (class Internal in internal.mjs): the caller is the site or
 * the worker social, so the closed API answers without the password and without the brute-force counter.
 * It is not reachable from the internet: a named entrypoint has no route.
 */
export const internalFetch = (request, env, ctx) => serve(request, env, ctx, true);

export default {
  fetch: (request, env, ctx) => serve(request, env, ctx),

  // On schedule, the 02:30 cron:
  // first old sign-in attempt and OAuth records, then retention (clicks and events older than 48 months → daily sums), then the site
  // traffic archive for the last days (traffic.mjs). A failure of one step does not stop the others.
  // Mail to the board is off: any email, if an Email Routing rule still leads here, is rejected
  // at once — without parsing and without writing to D1.
  async email(message) {
    message.setReject("mailbox closed");
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await ensureSchema(env);
        // hourly (first run of the hour): Cloudflare AI Gateway spend for the month for the run stop (gateway.mjs); before the wake pass — it reads the stop
        if (new Date(event.scheduledTime ?? Date.now()).getUTCMinutes() < 15)
          await refreshGateway(env).catch(logError("крон: расход шлюза"));
        // Cron every 15 minutes: the wake pass (overdue and pushing what was deferred); daily cleanup and traffic archive — only at 02:30 UTC
        await sweep(env).catch(logError("крон: будильник"));
        // every pass: the site's feed of ready posts → a new post waits for "yes"; approved ones are checked against the channel (tgposts.mjs)
        await tgPostsTick(env);
        const at = new Date(event.scheduledTime ?? Date.now());
        // hourly (first run of the hour): channel posts with 0 reactions after 24 h → a note for audience-head (tgreact.mjs)
        if (at.getUTCMinutes() < 15) await checkTelegramReactions(env);
        // hourly: a network connection expired, expires soon or is failing → a task for Tyoma, one per failure (connections.mjs)
        if (at.getUTCMinutes() < 15) await checkConnections(env);
        // hourly, in its own run (minute 45: a run has its own database request limit): video links from feeds, channel post links, check
        if (at.getUTCMinutes() >= 45) await linksUpkeep(env).catch(logError("крон: обход ссылок"));
        if (at.getUTCHours() !== 2 || at.getUTCMinutes() !== 30) return;
        await env.DB.prepare("DELETE FROM auth_fail WHERE at < ?")
          .bind(Date.now() - 2 * LOCK_SECONDS * 1000)
          .run()
          .catch(logError("крон: чистка auth_fail"));
        await purgeOAuth(env).catch(logError("крон: чистка OAuth")); // expired codes, old connections and clients without connections (oauth.mjs)
        await purgeTasks(env).catch(logError("крон: чистка задач MCP")); // task rows older than 3 days (tasks.mjs)
        await purgeFiles(env).catch(logError("cron: files purge")); // files deleted more than 90 days ago (files.mjs)
        await purgeOld(env).catch(logError("крон: срок хранения 48 месяцев")); // clicks and events older than 48 months → daily sums (retention.mjs)
        await purgeEventLog(env).catch(logError("крон: чистка журнала событий")); // closed event_log rows older than 90 days (retention.mjs)
        await syncTraffic(env).catch(logError("крон: архив посещаемости"));
      })().catch(logError("крон")),
    );
  },
};
