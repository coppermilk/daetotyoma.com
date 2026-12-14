// Команды реестра — состояние: ленты сетей, подключения, версии проектов, входящие. Реестр и правила — ../commands.mjs.
import * as z from "zod";
import { socialUrl, goUrl, workerProblem, workerTransport, GO_NAME, SOCIAL_NAME } from "../html.mjs";
import { summarize as summarizeVersions } from "../versions.mjs";
import { connectionsModel, CONN_RULES, loginUrl } from "../../../shared/connections.mjs";
import { ok, fail, fromGo, text, lower, clientHeaders, growthOf, NET_NAMES, upstreamCommit, hintOf } from "./core.mjs";
import { workerFailed } from "./errors.mjs";

export const commands = [
  // ---------- главное: фиды, рост, аудитория, сайт ----------
  {
    name: "feeds",
    title: "Фиды",
    scope: "read",
    ui: { page: "settings.connections.sources" },
    brief:
      "Все фиды системы с адресами и цепочками «откуда берётся»: сети, что идёт по расписанию, что сборка сайта отдаёт наружу.",
    description:
      "Все фиды системы с адресами и цепочками «откуда берётся». networks — фиды соцсетей: подключена ли сеть и что сказал воркер при последней синхронизации (живое), первоисточник (origin) и JSON воркера, что лежит в последней сборке сайта (элементы, подписчики, просмотры; у Telegram — ссылки постов и сколько из них не трекабельные), приросты по истории. sources — что идёт по расписанию: проверка свежих роликов, ночная синхронизация, архив посещаемости Cloudflare с его статусом. outputs — что сборка сайта отдаёт наружу (посты для постера, бэкап ссылок, ролики, медиакит, llms.txt, карта сайта…): адрес, из чего, для кого, сколько в ней. Начало любого разговора о данных.",
    schema: z.object({}),
    run: async (ctx) => {
      const [statuses, data, traffic, log] = await Promise.all([
        ctx.fetchJson(`${ctx.social}/status`),
        ctx.assets("/admin/data.json"),
        ctx.callGo("/api/traffic?days=1"),
        ctx.fetchJson(`${ctx.social}/log.json?days=7&limit=300`),
      ]);
      const nets = data?.nets?.length ? data.nets : Object.keys(NET_NAMES).map((id) => ({ id, name: NET_NAMES[id] }));
      const networks = nets.map((n) => {
        const st = statuses?.[n.id] || null;
        return {
          id: n.id,
          name: n.name,
          connected: !!st?.ok,
          status: st,
          origin: n.origin ?? null,
          feed_url: `${ctx.social}/${n.id}/feed.json`,
          built_file: `src/data/${n.id}.json`,
          login_url: n.id === "telegram" ? null : loginUrl(n.id), // Telegram без входа
          built_from: n.at ?? null,
          summary: n.summary ?? null,
          links: n.links ?? null,
          warning: st?.warning ?? null,
          ms: st?.ms ?? null, // предупреждение последней синхронизации (например, insights Instagram) и её длительность
          scopes: st?.scopes ?? null,
          hint: hintOf(n.id, st), // права токена и подсказка словами, что делать (например, «(#10)» → войти заново)
          monthly_views: n.monthly_views ?? null,
          analytics: n.analytics ?? null, // Pinterest: показы профиля за 30 дней и итог аналитики пинов
          followers: n.followers ?? null,
          growth7: growthOf(n.history, 7),
          growth30: growthOf(n.history, 30),
          views_total: n.views_total ?? null,
          views_growth7: growthOf(n.history, 7, "v"),
          views_growth30: growthOf(n.history, 30, "v"),
          history_points: (n.history || []).length,
          history_since: n.history?.[0]?.d ?? null,
        };
      });
      // Последний ночной прогон — самая свежая отметка синхронизации по крону среди сетей
      const nightly =
        Object.values(statuses || {})
          .map((s) => (s && s.source === "daily" && s.at ? s.at : null))
          .filter(Boolean)
          .sort()
          .pop() ?? null;
      // Статус сети хранит только последнюю синхронизацию: если после ночного прогона жали «Обновить», ночной отметки уже нет
      const lastAny =
        Object.values(statuses || {})
          .filter((s) => s && s.at && s.source)
          .sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null;
      const t = traffic.ok && traffic.data && !traffic.data.error ? traffic.data : null;
      const sources = [
        {
          id: "fresh",
          name: "Свежие ролики",
          schedule: "пн и чт 17:00–18:00 (Вена) каждые 5 минут и ещё 3 часа после, плюс раз в час",
          chain:
            "воркер social опрашивает TikTok, YouTube и Instagram → новый ролик → синхронизация и пересборка сайта",
          last: statuses?.fresh ?? null,
          url: `${ctx.social}/status`,
          page: "/admin/settings/connections/sources/",
        },
        {
          id: "nightly",
          name: "Ночная синхронизация сетей",
          schedule: "03:00 UTC TikTok, Instagram, Telegram · 03:10 Pinterest · 03:20 YouTube, затем пересборка сайта",
          chain: "воркер social → фиды сетей и история подписчиков → deploy hook → сборка сайта → src/data/*.json",
          last: nightly,
          last_any: lastAny ? { at: lastAny.at, source: lastAny.source } : null,
          url: `${ctx.social}/status`,
          page: "/admin/settings/connections/sources/",
        },
        {
          id: "traffic",
          name: "Архив посещаемости Cloudflare",
          schedule: "каждую ночь в 02:30 (Вена) и по кнопке",
          chain: "Cloudflare GraphQL Analytics (сеть и Web Analytics) → воркер go, база D1 → /api/traffic",
          status: t?.status ?? null,
          archive: t?.archive ?? null,
          configured: t?.configured ?? null,
          error: t ? null : workerProblem(traffic, GO_NAME),
          url: "/admin/api/traffic",
          page: "/admin/analytics/site/",
        },
      ];
      // Сводка журнала синхронизаций за 7 дней (команда feeds_log и «Настройки» → «Состояние», журнал — подробно): чтобы сбой был виден сразу
      const events = log?.events ?? [];
      const errs = events.filter((e) => !e.ok);
      // Ошибка «открыта», пока после неё у того же источника не было удачной синхронизации: тревога гаснет сама, когда причина ушла
      // (события — новые сверху). open_errors — сколько источников сломано сейчас, last_error.resolved — устранена ли последняя.
      const fixed = (e) => events.some((x) => x.ok && x.platform === e.platform && x.at > e.at);
      const open = errs.filter((e) => !fixed(e));
      const log_summary = log
        ? {
            days: 7,
            events: events.length,
            errors: errs.length,
            open_errors: new Set(open.map((e) => e.platform)).size,
            warnings: events.filter((e) => e.ok && e.warning).length,
            last_error: errs[0] ? { ...errs[0], resolved: fixed(errs[0]) } : null,
            open: open[0] ?? null,
          }
        : null;
      return ok({
        worker_alive: !!statuses,
        built_at: data?.builtAt ?? null,
        fresh: statuses?.fresh ?? null,
        refresh: statuses?.refresh ?? null,
        networks,
        sources,
        outputs: data?.outputs ?? [],
        log_summary,
      });
    },
  },
  {
    name: "feeds_log",
    title: "Журнал синхронизаций",
    scope: "read",
    ui: { page: "settings.status" },
    brief: "Журнал воркера фидов: каждая синхронизация сети с итогом, временем и ошибкой — что ломалось и когда.",
    description:
      "Что ломалось и когда: журнал воркера фидов — каждая синхронизация сети (ночная, кнопка «Обновить», при входе, по свежему ролику) с итогом, временем, числом элементов, ошибкой или предупреждением (например, «insights: просмотров нет ни у одного ролика» у Instagram — тогда фид не перезаписан и остался прошлый), проверки свежих роликов, когда что-то нашлось или сломалось, и пересборки сайта; плюс последняя отметка архива посещаемости Cloudflare из воркера go. Новые сверху. Смотреть сюда, когда на сайте пропали ролики какой-то сети или просели цифры.",
    schema: z.object({
      days: z.int().describe("За сколько последних дней (по умолчанию 7, до 90)").default(7),
      platform: z
        .enum(["tiktok", "youtube", "instagram", "pinterest", "telegram", "fresh", "deploy", "traffic", "autocomment"])
        .describe(
          "Только одна сеть или вид события (fresh — свежие ролики, deploy — пересборка, traffic — архив посещаемости, autocomment — автокомментарий канала под новым роликом: опубликовано, пробный режим или пропуск и почему)",
        )
        .optional(),
      limit: z.int().describe("Сколько событий отдать (по умолчанию 100, до 300)").default(100),
    }),
    run: async (ctx, input = {}) => {
      const days = Math.min(Math.max(Number(input.days) || 7, 1), 90),
        limit = Math.min(Math.max(Number(input.limit) || 100, 1), 300);
      const q = new URLSearchParams({ days: String(days), limit: String(limit) });
      if (input.platform && input.platform !== "traffic") q.set("platform", input.platform);
      const [log, traffic] = await Promise.all([
        ctx.fetchJson(`${ctx.social}/log.json?${q}`),
        !input.platform || input.platform === "traffic" ? ctx.callGo("/api/traffic?days=1") : null,
      ]);
      if (!log) return fail(`${SOCIAL_NAME}: не ответил или ещё без /log.json`);
      const events = input.platform === "traffic" ? [] : [...(log.events || [])];
      const t = traffic?.ok && traffic.data && !traffic.data.error ? traffic.data.status : null;
      if (t?.at)
        events.push({
          at: t.at,
          platform: "traffic",
          source: "archive",
          ok: !!t.ok && !t.error,
          items: (t.zone ?? 0) + (t.rum ?? 0),
          ...(t.error ? { error: t.error } : {}),
          // the warning of a sync is a refusal with a code; the edge has put its phrase into `error` (an older status: a string)
          ...(t.warning ? { warning: t.warning?.error ?? t.warning } : {}),
        });
      events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
      return ok({
        generated_at: log.generated_at ?? new Date().toISOString(),
        days,
        platform: input.platform ?? null,
        count: events.length,
        errors: events.filter((e) => !e.ok).length,
        warnings: events.filter((e) => e.ok && e.warning).length,
        events: events.slice(0, limit),
      });
    },
    summary: (d) => `${d.count} событий за ${d.days} дн., ошибок ${d.errors}, предупреждений ${d.warnings}`,
  },
  {
    name: "connections",
    title: "Подключения",
    scope: "read",
    ui: { page: "settings.connections" },
    brief:
      "Подключения сетей одним списком: состояние, последняя удачная синхронизация, когда войти заново, что сломалось.",
    description: `Все внешние приложения одним списком (просьба Тёмы №275): подключена ли сеть, последняя удачная синхронизация, когда войти заново (relogin_by; null — срок неизвестен, never — токен не истекает) и что сломалось. state: ok · soon (до срока входа ≤ ${CONN_RULES.soonDays} дн.) · expired · failing (синхронизация с ошибкой или её не было ${CONN_RULES.staleHours} ч) · off (вход не выполнен) · planned (сеть ещё не подключали: Threads, Bluesky, X, Google Диск). alert — задача Тёме, которую ставит крон воркера go (одна на сбой, по ref). Данные — /status и журнал воркера social.`,
    schema: z.object({}),
    run: async (ctx) => {
      const [statuses, log] = await Promise.all([
        ctx.fetchJson(`${ctx.social}/status`),
        ctx.fetchJson(`${ctx.social}/log.json?days=90&limit=300`),
      ]);
      if (!statuses) return fail(`${SOCIAL_NAME}: не ответил — состояние подключений неизвестно`);
      const m = connectionsModel(statuses, log);
      return ok({
        generated_at: new Date().toISOString(),
        ...m,
        rows: m.rows.map((r) => ({ ...r, login_url: r.login ? loginUrl(r.id) : null })),
      });
    },
    summary: (d) =>
      `подключено ${d.connected}, срок известен у ${d.known_deadline}; ${Object.entries(d.counts)
        .map(([k, n]) => `${k} ${n}`)
        .join(", ")}`,
  },
  {
    name: "versions",
    title: "Версии",
    scope: "read",
    ui: { page: "settings.status" },
    brief:
      "Какая версия где стоит и прошёл ли последний деплой: сайт, воркеры, NAS, Windows — опрос заново при каждом вызове.",
    description:
      "Какая версия где стоит и прошёл ли последний деплой — по всем проектам из data/projects.json: сайт и воркеры опрашиваются живьём (/version.json: коммит, ветка, время сборки), NAS и Windows (minion2) присылают отчёты сами (deploy, rollback, heartbeat, start, error) — последний отчёт, последний деплой с итогом, устарел ли (нет отчётов дольше heartbeat_hours), расходится ли живая версия с отчётной. Это и есть «запросить актуальную информацию»: каждый вызов опрашивает заново.",
    schema: z.object({}),
    run: async (ctx) => {
      const data = await ctx.assets("/admin/data.json");
      const projects = data?.projects || [];
      const repos = [...new Set(projects.map((p) => p.repo).filter(Boolean))];
      const [r, ups, ...lives] = await Promise.all([
        ctx.callGo("/api/versions"),
        Promise.all(
          repos.map((repo) =>
            upstreamCommit(repo, "main", ctx.env.GITHUB_TOKEN || "", ctx.callGo).then((u) => [repo, u]),
          ),
        ),
        ...projects.filter((p) => p.live).map((p) => ctx.fetchJson(p.live).then((j) => [p.id, j])),
      ]);
      if (!r.ok) return workerFailed("go", r, r.data);
      // report_key: задан ли в Pages секрет VERSIONS_KEY — без него отчёты NAS и Windows отвергаются (401), и страница должна сказать это прямо
      return ok({
        ...summarizeVersions(
          projects,
          r.data?.projects || [],
          Object.fromEntries(lives.filter(([, j]) => j)),
          Date.now(),
          Object.fromEntries(ups.filter(([, u]) => u)),
        ),
        report_key: !!ctx.env.VERSIONS_KEY,
        // transport: how the site reaches each worker right now — over the service binding or to the public address with the password
        transport: {
          go: workerTransport(ctx.env, goUrl(ctx.env)),
          social: workerTransport(ctx.env, socialUrl(ctx.env)),
        },
      });
    },
    summary: (d) =>
      d.problems.length
        ? `${d.total} проектов, с вопросами: ${d.problems.map((p) => `${p.name} — ${p.note}`).join("; ")}`
        : `${d.total} проектов в порядке`,
  },
  {
    name: "version_history",
    title: "История версий проекта",
    scope: "read",
    ui: { page: "settings.status" },
    brief: "Отчёты одного проекта по порядку, новые сверху: деплои, откаты, heartbeat, запуски.",
    description:
      "Отчёты одного проекта по порядку, новые сверху: деплои, откаты, heartbeat, запуски — с коммитом, образом, сообщением и подробностями (например, какие контейнеры были нездоровы). До 50 последних.",
    schema: z.object({
      project: z.string().describe("id проекта из data/projects.json (например minion2-nas)"),
      limit: z.int().describe("Сколько записей (по умолчанию 20, до 50)").default(20),
    }),
    run: async (ctx, input = {}) => {
      const project = text(input.project).toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(project))
        return fail("project: буквы, цифры, точка, дефис, до 40 символов");
      const r = await ctx.callGo(
        `/api/versions/${project}?limit=${Math.min(Math.max(Number(input.limit) || 20, 1), 50)}`,
      );
      return r.ok ? ok(r.data) : workerFailed("go", r, r.data);
    },
    summary: (d) => `${d.history?.length ?? 0} записей`,
  },
  {
    name: "version_report",
    title: "Сообщить версию проекта",
    scope: "write",
    ui: { caller: "machine" },
    brief: "Записать отчёт о состоянии проекта (deploy, rollback, heartbeat и др.) — так о себе сообщают машины.",
    description:
      "Записать отчёт о состоянии проекта (так NAS и Windows из minion2 сообщают о себе после деплоя, отката и раз в день): project — id из data/projects.json или новый, event — deploy, rollback, heartbeat, start, stop, error, heal (контейнеры упали и подняты заново); ok; commit (sha), prev_commit, image, version, branch, message (одной строкой — что сделал скрипт), details (любой JSON: контейнеры, причина), started_at, finished_at. Снаружи — PUT /admin/versions/<project> с ключом X-Board-Key.",
    schema: z.object({
      project: z.string(),
      host: z.string().optional(),
      event: z.enum(["deploy", "rollback", "heartbeat", "start", "stop", "error", "heal"]).default("heartbeat"),
      ok: z.boolean().optional(),
      commit: z.string().optional(),
      prev_commit: z.string().optional(),
      image: z.string().optional(),
      version: z.string().optional(),
      branch: z.string().optional(),
      message: z.string().optional(),
      details: z.any().optional(),
      started_at: z.string().optional(),
      finished_at: z.string().optional(),
    }),
    run: async (ctx, input = {}) => {
      const project = text(input.project).toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(project))
        return fail("project: буквы, цифры, точка, дефис, до 40 символов (например minion2-nas)");
      const r = await ctx.callGo(`/api/versions/${project}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
        body: JSON.stringify({ ...input, project }),
      });
      return r.ok && r.data?.report
        ? ok({ ...r.data, code: r.status })
        : fail(r.data?.error || workerProblem(r, GO_NAME), r.data);
    },
    summary: (d) =>
      `Записано: ${d.report.project} · ${d.report.event}${d.report.commit ? ` · ${String(d.report.commit).slice(0, 7)}` : ""}${d.report.ok ? "" : " · не удался"}`,
  },
  {
    name: "inbox",
    title: "Входящие с машин",
    scope: "read",
    brief: "Сообщения машин (NAS) сайту: без kind — виды с последним сообщением каждого, с kind — история вида.",
    description:
      "Сообщения, которые машины (NAS) шлют сайту по общему каналу: контейнер кладёт <вид>.json в свою папку outbox, nas-update пересылает файл, когда меняется его смысл. Без kind — все разрешённые виды (kind, about, сколько хранится) с последним сообщением каждого; с kind — история вида, новые сверху (project, host, body — содержимое файла, sent_at, received_at). Новый вид — PR в сайт (INBOX_KINDS в workers/go/src/inbox.mjs).",
    schema: z.object({
      kind: z.string().describe("вид сообщения, например tgedit-report").optional(),
      limit: z.int().describe("Сколько последних (по умолчанию 20)").default(20),
    }),
    run: async (ctx, input = {}) => {
      const kind = lower(input.kind);
      if (kind && !/^[a-z0-9-]{1,32}$/.test(kind))
        return fail("kind: строчные латинские буквы, цифры и дефис, до 32 знаков");
      return fromGo(
        await ctx.callGo(
          kind ? `/api/inbox/${kind}?limit=${Math.min(Math.max(Number(input.limit) || 20, 1), 50)}` : "/api/inbox",
        ),
      );
    },
    summary: (d) =>
      d.kinds
        ? d.kinds
            .map((k) => `${k.kind}: ${k.latest ? `последнее ${k.latest.received_at}` : "ещё не приходило"}`)
            .join("; ")
        : `${d.kind}: ${d.history?.length ?? 0} сообщений`,
  },
  {
    name: "inbox_report",
    title: "Сообщение с машины",
    scope: "write",
    ui: { caller: "machine" },
    brief: "Записать сообщение во входящие сайта: project, kind, body — так пишут машины.",
    description:
      "Записать сообщение во входящие сайта: project — откуда (id проекта, например minion2-nas), kind — вид из разрешённых (команда inbox), body — объект JSON с v: 1 (содержимое файла <вид>.json), host, sent_at. Неизвестный вид — отказ 422. Снаружи — PUT /admin/versions/<project>/<вид> с ключом X-Board-Key (так шлёт nas-update).",
    schema: z.object({
      project: z.string(),
      kind: z.string(),
      body: z.record(z.string(), z.any()),
      host: z.string().optional(),
      sent_at: z.string().optional(),
    }),
    run: async (ctx, input = {}) => {
      const project = lower(input.project),
        kind = lower(input.kind);
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(project))
        return fail("project: буквы, цифры, точка, дефис, до 40 символов (например minion2-nas)", { code: 400 });
      if (!/^[a-z0-9-]{1,32}$/.test(kind))
        return fail("kind: строчные латинские буквы, цифры и дефис, до 32 знаков", { code: 400 });
      // отправитель — только по ключу входа (ctx.actor), не из тела: иначе токен роли записал бы письмо за IFTTT
      const sender = ctx.actor === "ifttt" ? "ifttt" : "machine";
      const r = await ctx.callGo(`/api/inbox/${project}/${kind}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Inbox-Sender": sender, ...clientHeaders(ctx) },
        body: JSON.stringify({ body: input.body, host: input.host, sent_at: input.sent_at }),
      });
      return r.ok && r.data?.message
        ? ok({ ...r.data, code: r.status })
        : fail(r.data?.error || workerProblem(r, GO_NAME), { ...(r.data || {}), code: r.status || 502 });
    },
    summary: (d) => `Принято: ${d.message.project} · ${d.message.kind} · ${d.message.size} знаков`,
  },
];
