// The single check of the one source of truth: after every build (postbuild — on Cloudflare Pages too, so diverging
// numbers simply do not deploy) compares every output with dist/truth.json: the home page (views per year and JSON-LD;
// the home line has no followers — one reach number), «Брендам» (all cards and the numbers of example videos),
// llms.txt, the media kit, /admin/data.json, the total of the admin's «Ролики» and the data/truth.json snapshot. Any
// mismatch is a build error. On its own: npm run truth. Number format is the same fmtStat as on the pages.
import fs from "node:fs";
import path from "node:path";
import { fmtStat, fmtStatEn, fmtStatDe, fmtPercent, fmtPercentEn, deriveOf, NETWORKS } from "../shared/metrics.mjs";
import { fmtNumber } from "../shared/i18n.mjs";

const DIST = path.resolve("dist");
const problems = [];
const must = (cond, where, what) => {
  if (!cond) problems.push(`${where}: ${what}`);
};
const read = (p) => {
  try {
    return fs.readFileSync(path.join(DIST, p), "utf8");
  } catch {
    problems.push(`${p}: файла в сборке нет`);
    return null;
  }
};
const parse = (p) => {
  const s = read(p);
  if (s == null) return null;
  try {
    return JSON.parse(s);
  } catch {
    problems.push(`${p}: не JSON`);
    return null;
  }
};
const has = (html, needle, where) => must(html != null && html.includes(needle), where, `нет «${needle}»`);
// Deep equality ignoring key order (the snapshot and the build may assemble the object in a different order)
const stable = (x) =>
  x && typeof x === "object" && !Array.isArray(x)
    ? Object.keys(x)
        .sort()
        .reduce((o, k) => ((o[k] = stable(x[k])), o), {})
    : Array.isArray(x)
      ? x.map(stable)
      : x;
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const noGen = (t) => {
  if (!t) return t;
  const { generated_at: _g, ...rest } = t;
  return rest;
};
// /truth.json is public, without viewers' countries; the admin takes the full truth, so it is compared without countries
const noCountries = (t) => {
  if (!t?.demographics?.viewers_7_days) return t;
  const { countries: _c, ...viewers } = t.demographics.viewers_7_days;
  return { ...t, demographics: { ...t.demographics, viewers_7_days: viewers } };
};

const truth = parse("truth.json");
if (!truth) {
  console.error(problems.join("\n"));
  process.exit(1);
}
const F = truth.followers,
  V = truth.views;
const nameOf = (net) => NETWORKS[net]?.name ?? net;
if (truth.stale)
  console.warn(
    `[truth-check] ВНИМАНИЕ: фиды неполные (нет сети или просмотров) — цифры из снимка data/truth.json на ${truth.as_of} (stale)`,
  );

const home = read("index.html");
const collabs = read("collabs/index.html");
const llms = read("llms.txt");
const kit = parse("media-kit.json");
const kitPage = read("media-kit/index.html");
if (kit) must(!kit.demographics?.viewers_7_days?.countries, "media-kit.json", "страны зрителей в медиаките");
const hpPage = read("collabs/harry-potter/index.html");
const recapPage = read("collabs/recaps/index.html");
const enPage = read("en/index.html");
const dePage = read("de/index.html");
const llmsTxt = llms;
const data = parse("admin/data.json");
const videosPage = read("admin/content/video/index.html");
const pinsPart = read("admin/content/video/part/pins/index.html"); // the «Видео» page lazy-loads part of the Pinterest block

