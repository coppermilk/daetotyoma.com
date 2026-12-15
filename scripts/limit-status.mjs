#!/usr/bin/env node
// Claude Code status line (.claude/settings.json → statusLine) on Tyoma's computer: shows the plan's limit usage and sends
// it to the site — the percentage appears on «Команда» → «Стоп запусков» by itself, without typing it in from /usage.
// Claude Code gives the percentage of both windows only here (the rate_limits field of the status line input, after the
// model's first answer in the session); sessions without a terminal — role routines — have no status line, so it does
// not come from there.
// Sign-in is the admin password: DASHBOARD_PASSWORD from the environment or from .dev.vars in the project root (the same
// one the build reads). No password — the line only shows the percentages. Sends the same form as the page
// (POST /admin/limit, src = status), and only what it read: thresholds and a window that rate_limits lacks stay as they
// were.
// Rules: print one line and exit at once — Claude Code cancels the script if a new update has come, so sending runs as
// a separate process (--send); send only a new reading (the same number — do not send: in an idle terminal it goes
// stale); on a password refusal stay silent for BLOCK_MS so as not to feed the brute-force lock.
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";
import { TIME_ZONE, dateFormat } from "../shared/i18n.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "..");
const VARS = join(ROOT, ".dev.vars");
const STATE = join(tmpdir(), "daetotyoma-limit-status.json");
const TIMEOUT_MS = 8000;
/** At least a minute between two sends: the percentage changes on every model answer. */
export const GAP_MS = 60_000;
/** The site did not accept the password (or locked sign-in) — do not try for this long; editing .dev.vars lifts the pause at once. */
export const BLOCK_MS = 6 * 3_600_000;
const ZONE = TIME_ZONE;

const pctOf = (v) =>
  Number.isFinite(Number(v)) && v !== null && Number(v) >= 0 && Number(v) <= 100
    ? Math.round(Number(v) * 10) / 10
    : null;
/**
 * rate_limits window → { pct, at (ms) } or null: no window, bad numbers, or the reset has already passed (Claude Code
 * removes such a window itself too).
 */
const windowOf = (w, now) => {
  const pct = pctOf(w?.used_percentage),
    at = Number(w?.resets_at) * 1000;
  return pct !== null && Number.isFinite(at) && at > now ? { pct, at } : null;
};
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Moment → weekly rule in Vienna time: { weekday 0–6, time "HH:MM" } — the way the site stores the weekly reset. */
export function weeklyRule(ms) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: ZONE,
      hourCycle: "h23",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return { weekday: WEEKDAYS.indexOf(p.weekday), time: `${p.hour}:${p.minute}` };
}

/** Status line input → the «Стоп запусков» form fields (only the windows read), or null if there are no rate_limits yet. */
export function formFor(input, now = Date.now()) {
  const five = windowOf(input?.rate_limits?.five_hour, now),
    week = windowOf(input?.rate_limits?.seven_day, now);
  if (!five && !week) return null;
  const out = { src: "status" };
  if (five) {
    out.five_hour = String(five.pct);
    out.five_hour_resets = new Date(five.at).toISOString();
  }
  if (week) {
    const r = weeklyRule(week.at);
    out.seven_day = String(week.pct);
    out.seven_day_weekday = String(r.weekday);
    out.seven_day_time = r.time;
  }
  return out;
}

const clock = (ms, opts) => dateFormat({ hour: "2-digit", minute: "2-digit", ...opts }).format(ms);
/**
 * What the status line prints: «[модель] 5 ч: 34 % до 17:00 · неделя: 12 % до вт 04:00». zone is for tests; by default
 * the computer's clock.
 */
export function statusText(input, now = Date.now(), zone = undefined) {
  const five = windowOf(input?.rate_limits?.five_hour, now),
    week = windowOf(input?.rate_limits?.seven_day, now);
  const model = input?.model?.display_name ? `[${input.model.display_name}] ` : "";
  const parts = [];
  if (five) parts.push(`5 ч: ${five.pct} % до ${clock(five.at, { timeZone: zone })}`);
  if (week) parts.push(`неделя: ${week.pct} % до ${clock(week.at, { timeZone: zone, weekday: "short" })}`);
  return `${model}${parts.length ? parts.join(" · ") : "лимит: данных пока нет"}`;
}

/** Whether to send this reading: state — the previous send { key, sent_at, blocked_until, vars_mtime }, key — form fields as a string. */
export function shouldSend(state, key, now = Date.now(), varsMtime = 0) {
  if (Number(state?.blocked_until) > now && Number(state?.vars_mtime || 0) === varsMtime) return false;
  if (state?.key === key) return false; // the same reading: an idle terminal knows nothing new
  return !(Number(state?.sent_at) > now - GAP_MS);
}

/** .dev.vars text → { NAME: value } (NAME=value lines, quotes stripped). */
export function parseVars(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};
const writeState = (patch) => {
  try {
    writeFileSync(STATE, JSON.stringify({ ...readJson(STATE), ...patch }), { mode: 0o600 });
  } catch {
    /* no place for the mark — we will send again */
  }
};
const varsMtime = () => {
  try {
    return Math.round(statSync(VARS).mtimeMs);
  } catch {
    return 0;
  }
};
const password = () =>
  process.env.DASHBOARD_PASSWORD ||
  (() => {
    try {
      return parseVars(readFileSync(VARS, "utf8")).DASHBOARD_PASSWORD || "";
    } catch {
      return "";
    }
  })();

/**
 * A separate process: POST of the form; the site answers 303 (accepted, or a refusal in words in the address), 401 and
 * 429 — wrong password or sign-in locked.
 */
async function send(fields) {
  const pass = password();
  if (!pass) return;
  const res = await fetch(`${SITE_URL}/admin/limit`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      Authorization: `Basic ${Buffer.from(`admin:${pass}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields).toString(),
  });
  if (res.status === 401 || res.status === 403 || res.status === 429)
    writeState({ blocked_until: Date.now() + BLOCK_MS, vars_mtime: varsMtime() });
}

async function main() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const text = Buffer.concat(chunks).toString("utf8") || "{}";
  if (process.argv[2] === "--send") return send(JSON.parse(text));
  const input = JSON.parse(text),
    now = Date.now();
  process.stdout.write(`${statusText(input, now)}\n`);
  const fields = formFor(input, now);
  if (!fields || !password()) return;
  const key = JSON.stringify(fields);
  if (!shouldSend(readJson(STATE), key, now, varsMtime())) return;
  writeState({ key, sent_at: now });
  const child = spawn(process.execPath, ["--no-warnings", SELF, "--send"], {
    detached: true,
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(key);
  child.unref();
}

// Whether the file runs itself (rather than being imported by a test) — by name, not by full path: on Windows the Git Bash
// path and the module path differ in drive case, slashes and folder links, and comparing paths would silently leave the
// line empty.
export const isDirect = (argv1) =>
  !!argv1 && basename(String(argv1).replace(/\\/g, "/")).toLowerCase() === basename(SELF).toLowerCase();
if (isDirect(process.argv[1]))
  main()
    .catch(() => {})
    .finally(() => {
      process.exitCode = 0;
    });
