// Admin usage log: which pages are opened, from a phone or a computer, and how many minutes a day are spent in the admin — so the
// phone bottom bar and the menu are decided by facts, and the plan's «minutes per day» metric has something to measure with. Store —
// the Pages project KV (ADMIN_KV), a key per Vienna day, a record lives 120 days; no workers involved. Only page visits count (not
// background requests or static files). No personal data: Tyoma is the one using the admin.
// Read by the usage command (field admin), shown by Settings → Status (counters) and Team → Commands (calls).
// Element counter: the shell script (public/admin/assets/admin.js) posts to POST /admin/usage/hit which buttons and links were on the
// open page (impressions) and which one was pressed. Elements are not tagged by hand: the key is derived from the kind (link, button,
// disclosure), the place (header, section pages, bottom bar, window, page), the target (a link or form address reduced to a route,
// without numbers and names) and the button label; a data-u attribute on the element or its container gives a custom name.
// Impressions and clicks live in two keys of their own per day, so the writes do not overwrite each other or the visits.
import { pageOf, PAGES } from "./nav.mjs";
import { TIME_ZONE } from "../../shared/i18n.mjs";

export const USAGE_PREFIX = "usage:admin:";
export const USAGE_TTL = 120 * 86_400;
const TZ = TIME_ZONE;
const parts = (ms) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
/** Vienna day (YYYY-MM-DD) and minute of the day 0…1439. */
export const viennaDay = (ms) => {
  const p = parts(ms);
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
};
/** Phone or computer — by User-Agent (a tablet counts as a phone: it has the same bottom bar). */
export const deviceOf = (ua) => (/Mobi|Android|iPhone|iPad|iPod/i.test(String(ua || "")) ? "m" : "d");
/** Page key for the counter: the page id of the section map; a task, search and the rest outside the map — a word of its own. */
export function pageKey(path) {
  const p = String(path || "").replace(/\/+$/, "") || "/";
  if (/^\/admin\/(dashboard|team\/board)\/(task\/)?\d+/.test(p)) return "task";
  if (p === "/admin/search") return "search";
  const dir = `${p}/`;
  if (dir !== "/admin/" && !PAGES.some((x) => dir.startsWith(x.href)) && !dir.startsWith("/admin/dashboard/"))
    return "other"; // an address outside the section map
  return pageOf(dir)?.id || "other";
}
/** Add a visit to the day record: { pages: { id: { d, m } }, minutes: [minutes of the day with activity] }. */
export function addVisit(rec, { key, device, minute }) {
  const next = { pages: { ...(rec?.pages || {}) }, minutes: [...(rec?.minutes || [])] };
  const row = { d: 0, m: 0, ...(next.pages[key] || {}) };
  row[device] += 1;
  next.pages[key] = row;
  if (!next.minutes.includes(minute)) next.minutes.push(minute);
  return next;
}
/** Record a visit to an admin page. A store failure does not touch the page; without KV — silently nothing. */
export async function noteVisit(env, request, path, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv || request.method !== "GET" || (request.headers.get("sec-fetch-dest") || "document") !== "document")
    return false;
  try {
    const { day, minute } = viennaDay(now);
    const rec = await kv.get(`${USAGE_PREFIX}${day}`, "json");
    await kv.put(
      `${USAGE_PREFIX}${day}`,
      JSON.stringify(
        addVisit(rec, { key: pageKey(path), device: deviceOf(request.headers.get("user-agent")), minute }),
      ),
      { expirationTtl: USAGE_TTL },
    );
    return true;
  } catch {
    return false;
  }
}
/** Summary over days: per day (visits, active minutes, phone share) and per page (from a computer and from a phone). */
export async function readUsage(env, days = 30, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const list = [];
  for (let i = 0; i < days; i++) list.push(viennaDay(now - i * 86_400_000).day);
  const recs = await Promise.all(
    [...new Set(list)].map(async (day) => ({
      day,
      rec: await kv.get(`${USAGE_PREFIX}${day}`, "json").catch(() => null),
    })),
  );
  return summarize(
    recs.filter((x) => x.rec),
    days,
  );
}
export function summarize(recs, days) {
  const pages = new Map();
  const by_day = recs
    .map(({ day, rec }) => {
      let d = 0,
        m = 0;
      for (const [key, row] of Object.entries(rec.pages || {})) {
        d += row.d || 0;
        m += row.m || 0;
        const p = pages.get(key) || { page: key, d: 0, m: 0 };
        p.d += row.d || 0;
        p.m += row.m || 0;
        pages.set(key, p);
      }
      return { day, views: d + m, desktop: d, phone: m, minutes: (rec.minutes || []).length };
    })
    .sort((a, b) => (a.day < b.day ? 1 : -1));
  const total = by_day.reduce((s, x) => s + x.views, 0),
    phone = by_day.reduce((s, x) => s + x.phone, 0);
  return {
    days,
    days_with_data: by_day.length,
    views: total,
    phone,
    phone_share: total ? Math.round((100 * phone) / total) : null,
    minutes_per_day: by_day.length ? Math.round(by_day.reduce((s, x) => s + x.minutes, 0) / by_day.length) : null,
    by_day,
    pages: [...pages.values()].map((p) => ({ ...p, n: p.d + p.m })).sort((a, b) => b.n - a.n),
  };
}

