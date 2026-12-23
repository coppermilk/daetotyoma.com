// Locale is a parameter (shared/i18n.mjs; docs/ARCHITECTURE.md, phase 3, step M1). Two promises are held here:
// 1) the default locale prints exactly what the former hand-written helpers printed (their code is kept below as the reference);
// 2) Intl locale tags live in one file — no "ru-RU" anywhere else in the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  INTL_LOCALES,
  LOCALES,
  DEFAULT_LOCALE,
  TIME_ZONE,
  localeOf,
  intlLocale,
  fmtNumber,
  dateFormat,
  fmtStat,
  fmtViews,
  fmtPercent,
  pluralForm,
  plural,
  counted,
  fmtDay,
  fmtMonthYear,
  dayParts,
  isoDay,
  fmtList,
} from "../shared/i18n.mjs";
import * as metrics from "../shared/metrics.mjs";
import * as html from "../functions/_lib/html.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------- the former implementations, verbatim (shared/metrics.mjs and functions/_lib/html.mjs before step M1) ----------
const oneDecimal = (x) => {
  const s = (Math.round(x * 10) / 10).toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s.replace(".", ",");
};
const old = {
  fmtStat(n) {
    if (n == null || Number.isNaN(+n)) return "—";
    const x = +n;
    if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000)} млн`;
    if (x >= 1_000) return `${Math.round(x / 1000)} тыс.`;
    return String(Math.round(x));
  },
  fmtStatEn(n) {
    if (n == null || Number.isNaN(+n)) return "—";
    const x = +n;
    if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000).replace(",", ".")}M`;
    if (x >= 1_000) return `${Math.round(x / 1000)}K`;
    return String(Math.round(x));
  },
  fmtStatDe(n) {
    if (n == null || Number.isNaN(+n)) return "—";
    const x = +n;
    if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000)} Mio.`;
    if (x >= 1_000) return `${Math.round(x / 1000)} Tsd.`;
    return String(Math.round(x));
  },
  fmtViews(n) {
    if (n == null || Number.isNaN(+n)) return "—";
    const x = +n;
    if (x >= 1_000_000) return `${oneDecimal(x / 1_000_000)} млн`;
    if (x >= 1_000) return `${oneDecimal(x / 1_000)} тыс.`;
    return String(Math.round(x));
  },
  fmtPercent: (p) => (p == null || Number.isNaN(+p) ? "—" : `${String(Math.round(+p * 10) / 10).replace(".", ",")}%`),
  pluralRu(n, forms) {
    const x = Math.abs(Math.round(+n)),
      a = x % 10,
      b = x % 100;
    return `${x} ${a === 1 && b !== 11 ? forms[0] : a >= 2 && a <= 4 && (b < 12 || b > 14) ? forms[1] : forms[2]}`;
  },
  plural(k, one, few, many) {
    const m10 = k % 10,
      m100 = k % 100;
    return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  },
  fmtN: (n) =>
    n == null || n === "" || Number.isNaN(+n) ? "—" : new Intl.NumberFormat("ru-RU").format(Math.round(+n)),
  when: (iso, opts = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) =>
    iso ? new Intl.DateTimeFormat("ru-RU", { ...opts, timeZone: "Europe/Vienna" }).format(new Date(iso)) : "—",
};

/** Numbers that cross every rounding edge: small, around thousands and millions, and a spread of large values. */
function samples() {
  const xs = [null, undefined, NaN, "", "12", "abc", 0, 0.4, 0.5, 1, 9.99, 940, 999, 999.5, 1000, 1001, 1499, 1500];
  for (let i = 0; i < 400; i++) xs.push(990 + i * 37, 999_000 + i * 13, 1_000_000 + i * 12_345, 940_000 + i * 505);
  for (let i = 0; i < 200; i++) xs.push(6_580_465 + i * 99_991, 30_750 + i * 251, 537_600 + i * 1_111);
  return xs;
}

test("audience numbers: the default locale prints the same as the old fmtStat, fmtStatEn, fmtStatDe and fmtViews", () => {
  for (const x of samples()) {
    if (x === "") continue; // the old helpers printed "0" for an empty string; nothing passes one, and the wrappers keep that too
    assert.equal(fmtStat(x), old.fmtStat(x), `fmtStat(${x})`);
    assert.equal(fmtStat(x, "ru"), old.fmtStat(x));
    assert.equal(fmtStat(x, "en"), old.fmtStatEn(x), `fmtStat(${x}, en)`);
    assert.equal(fmtStat(x, "de"), old.fmtStatDe(x), `fmtStat(${x}, de)`);
    assert.equal(fmtViews(x), old.fmtViews(x), `fmtViews(${x})`);
    // the names the pages import stay and give the same
    assert.equal(metrics.fmtStat(x), old.fmtStat(x));
    assert.equal(metrics.fmtStatEn(x), old.fmtStatEn(x));
    assert.equal(metrics.fmtStatDe(x), old.fmtStatDe(x));
    assert.equal(metrics.fmtViews(x), old.fmtViews(x));
  }
  assert.equal(fmtStat(""), old.fmtStat(""));
  assert.deepEqual(
    [fmtStat(6_580_465), fmtStat(6_580_465, "en"), fmtStat(6_580_465, "de")],
    ["6,6 млн", "6.6M", "6,6 Mio."],
  );
  assert.deepEqual([fmtStat(30_750), fmtStat(30_750, "en"), fmtStat(30_750, "de")], ["31 тыс.", "31K", "31 Tsd."]);
  assert.deepEqual([fmtViews(537_600), fmtViews(537_600, "en")], ["537,6 тыс.", "537.6K"]);
});

test("percentages: a comma in Russian and German, a dot in English — as the old fmtPercent and fmtPercentEn", () => {
  for (const p of [null, undefined, NaN, 0, 0.04, 0.05, 1, 4.25, 12.6, 12.64, 12.65, 99.95, 100, "7.31"]) {
    assert.equal(fmtPercent(p), old.fmtPercent(p), `fmtPercent(${p})`);
    assert.equal(fmtPercent(p, "en"), old.fmtPercent(p).replace(",", "."));
    assert.equal(metrics.fmtPercent(p), old.fmtPercent(p));
    assert.equal(metrics.fmtPercentEn(p), old.fmtPercent(p).replace(",", "."));
  }
  assert.equal(fmtPercent(12.6, "de"), "12,6%");
});

test("plurals by the language's rules: Russian forms match the old function over 0–3000, English and German have two forms", () => {
  const F = ["ролик", "ролика", "роликов"];
  for (let k = 0; k <= 3000; k++) {
    assert.equal(pluralForm(k, F), old.plural(k, ...F), `pluralForm(${k})`);
    assert.equal(html.plural(k, ...F), old.plural(k, ...F));
    assert.equal(plural(k, F), old.pluralRu(k, F));
    assert.equal(metrics.pluralRu(k, F), old.pluralRu(k, F));
  }
  for (const k of [1_000_001, 1_000_011, 2_000_022, 5_000_005, 21.4, 21.6, "22", -1, -5])
    assert.equal(metrics.pluralRu(k, F), old.pluralRu(k, F), `pluralRu(${k})`);
  // the sign does not change the form (the old admin helper answered «роликов» to any negative count)
  assert.deepEqual([pluralForm(-1, F), pluralForm(-2, F), pluralForm(-5, F)], ["ролик", "ролика", "роликов"]);
  assert.deepEqual(
    [0, 1, 2, 21].map((k) => plural(k, ["video", "videos"], "en")),
    ["0 videos", "1 video", "2 videos", "21 videos"],
  );
  assert.deepEqual(
    [1, 2].map((k) => plural(k, { one: "Video", other: "Videos" }, "de")),
    ["1 Video", "2 Videos"],
  );
});

test("admin numbers and dates: fmtN and when print the same as with the hard-coded locale", () => {
  for (const n of [null, "", NaN, 0, 7, 999, 1000, 12_345.6, 33_116, 11_987_476, "6804003"])
    assert.equal(html.fmtN(n), old.fmtN(n), `fmtN(${n})`);
  assert.equal(fmtNumber(11_987_476), new Intl.NumberFormat("ru-RU").format(11_987_476));
  const DAY = { day: "2-digit", month: "2-digit", year: "numeric" };
  for (const iso of [
    "2026-12-08T16:07:00Z",
    "2026-03-29T00:30:00Z",
    "2026-03-29T01:30:00Z",
    "2026-10-25T00:59:59Z",
    "2026-06-30T22:00:00Z",
    "2027-01-01T00:00:00+01:00",
    1796745600000,
  ]) {
    assert.equal(html.when(iso), old.when(iso), `when(${iso})`);
    assert.equal(html.whenDay(iso), old.when(iso, DAY));
    assert.equal(
      dateFormat({ ...DAY, timeZone: TIME_ZONE }).format(new Date(iso)),
      new Intl.DateTimeFormat("ru-RU", { ...DAY, timeZone: "Europe/Vienna" }).format(new Date(iso)),
    );
  }
  assert.equal(html.when(""), "—");
  assert.equal(html.when("2026-12-08T16:07:00Z"), "08.12.2026, 17:07");
  assert.equal(html.TZ, TIME_ZONE);
});

test("dates in words: match the site's old month tables, without «г.» at the end", () => {
  // former src/lib/format.ts, kept here as the reference: "5 ноября 2026" and "ноябрь 2026"
  const GEN = "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(" ");
  const NOM = "январь февраль март апрель май июнь июль август сентябрь октябрь ноябрь декабрь".split(" ");
  for (let month = 0; month < 12; month++)
    for (const day of [1, 9, 10, 21, 28]) {
      const d = new Date(Date.UTC(2026, month, day, 12));
      assert.equal(fmtDay(d, "ru", "UTC"), `${day} ${GEN[month]} 2026`);
      assert.equal(fmtMonthYear(d, "ru", "UTC"), `${NOM[month]} 2026`);
    }
  assert.equal(fmtDay(new Date("2026-11-05T12:00:00Z"), "en", "UTC"), "November 5, 2026");
  assert.equal(fmtDay(new Date("2026-11-05T12:00:00Z"), "de", "UTC"), "5. November 2026");
  assert.equal(fmtMonthYear(new Date("2026-11-05T12:00:00Z"), "en", "UTC"), "November 2026");
  // the zone is the caller's choice: late evening in UTC is already the next day in Vienna
  const late = new Date("2026-11-05T23:30:00Z");
  assert.equal(fmtDay(late, "ru", "UTC"), "5 ноября 2026");
  assert.equal(fmtDay(late, "ru"), "6 ноября 2026", "no zone means the site's zone");
  assert.equal(fmtDay(late, "ru", TIME_ZONE), "6 ноября 2026");
});

test("the day on site pages follows the site's time zone: pages have no zone of their own", () => {
  // the same moment, the day of each zone, in numbers and as an ISO day
  const late = new Date("2026-11-05T23:30:00Z");
  assert.deepEqual(dayParts(late), { year: 2026, month: 11, day: 6 });
  assert.deepEqual(dayParts(late, "UTC"), { year: 2026, month: 11, day: 5 });
  assert.equal(isoDay(late), "2026-11-06");
  assert.equal(isoDay(late, "UTC"), "2026-11-05");
  assert.equal(isoDay(new Date("2026-01-01T12:00:00Z")), "2026-01-01");
  // summer time: 22:30 UTC is already the next day in Vienna
  assert.equal(isoDay(new Date("2026-07-31T22:30:00Z")), "2026-08-01");
  // a date written without a time is that day in Vienna too
  assert.equal(isoDay(new Date("2026-12-10")), "2026-12-10");
  assert.equal(fmtDay(new Date("2026-12-10"), "ru"), "10 декабря 2026");
  // the pages take the day from here: no zone of their own in src/lib/format.ts, and the ISO day of an episode goes the same way
  const format = fs.readFileSync(path.join(ROOT, "src/lib/format.ts"), "utf8");
  assert.doesNotMatch(format, /PAGE_ZONE|getUTC(Date|Month|FullYear)/);
  assert.match(format, /return fmtDay\(d, locale\);/);
  assert.match(format, /dayParts\(d\)/);
  const landing = fs.readFileSync(path.join(ROOT, "src/lib/landing.ts"), "utf8");
  assert.match(landing, /isoDay\(new Date\(iso\)\)/);
  assert.doesNotMatch(landing, /toISOString\(\)\.slice\(0, 10\)/);
});

test("lists: the conjunction by the language's rules — as the old «A, B и C» join", () => {
  const former = (names, and = "и") =>
    names.length > 1 ? `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}` : (names[0] ?? "");
  const nets = ["TikTok", "YouTube", "Instagram", "Telegram", "Pinterest"];
  for (let k = 0; k <= nets.length; k++) {
    assert.equal(fmtList(nets.slice(0, k)), former(nets.slice(0, k)), `Russian, ${k}`);
    assert.equal(fmtList(nets.slice(0, k), "de"), former(nets.slice(0, k), "und"), `German, ${k}`);
  }
  assert.equal(fmtList(["TikTok", "YouTube"], "en"), "TikTok and YouTube");
});

test("a number inside a phrase: the form by the language's rules, the number is the {n} substitution", () => {
  const ru = { one: "{n} ролик", few: "{n} ролика", many: "{n} роликов", other: "{n} ролика" };
  for (let k = 0; k <= 300; k++) assert.equal(counted(k, ru), plural(k, ["ролик", "ролика", "роликов"]), String(k));
  assert.equal(counted(1, { one: "{n} video", other: "{n} videos" }, "en"), "1 video");
  assert.equal(counted(12, { one: "{n} video", other: "{n} videos" }, "en"), "12 videos");
  assert.equal(counted(2, { one: "ein Video", other: "{n} Videos" }, "de"), "2 Videos");
  assert.equal(
    counted(1, { one: "ein Video", other: "{n} Videos" }, "de"),
    "ein Video",
    "a form may do without the number",
  );
  assert.equal(counted(-2.4, ru), "2 ролика", "the number is rounded and goes without a sign, as in plural");
});

test("locale is a parameter: the site's three languages, an unknown value means the default", () => {
  assert.deepEqual([...LOCALES], ["ru", "en", "de"]);
  assert.equal(DEFAULT_LOCALE, "ru");
  assert.equal(TIME_ZONE, "Europe/Vienna");
  assert.deepEqual({ ...INTL_LOCALES }, { ru: "ru-RU", en: "en-US", de: "de-AT" });
  for (const junk of [undefined, null, "", "fr", "RU", 0, 1, {}, "constructor", "__proto__", "toString"]) {
    assert.equal(localeOf(junk), "ru", String(junk));
    assert.equal(intlLocale(junk), "ru-RU");
  }
  // the index that Array.prototype.map passes as the second argument must not become a locale
  assert.deepEqual([1_000, 2_500_000].map(fmtStat), ["1 тыс.", "2,5 млн"]);
  assert.deepEqual([1_000, 2_500_000].map(metrics.fmtStat), ["1 тыс.", "2,5 млн"]);
  assert.equal(fmtNumber(1_234_567, "en"), "1,234,567");
});

test("the Intl locale tag is named in one file: «ru-RU» appears in code only in shared/i18n.mjs", () => {
  const DIRS = ["functions", "workers", "shared", "src", "public", "scripts"];
  const SKIP = new Set(["node_modules", "dist", ".astro", ".wrangler", "data"]);
  const CODE = /\.(mjs|js|ts|astro)$/;
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (CODE.test(e.name) && fs.readFileSync(p, "utf8").includes("ru-RU")) hits.push(path.relative(ROOT, p));
    }
  };
  for (const d of DIRS) walk(path.join(ROOT, d));
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true }))
    if (e.isFile() && CODE.test(e.name) && fs.readFileSync(path.join(ROOT, e.name), "utf8").includes("ru-RU"))
      hits.push(e.name);
  assert.deepEqual(
    hits,
    ["shared/i18n.mjs"],
    "the locale is passed as a parameter: formatting goes through shared/i18n.mjs",
  );
});
