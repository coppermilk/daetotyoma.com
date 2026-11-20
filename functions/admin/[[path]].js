// Админка daetotyoma.com/admin — одна на всё, по разделам (Cloudflare Pages Functions, работает вместе со статическим сайтом):
//   /admin/            Обзор: состояние лент (живое), кнопки «Обновить», сводка последней сборки
//   /admin/videos/     Видео: все ролики по сетям, графики, фильтры — статическая страница сборки (src/pages/admin/videos.astro)
//   /admin/posts/      Посты: лента готовых постов для Telegram (src/pages/admin/posts.astro), сама лента — /admin/posts.json
//   /admin/links/      Ссылки: сократить, накопленная аналитика переходов, все ссылки с портретом (API воркера go)
//   /admin/youtube/    YouTube: аналитика канала из воркера social
//   /admin/traffic/    Трафик: посещаемость сайта из архива воркера go
//   /admin/behavior/   Поведение: события маячка сайта из воркера go
//   /admin/api/<команда>  любая команда реестра как JSON (параметры — в адресе), для отладки и скриптов
// Данные берутся только через реестр команд functions/_lib/commands.mjs (он же — инструменты MCP для ИИ-маркетологов):
// роутер превращает маршрут в команду, отрисовщики (_lib/*.mjs) рисуют результат. Всё под одним паролем DASHBOARD_PASSWORD
// (секрет проекта Pages); тем же паролем команды ходят в воркеры. После 10 неверных паролей с одного IP — 429 на час.
// Статические файлы под /admin/ (videos/, videos.csv, *.json) отдаются после проверки пароля через ASSETS.
import { gate, page, back, text, basicAuth, workerProblem, GO_NAME } from "../_lib/html.mjs";
import { context, command, run, clampDays } from "../_lib/commands.mjs";
import { overviewPage } from "../_lib/overview.mjs";
import { linksList, linkDetail } from "../_lib/links.mjs";
import { youtubePage } from "../_lib/youtube.mjs";
import { trafficPage, trafficCsv } from "../_lib/traffic.mjs";
import { behaviorPage, visitorPage } from "../_lib/behavior.mjs";