// ---------- elements: buttons and links ----------

export const CLICKS_PREFIX = "usage:clicks:";
export const SHOWN_PREFIX = "usage:shown:";
/** Ceilings: key part length, how many distinct elements a page remembers per day (the rest go to «other»), elements per message. */
export const PART_MAX = 60,
  KEYS_PER_PAGE = 150,
  HIT_KEYS = 400,
  HIT_BYTES = 64_000;
export const ELEMENTS_LIMIT = 200;
export const KINDS = ["a", "b", "s"]; // link, button, disclosure (<summary>)
export const ZONES = ["top", "sub", "bar", "pop", "main"]; // header, section pages, phone bottom bar, window, the page itself
export const OTHER_KEY = "x|main||прочее";
/** Routes with a number, name or id inside: the counter needs a route, not a thousand addresses. The first match wins.
 *  @type {Array<[RegExp, string]>} */
const SHAPES = [
  [/^\/admin\/team\/board\/task\/[^/]+/, "/admin/team/board/task/*"],
  [/^\/admin\/dashboard\/task\/[^/]+/, "/admin/dashboard/task/*"],
  [/^\/admin\/dashboard\/(team|wake)\/[^/]+/, "/admin/dashboard/$1/*"],
  [/^\/admin\/dashboard\/\d+/, "/admin/dashboard/*"],
  [/^\/admin\/analytics\/links\/(?!sync$).+?(\/delete)?$/, "/admin/analytics/links/*$1"],
  [/^\/admin\/analytics\/site\/people\/.+/, "/admin/analytics/site/people/*"],
  [/^\/admin\/content\/video\/(?!posts(\/|$)|part\/)[^/]+/, "/admin/content/video/*"],
  [/^\/admin\/team\/docs\/(?!start(\/|$)|competitors(\/|$))[^/]+/, "/admin/team/docs/*"],
  [/^\/admin\/team\/staff\/[^/]+/, "/admin/team/staff/*"],
  [/^\/admin\/settings\/status\/[^/]+/, "/admin/settings/status/*"],
  [/^\/admin\/subtitles\/.+/, "/admin/subtitles/*"],
];
const part = (v) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PART_MAX);
/**
 * Element target → route: «ext:host» stays, numbers and names inside own addresses are replaced by «*» (the route tail — the action —
 * is kept: /admin/dashboard/2073/status/done → /admin/dashboard/*\/status/done), query and anchor as the script sent them.
 */
