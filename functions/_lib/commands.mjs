// Реестр команд админки — единственное место, где описано, что умеет система (архитектурное решение Тёмы: админка и MCP для
// ИИ-маркетологов стучатся в один реестр, никаких двух параллельных реализаций). Команда = имя, заголовок, описание, схема входа
// (JSON Schema), право (read | write | admin) и исполнитель run(ctx, input) → { ok, data, error }. HTML-страница админки и
// MCP-инструмент — два представления одной команды: роутер functions/admin/[[path]].js превращает маршрут в команду и отдаёт
// результат отрисовщику, выгрузки /admin/*.json и /admin/api/<команда> — та же команда как JSON, MCP (functions/mcp.js) —
// тот же список как tools/list и tools/call. Новая возможность = новая команда здесь.
import { call, socialUrl, goUrl, workerProblem, GO_NAME, SOCIAL_NAME } from "./html.mjs";

export const PERIOD_DAYS = [7, 30, 90, 365, 3660];
const DAYS = { days: { type: "integer", description: "Период в днях: 7, 30, 90, 365 или 3660 (всё время)", default: 30 } };
export const clampDays = (d) => { const n = Number(d) || 30; return PERIOD_DAYS.includes(n) ? n : Math.min(Math.max(Math.round(n), 1), 3660); };
const NAME_RE = /^[a-z0-9-]+(?:\/[a-z0-9]+)?$/;
const ok = (data) => ({ ok: true, data });
const fail = (error, data = null) => ({ ok: false, error, data });
const fromGo = (r) => (r.ok && r.data && !r.data.error ? ok(r.data) : fail(r.data?.error && r.status !== 401 && r.status !== 429 && r.status !== 503 ? r.data.error : workerProblem(r, GO_NAME), r.data));
const fromSocial = (r) => (r.ok && r.data ? ok(r.data) : fail(workerProblem(r, SOCIAL_NAME), r.data));

/** Контекст исполнения команды: запросы к воркерам под паролем админки, JSON сборки сайта, окружение. */
export function context(env, request) {
  const go = goUrl(env), social = socialUrl(env), origin = new URL(request.url).origin;
  return {
    env, go, social, host: go.replace(/^https?:\/\//, ""),
    callGo: (path, init) => call(env, `${go}${path}`, init),
    callSocial: (path, init) => call(env, `${social}${path}`, init),
    /** JSON, собранный при сборке сайта (/admin/data.json, videos.json, posts.json, links.json, audience.json) */
    assets: async (path) => { try { const r = await env.ASSETS.fetch(new URL(path, origin)); return r.ok ? await r.json() : null; } catch { return null; } },
    /** открытый JSON без пароля (например /status воркера лент) */
    fetchJson: async (url) => fetch(url, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  };
}

const text = (s) => String(s ?? "").trim();
const lower = (s) => text(s).toLowerCase();
// Код короткой ссылки ролика — та же формула, что hashName в src/lib/golinks.ts и videoSlug в воркере go: 7 знаков SHA-256 от «сеть:id»
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
async function linkCode(source) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source)));
  return Array.from(bytes.slice(0, 7), (b) => ALPHABET[b % 31]).join("");
}
const sourceOf = (platform, b) => (platform === "instagram" ? `instagram:${String(b?.url || "").match(/\/(?:reels?|p|tv)\/([\w-]+)/)?.[1] ?? b?.id}` : `${platform}:${b?.id}`);

/** Рост за N дней по истории точек { d, n, v }: разница между последней точкой и точкой не моложе N дней назад; null — истории мало. */
export function growthOf(history, days = 7, field = "n") {
  const pts = (history || []).filter((h) => h && h[field] != null);
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1];
  const cutoff = new Date(Date.parse(last.d) - days * 86_400_000).toISOString().slice(0, 10);
  const base = [...pts].reverse().find((h) => h.d <= cutoff);
  return base ? last[field] - base[field] : null;
}
export const NET_NAMES = { tiktok: "TikTok", youtube: "YouTube", instagram: "Instagram", pinterest: "Pinterest", telegram: "Telegram" };
const GROWTH_DAYS = [7, 30, 90];

