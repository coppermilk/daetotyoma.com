#!/usr/bin/env node
// Строка состояния Claude Code (.claude/settings.json → statusLine) на компьютере Тёмы: показывает расход лимита плана и шлёт его
// сайту — на «Команда» → «Стоп запусков» процент появляется сам, без ввода из /usage (слова Тёмы 08.12.2026: «через код это должно
// работать»). Процент обоих окон Claude Code отдаёт только сюда (поле rate_limits входа строки состояния, после первого ответа
// модели в сессии); у сессий без терминала — рутин ролей — строки состояния нет, поэтому оттуда он не приходит.
// Вход — пароль админки: DASHBOARD_PASSWORD из окружения или из .dev.vars в корне проекта (тот же, что читает сборка). Нет пароля —
// строка только показывает проценты. Шлёт ту же форму, что и страница (POST /admin/limit, src = status), и только прочитанное:
// пороги и окно, которого в rate_limits нет, остаются как были.
// Правила: печатать одну строку и выходить сразу — Claude Code отменяет скрипт, если пришло новое обновление, поэтому отправка идёт
// отдельным процессом (--send); слать только новое чтение (то же число — не слать: в простаивающем терминале оно устаревает);
// отказ по паролю — замолчать на BLOCK_MS, чтобы не кормить замок перебора.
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
/** Между двумя отправками — не меньше минуты: процент меняется на каждом ответе модели. */
export const GAP_MS = 60_000;
/** Сайт не принял пароль (или запер вход) — столько не пробуем; правка .dev.vars снимает паузу сразу. */
export const BLOCK_MS = 6 * 3_600_000;
const ZONE = TIME_ZONE;

const pctOf = (v) =>
  Number.isFinite(Number(v)) && v !== null && Number(v) >= 0 && Number(v) <= 100
    ? Math.round(Number(v) * 10) / 10
    : null;
/** Окно rate_limits → { pct, at (мс) } или null: нет окна, кривые числа или сброс уже прошёл (Claude Code такое окно и сам убирает). */
const windowOf = (w, now) => {
  const pct = pctOf(w?.used_percentage),
    at = Number(w?.resets_at) * 1000;
  return pct !== null && Number.isFinite(at) && at > now ? { pct, at } : null;
};
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Момент → правило недели по Вене: { weekday 0–6, time «ЧЧ:ММ» } — так сброс недели хранит сайт. */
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

/** Вход строки состояния → поля формы «Стоп запусков» (только прочитанные окна) или null, если rate_limits ещё нет. */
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
/** Что печатает строка состояния: «[модель] 5 ч: 34 % до 17:00 · неделя: 12 % до вт 04:00». zone — для тестов; по умолчанию часы компьютера. */
export function statusText(input, now = Date.now(), zone = undefined) {
  const five = windowOf(input?.rate_limits?.five_hour, now),
    week = windowOf(input?.rate_limits?.seven_day, now);
  const model = input?.model?.display_name ? `[${input.model.display_name}] ` : "";
  const parts = [];
  if (five) parts.push(`5 ч: ${five.pct} % до ${clock(five.at, { timeZone: zone })}`);
  if (week) parts.push(`неделя: ${week.pct} % до ${clock(week.at, { timeZone: zone, weekday: "short" })}`);
  return `${model}${parts.length ? parts.join(" · ") : "лимит: данных пока нет"}`;
}

/** Слать ли это чтение: state — прошлая отправка { key, sent_at, blocked_until, vars_mtime }, key — поля формы строкой. */
export function shouldSend(state, key, now = Date.now(), varsMtime = 0) {
  if (Number(state?.blocked_until) > now && Number(state?.vars_mtime || 0) === varsMtime) return false;
  if (state?.key === key) return false; // то же чтение: простаивающий терминал нового не знает
  return !(Number(state?.sent_at) > now - GAP_MS);
}

/** Текст .dev.vars → { ИМЯ: значение } (строки ИМЯ=значение, кавычки снимаются). */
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
    /* нет места для отметки — пошлём ещё раз */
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

/** Отдельный процесс: POST формы; сайт отвечает 303 (принято или отказ словами в адресе), 401 и 429 — пароль не тот или вход заперт. */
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

// Запущен ли файл сам (а не импортирован тестом) — по имени, а не по полному пути: на Windows путь из Git Bash и путь модуля
// расходятся регистром диска, косыми чертами и ссылками на папку, и сравнение путей молча оставило бы строку пустой.
export const isDirect = (argv1) =>
  !!argv1 && basename(String(argv1).replace(/\\/g, "/")).toLowerCase() === basename(SELF).toLowerCase();
if (isDirect(process.argv[1]))
  main()
    .catch(() => {})
    .finally(() => {
      process.exitCode = 0;
    });
