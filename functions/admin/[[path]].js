// Админка daetotyoma.com/admin — одна на всё, по разделам (Cloudflare Pages Functions, работает вместе со статическим сайтом):
//   /admin/            Обзор: состояние лент (живое), кнопки «Обновить», сводка последней сборки
//   /admin/videos/     Видео: все ролики по сетям, графики, фильтры — статическая страница сборки (src/pages/admin/videos.astro)
//   /admin/posts/      Посты: лента готовых постов для Telegram (src/pages/admin/posts.astro), сама лента — /admin/posts.json
//   /admin/links.json  снимок всех коротких ссылок со сборки — резервная копия для POST /api/import сокращателя
//   /admin/links/      Ссылки: сократить, накопленная аналитика переходов за период и за всё время, все ссылки с портретом (API воркера go)
//   /admin/youtube/    YouTube: аналитика канала из воркера social
//   /admin/traffic/    Трафик: посещаемость сайта из архива воркера go (сеть Cloudflare 100 % + Web Analytics, по дням, навсегда)
// Всё под одним паролем DASHBOARD_PASSWORD (секрет проекта Pages); тем же паролем функция ходит в воркеры.
// После 10 неверных паролей с одного IP — 429 на час (KV ADMIN_KV, если привязано к проекту, иначе кэш дата-центра).
// Статические файлы под /admin/ (videos/, videos.csv, videos.json, data.json) отдаются после проверки пароля через ASSETS.
import { gate, page, back, text, call, socialUrl, goUrl, basicAuth, esc, workerProblem, GO_NAME, SOCIAL_NAME } from "../_lib/html.mjs";
import { overviewPage } from "../_lib/overview.mjs";
import { linksList, linkDetail } from "../_lib/links.mjs";
import { youtubePage } from "../_lib/youtube.mjs";
import { trafficPage, trafficCsv, PERIODS } from "../_lib/traffic.mjs";
import { behaviorPage, visitorPage } from "../_lib/behavior.mjs";

