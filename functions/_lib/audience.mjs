// Блок «Аудитория» страницы «Аналитика → Рост»: кто смотрит, из всех источников рядом — зрители YouTube за 28 дней (аналитика канала),
// подписчики Instagram (демография из инсайтов аккаунта) и ручной снимок TikTok Studio (у TikTok нет API для аудитории).
// Данные — команда audience реестра. Не зеркало кабинетов сетей: только то, что отвечает на вопрос «кто эти люди».
import { esc, fmtN, fmtPct, when, whenDay, countryName, page } from "./html.mjs";
import { shareTable } from "./ui.mjs";
import { pageHead, jsonLink } from "./components.mjs";

const YT_GENDER = { female: "Женщины", male: "Мужчины", genderUserSpecified: "Другое", user_specified: "Другое" };
const YT_DEVICES = {
  MOBILE: "Телефон",
  DESKTOP: "Компьютер",
  TABLET: "Планшет",
  TV: "Телевизор",
  GAME_CONSOLE: "Игровая приставка",
  UNKNOWN_PLATFORM: "Неизвестно",
};
const YT_SUBSCRIBED = { SUBSCRIBED: "Подписчики", UNSUBSCRIBED: "Не подписаны" };
const IG_BREAKDOWN = { age: "Возраст", gender: "Пол", country: "Страны", city: "Города" };
const IG_GENDER = { F: "Женщины", M: "Мужчины", U: "Не указан" };
const rows = (list, key, n) => (list || []).map((r) => ({ key: r[key], n: +r[n] || 0 }));

function youtubeBlock(y, error) {
  if (!y)
    return `<div class="card"><h2 class="first">YouTube</h2><p class="muted">${esc(error || "нет данных")}</p></div>`;
  const ages = [...new Set((y.demographics || []).map((r) => r.ageGroup))].sort();
  const genders = [...new Set((y.demographics || []).map((r) => r.gender))];
  const demo = ages.length
    ? `<table><tr><th>Возраст</th>${genders.map((g) => `<th class="num">${esc(YT_GENDER[g] || g)}</th>`).join("")}</tr>${ages.map((age) => `<tr><td>${esc(String(age).replace("age", "").replace(/-$/, "+").replace("-", "–"))}</td>${genders.map((g) => `<td class="num">${fmtPct((y.demographics.find((r) => r.ageGroup === age && r.gender === g) || {}).viewerPercentage)}</td>`).join("")}</tr>`).join("")}</table>`
    : '<p class="muted">нет данных: YouTube показывает аудиторию только при достаточном числе зрителей</p>';
  return `<div class="card"><h2 class="first">YouTube: зрители за 28 дней</h2><p class="muted">${esc(y.period?.start || "")} — ${esc(y.period?.end || "")}, аналитика канала, данные от ${y.fetched_at ? when(y.fetched_at) : "—"}.</p>
<div class="cols">
<div><h3>Возраст и пол, % зрителей</h3>${demo}</div>
<div><h3>Страны</h3>${shareTable(rows(y.countries, "country", "views"), "Страна", "Просмотров", countryName)}</div>
<div><h3>Подписчики и нет</h3>${shareTable(rows(y.subscribed, "subscribedStatus", "views"), "Зрители", "Просмотров", (k) => YT_SUBSCRIBED[k] || k)}</div>
<div><h3>Устройства</h3>${shareTable(rows(y.devices, "deviceType", "views"), "Устройство", "Просмотров", (k) => YT_DEVICES[k] || k)}</div>
</div></div>`;
}

function instagramBlock(i, error) {
  if (!i)
    return `<div class="card"><h2 class="first">Instagram</h2><p class="muted">${esc(error || "нет данных")}</p></div>`;
  const d = i.demographics || {};
  const parts = Object.keys(IG_BREAKDOWN)
    .filter((k) => d[k]?.length)
    .map(
      (k) =>
        `<div><h3>${IG_BREAKDOWN[k]}</h3>${shareTable(d[k], IG_BREAKDOWN[k], "Подписчиков", (key) => (k === "country" ? countryName(key) : k === "gender" ? IG_GENDER[key] || key : key))}</div>`,
    );
  const missing = Object.keys(i.errors || {})
    .filter((k) => k.startsWith("demographics_"))
    .map((k) => IG_BREAKDOWN[k.replace("demographics_", "")] || k);
  return `<div class="card"><h2 class="first">Instagram: подписчики</h2><p class="muted">Демография подписчиков по данным Instagram (Graph API), ${esc(whenDay(i.since))} — ${esc(whenDay(i.until))}; подписчиков сейчас ${fmtN(i.followers)}.${missing.length ? ` Meta не отдала: ${esc(missing.join(", "))} (обычно нужно не меньше 100 подписчиков).` : ""}</p>
${parts.length ? `<div class="cols">${parts.join("")}</div>` : '<p class="muted">демографии пока нет</p>'}</div>`;
}

function tiktokBlock(t) {
  if (!t)
    return `<div class="card"><h2 class="first">TikTok</h2><p class="muted">снимка TikTok Studio в сборке нет (data/audience.json)</p></div>`;
  const kv = (obj) =>
    `<table>${Object.entries(obj || {})
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${esc(String(v))}</td></tr>`)
      .join("")}</table>`;
  const v = t.viewers_7_days || {},
    f = t.followers || {};
  return `<div class="card"><h2 class="first">TikTok: снимок TikTok Studio</h2><p class="muted">${esc(t.source || "")}. У TikTok нет API для аудитории — цифры переносятся руками из TikTok Studio в <code>data/audience.json</code>; обновлять раз в квартал.</p>
<div class="cols">
<div><h3>Зрители за 7 дней</h3>${kv({ Женщины: v.female, Мужчины: v.male, "18–34 года": v.age_18_34 })}</div>
<div><h3>Страны зрителей</h3>${kv(v.countries)}</div>
<div><h3>Подписчики</h3>${kv({ Женщины: f.female, "18–34 года": f.age_18_34 })}</div>
<div><h3>Откуда приходят просмотры</h3>${kv(t.traffic)}</div>
</div></div>`;
}

export function audiencePage({ a, msg, error = "", wrap = page }) {
  const current = "/admin/analytics/growth/";
  const intro = pageHead({
    title: "Аудитория",
    lead: "Кто смотрит и подписывается: возраст, пол, страны, устройства — из всех источников рядом, у каждого своя дата и своя методика (YouTube считает зрителей за 28 дней, Instagram — подписчиков, TikTok Studio — зрителей за 7 дней и подписчиков). Пол и возраст зрителей на сайте не собираются.",
    dev: `Маячок сайта — без куки и без личных данных. ${jsonLink("audience")}.`,
  });
  if (!a) return wrap("Аудитория", `${intro}<p class="msg">${esc(error || "Нет данных.")}</p>`, { current, msg });
  return wrap(
    "Аудитория",
    `${intro}${youtubeBlock(a.youtube, a.youtube_error)}${instagramBlock(a.instagram, a.instagram_error)}${tiktokBlock(a.tiktok_studio)}
<p class="muted">Что они делают на сайте — в <a href="/admin/analytics/site/">Сайте</a>.</p>`,
    { current, msg },
  );
}
