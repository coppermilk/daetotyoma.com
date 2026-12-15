// The «Audience» block of Analytics → Growth: who watches, from all sources side by side — YouTube viewers over 28 days (channel
// analytics), Instagram followers (demographics from account insights) and a manual TikTok Studio snapshot (TikTok has no audience API).
// Data — the registry command audience. Not a mirror of the networks' dashboards: only what answers «who these people are».
import { esc, fmtN, fmtPct, when, whenDay, countryName, page } from "./html.mjs";
import { shareTable } from "./ui.mjs";
import { pageHead, jsonLink } from "./components.mjs";
import { phraseNames } from "./labels.mjs";
import { t } from "../../shared/phrases/admin.mjs";
// The words are phrases of shared/phrases/<language>/admin/audience.mjs; the names by key below are read when asked for.

const YT_GENDER = phraseNames({
  female: "audience.women",
  male: "audience.men",
  genderUserSpecified: "audience.otherGender",
  user_specified: "audience.otherGender",
});
const YT_DEVICES = phraseNames({
  MOBILE: "audience.devicePhone",
  DESKTOP: "audience.deviceDesktop",
  TABLET: "audience.deviceTablet",
  TV: "audience.deviceTv",
  GAME_CONSOLE: "audience.deviceConsole",
  UNKNOWN_PLATFORM: "audience.deviceUnknown",
});
const YT_SUBSCRIBED = phraseNames({ SUBSCRIBED: "audience.ytSubscribed", UNSUBSCRIBED: "audience.ytUnsubscribed" });
const IG_BREAKDOWN = phraseNames({
  age: "audience.age",
  gender: "audience.gender",
  country: "audience.countries",
  city: "audience.cities",
});
const IG_GENDER = phraseNames({ F: "audience.women", M: "audience.men", U: "audience.genderUnset" });
const rows = (list, key, n) => (list || []).map((r) => ({ key: r[key], n: +r[n] || 0 }));

function youtubeBlock(y, error) {
  if (!y)
    return `<div class="card"><h2 class="first">YouTube</h2><p class="muted">${esc(error || t("ui.noData"))}</p></div>`;
  const ages = [...new Set((y.demographics || []).map((r) => r.ageGroup))].sort();
  const genders = [...new Set((y.demographics || []).map((r) => r.gender))];
  const demo = ages.length
    ? `<table><tr><th>${t("audience.age")}</th>${genders.map((g) => `<th class="num">${esc(YT_GENDER[g] || g)}</th>`).join("")}</tr>${ages.map((age) => `<tr><td>${esc(String(age).replace("age", "").replace(/-$/, "+").replace("-", "–"))}</td>${genders.map((g) => `<td class="num">${fmtPct((y.demographics.find((r) => r.ageGroup === age && r.gender === g) || {}).viewerPercentage)}</td>`).join("")}</tr>`).join("")}</table>`
    : `<p class="muted">${t("audience.ytNoDemo")}</p>`;
  return `<div class="card"><h2 class="first">${t("audience.ytTitle")}</h2><p class="muted">${t("audience.ytPeriod", { start: esc(y.period?.start || ""), end: esc(y.period?.end || ""), fetched: y.fetched_at ? when(y.fetched_at) : "—" })}</p>
<div class="cols">
<div><h3>${t("audience.ageGender")}</h3>${demo}</div>
<div><h3>${t("audience.countries")}</h3>${shareTable(rows(y.countries, "country", "views"), t("audience.country"), t("audience.views"), countryName)}</div>
<div><h3>${t("audience.subscribedOrNot")}</h3>${shareTable(rows(y.subscribed, "subscribedStatus", "views"), t("audience.viewers"), t("audience.views"), (k) => YT_SUBSCRIBED[k] || k)}</div>
<div><h3>${t("audience.devices")}</h3>${shareTable(rows(y.devices, "deviceType", "views"), t("audience.device"), t("audience.views"), (k) => YT_DEVICES[k] || k)}</div>
</div></div>`;
}

function instagramBlock(i, error) {
  if (!i)
    return `<div class="card"><h2 class="first">Instagram</h2><p class="muted">${esc(error || t("ui.noData"))}</p></div>`;
  const d = i.demographics || {};
  const parts = Object.keys(IG_BREAKDOWN)
    .filter((k) => d[k]?.length)
    .map(
      (k) =>
        `<div><h3>${IG_BREAKDOWN[k]}</h3>${shareTable(d[k], IG_BREAKDOWN[k], t("audience.followersUnit"), (key) => (k === "country" ? countryName(key) : k === "gender" ? IG_GENDER[key] || key : key))}</div>`,
    );
  const missing = Object.keys(i.errors || {})
    .filter((k) => k.startsWith("demographics_"))
    .map((k) => IG_BREAKDOWN[k.replace("demographics_", "")] || k);
  return `<div class="card"><h2 class="first">${t("audience.igTitle")}</h2><p class="muted">${t("audience.igLead", { since: esc(whenDay(i.since)), until: esc(whenDay(i.until)), followers: fmtN(i.followers) })}${missing.length ? ` ${t("audience.igMissing", { what: esc(missing.join(", ")) })}` : ""}</p>
${parts.length ? `<div class="cols">${parts.join("")}</div>` : `<p class="muted">${t("audience.noDemo")}</p>`}</div>`;
}

function tiktokBlock(tt) {
  if (!tt) return `<div class="card"><h2 class="first">TikTok</h2><p class="muted">${t("audience.ttNone")}</p></div>`;
  const kv = (obj) =>
    `<table>${Object.entries(obj || {})
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${esc(String(v))}</td></tr>`)
      .join("")}</table>`;
  const v = tt.viewers_7_days || {},
    f = tt.followers || {};
  return `<div class="card"><h2 class="first">${t("audience.ttTitle")}</h2><p class="muted">${t("audience.ttLeadHtml", { source: esc(tt.source || "") })}</p>
<div class="cols">
<div><h3>${t("audience.ttViewers")}</h3>${kv({ [t("audience.women")]: v.female, [t("audience.men")]: v.male, [t("audience.age1834")]: v.age_18_34 })}</div>
<div><h3>${t("audience.ttCountries")}</h3>${kv(v.countries)}</div>
<div><h3>${t("audience.followers")}</h3>${kv({ [t("audience.women")]: f.female, [t("audience.age1834")]: f.age_18_34 })}</div>
<div><h3>${t("audience.ttTraffic")}</h3>${kv(tt.traffic)}</div>
</div></div>`;
}

export function audiencePage({ a, msg, error = "", wrap = page }) {
  const current = "/admin/analytics/growth/";
  const intro = pageHead({
    title: t("audience.title"),
    lead: t("audience.lead"),
    dev: t("audience.dev", { json: jsonLink("audience") }),
  });
  if (!a)
    return wrap(t("audience.title"), `${intro}<p class="msg">${esc(error || t("audience.empty"))}</p>`, {
      current,
      msg,
    });
  return wrap(
    t("audience.title"),
    `${intro}${youtubeBlock(a.youtube, a.youtube_error)}${instagramBlock(a.instagram, a.instagram_error)}${tiktokBlock(a.tiktok_studio)}
<p class="muted">${t("audience.siteHtml")}</p>`,
    { current, msg },
  );
}