const STATIC = /^\/(videos|videos\.csv|videos\.json|data\.json|links\.json|posts|posts\.json)(\/.*)?$/;

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const blocked = await gate(env, request);
  if (blocked) return blocked;
  const sub = path.slice("/admin".length) || "/";
  const social = socialUrl(env), go = goUrl(env);
  const host = go.replace(/^https?:\/\//, "");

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
    if (sub === "/refresh") {
      const platform = String(form?.get("platform") || "all");
      const r = await call(env, `${social}/refresh`, { method: "POST", body: new URLSearchParams({ platform }) });
      return back("/admin/", r.data?.message || (r.ok ? "Готово" : workerProblem(r, SOCIAL_NAME)));
    }
    if (sub === "/links") {
      const r = await call(env, `${go}/api/links`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: form?.get("url"), slug: form?.get("slug") || undefined, note: form?.get("note") || undefined }) });
      if (!r.ok && (!r.data || !r.data.error || r.status === 401 || r.status === 429 || r.status === 503)) return back("/admin/links/", workerProblem(r, GO_NAME));
      if (!r.data) return back("/admin/links/", workerProblem(r, GO_NAME));
      if (r.data.error) return back("/admin/links/", r.data.error);
      const shown = r.data.short ? r.data.short.replace(/^https?:\/\//, "").replace(/\/$/, "") : `${host}/${r.data.slug}`; // публичный вид: tiktok.daetotyoma.com/n23x885
      if (r.data.existing) return back("/admin/links/", `На этот адрес ссылка уже есть: ${shown} — используйте её. Нужна отдельная (другое место размещения)? Задайте ей своё имя.`);
      return back("/admin/links/", `${r.data.updated ? "Обновлена" : "Создана"} ссылка ${shown}${r.data.canonical ? ` (основная на этот ролик — ${host}/${r.data.canonical})` : ""}`);
    }
    if (sub === "/links/sync") {
      const r = await call(env, `${go}/api/sync`, { method: "POST" });
      if (!r.ok || !r.data) return back("/admin/links/", workerProblem(r, GO_NAME));
      const dead = Object.entries(r.data.feeds || {}).filter(([, ok]) => !ok).map(([p]) => p);
      return back("/admin/links/", `Роликов в лентах: ${r.data.videos}; создано ссылок: ${r.data.created}, обновлено: ${r.data.updated}${r.data.renamed ? `, старых имён заменено: ${r.data.renamed}` : ""}${r.data.removed ? `, старых имён без переходов удалено: ${r.data.removed}` : ""}${dead.length ? `; нет ленты: ${dead.join(", ")}` : ""}`);
    }
    if (sub === "/traffic/sync") {
      const r = await call(env, `${go}/api/traffic/sync`, { method: "POST" });
      if (!r.ok && r.status !== 200 && (!r.data?.at)) return back("/admin/traffic/", r.data?.error && r.status !== 401 && r.status !== 429 && r.status !== 503 ? r.data.error : workerProblem(r, GO_NAME));
      if (!r.data) return back("/admin/traffic/", workerProblem(r, GO_NAME));
      if (r.data.error && !r.data.at) return back("/admin/traffic/", r.data.error);
      return back("/admin/traffic/", r.data.ok ? `Собрано: сеть — ${r.data.zone ?? 0} дн., Web Analytics — ${r.data.rum ?? 0} дн., записано дней: ${r.data.days}` : `Собрано с ошибкой: ${r.data.error || "неизвестно"}; записано дней: ${r.data.days}`);
    }
    const del = sub.match(/^\/links\/([a-z0-9-]+(?:\/[a-z0-9]+)?)\/delete$/);
    if (del) {
      const r = await call(env, `${go}/api/links/${del[1]}`, { method: "DELETE" });
      return back("/admin/links/", r.ok ? `Удалена ссылка ${host}/${del[1]} вместе с её статистикой` : `Не удалилась: ${workerProblem(r, GO_NAME)}`);
    }
    return text("not found", 404);
  }

  const msg = url.searchParams.get("msg") || "";
  if (sub === "/") {
    const [st, built] = await Promise.all([
      fetch(`${social}/status`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      env.ASSETS.fetch(new URL("/admin/data.json", url)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    return overviewPage({ statuses: st, data: built, msg, socialUrl: social });
  }
  if (sub === "/links") {
    const days = [7, 30, 90, 365, 3660].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
    const [r, st] = await Promise.all([call(env, `${go}/api/links`), call(env, `${go}/api/stats?days=${days}`)]);
    // Форма «Сократить ссылку» видна всегда, даже когда воркер не ответил: тогда под ней объяснение, что не так
    return linksList({ rows: r.data?.links || null, stats: st.ok ? st.data : null, days, q: url.searchParams.get("q") || "", pageNo: Number(url.searchParams.get("page")) || 1, host, goUrl: go, msg, error: r.data?.links ? "" : workerProblem(r, GO_NAME) });
  }
  if (sub === "/links.csv") return proxy(env, `${go}/api/export.csv`, "clicks.csv");
  const csv = sub.match(/^\/links\/([a-z0-9-]+(?:\/[a-z0-9]+)?)\.csv$/);
  if (csv) return proxy(env, `${go}/api/links/${csv[1]}/clicks.csv`, `clicks-${csv[1]}.csv`);
  const one = sub.match(/^\/links\/([a-z0-9-]+(?:\/[a-z0-9]+)?)$/);
  if (one) {
    const r = await call(env, `${go}/api/links/${one[1]}`);
    if (!r.data || r.data.error) return page("Ссылки", `<h1>Такой ссылки нет</h1><p><a href="/admin/links/">Ко всем ссылкам</a></p>`, { current: "/admin/links/" });
    return linkDetail({ d: r.data, host });
  }
  if (sub === "/youtube") {
    const r = await call(env, `${social}/youtube/analytics.json`);
    return youtubePage(r.ok ? r.data : null, { socialUrl: social, error: r.ok ? "" : r.status === 404 ? "" : workerProblem(r, SOCIAL_NAME) });
  }
  if (sub === "/youtube.json") {
    const r = await call(env, `${social}/youtube/analytics.json`);
    return new Response(JSON.stringify(r.data, null, 1), { status: r.ok ? 200 : 404, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (sub === "/traffic" || sub === "/traffic.json") {
    const asked = Number(url.searchParams.get("days")) || 30;
    const days = PERIODS.some(([n]) => n === asked) ? asked : Math.min(Math.max(asked, 1), 3660);
    const r = await call(env, `${go}/api/traffic?days=${days}`);
    if (sub === "/traffic.json") return new Response(JSON.stringify(r.data, null, 1), { status: r.ok ? 200 : 502, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    return trafficPage({ t: r.ok ? r.data : null, days, msg, error: r.ok ? "" : workerProblem(r, GO_NAME) });
  }
  if (sub === "/behavior" || sub === "/behavior.json") {
    const asked = Number(url.searchParams.get("days")) || 30;
    const days = PERIODS.some(([n]) => n === asked) ? asked : Math.min(Math.max(asked, 1), 3660);
    const r = await call(env, `${go}/api/behavior?days=${days}`);
    if (sub === "/behavior.json") return new Response(JSON.stringify(r.data, null, 1), { status: r.ok ? 200 : 502, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    return behaviorPage({ b: r.ok ? r.data : null, days, msg, error: r.ok ? "" : workerProblem(r, GO_NAME) });
  }
  const who = sub.match(/^\/behavior\/([a-f0-9]{8,16})$/);
  if (who) {
    const r = await call(env, `${go}/api/behavior/visitor/${who[1]}`);
    if (!r.ok || !r.data || r.data.error) return page("Поведение", `<h1>Нет такого человека</h1><p><a href="/admin/behavior/">К поведению</a></p>`, { current: "/admin/behavior/" });
    return visitorPage({ v: r.data });
  }
  if (sub === "/traffic.csv") {
    const r = await call(env, `${go}/api/traffic?days=3660`);
    if (!r.ok) return text("не удалось получить архив", 502);
    return new Response(trafficCsv(r.data), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="traffic.csv"', "Cache-Control": "no-store" } });
  }
  return page("Нет такого раздела", `<h1>Нет такого раздела</h1><p><a href="/admin/">К обзору</a></p>`);
}

async function proxy(env, url, filename) {
  const res = await fetch(url, { headers: { Authorization: basicAuth(env) }, signal: AbortSignal.timeout(25_000) }).catch(() => null);
  if (!res || !res.ok) return text("не удалось получить выгрузку", 502);
  return new Response(res.body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" } });
}