export const COMMANDS = [
  // ---------- главное: ленты, рост, аудитория, сайт ----------
  {
    name: "feeds", title: "Ленты", scope: "read",
    description: "Все ленты системы с адресами и цепочками «откуда берётся». networks — ленты соцсетей: подключена ли сеть и что сказал воркер при последней синхронизации (живое), первоисточник (origin) и JSON воркера, что лежит в последней сборке сайта (элементы, подписчики, просмотры; у Telegram — ссылки постов и сколько из них не трекабельные), приросты по истории. sources — что идёт по расписанию: проверка свежих роликов, ночная синхронизация, архив посещаемости Cloudflare с его статусом. outputs — что сборка сайта отдаёт наружу (посты для постера, бэкап ссылок, ролики, медиакит, llms.txt, карта сайта…): адрес, из чего, для кого, сколько в ней. Начало любого разговора о данных.",
    input: { type: "object", properties: {} },
    run: async (ctx) => {
      const [statuses, data, traffic] = await Promise.all([ctx.fetchJson(`${ctx.social}/status`), ctx.assets("/admin/data.json"), ctx.callGo("/api/traffic?days=1")]);
      const nets = data?.nets?.length ? data.nets : Object.keys(NET_NAMES).map((id) => ({ id, name: NET_NAMES[id] }));
      const networks = nets.map((n) => {
        const st = statuses?.[n.id] || null;
        return {
          id: n.id, name: n.name, connected: !!st?.ok, status: st,
          origin: n.origin ?? null, feed_url: `${ctx.social}/${n.id}/feed.json`, built_file: `src/data/${n.id}.json`,
          login_url: n.id === "telegram" ? null : `${ctx.social}/login/${n.id}`, // Telegram без входа
          built_from: n.at ?? null, summary: n.summary ?? null, links: n.links ?? null,
          followers: n.followers ?? null, growth7: growthOf(n.history, 7), growth30: growthOf(n.history, 30),
          views_total: n.views_total ?? null, views_growth7: growthOf(n.history, 7, "v"), views_growth30: growthOf(n.history, 30, "v"),
          history_points: (n.history || []).length, history_since: n.history?.[0]?.d ?? null,
        };
      });
      // Последний ночной прогон — самая свежая отметка синхронизации по крону среди сетей
      const nightly = Object.values(statuses || {}).map((s) => (s && s.source === "daily" && s.at ? s.at : null)).filter(Boolean).sort().pop() ?? null;
      // Статус сети хранит только последнюю синхронизацию: если после ночного прогона жали «Обновить», ночной отметки уже нет
      const lastAny = Object.values(statuses || {}).filter((s) => s && s.at && s.source).sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null;
      const t = traffic.ok && traffic.data && !traffic.data.error ? traffic.data : null;
      const sources = [
        { id: "fresh", name: "Свежие ролики", schedule: "пн и чт 17:00–18:00 (Вена) каждые 5 минут и ещё 3 часа после, плюс раз в час", chain: "воркер social опрашивает TikTok, YouTube и Instagram → новый ролик → синхронизация и пересборка сайта", last: statuses?.fresh ?? null, url: `${ctx.social}/status`, page: "/admin/feeds/" },
        { id: "nightly", name: "Ночная синхронизация сетей", schedule: "03:00 UTC TikTok, Instagram, Telegram · 03:10 Pinterest · 03:20 YouTube, затем пересборка сайта", chain: "воркер social → ленты сетей и история подписчиков → deploy hook → сборка сайта → src/data/*.json", last: nightly, last_any: lastAny ? { at: lastAny.at, source: lastAny.source } : null, url: `${ctx.social}/status`, page: "/admin/feeds/" },
        { id: "traffic", name: "Архив посещаемости Cloudflare", schedule: "каждую ночь в 02:30 (Вена) и по кнопке", chain: "Cloudflare GraphQL Analytics (сеть и Web Analytics) → воркер go, база D1 → /api/traffic", status: t?.status ?? null, archive: t?.archive ?? null, configured: t?.configured ?? null, error: t ? null : workerProblem(traffic, GO_NAME), url: "/admin/api/traffic", page: "/admin/analytics/site/" },
      ];
      return ok({ worker_alive: !!statuses, built_at: data?.builtAt ?? null, fresh: statuses?.fresh ?? null, networks, sources, outputs: data?.outputs ?? [] });
    },
  },
  {
    name: "growth", title: "Рост", scope: "read",
    description: "Подписчики и суммарные просмотры по сетям во времени: точки по дням из синхронизаций воркера (до двух лет), приросты за 7, 30 и 90 дней по каждой сети и всего, плюс подписчики, охват и клики по ссылке в био Instagram по дням из инсайтов аккаунта. Главные цифры для отчёта о росте.",
    input: { type: "object", properties: { days: { type: "integer", description: "Сколько последних дней истории отдать (по умолчанию 90, до 730)", default: 90 } } },
    run: async (ctx, input = {}) => {
      const days = Math.min(Math.max(Number(input.days) || 90, 1), 730);
      const [data, ig] = await Promise.all([ctx.assets("/admin/data.json"), ctx.callSocial("/instagram/feed.json")]);
      if (!data) return fail("В сборке сайта нет /admin/data.json");
      const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      const networks = (data.nets || []).map((n) => ({
        id: n.id, name: n.name, followers: n.followers ?? null, views_total: n.views_total ?? null,
        history: (n.history || []).filter((h) => h.d >= since), history_since: n.history?.[0]?.d ?? null, history_points: (n.history || []).length,
        growth: Object.fromEntries(GROWTH_DAYS.map((d) => [d, { followers: growthOf(n.history, d), views: growthOf(n.history, d, "v") }])),
      }));
      const known = networks.filter((n) => n.followers != null);
      const totals = {
        followers: known.reduce((s, n) => s + n.followers, 0), by: Object.fromEntries(known.map((n) => [n.id, n.followers])),
        growth: Object.fromEntries(GROWTH_DAYS.map((d) => { const parts = networks.filter((n) => n.growth[d].followers != null); return [d, parts.length ? { followers: parts.reduce((s, n) => s + n.growth[d].followers, 0), networks: parts.map((n) => n.id) } : null]; })),
      };
      const a = ig.ok && ig.data?.account ? ig.data.account : null;
      return ok({ days, built_at: data.builtAt ?? null, totals, networks, instagram_account: a ? { since: a.since, until: a.until, daily: a.daily, totals: a.totals, errors: a.errors } : null });
    },
  },
  {
    name: "audience", title: "Аудитория", scope: "read",
    description: "Кто смотрит, из всех источников рядом: возраст, пол и страны зрителей YouTube за 28 дней (аналитика канала), демография подписчиков Instagram (возраст, пол, страны, города) и ручной снимок TikTok Studio (зрители и подписчики: пол, возраст, страны). У каждого источника своя дата.",
    input: { type: "object", properties: {} },
    run: async (ctx) => {
      const [yt, ig, tt] = await Promise.all([ctx.callSocial("/youtube/analytics.json"), ctx.callSocial("/instagram/feed.json"), ctx.assets("/admin/audience.json")]);
      const a = yt.ok ? yt.data : null, acc = ig.ok ? ig.data?.account : null;
      return ok({
        youtube: a ? { fetched_at: a.fetched_at ?? null, period: a.period ?? null, demographics: a.demographics ?? null, countries: a.countries ?? null, subscribed: a.subscribed ?? null, devices: a.devices ?? null } : null,
        youtube_error: yt.ok ? null : yt.status === 404 ? "YouTube не подключён к воркеру лент" : workerProblem(yt, SOCIAL_NAME),
        instagram: acc ? { since: acc.since, until: acc.until, followers: ig.data.user?.followers ?? null, demographics: acc.demographics, errors: acc.errors } : null,
        instagram_error: ig.ok ? (acc ? null : "воркер лент ещё не синхронизировал инсайты аккаунта Instagram") : ig.status === 404 ? "Instagram не подключён к воркеру лент" : workerProblem(ig, SOCIAL_NAME),
        tiktok_studio: tt,
      });
    },
  },
  {
    name: "site", title: "Сайт", scope: "read",
    description: "Всё о сайте за период одним вызовом: поведение людей по своему маячку (визиты, цели, страницы, кнопки, ролики, срезы, люди), архив Cloudflare (сеть и Web Analytics) и клики по ссылке в био Instagram для воронки. То же, что behavior и traffic вместе; ошибка одной части не роняет другую.",
    input: { type: "object", properties: { ...DAYS } },
    run: async (ctx, input = {}) => {
      const days = clampDays(input.days);
      const [b, t, ig] = await Promise.all([ctx.callGo(`/api/behavior?days=${days}`).then(fromGo), ctx.callGo(`/api/traffic?days=${days}`).then(fromGo), ctx.callSocial("/instagram/feed.json")]);
      if (!b.ok && !t.ok) return fail(b.error);
      const acc = ig.ok ? ig.data?.account : null; // клики по ссылке в био Instagram — верх воронки «площадки → сайт»
      return ok({ days, behavior: b.ok ? b.data : null, behavior_error: b.ok ? null : b.error, traffic: t.ok ? t.data : null, traffic_error: t.ok ? null : t.error,
        instagram: acc ? { since: acc.since, until: acc.until, website_clicks: acc.totals?.website_clicks ?? null, profile_views: acc.totals?.profile_views ?? null } : null });
    },
  },
  // ---------- чтение ----------
  {
    name: "overview", title: "Обзор", scope: "read",
    description: "Состояние лент соцсетей (живое, из воркера), последняя проверка свежих роликов и сводка последней сборки сайта: ролики и подписчики по сетям, топ коротких видео на «Контенте», из чего сложились цифры главной.",
    input: { type: "object", properties: {} },
    run: async (ctx) => {
      const [statuses, data] = await Promise.all([ctx.fetchJson(`${ctx.social}/status`), ctx.assets("/admin/data.json")]);
      return ok({ statuses, data, worker_alive: !!statuses });
    },
  },
  {
    name: "videos", title: "Видео", scope: "read",
    description: "Все скетчи из TikTok, YouTube и Instagram на момент сборки сайта: один скетч — одна строка, копии по сетям вместе, просмотры и лайки по каждой сети и суммарно, хештеги, рубрика, год, длительность, короткие ссылки. Фильтры по подстроке, сети, году, виду; сортировка по просмотрам.",
    input: { type: "object", properties: {
      q: { type: "string", description: "Подстрока названия или хештега" },
      platform: { type: "string", enum: ["tiktok", "youtube", "instagram"], description: "Только скетчи, которые есть в этой сети" },
      year: { type: "integer", description: "Год выхода" },
      kind: { type: "string", enum: ["short", "long"], description: "Короткие или длинные" },
      limit: { type: "integer", description: "Сколько строк отдать (по умолчанию 50, самые популярные первыми)", default: 50 },
    } },
    run: async (ctx, input = {}) => {
      const j = await ctx.assets("/admin/videos.json");
      if (!j) return fail("В сборке сайта нет /admin/videos.json");
      const q = lower(input.q);
      let rows = (j.videos || []).filter((r) => (!q || lower(r.title).includes(q) || (r.tags || []).some((t) => lower(t).includes(q)))
        && (!input.platform || (r.platforms || []).includes(input.platform)) && (!input.year || r.year === Number(input.year)) && (!input.kind || r.kind === input.kind));
      rows = rows.slice().sort((a, b) => (b.views || 0) - (a.views || 0));
      const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 1000);
      return ok({ generated_at: j.generated_at, total: j.count, matched: rows.length, videos: rows.slice(0, limit) });
    },
  },
  {
    name: "video", title: "Один скетч", scope: "read",
    description: "Один скетч по коду короткой ссылки (например n23x885), id ролика в сети или точному названию: цифры по сетям, копии, хештеги, имена коротких ссылок по сетям (links — для команды link).",
    input: { type: "object", properties: { id: { type: "string", description: "Код ссылки, id ролика или название" } }, required: ["id"] },
    run: async (ctx, { id } = {}) => {
      const j = await ctx.assets("/admin/videos.json");
      if (!j) return fail("В сборке сайта нет /admin/videos.json");
      const key = lower(id);
      // имена коротких ссылок ролика по сетям — чистая функция от сети и id, базы не нужно (как videoSlug в воркере go)
      const withLinks = async (r, extra = {}) => {
        const links = {};
        for (const [platform, b] of Object.entries(r.by || {})) if (b) links[platform] = `${platform}/${await linkCode(sourceOf(platform, b))}`;
        return ok({ ...r, links, ...extra });
      };
      for (const r of j.videos || []) {
        if (lower(r.title) === key) return withLinks(r);
        for (const [platform, b] of Object.entries(r.by || {})) {
          if (!b) continue;
          if (lower(b.id) === key || (key.length > 6 && lower(b.url).includes(key))) return withLinks(r);
          if (/^[a-z0-9]{6,12}$/.test(key) && (await linkCode(sourceOf(platform, b))) === key) return withLinks(r, { link_code: key, link_platform: platform });
        }
      }
      return fail(`Скетч «${text(id)}» не найден`);
    },
  },
  {
    name: "posts_feed", title: "Посты", scope: "read",
    description: "Лента готовых постов о роликах для Telegram (бекфил по всем скетчам): id, название, обложка, короткие ссылки по сетям, что ещё ждём. То, что читает постер.",
    input: { type: "object", properties: { limit: { type: "integer", description: "Сколько постов, новые сверху (по умолчанию 50)", default: 50 } } },
    run: async (ctx, input = {}) => {
      const j = await ctx.assets("/admin/posts.json");
      if (!j) return fail("В сборке сайта нет /admin/posts.json");
      const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 1000);
      return ok({ generated_at: j.generated_at, total: (j.posts || []).length, posts: (j.posts || []).slice(0, limit) });
    },
  },
  {
    name: "links_stats", title: "Переходы по коротким ссылкам", scope: "read",
    description: "Аналитика переходов по всем коротким ссылкам за период: итоги (переходы людей, разные люди, роботы), по дням, по часам, день недели × час (Вена), срезы по сетям, приложениям-источникам, странам, городам, устройствам, ОС, браузерам, операторам, языкам, меткам размещения, сайтам-источникам, самые кликаемые ссылки.",
    input: { type: "object", properties: { ...DAYS } },
    run: (ctx, input = {}) => ctx.callGo(`/api/stats?days=${clampDays(input.days)}`).then(fromGo),
  },
  {
    name: "links", title: "Короткие ссылки", scope: "read",
    description: "Все короткие ссылки с накопленным портретом каждой: куда ведёт, заметка, переходы сегодня, за 7 дней и всего, разных людей, главный источник и страна с долями, доля телефонов, последний переход. Поиск по подстроке имени, заметки или адреса.",
    input: { type: "object", properties: { q: { type: "string", description: "Подстрока имени, заметки или адреса" }, limit: { type: "integer", description: "Сколько ссылок отдать (по умолчанию все)" } } },
    run: async (ctx, input = {}) => {
      const r = await ctx.callGo("/api/links");
      if (!r.ok || !r.data?.links) return fail(workerProblem(r, GO_NAME), r.data);
      const q = lower(input.q);
      let links = q ? r.data.links.filter((l) => `${l.slug} ${l.note} ${l.url}`.toLowerCase().includes(q)) : r.data.links;
      const total = links.length;
      if (input.limit) links = links.slice(0, Math.max(1, Number(input.limit)));
      return ok({ generated_at: r.data.generated_at, total, links });
    },
  },
  {
    name: "link", title: "Одна ссылка", scope: "read",
    description: "Полная сводка одной короткой ссылки по имени (например tiktok/n23x885, telegram или amazon-k7mq): переходы, люди, роботы, первый и последний переход, по дням и часам, «жизнь» ссылки по часам после создания, срезы по источникам, страницам сайта, меткам, странам, городам, поясам, устройствам, моделям, браузерам, операторам, языкам, последние переходы по одному.",
    input: { type: "object", properties: { name: { type: "string", description: "Имя ссылки в базе: папка/код для ролика или своё имя" } }, required: ["name"] },
    run: (ctx, { name } = {}) => (NAME_RE.test(lower(name)) ? ctx.callGo(`/api/links/${lower(name)}`).then(fromGo) : Promise.resolve(fail("Имя ссылки — латиница, цифры, дефис и одна косая черта"))),
  },
  {
    name: "clicks", title: "Переходы по одному", scope: "read",
    description: "Лента отдельных переходов по коротким ссылкам, новые сверху, с фильтрами: имя ссылки, приложение-источник, страна, сеть, код человека, с какой даты. Без роботов, если не попросить.",
    input: { type: "object", properties: {
      slug: { type: "string", description: "Имя ссылки" }, app: { type: "string", description: "Приложение-источник: tiktok, instagram, telegram, youtube, web, direct…" },
      country: { type: "string", description: "Код страны, две буквы" }, platform: { type: "string", enum: ["tiktok", "youtube", "instagram", "pinterest"] },
      visitor: { type: "string", description: "Код человека на сутки" }, since: { type: "string", description: "ISO-дата, с которой показывать" },
      bots: { type: "boolean", description: "Включить роботов предпросмотра", default: false }, limit: { type: "integer", description: "До 1000, по умолчанию 200", default: 200 },
    } },
    run: (ctx, input = {}) => {
      const p = new URLSearchParams();
      for (const k of ["slug", "app", "country", "platform", "visitor", "since", "limit"]) if (input[k] != null && input[k] !== "") p.set(k, String(input[k]));
      if (input.bots) p.set("bots", "1");
      return ctx.callGo(`/api/clicks?${p}`).then(fromGo);
    },
  },
  {
    name: "links_backup", title: "Снимок ссылок", scope: "read",
    description: "Снимок всех коротких ссылок на момент сборки сайта (имя, адрес, заметка, источник, дата) — резервная копия для POST /api/import сокращателя.",
    input: { type: "object", properties: {} },
    run: async (ctx) => { const j = await ctx.assets("/admin/links.json"); return j ? ok(j) : fail("В сборке сайта нет /admin/links.json"); },
  },
  {
    name: "traffic", title: "Трафик", scope: "read",
    description: "Посещаемость сайта по дням из архива Cloudflare за период: сеть (все запросы, 100 %, с роботами: запросы, просмотры страниц, уникальные адреса, байты, угрозы, страны, коды ответов, браузеры) и люди (Web Analytics: визиты, просмотры, страницы, откуда пришли, страны, устройства, браузеры), итоги и сводки.",
    input: { type: "object", properties: { ...DAYS } },
    run: (ctx, input = {}) => ctx.callGo(`/api/traffic?days=${clampDays(input.days)}`).then(fromGo),
  },
  {
    name: "behavior", title: "Поведение на сайте", scope: "read",
    description: "Что люди делают на страницах сайта за период (свой маячок без куки): просмотры, загрузки, люди (код на сутки), среднее и медианное время на странице, доля долиставших до половины, нажатия; по дням; страницы; кнопки и ссылки (нажатий, людей, на человека, доля зрителей страницы); откуда пришли, страны, устройства, браузеры; последние люди.",
    input: { type: "object", properties: { ...DAYS } },
    run: (ctx, input = {}) => ctx.callGo(`/api/behavior?days=${clampDays(input.days)}`).then(fromGo),
  },
  {
    name: "visitor", title: "Один человек", scope: "read",
    description: "Все события одного человека по коду на сутки: загрузки страниц по порядку, время на каждой, глубина прокрутки, нажатия, откуда пришёл.",
    input: { type: "object", properties: { code: { type: "string", description: "Код человека (12 шестнадцатеричных знаков), как в разделе «Поведение»" } }, required: ["code"] },
    run: (ctx, { code } = {}) => (/^[a-f0-9]{8,16}$/.test(lower(code)) ? ctx.callGo(`/api/behavior/visitor/${lower(code)}`).then(fromGo) : Promise.resolve(fail("Код человека — от 8 до 16 шестнадцатеричных знаков"))),
  },
  {
    name: "youtube_analytics", title: "YouTube", scope: "read",
    description: "Закрытая аналитика канала YouTube из воркера лент: канал, по дням за 90 дней (просмотры, часы, средний просмотр, подписчики, лайки, комментарии, репосты), по видео за всё время с удержанием, за 28 дней — источники трафика, устройства, страны, возраст и пол, подписчики и нет, Shorts и видео, показы обложек и CTR.",
    input: { type: "object", properties: {} },
    run: (ctx) => ctx.callSocial("/youtube/analytics.json").then((r) => (r.ok && r.data ? ok(r.data) : r.status === 404 ? fail("YouTube ещё не подключён к воркеру лент") : fromSocial(r))),
  },
  {
    name: "telegram", title: "Telegram", scope: "read",
    description: "Канал Telegram из воркера лент (публичная веб-версия, без входа): подписчики сейчас и по дням, посты с датой, полным текстом, html с форматированием, просмотрами и ссылками — у каждой href, подпись, откуда (kind: text — из текста, preview — карточка под постом, button — инлайн-кнопка) и short: ведёт ли на daetotyoma.com (трекабельная). links=true — только посты, где есть ссылки не на daetotyoma.com: то, что менять на короткие. В ответе totals: постов всего, отдано, ссылок, нетрекабельных адресов.",
    input: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 1000, default: 50, description: "Сколько последних постов отдать" }, links: { type: "boolean", default: false, description: "Только посты с нетрекабельными ссылками" } } },
    run: (ctx, input = {}) => ctx.callSocial("/telegram/feed.json").then((r) => {
      if (!(r.ok && r.data)) return r.status === 404 ? fail("Telegram ещё не синхронизирован воркером лент (ночью или кнопкой «Обновить»)") : fromSocial(r);
      const all = r.data.posts || [];
      const untracked = (p) => (p.links || []).filter((l) => !l.short);
      const limit = Math.min(Math.max(Math.round(Number(input.limit) || 50), 1), 1000);
      const posts = (input.links ? all.filter((p) => untracked(p).length) : all).slice(0, limit);
      const totals = { posts: all.length, returned: posts.length, links: all.reduce((n, p) => n + (p.links || []).length, 0), untracked: new Set(all.flatMap((p) => untracked(p).map((l) => l.href))).size };
      return ok({ ...r.data, posts, totals });
    }),
    summary: (d) => `Постов ${d.totals.posts}, ссылок ${d.totals.links}, из них не на daetotyoma.com — ${d.totals.untracked}`,
  },
  {
    name: "instagram_account", title: "Аккаунт Instagram", scope: "read",
    description: "Аккаунт Instagram из воркера лент: подписчики сейчас и по дням, инсайты за 30 дней (охват, просмотры профиля, клики по ссылке в био, подписчики по дням) и демография подписчиков (возраст, пол, страны, города); метрики, которые Meta не отдала, — в errors.",
    input: { type: "object", properties: {} },
    run: async (ctx) => {
      const r = await ctx.callSocial("/instagram/feed.json");
      if (!r.ok || !r.data) return r.status === 404 ? fail("Instagram не подключён к воркеру лент") : fromSocial(r);
      const { fetched_at, user, account, history } = r.data;
      return ok({ fetched_at, user: user || null, account: account || null, history: history || [] });
    },
  },
  {
    name: "audience_snapshot", title: "Снимок TikTok Studio", scope: "read",
    description: "Ручной снимок аналитики TikTok Studio (у TikTok нет API для неё): просмотры, лайки, репосты, комментарии и просмотры профиля за 365 дней, пол, возраст и страны зрителей и подписчиков, источники трафика, дни публикаций. Дата снимка в поле source.",
    input: { type: "object", properties: {} },
    run: async (ctx) => { const j = await ctx.assets("/admin/audience.json"); return j ? ok(j) : fail("В сборке сайта нет /admin/audience.json"); },
  },
  // ---------- запись ----------
  {
    name: "create_link", title: "Сократить ссылку", scope: "write",
    description: "Найти или создать короткую ссылку на адрес: ролику — имя из сети и id (одно на ролик, существующая возвращается), чужому адресу — бренд и четыре знака или своё имя. Возвращает публичный адрес (short).",
    input: { type: "object", properties: { url: { type: "string", description: "Адрес ролика, товара, страницы" }, slug: { type: "string", description: "Своё имя (латиница, цифры, дефис), необязательно" }, note: { type: "string", description: "Заметка до 120 знаков" } }, required: ["url"] },
    run: (ctx, input = {}) => ctx.callGo("/api/links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: text(input.url), slug: text(input.slug) || undefined, note: text(input.note) || undefined }) }).then(fromGo),
    summary: (d, ctx) => {
      const shown = d.short ? d.short.replace(/^https?:\/\//, "").replace(/\/$/, "") : `${ctx.host}/${d.slug}`;
      if (d.existing) return `На этот адрес ссылка уже есть: ${shown} — используйте её. Нужна отдельная (другое место размещения)? Задайте ей своё имя.`;
      return `${d.updated ? "Обновлена" : "Создана"} ссылка ${shown}${d.canonical ? ` (основная на этот ролик — ${ctx.host}/${d.canonical})` : ""}`;
    },
  },
  {
    name: "sync_links", title: "Завести ссылки на все видео", scope: "write",
    description: "Бекфил: хешевое имя каждому ролику из лент TikTok, YouTube, Instagram и Pinterest, у которого его ещё нет; старые имена из названий без переходов удаляются. Возвращает, сколько создано, обновлено, заменено и удалено.",
    input: { type: "object", properties: {} },
    run: (ctx) => ctx.callGo("/api/sync", { method: "POST" }).then(fromGo),
    summary: (d) => {
      const dead = Object.entries(d.feeds || {}).filter(([, okk]) => !okk).map(([p]) => p);
      return `Роликов в лентах: ${d.videos}; создано ссылок: ${d.created}, обновлено: ${d.updated}${d.renamed ? `, старых имён заменено: ${d.renamed}` : ""}${d.removed ? `, старых имён без переходов удалено: ${d.removed}` : ""}${dead.length ? `; нет ленты: ${dead.join(", ")}` : ""}`;
    },
  },
  {
    name: "refresh", title: "Обновить ленты и пересобрать сайт", scope: "write",
    description: "Синхронизировать одну сеть или все (tiktok, youtube, instagram, pinterest, all) у воркера лент и запустить пересборку сайта; обычно 1–3 минуты.",
    input: { type: "object", properties: { platform: { type: "string", enum: ["all", "tiktok", "youtube", "instagram", "pinterest"], default: "all" } } },
    run: (ctx, input = {}) => ctx.callSocial("/refresh", { method: "POST", body: new URLSearchParams({ platform: text(input.platform) || "all" }) }).then((r) => (r.ok ? ok(r.data || { message: "Готово" }) : fromSocial(r))),
    summary: (d) => d?.message || "Готово",
  },
  {
    name: "traffic_sync", title: "Собрать архив посещаемости сейчас", scope: "write",
    description: "Забрать у Cloudflare статистику сайта в архив (сеть и Web Analytics), не дожидаясь ночного сбора: обычно последние 3 дня; backfill — перечитать всё окно, которое хранит Cloudflare (Web Analytics до 30 дней, сеть до года), например после смены CF_SITE_TAG. Ответ содержит warning, если Web Analytics не отдал ни одного дня.",
    input: { type: "object", properties: { backfill: { type: "boolean", default: false, description: "Перечитать всё окно, которое хранит Cloudflare: Web Analytics до 30 дней, сеть до года" } } },
    run: async (ctx, input = {}) => {
      const r = await ctx.callGo(`/api/traffic/sync${input.backfill ? "?backfill=1" : ""}`, { method: "POST" });
      if (r.data?.at) return ok(r.data); // сбор прошёл (возможно, с ошибкой одного источника — это тоже результат)
      return fromGo(r);
    },
    summary: (d) => `${d.ok ? `Собрано${d.backfill ? " за всё окно" : ""}: сеть — ${d.zone ?? 0} дн., Web Analytics — ${d.rum ?? 0} дн., записано дней: ${d.days}` : `Собрано с ошибкой: ${d.error || "неизвестно"}; записано дней: ${d.days}`}${d.warning ? ` — внимание: ${d.warning}` : ""}`,
  },
  {
    name: "delete_link", title: "Удалить ссылку", scope: "admin",
    description: "Удалить короткую ссылку вместе с её статистикой. Только кнопка админки: агентам недоступно.",
    input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    run: (ctx, { name } = {}) => (NAME_RE.test(lower(name)) ? ctx.callGo(`/api/links/${lower(name)}`, { method: "DELETE" }).then(fromGo) : Promise.resolve(fail("Имя ссылки — латиница, цифры, дефис и одна косая черта"))),
    summary: (d, ctx) => `Удалена ссылка ${ctx.host}/${d.deleted} вместе с её статистикой`,
  },
];

// ---------- ресурсы и промпты MCP (functions/mcp.js). Документы попадают в сборку сайта как /admin/docs.json (src/pages/admin/docs.json.ts)
// и в этом же порядке рендерятся на /developers/ (src/pages/developers.astro): markdown — единственный источник, страница — зеркало ----------
export const RESOURCES = [
  { uri: "docs://analytics", name: "analytics", key: "analytics", file: "docs/ANALYTICS.md", mimeType: "text/markdown", title: "Аналитика: что меряем, где смотреть, что ещё можно вытащить",
    description: "Все источники цифр и где они в админке, свой маячок поведения (события, визиты, цели, досмотр роликов), архив Cloudflare, что осталось добрать и что вытащить нельзя, как читать цифры (люди — код на сутки)." },
  { uri: "docs://admin", name: "admin", key: "admin", file: "docs/ADMIN.md", mimeType: "text/markdown", title: "Админка и реестр команд",
    description: "Разделы и подразделы админки с их командами, реестр команд и три его представления (страница, /admin/api/, MCP), данные сборки под /admin/, как добавить команду или страницу." },
  { uri: "docs://feeds", name: "feeds", key: "feeds", file: "docs/FEEDS.md", mimeType: "text/markdown", title: "Ленты соцсетей",
    description: "Откуда берутся данные сетей (воркер social → сборка → страницы), что в ленте каждой сети, история подписчиков и просмотров, инсайты Instagram, Telegram без входа, форматы файлов." },
  { uri: "docs://announce", name: "announce", key: "announce", file: "docs/ANNOUNCE.md", mimeType: "text/markdown", title: "Склейка копий скетча и лента постов",
    description: "Правило, по которому ролики из разных сетей считаются одним скетчем (так считают videos, video и posts_feed), имена коротких ссылок, лента постов о новых роликах." },
  { uri: "docs://mcp", name: "mcp", key: "mcp", file: "docs/MCP.md", mimeType: "text/markdown", title: "Этот MCP-сервер",
    description: "Как подключиться, права токенов, где список инструментов, ресурсов и промптов, что спросить у агента, ограничения и приватность." },
  { uri: "docs://golinks", name: "golinks", key: "golinks", file: "workers/go/README.md", mimeType: "text/markdown", title: "Короткие ссылки go.daetotyoma.com",
    description: "Сервис коротких ссылок: что происходит при переходе и что о нём записывается, одна ссылка на одно видео и имена ссылок, API для ботов с примерами, архив посещаемости и события маячка (так считают links, link, clicks, traffic, behavior)." },
  { uri: "docs://social", name: "social", key: "social", file: "workers/social/README.md", mimeType: "text/markdown", title: "Воркер лент social.daetotyoma.com",
    description: "Как подключены сети и откуда ленты: адреса воркера, расписание синхронизаций и проверки свежих роликов, что отдаёт каждая сеть, история подписчиков, Telegram без входа." },
];

const n = (v, d) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x) : d; };
export const PROMPTS = [
  {
    name: "weekly_report", title: "Недельный отчёт маркетолога",
    description: "Сводка за период по всем источникам: что выросло и что просело, лучшие кнопки и ролики на сайте, воронка площадки → сайт → цели, три рекомендации.",
    arguments: [{ name: "days", description: "Период в днях (по умолчанию 7)", required: false }],
    text: (a = {}) => { const d = n(a.days, 7); return `Ты — маркетолог Тёмы (@da_eto_tyoma, комедийные скетчи; сайт daetotyoma.com). Собери отчёт за последние ${d} дн. по данным инструментов этого сервера, ничего не выдумывая: цифры только из ответов, если данных нет — так и скажи.
Порядок: 1) overview — состояние лент и сводка сборки (ролики и подписчики по сетям, топ коротких видео на «Контенте»); 2) behavior days=${d} и days=${d * 2} — визиты, отказы, время, цели и конверсии, люди по коротким ссылкам, лучшие кнопки, досмотр роликов на сайте, битые адреса; 3) links_stats days=${d} — переходы по коротким ссылкам, откуда и из каких стран; 4) traffic days=${d} — посещаемость по Cloudflare; 5) youtube_analytics, instagram_account, telegram — подписчики и их рост (history по дням), охват, клики по ссылке в био; 6) videos limit=10 — самые популярные скетчи.
Сравни период с предыдущим такой же длины (для поведения — разница между days=${d * 2} и days=${d}; для сетей — история по дням). Помни: «людей» — код на сутки, суммы по дням; визит — просмотры одного человека с паузой до 30 минут; конверсия цели — доля людей периода.
Формат ответа: короткий текст по-русски для Telegram (до 25 строк): что выросло, что просело, лучшие кнопки и ролики на сайте, воронка площадки → сайт → цели (клики по ссылке в био Instagram против просмотров из приложения Instagram; люди по коротким ссылкам и доля дошедших до цели), три конкретных рекомендации на следующую неделю.`; },
  },
  {
    name: "video_review", title: "Разбор ролика",
    description: "Один скетч по всем сетям: цифры и копии, переходы по его коротким ссылкам, досмотр на сайте, сравнение с похожими.",
    arguments: [{ name: "video", description: "Код короткой ссылки (n23x885), id ролика или точное название", required: true }],
    text: (a = {}) => { const v = String(a.video || "").trim() || "…"; return `Разбери скетч «${v}» по данным инструментов этого сервера, ничего не выдумывая.
Порядок: 1) video id="${v}" — цифры по сетям (просмотры, лайки, комментарии, репосты, ER), копии, хештеги, даты и имена коротких ссылок (поле links); 2) link name=<каждое имя из links> — переходы, откуда и из каких стран, «жизнь» ссылки по часам; 3) behavior days=90 — в блоке videos найди ключ «сеть:id» этого ролика: запуски и досмотр на сайте; 4) videos q=<главный хештег ролика> limit=20 — похожие скетчи, чтобы сравнить с медианой.
Ответ по-русски: где ролик сильнее и где слабее по сетям, как его досматривают, откуда приходят, что повторить в следующих скетчах и что не сработало.`; },
  },
  {
    name: "telegram_relink", title: "Трекабельные ссылки в Telegram",
    description: "Найти в постах канала ссылки не на daetotyoma.com, завести на каждую короткую ссылку и собрать для Тёмы таблицу замен и тексты постов с новыми адресами.",
    arguments: [{ name: "limit", description: "Сколько последних постов проверить (по умолчанию 200)", required: false }],
    text: (a = {}) => { const l = n(a.limit, 200); return `Ты — маркетолог Тёмы (@da_eto_tyoma, сайт daetotyoma.com; короткие ссылки живут на поддоменах daetotyoma.com и считают переходы). Задача: все ссылки в постах канала Telegram должны стать трекабельными.
Порядок: 1) telegram links=true limit=${l} — посты, где есть ссылки не на daetotyoma.com (у каждой ссылки href, подпись, kind: text/preview/button, short). 2) На каждый уникальный href со short=false заведи короткую ссылку: create_link url=<href> note="Telegram, пост <id>" — одна на адрес, повторно вызывать не нужно (существующая возвращается). Упоминания @имя и адреса t.me не трогай. 3) Собери таблицу: пост (url) · где ссылка (подпись, кнопка или превью) · старый адрес · короткий адрес. 4) Для каждого поста дай готовый текст с заменёнными ссылками; форматирование — по полю html поста.
Редактировать посты в Telegram ты не можешь: таблицу и тексты Тёма вставит руками. Ничего не выдумывай; если create_link вернул ошибку — покажи её как есть.`; },
  },
];

export const command = (name) => COMMANDS.find((c) => c.name === name) || null;

/** Выполнить команду: всегда { ok, data, error, summary }, исключения — тоже в error. */
export async function run(name, ctx, input = {}) {
  const c = command(name);
  if (!c) return { ok: false, error: `Нет команды ${name}`, data: null };
  try {
    const r = await c.run(ctx, input || {});
    return { ...r, summary: r.ok && c.summary ? c.summary(r.data, ctx) : r.error || "" };
  } catch (err) {
    return { ok: false, error: `${c.title}: ${err?.message || err}`, data: null, summary: "" };
  }
}