export function shapeOf(target) {
  const t = part(target);
  if (!t || t.startsWith("ext:") || !t.startsWith("/")) return t;
  const cut = t.search(/[?#]/),
    path = (cut < 0 ? t : t.slice(0, cut)).replace(/\/+$/, "") || "/",
    tail = cut < 0 ? "" : t.slice(cut);
  for (const [re, to] of SHAPES) {
    const m = path.match(re);
    if (m) return `${path.replace(re, to)}${tail}`.replace(/\/\d+(?=\/|$)/g, "/*").slice(0, PART_MAX);
  }
  return `${path.replace(/\/\d+(?=\/|$)/g, "/*")}${tail}`.slice(0, PART_MAX);
}
/** The script's message about an element («kind|place|target|label») → the counter key; garbage — null. */
export function elementKey(raw) {
  const [kind, zone, target = "", ...label] = String(raw ?? "")
    .slice(0, 400)
    .split("|");
  if (!KINDS.includes(kind) || !ZONES.includes(zone)) return null;
  const key = `${kind}|${zone}|${shapeOf(target)}|${part(label.join(" "))}`;
  return key.endsWith("||") ? null : key; // neither target nor label — nothing to count
}
export const parseKey = (key) => {
  const [kind, zone, target = "", ...label] = String(key).split("|");
  return { kind, zone, target, label: label.join("|") };
};
/** Key in the page record: a known or new one while the page has fewer than KEYS_PER_PAGE distinct keys, then «other». */
const slot = (row, key) => (key in row || Object.keys(row).length < KEYS_PER_PAGE ? key : OTHER_KEY);
/** A click into the day record: { page: { key: [from a computer, from a phone] } }. */
export function addClick(rec, { page, key, device }) {
  const next = { ...(rec || {}) },
    row = { ...(next[page] || {}) },
    k = slot(row, key),
    cell = [...(row[k] || [0, 0])];
  cell[device === "m" ? 1 : 0] += 1;
  row[k] = cell;
  next[page] = row;
  return next;
}
/** Impressions into the day record: { page: { key: how many times the page opened with this element } }; a repeated key in one message is one impression. */
export function addShown(rec, { page, keys }) {
  const next = { ...(rec || {}) },
    row = { ...(next[page] || {}) };
  for (const key of new Set(keys)) {
    const k = slot(row, key);
    row[k] = (row[k] || 0) + 1;
  }
  next[page] = row;
  return next;
}
/**
 * Accept a message of the shell script: { t: "c", p: page path, k: element } — a click, { t: "s", p, keys: [elements] } — impressions.
 * Returns how many elements were counted; a store failure and garbage — 0, the page does not notice.
 */
export async function noteHit(env, request, body, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv || !body || typeof body !== "object") return 0;
  const page = pageKey(String(body.p || "").split(/[?#]/)[0]);
  try {
    const { day } = viennaDay(now);
    if (body.t === "c") {
      const key = elementKey(body.k);
      if (!key) return 0;
      const rec = await kv.get(`${CLICKS_PREFIX}${day}`, "json");
      await kv.put(
        `${CLICKS_PREFIX}${day}`,
        JSON.stringify(addClick(rec, { page, key, device: deviceOf(request.headers.get("user-agent")) })),
        { expirationTtl: USAGE_TTL },
      );
      return 1;
    }
    if (body.t === "s" && Array.isArray(body.keys)) {
      const keys = [...new Set(body.keys.slice(0, HIT_KEYS).map(elementKey).filter(Boolean))];
      if (!keys.length) return 0;
      const rec = await kv.get(`${SHOWN_PREFIX}${day}`, "json");
      await kv.put(`${SHOWN_PREFIX}${day}`, JSON.stringify(addShown(rec, { page, keys })), {
        expirationTtl: USAGE_TTL,
      });
      return keys.length;
    }
  } catch {
    /* the counter does not get in the way */
  }
  return 0;
}
/**
 * Element summary from day records: clicks and shown — [{ day, rec }]. elements — clicked ones, frequent first: { page, kind, zone,
 * target, label, n, d, m, shown }; never — shown during the period but never clicked (shown — how many times they were on an open page).
 */
export function summarizeElements(clicks, shown, days) {
  const all = new Map(),
    at = (page, key) => {
      const id = `${page}\n${key}`;
      if (!all.has(id)) all.set(id, { page, ...parseKey(key), n: 0, d: 0, m: 0, shown: 0 });
      return all.get(id);
    };
  for (const { rec } of clicks)
    for (const [page, row] of Object.entries(rec || {}))
      for (const [key, c] of Object.entries(row || {})) {
        const e = at(page, key);
        e.d += c?.[0] || 0;
        e.m += c?.[1] || 0;
        e.n = e.d + e.m;
      }
  for (const { rec } of shown)
    for (const [page, row] of Object.entries(rec || {}))
      for (const [key, n] of Object.entries(row || {})) at(page, key).shown += n || 0;
  const list = [...all.values()];
  const elements = list
    .filter((e) => e.n)
    .sort((a, b) => b.n - a.n || a.page.localeCompare(b.page) || a.target.localeCompare(b.target));
  const never = list
    .filter((e) => !e.n)
    .sort((a, b) => b.shown - a.shown || a.page.localeCompare(b.page) || a.target.localeCompare(b.target));
  return {
    days,
    days_with_data: new Set([...clicks, ...shown].map((x) => x.day)).size,
    known: list.length,
    clicked: elements.length,
    clicks: elements.reduce((s, e) => s + e.n, 0),
    elements,
    never,
  };
}
/**
 * Admin buttons and links over days: what is clicked and what is shown but not clicked. Lists are at most limit rows
 * (the totals — clicked and never_total). Without KV — null.
 */
export async function readElements(env, days = 30, now = Date.now(), limit = ELEMENTS_LIMIT) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const dayList = [...new Set(Array.from({ length: days }, (_, i) => viennaDay(now - i * 86_400_000).day))];
  const load = (prefix) =>
    Promise.all(
      dayList.map(async (day) => ({ day, rec: await kv.get(`${prefix}${day}`, "json").catch(() => null) })),
    ).then((l) => l.filter((x) => x.rec));
  const [clicks, shown] = await Promise.all([load(CLICKS_PREFIX), load(SHOWN_PREFIX)]);
  const sum = summarizeElements(clicks, shown, days);
  return {
    ...sum,
    never_total: sum.never.length,
    elements: sum.elements.slice(0, limit),
    never: sum.never.slice(0, limit),
  };
}

// ---------- registry commands by surface ----------
// Where a command call came from: an admin form, JSON /admin/api/, a page (its rendering), a machine (NAS, IFTTT applets, open feeds).
// MCP calls are still counted by the go worker (mcpcalls.mjs: roles, errors, time) — not written here a second time; the usage
// command puts both sides into one line «MCP · admin · JSON». The registry's run() counts: it reports the call to the request (note),
// the router after the response flushes everything collected during the request with one read and one write (flush) — a page that
// calls five commands writes to the store once. The day record is read-add-write: two requests at the same instant may count as one.
export const COMMANDS_PREFIX = "usage:cmd:";
/** Surfaces counted here; mcp — in the go worker. The key in the day record is the first letter: f, a, p, m; e — errors. */
export const SURFACES = { form: "f", api: "a", page: "p", machine: "m" };
/** Call surface: mcp (role token), api (/admin/api/), form (POST from an admin page), page (GET of a page), machine (keys and open feeds). */
export function surfaceOf(request, actor = "admin") {
  if (actor === "mcp") return "mcp";
  if (actor !== "admin") return "machine";
  if (/^\/admin\/api(\/|$)/.test(new URL(request.url).pathname)) return "api";
  return request.method === "GET" || request.method === "HEAD" ? "page" : "form";
}
const TALLIES = new WeakMap();
/** Remember a command call for this request; mcp and counting failures pass silently. */
export function noteCommand(request, name, surface, ok = true) {
  if (!SURFACES[surface] || !request || typeof request !== "object") return;
  const t = TALLIES.get(request) || new Map();
  const row = t.get(name) || {};
  row[surface] = (row[surface] || 0) + 1;
  if (!ok) row.e = (row.e || 0) + 1;
  t.set(name, row);
  TALLIES.set(request, t);
}
/** Add what the request collected to the day record; returns how many calls were counted. Without KV and on failure — 0. */
export async function flushCommands(env, request, now = Date.now()) {
  const t = TALLIES.get(request),
    kv = env?.ADMIN_KV;
  if (!t || !t.size || !kv) return 0;
  TALLIES.delete(request);
  try {
    const { day } = viennaDay(now);
    const rec = { ...((await kv.get(`${COMMANDS_PREFIX}${day}`, "json")) || {}) };
    let n = 0;
    for (const [name, add] of t) {
      const row = { ...(rec[name] || {}) };
      for (const [k, v] of Object.entries(add)) {
        row[k === "e" ? "e" : SURFACES[k]] = (row[k === "e" ? "e" : SURFACES[k]] || 0) + v;
        if (k !== "e") n += v;
      }
      rec[name] = row;
    }
    await kv.put(`${COMMANDS_PREFIX}${day}`, JSON.stringify(rec), { expirationTtl: USAGE_TTL });
    return n;
  } catch {
    return 0;
  }
}
/** Command calls by surface over days: { name: { form, api, page, machine, errors } }. Without KV — null. */
export async function readCommands(env, days = 30, now = Date.now()) {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const dayList = [...new Set(Array.from({ length: days }, (_, i) => viennaDay(now - i * 86_400_000).day))];
  const recs = await Promise.all(dayList.map((day) => kv.get(`${COMMANDS_PREFIX}${day}`, "json").catch(() => null)));
  const out = {};
  for (const rec of recs)
    for (const [name, r] of Object.entries(rec || {})) {
      const o = out[name] || (out[name] = { form: 0, api: 0, page: 0, machine: 0, errors: 0 });
      o.form += r.f || 0;
      o.api += r.a || 0;
      o.page += r.p || 0;
      o.machine += r.m || 0;
      o.errors += r.e || 0;
    }
  return out;
}