if (!F.total) {
  // No numbers (neither feeds nor snapshot): the pages must show nothing numeric about the audience
  console.warn("[truth-check] цифр аудитории в сборке нет — проверяю, что страницы их и не показывают");
  must(home && !home.includes('class="numbers"'), "index.html", "строка цифр при пустой истине");
  must(kit && kit.audience === null, "media-kit.json", "audience должен быть null при пустой истине");
} else {
  // Home page: the numbers line and JSON-LD (InteractionCounter per network)
  has(home, `${fmtStat(V.year)} просмотров роликов за последний год`, "index.html");
  const ld = [...(home ?? "").matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => {
      try {
        return JSON.parse(m[1].replace(/\\u003c/g, "<"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const nodes = ld.flatMap((x) => x["@graph"] ?? [x]);
  const person = nodes.find((n) => n["@type"] === "Person");
  must(!!person, "index.html", "в JSON-LD нет Person");
  const counters = Object.fromEntries(
    (person?.interactionStatistic ?? []).map((c) => [c.interactionService?.name, c.userInteractionCount]),
  );
  for (const [net, n] of Object.entries(F.by))
    if (truth.profiles?.[net])
      must(
        counters[nameOf(net)] === n,
        "index.html JSON-LD",
        `${nameOf(net)}: ${counters[nameOf(net)] ?? "нет счётчика"} ≠ ${n}`,
      );
  must(
    Object.keys(counters).length === Object.keys(F.by).filter((net) => truth.profiles?.[net]).length,
    "index.html JSON-LD",
    "лишний или недостающий InteractionCounter",
  );

  // Strong numbers from the sums: computed from the same sums by one formula, the same everywhere
  const D = truth.derived ?? {};
  must(
    same(D, deriveOf(V, truth.engagement_year)),
    "truth.json derived",
    "просмотры на ролик и вовлечённость не сходятся с формулой по суммам",
  );
  if (D.views_per_video != null && D.engagement_rate != null) {
    has(collabs, `${fmtStat(D.views_per_video)}</`, "collabs (просмотров на ролик)");
    has(collabs, `${fmtPercent(D.engagement_rate)}</`, "collabs (вовлечённость)");
    has(llms, `В среднем ${fmtStat(D.views_per_video)} просмотров на ролик`, "llms.txt (просмотров на ролик)");
    has(llms, `вовлечённость ${fmtPercent(D.engagement_rate)}`, "llms.txt (вовлечённость)");
    must(
      kit?.audience?.views_per_video_last_365_days === D.views_per_video &&
        kit?.audience?.engagement_rate_percent_last_365_days === D.engagement_rate,
      "media-kit.json",
      "views_per_video / engagement_rate ≠ truth.derived",
    );
    has(kitPage, `>${fmtStatEn(D.views_per_video)}</b>`, "media-kit (views per video)");
    has(kitPage, `>${fmtPercentEn(D.engagement_rate)}</b>`, "media-kit (engagement)");
    for (const [name, html] of [
      ["collabs/harry-potter", hpPage],
      ["collabs/recaps", recapPage],
    ]) {
      has(html, `${fmtStat(V.year)}</`, name);
      has(html, `${fmtStat(D.views_per_video)}</`, name);
    }
    has(enPage, `>${fmtStatEn(V.year)}</b>`, "en (views 365 days)");
    has(enPage, `>${fmtStatEn(F.total)}</b>`, "en (followers)");
    has(enPage, `>${fmtStatEn(D.views_per_video)}</b>`, "en (views per video)");
    has(enPage, `>${fmtPercentEn(D.engagement_rate)}</b>`, "en (engagement)");
    has(dePage, `>${fmtStatDe(V.year)}</b>`, "de (Aufrufe 365 Tage)");
    has(dePage, `>${fmtStatDe(F.total)}</b>`, "de (Follower)");
    has(dePage, `>${fmtStatDe(D.views_per_video)}</b>`, "de (Aufrufe pro Video)");
    has(dePage, `>${fmtPercent(D.engagement_rate)}</b>`, "de (Interaktion)");
  }
  // hreflang: home, /en/ and /de/ link to each other (ru ↔ en ↔ de) and to x-default
  for (const [name, html] of [
    ["index.html", home],
    ["en", enPage],
    ["de", dePage],
  ]) {
    for (const code of ["ru", "en", "de", "x-default"])
      must(
        html != null &&
          new RegExp(`<link rel="alternate" hreflang="${code}" href="https://daetotyoma\\.com/(en/|de/)?"`).test(html),
        name,
        `нет hreflang="${code}"`,
      );
  }
  // «Брендам»: three cards, the per-network caption, the case video
  has(collabs, `${fmtStat(V.year)}</`, "collabs");
  has(collabs, `${fmtStat(V.all_time)}</`, "collabs");
  has(collabs, `${fmtStat(F.total)}</`, "collabs");
  for (const [net, n] of Object.entries(F.by))
    has(collabs, `${nameOf(net)} ${fmtStat(n)}`, "collabs (подпись подписчиков)");
  // «In English» on «Брендам»: the same last-365-days views and followers in English format
  has(collabs, `got ${fmtStatEn(V.year)} views`, "collabs (In English)");
  has(collabs, `have ${fmtStatEn(F.total)} followers`, "collabs (In English)");
  // The formats on the page are the same as in the media kit (shared module src/lib/mediakit.ts)
  for (const f of kit?.formats ?? []) has(collabs, f.title, "collabs (Форматы)");
  // «Продукт в скетче»: the player is the copy chosen by bestCopy (truth.videos.collabs → embed), the caption is the total
  // views across networks; a sketch without a player does not reach the page
  for (const [id, c] of Object.entries(truth.videos.collabs ?? {})) {
    if (c.embed)
      has(collabs, `src="${c.embed.replace(/&/g, "&amp;")}`, `collabs (плеер ${c.net} в Продукте в скетче ${id})`);
    if (c.embed && c.views != null) has(collabs, `${fmtStat(c.views)} просмотров`, `collabs (Продукт в скетче ${id})`);
    must(
      Object.values(c.by ?? {}).reduce((s, n) => s + n, 0) === (c.views ?? 0) || !Object.keys(c.by ?? {}).length,
      "truth.json videos.collabs",
      `${id}: сумма по сетям ≠ views`,
    );
  }
  const hunger = truth.videos.featured?.["7634568393722498326"];
  // Example videos are removed from «Коллаборации»; the case video's number is checked only in the media kit.
  if (hunger?.views != null) {
    must(
      kit?.formats?.[0]?.text?.includes(`(${fmtStat(hunger.views)} просмотров)`),
      "media-kit.json formats",
      "число ролика-кейса",
    );
  }

  // llms.txt
  has(llms, `${fmtStat(V.year)} (`, "llms.txt");
  has(llms, `за всё время: ${fmtStat(V.all_time)}`, "llms.txt");
  has(llms, `подписчиков: ${fmtStat(F.total)}`, "llms.txt");
  has(llms, "/truth.json", "llms.txt");

  // Media kit: numbers equal to the unit
  if (kit) {
    const a = kit.audience ?? {};
    must(a.followers?.total === F.total && same(a.followers?.by_network, F.by), "media-kit.json", "followers ≠ truth");
    must(
      a.views_last_365_days?.total === V.year && same(a.views_last_365_days?.by_network, V.year_by),
      "media-kit.json",
      "views_last_365_days ≠ truth",
    );
    must(a.views_all_time === V.all_time, "media-kit.json", "views_all_time ≠ truth");
    must(a.likes_last_365_days === truth.engagement_year.likes, "media-kit.json", "likes ≠ truth");
    must(a.as_of === truth.as_of, "media-kit.json", "as_of ≠ truth");
    must(
      kit.highlights?.[0]?.startsWith(`${fmtStat(V.year)} просмотров`) &&
        kit.highlights?.[1]?.startsWith(`${fmtStat(F.total)} подписчиков`),
      "media-kit.json highlights",
      "цифры не совпадают",
    );
    must(same(kit.profiles, truth.profiles), "media-kit.json", "profiles ≠ truth");
  }

  // /media-kit/ (in English, for people): the same numbers as in media-kit.json, formats and the case from its en, JSON not
  // named as the media kit
  has(kitPage, `>${fmtStatEn(V.year)}</b>`, "media-kit (views 365 days)");
  has(kitPage, `>${fmtStatEn(F.total)}</b>`, "media-kit (followers)");
  if (truth.engagement_year.videos)
    has(
      kitPage,
      `views on ${truth.engagement_year.videos} videos posted in the last 365 days`,
      "media-kit (роликов за 365 дней)",
    );
  has(kitPage, ">of TikTok viewers are 18–34<", "media-kit (подпись 18–34: TikTok)");
  has(kitPage, `>${truth.demographics.viewers_7_days.age_18_34}</b>`, "media-kit (18–34)");
  has(kitPage, `>${truth.demographics.viewers_7_days.female}</b>`, "media-kit (women)");
  for (const f of kit?.en?.formats ?? []) has(kitPage, f.title.replace(/&/g, "&amp;"), "media-kit (Formats)");
  const hungerEn = truth.videos.featured?.["7634568393722498326"];
  if (hungerEn?.views != null)
    has(kitPage, `(${fmtStatEn(hungerEn.views)} views)`, "media-kit (Formats, число ролика-кейса)");
  has(collabs, 'href="/media-kit/"', "collabs (ссылка Media kit (EN))");
  must(collabs != null && !/[Мм]едиакит[^<]{0,40}media-kit\.json/.test(collabs), "collabs", "JSON назван медиакитом");

  // Admin: the build JSON carries the same truth, the networks take followers and views from it
  if (data) {
    must(same(noGen(noCountries(data.truth)), noGen(truth)), "admin/data.json", "truth внутри ≠ dist/truth.json");
    must(!truth.demographics?.viewers_7_days?.countries, "truth.json", "страны зрителей в публичной истине");
    for (const n of data.nets ?? []) {
      must(
        (n.followers ?? null) === (F.by[n.id] ?? null),
        "admin/data.json nets",
        `${n.id}: followers ${n.followers} ≠ ${F.by[n.id] ?? null}`,
      );
      must(
        (n.views_total ?? null) === (V.by[n.id] ?? null),
        "admin/data.json nets",
        `${n.id}: views_total ${n.views_total} ≠ ${V.by[n.id] ?? null}`,
      );
    }
  }
  has(videosPage, `>${fmtStat(V.all_time)}</b>`, "admin/content/video"); // KPI «Просмотров всего» (the tag has Astro attributes)
  // Pinterest: views count only pin video views, equal to the sum of d90.video_views; impressions are separate
  const P = truth.pinterest;
  if (P?.d90) {
    must(
      (V.by.pinterest ?? null) === (P.d90.video_views ?? null),
      "truth.json pinterest",
      `views.by.pinterest ${V.by.pinterest ?? null} ≠ d90.video_views ${P.d90.video_views ?? null}`,
    );
    // In a stale build the Pinterest feed may be missing: then the page has no KPI block (zero pins), and the truth numbers
    // come from the snapshot.
    const pinsShown = !truth.stale || (pinsPart ?? "").includes("pin-kpi");
    if (P.d90.impressions != null && pinsShown)
      has(
        pinsPart,
        `>${fmtNumber(P.d90.impressions)}</b>`,
        "admin/content/video/part/pins (показы Pinterest из truth.pinterest)",
      );
  }
}

// The snapshot in the repository is the last known truth (without generated_at; when stale, the snapshot is the source)
try {
  const snap = JSON.parse(fs.readFileSync(path.resolve("data", "truth.json"), "utf8"));
  // Only `npm run snapshot` (SNAPSHOT_WRITE=1) rewrites the snapshot: then it must match the build. A normal build does
  // not touch tracked files; when stale, the snapshot is the source of the numbers — it must match as well.
  if (process.env.SNAPSHOT_WRITE === "1" || truth.stale)
    must(
      same(noGen(noCountries(snap)), { ...noGen(truth), stale: false }),
      "data/truth.json",
      "снимок отличается от dist/truth.json",
    );
  else
    must(
      snap && typeof snap.followers?.total === "number" && typeof snap.views?.all_time === "number",
      "data/truth.json",
      "в снимке нет followers.total и views.all_time",
    );
} catch (e) {
  must(false, "data/truth.json", `снимок не прочитан: ${e.message}`);
}

if (problems.length) {
  console.error(
    `[truth-check] расхождения с единым источником истины (${problems.length}):\n- ${problems.join("\n- ")}`,
  );
  process.exit(1);
}
console.log(
  `[truth-check] ок: подписчиков ${F.total} (${Object.entries(F.by)
    .map(([k, v]) => `${k} ${v}`)
    .join(
      ", ",
    )}), просмотров всего ${V.all_time}, за 365 дней ${V.year}; главная, «Коллаборации», llms.txt, медиакит, JSON-LD, /admin/data.json, «Ролики» и data/truth.json показывают одно и то же${truth.stale ? " (stale)" : ""}`,
);