const STATIC = /^\/(videos|videos\.csv|videos\.json|data\.json|links\.json|posts|posts\.json|audience\.json|docs\.json)(\/.*)?$/;
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const asJson = (r) => new Response(JSON.stringify(r.ok ? r.data : { error: r.error, data: r.data }, null, 1), { status: r.ok ? 200 : 502, headers: JSON_HEADERS });
// Формы записи: маршрут → команда реестра, откуда брать вход и куда вернуться
const FORMS = [
  { path: "/refresh", name: "refresh", back: "/admin/", input: (f) => ({ platform: f?.get("platform") || "all" }) },
  { path: "/links", name: "create_link", back: "/admin/links/", input: (f) => ({ url: f?.get("url"), slug: f?.get("slug"), note: f?.get("note") }) },
  { path: "/links/sync", name: "sync_links", back: "/admin/links/", input: () => ({}) },
  { path: "/traffic/sync", name: "traffic_sync", back: "/admin/traffic/", input: () => ({}) },
];

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const blocked = await gate(env, request);
  if (blocked) return blocked;
  const sub = path.slice("/admin".length) || "/";
  const ctx = context(env, request);
  const { host, social } = ctx;

  // Статика сборки под /admin/ — после пароля
  if (STATIC.test(sub)) {
    const res = await env.ASSETS.fetch(request);
    const h = new Headers(res.headers);
    h.set("Cache-Control", "no-store");
    h.set("X-Robots-Tag", "noindex, nofollow");
    // Pages отдаёт статические .json/.csv без charset, и телефон показывает кириллицу кракозябрами — говорим явно
    if (/\.json$/.test(sub)) h.set("Content-Type", "application/json; charset=utf-8");
    if (/\.csv$/.test(sub)) h.set("Content-Type", "text/csv; charset=utf-8");
    return new Response(res.body, { status: res.status, headers: h });
  }

  if (request.method === "POST") {
    // Формы только со своих страниц: чужой сайт не сможет нажать «Обновить» или удалить ссылку паролем из кэша браузера
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return text("cross-site", 403);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return text("origin", 403);
    const form = await request.formData().catch(() => null);
    const f = FORMS.find((x) => x.path === sub);
    if (f) { const r = await run(f.name, ctx, f.input(form)); return back(f.back, r.ok ? r.summary : r.error); }
    const del = sub.match(/^\/links\/([a-z0-9-]+(?:\/[a-z0-9]+)?)\/delete$/);
    if (del) { const r = await run("delete_link", ctx, { name: del[1] }); return back("/admin/links/", r.ok ? r.summary : `Не удалилась: ${r.error}`); }
    return text("not found", 404);
  }

  const msg = url.searchParams.get("msg") || "";
  const days = clampDays(url.searchParams.get("days"));
  // Любая команда чтения как JSON: /admin/api/<команда>?параметр=значение
  const api = sub.match(/^\/api\/([a-z_]+)$/);
  if (api) {
    const c = command(api[1]);
    if (!c || c.scope !== "read") return new Response(JSON.stringify({ error: "нет такой команды чтения" }), { status: 404, headers: JSON_HEADERS });
    return asJson(await run(c.name, ctx, Object.fromEntries(url.searchParams)));
  }
  if (sub === "/") {
    const r = await run("overview", ctx);
    return overviewPage({ statuses: r.data?.statuses, data: r.data?.data, msg, socialUrl: social });
  }
  if (sub === "/links") {
    const [r, st] = await Promise.all([run("links", ctx), run("links_stats", ctx, { days })]);
    // Форма «Сократить ссылку» видна всегда, даже когда воркер не ответил: тогда под ней объяснение, что не так
    return linksList({ rows: r.ok ? r.data.links : null, stats: st.ok ? st.data : null, days, q: url.searchParams.get("q") || "", pageNo: Number(url.searchParams.get("page")) || 1, host, goUrl: ctx.go, msg, error: r.ok ? "" : r.error });
  }
  if (sub === "/links.csv") return proxy(env, `${ctx.go}/api/export.csv`, "clicks.csv");
  const csv = sub.match(/^\/links\/([a-z0-9-]+(?:\/[a-z0-9]+)?)\.csv$/);
  if (csv) return proxy(env, `${ctx.go}/api/links/${csv[1]}/clicks.csv`, `clicks-${csv[1]}.csv`);
  const one = sub.match(/^\/links\/([a-z0-9-]+(?:\/[a-z0-9]+)?)$/);
  if (one) {
    const r = await run("link", ctx, { name: one[1] });
    if (!r.ok) return page("Ссылки", `<h1>Такой ссылки нет</h1><p class="muted">${r.error}</p><p><a href="/admin/links/">Ко всем ссылкам</a></p>`, { current: "/admin/links/" });
    return linkDetail({ d: r.data, host });
  }
  if (sub === "/youtube" || sub === "/youtube.json") {
    const r = await run("youtube_analytics", ctx);
    if (sub === "/youtube.json") return asJson(r);
    return youtubePage(r.ok ? r.data : null, { socialUrl: social, error: r.ok || /не подключён/.test(r.error) ? "" : r.error });
  }
  if (sub === "/traffic" || sub === "/traffic.json") {
    const r = await run("traffic", ctx, { days });
    if (sub === "/traffic.json") return asJson(r);
    return trafficPage({ t: r.ok ? r.data : null, days, msg, error: r.ok ? "" : r.error });
  }
  if (sub === "/behavior" || sub === "/behavior.json") {
    const r = await run("behavior", ctx, { days });
    if (sub === "/behavior.json") return asJson(r);
    const names = new Map();
    if (r.ok && r.data?.videos?.length) { // названия роликов для блока «Ролики на сайте» — из сборки
      const v = await run("videos", ctx, { limit: 5000 });
      for (const row of v.data?.videos || []) for (const [platform, b] of Object.entries(row.by || {})) if (b?.id) names.set(`${platform}:${b.id}`, row.title);
    }
    const ig = r.ok ? await run("instagram_account", ctx) : null; // клики по ссылке в био Instagram — верх воронки «площадка → сайт»
    const funnel = ig?.ok && ig.data?.account ? { since: ig.data.account.since, until: ig.data.account.until, ig_clicks: ig.data.account.totals?.website_clicks ?? null, ig_profile_views: ig.data.account.totals?.profile_views ?? null } : null;
    return behaviorPage({ b: r.ok ? r.data : null, days, msg, error: r.ok ? "" : r.error, names, funnel });
  }
  const who = sub.match(/^\/behavior\/([a-f0-9]{8,16})$/);
  if (who) {
    const r = await run("visitor", ctx, { code: who[1] });
    if (!r.ok) return page("Поведение", `<h1>Нет такого человека</h1><p class="muted">${r.error}</p><p><a href="/admin/behavior/">К поведению</a></p>`, { current: "/admin/behavior/" });
    return visitorPage({ v: r.data });
  }
  if (sub === "/traffic.csv") {
    const r = await run("traffic", ctx, { days: 3660 });
    if (!r.ok) return text(`не удалось получить архив: ${r.error}`, 502);
    return new Response(trafficCsv(r.data), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="traffic.csv"', "Cache-Control": "no-store" } });
  }
  return page("Нет такого раздела", `<h1>Нет такого раздела</h1><p><a href="/admin/">К обзору</a></p>`);
}

/** Потоковая выгрузка CSV из воркера go (не команда: большой файл отдаётся как есть, без разбора). */
async function proxy(env, url, filename) {
  const res = await fetch(url, { headers: { Authorization: basicAuth(env) }, signal: AbortSignal.timeout(25_000) }).catch(() => null);
  if (!res || !res.ok) return text(`не удалось получить выгрузку: ${workerProblem({ status: res?.status || 0 }, GO_NAME)}`, 502);
  return new Response(res.body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" } });
}
