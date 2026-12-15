// Registry commands — state: network feeds, connections, project versions, inbox. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { socialUrl, goUrl, workerProblem, workerTransport, GO_NAME } from "../html.mjs";
import { summarize as summarizeVersions } from "../versions.mjs";
import { connectionsModel, CONN_RULES, loginUrl } from "../../../shared/connections.mjs";
import { ok, fromGo, text, lower, clientHeaders, growthOf, NET_NAMES, upstreamCommit, hintOf } from "./core.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";
import { t, adminLocale } from "../../../shared/phrases/admin.mjs";
import { spoken } from "../../../shared/phrases/refusals.mjs";

export const commands = [
  // ---------- main: feeds, growth, audience, site ----------
  {
    name: "feeds",
    scope: "read",
    ui: { page: "settings.connections.sources" },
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
          login_url: n.id === "telegram" ? null : loginUrl(n.id), // Telegram has no sign-in
          built_from: n.at ?? null,
          summary: n.summary ?? null,
          links: n.links ?? null,
          warning: st?.warning ?? null,
          ms: st?.ms ?? null, // the warning of the last sync (e.g. Instagram insights) and its duration
          scopes: st?.scopes ?? null,
          hint: hintOf(n.id, st), // token rights and a hint in words what to do (e.g. «(#10)» → sign in again)
          monthly_views: n.monthly_views ?? null,
          analytics: n.analytics ?? null, // Pinterest: profile impressions over 30 days and the pin analytics total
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
      // The last nightly run — the freshest cron sync mark among the networks
      const nightly =
        Object.values(statuses || {})
          .map((s) => (s && s.source === "daily" && s.at ? s.at : null))
          .filter(Boolean)
          .sort()
          .pop() ?? null;
      // A network status keeps only the last sync: if «Refresh» was pressed after the nightly run, the nightly mark is gone
      const lastAny =
        Object.values(statuses || {})
          .filter((s) => s && s.at && s.source)
          .sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null;
      const tr = traffic.ok && traffic.data && !traffic.data.error ? traffic.data : null;
      const sources = [
        {
          id: "fresh",
          name: t("registry.feeds.freshName"),
          schedule: t("registry.feeds.freshSchedule"),
          chain: t("registry.feeds.freshChain"),
          last: statuses?.fresh ?? null,
          url: `${ctx.social}/status`,
          page: "/admin/settings/connections/sources/",
        },
        {
          id: "nightly",
          name: t("registry.feeds.nightlyName"),
          schedule: t("registry.feeds.nightlySchedule"),
          chain: t("registry.feeds.nightlyChain"),
          last: nightly,
          last_any: lastAny ? { at: lastAny.at, source: lastAny.source } : null,
          url: `${ctx.social}/status`,
          page: "/admin/settings/connections/sources/",
        },
        {
          id: "traffic",
          name: t("registry.feeds.trafficName"),
          schedule: t("registry.feeds.trafficSchedule"),
          chain: t("registry.feeds.trafficChain"),
          status: tr?.status ?? null,
          archive: tr?.archive ?? null,
          configured: tr?.configured ?? null,
          error: tr ? null : workerProblem(traffic, GO_NAME),
          url: "/admin/api/traffic",
          page: "/admin/analytics/site/",
        },
      ];
      // Summary of the sync log over 7 days (command feeds_log and Settings → Status, the log in detail): so a failure is visible at once
      const events = log?.events ?? [];
      const errs = events.filter((e) => !e.ok);
      // An error is «open» until the same source had a successful sync after it: the alert goes out by itself when the cause is gone
      // (events — newest first). open_errors — how many sources are broken now, last_error.resolved — whether the last one is fixed.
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
    scope: "read",
    ui: { page: "settings.status" },
    schema: z.object({
      days: z.int().describe(t("fields.feeds_log.days")).default(7),
      platform: z
        .enum(["tiktok", "youtube", "instagram", "pinterest", "telegram", "fresh", "deploy", "traffic", "autocomment"])
        .describe(t("fields.feeds_log.platform"))
        .optional(),
      limit: z.int().describe(t("fields.feeds_log.limit")).default(100),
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
      if (!log) return problem("social_log_missing");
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
    summary: (d) =>
      t("registry.feeds_log.summary", { count: d.count, days: d.days, errors: d.errors, warnings: d.warnings }),
  },
  {
    name: "connections",
    scope: "read",
    ui: { page: "settings.connections" },
    fill: { description: { soonDays: CONN_RULES.soonDays, staleHours: CONN_RULES.staleHours } },
    schema: z.object({}),
    run: async (ctx) => {
      const [statuses, log] = await Promise.all([
        ctx.fetchJson(`${ctx.social}/status`),
        ctx.fetchJson(`${ctx.social}/log.json?days=90&limit=300`),
      ]);
      if (!statuses) return problem("social_status_missing");
      // the rule says the reasons with codes (shared/connections.mjs); the phrase goes in here, in the language of the request
      const m = spoken(connectionsModel(statuses, log), adminLocale());
      return ok({
        generated_at: new Date().toISOString(),
        ...m,
        rows: m.rows.map((r) => ({ ...r, login_url: r.login ? loginUrl(r.id) : null })),
      });
    },
    summary: (d) =>
      t("registry.connections.summary", {
        connected: d.connected,
        known: d.known_deadline,
        counts: Object.entries(d.counts)
          .map(([k, n]) => `${k} ${n}`)
          .join(", "),
      }),
  },
  {
    name: "versions",
    scope: "read",
    ui: { page: "settings.status" },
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
      // report_key: whether the VERSIONS_KEY secret is set in Pages — without it NAS and Windows reports are rejected (401), and the page must say so plainly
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
        ? t("registry.versions.problems", {
            total: d.total,
            list: d.problems.map((p) => `${p.name} — ${p.note}`).join("; "),
          })
        : t("registry.versions.fine", { total: d.total }),
  },
  {
    name: "version_history",
    scope: "read",
    ui: { page: "settings.status" },
    schema: z.object({
      project: z.string().describe(t("fields.version_history.project")),
      limit: z.int().describe(t("fields.version_history.limit")).default(20),
    }),
    run: async (ctx, input = {}) => {
      const project = text(input.project).toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(project)) return problem("project_invalid");
      const r = await ctx.callGo(
        `/api/versions/${project}?limit=${Math.min(Math.max(Number(input.limit) || 20, 1), 50)}`,
      );
      return r.ok ? ok(r.data) : workerFailed("go", r, r.data);
    },
    summary: (d) => t("registry.version_history.summary", { n: d.history?.length ?? 0 }),
  },
  {
    name: "version_report",
    scope: "write",
    ui: { caller: "machine" },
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
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(project)) return problem("project_invalid_example");
      const r = await ctx.callGo(`/api/versions/${project}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
        body: JSON.stringify({ ...input, project }),
      });
      return r.ok && r.data?.report ? ok({ ...r.data, code: r.status }) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.version_report.summary", {
        project: d.report.project,
        event: d.report.event,
        commit: d.report.commit ? ` · ${String(d.report.commit).slice(0, 7)}` : "",
        failed: d.report.ok ? "" : ` · ${t("registry.version_report.failed")}`,
      }),
  },
  {
    name: "inbox",
    scope: "read",
    schema: z.object({
      kind: z.string().describe(t("fields.inbox.kind")).optional(),
      limit: z.int().describe(t("fields.inbox.limit")).default(20),
    }),
    run: async (ctx, input = {}) => {
      const kind = lower(input.kind);
      if (kind && !/^[a-z0-9-]{1,32}$/.test(kind)) return problem("kind_invalid");
      return fromGo(
        await ctx.callGo(
          kind ? `/api/inbox/${kind}?limit=${Math.min(Math.max(Number(input.limit) || 20, 1), 50)}` : "/api/inbox",
        ),
      );
    },
    summary: (d) =>
      d.kinds
        ? d.kinds
            .map(
              (k) =>
                `${k.kind}: ${k.latest ? t("registry.inbox.latest", { at: k.latest.received_at }) : t("registry.inbox.never")}`,
            )
            .join("; ")
        : t("registry.inbox.messages", { kind: d.kind, n: d.history?.length ?? 0 }),
  },
  {
    name: "inbox_report",
    scope: "write",
    ui: { caller: "machine" },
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
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(project)) return problem("project_invalid_example", {}, { code: 400 });
      if (!/^[a-z0-9-]{1,32}$/.test(kind)) return problem("kind_invalid", {}, { code: 400 });
      // the sender only by the sign-in key (ctx.actor), not from the body: otherwise a role token could write a mail on behalf of IFTTT
      const sender = ctx.actor === "ifttt" ? "ifttt" : "machine";
      const r = await ctx.callGo(`/api/inbox/${project}/${kind}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Inbox-Sender": sender, ...clientHeaders(ctx) },
        body: JSON.stringify({ body: input.body, host: input.host, sent_at: input.sent_at }),
      });
      return r.ok && r.data?.message
        ? ok({ ...r.data, code: r.status })
        : workerError("go", r, { ...(r.data || {}), code: r.status || 502 });
    },
    summary: (d) =>
      t("registry.inbox_report.summary", { project: d.message.project, kind: d.message.kind, size: d.message.size }),
  },
];
