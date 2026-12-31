// Registry commands — analytics: growth, audience, site, videos, links, traffic, networks. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { sketchId, decisionsFor } from "../../../shared/sketch.mjs";
import { workerProblem, SOCIAL_NAME } from "../html.mjs";
import { linkMatches } from "../../../shared/linksearch.mjs";
import { SUBS_READY_KIND, SUBS_READ, nasItems, withNasSubs } from "../../../shared/nas-subs.mjs";
import {
  DAYS,
  clampDays,
  VISITOR_BATCH,
  NAME_RE,
  SHORT_ADDRESS_RE,
  ok,
  lastDrafts,
  draftFileIds,
  fromGo,
  fromSocial,
  TG_COMMENTS,
  commentCounts,
  text,
  MAIL_KIND,
  mailCount,
  lower,
  linkCode,
  sourceOf,
  readMerge,
  transcriptOf,
  growthOf,
  NET_NAMES,
  GROWTH_DAYS,
} from "./core.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";
import { isFull } from "../../../shared/org.mjs";
import { namedBehavior, namedLink } from "../labels.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

/** A successful answer with the worker's keys named for people (labels.mjs); a refusal passes as it is. */
const named = (name) => (r) => (r.ok ? { ...r, data: name(r.data) } : r);

/** Roles besides Tyoma and the ceo that give the autocomment its own text (the rights matrix may narrow this further). */
const AUTOCOMMENT_WRITERS = ["audience-head", "smm"];

export const commands = [
  {
    name: "growth",
    scope: "read",
    ui: { page: "analytics.growth" },
    app: "growth", // MCP app window (MCP Apps): src/mcp-apps/growth.mjs, functions/_lib/mcp-server.mjs
    schema: z.object({
      days: z.int().describe(t("fields.growth.days")).default(90),
    }),
    run: async (ctx, input = {}) => {
      const days = Math.min(Math.max(Number(input.days) || 90, 1), 730);
      const [data, ig] = await Promise.all([ctx.assets("/admin/data.json"), ctx.callSocial("/instagram/account.json")]);
      if (!data) return problem("build_file_missing", { path: "/admin/data.json" });
      const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      const networks = (data.nets || []).map((n) => ({
        id: n.id,
        name: n.name,
        followers: n.followers ?? null,
        views_total: n.views_total ?? null,
        monthly_views: n.monthly_views ?? null,
        history: (n.history || []).filter((h) => h.d >= since),
        history_since: n.history?.[0]?.d ?? null,
        history_points: (n.history || []).length,
        growth: Object.fromEntries(
          GROWTH_DAYS.map((d) => [d, { followers: growthOf(n.history, d), views: growthOf(n.history, d, "v") }]),
        ),
      }));
      // Totals come from the build's single source of truth (data.truth): the same number as on the site's home page; growth — by the worker history
      const truth = data.truth || null;
      const totals = {
        followers: truth?.followers?.total ?? null,
        by: truth?.followers?.by ?? {},
        views: truth?.views?.all_time ?? null,
        views_by: truth?.views?.by ?? {},
        as_of: truth?.as_of ?? null,
        growth: Object.fromEntries(
          GROWTH_DAYS.map((d) => {
            const parts = networks.filter((n) => n.growth[d].followers != null);
            return [
              d,
              parts.length
                ? { followers: parts.reduce((s, n) => s + n.growth[d].followers, 0), networks: parts.map((n) => n.id) }
                : null,
            ];
          }),
        ),
      };
      const a = ig.ok && ig.data?.account ? ig.data.account : null;
      return ok({
        days,
        built_at: data.builtAt ?? null,
        truth_as_of: truth?.as_of ?? null,
        stale: truth?.stale ?? null,
        totals,
        networks,
        pinterest: truth?.pinterest ?? null,
        instagram_account: a
          ? { since: a.since, until: a.until, daily: a.daily, totals: a.totals, errors: a.errors }
          : null,
      });
    },
  },
  {
    name: "audience",
    scope: "read",
    ui: { page: "analytics.growth" },
    schema: z.object({}),
    run: async (ctx) => {
      const [yt, ig, tt, data] = await Promise.all([
        ctx.callSocial("/youtube/analytics.json"),
        ctx.callSocial("/instagram/account.json"),
        ctx.assets("/admin/audience.json"),
        ctx.assets("/admin/data.json"),
      ]);
      const a = yt.ok ? yt.data : null,
        acc = ig.ok ? ig.data?.account : null;
      return ok({
        youtube: a
          ? {
              fetched_at: a.fetched_at ?? null,
              period: a.period ?? null,
              demographics: a.demographics ?? null,
              countries: a.countries ?? null,
              subscribed: a.subscribed ?? null,
              devices: a.devices ?? null,
            }
          : null,
        youtube_error: yt.ok
          ? null
          : yt.status === 404
            ? t("registry.audience.youtubeOff")
            : workerProblem(yt, SOCIAL_NAME),
        // followers from the build's single source of truth (as on the site), not a live feed number taken at another moment
        instagram: acc
          ? {
              since: acc.since,
              until: acc.until,
              followers: data?.truth?.followers?.by?.instagram ?? null,
              followers_as_of: data?.truth?.as_of ?? null,
              demographics: acc.demographics,
              errors: acc.errors,
            }
          : null,
        instagram_error: ig.ok
          ? acc
            ? null
            : t("registry.audience.instagramPending")
          : ig.status === 404
            ? t("registry.audience.instagramOff")
            : workerProblem(ig, SOCIAL_NAME),
        tiktok_studio: tt,
      });
    },
  },
  {
    name: "site",
    scope: "read",
    ui: { page: "analytics.site" },
    schema: z.object({ ...DAYS }),
    run: async (ctx, input = {}) => {
      const days = clampDays(input.days);
      const [b, t, ig, mail] = await Promise.all([
        ctx.callGo(`/api/behavior?days=${days}`).then(fromGo),
        ctx.callGo(`/api/traffic?days=${days}`).then(fromGo),
        ctx.callSocial("/instagram/account.json"),
        ctx.callGo(`/api/inbox/${MAIL_KIND}?limit=500`).then(fromGo),
      ]);
      if (!b.ok && !t.ok) return { ...b, data: null };
      const acc = ig.ok ? ig.data?.account : null; // clicks on the Instagram bio link — the top of the «platforms → site» funnel
      return ok({
        days,
        behavior: b.ok ? namedBehavior(b.data) : null,
        behavior_error: b.ok ? null : b.error,
        traffic: t.ok ? t.data : null,
        traffic_error: t.ok ? null : t.error,
        instagram: acc
          ? {
              since: acc.since,
              until: acc.until,
              website_clicks: acc.totals?.website_clicks ?? null,
              profile_views: acc.totals?.profile_views ?? null,
            }
          : null,
        mail: mail.ok ? mailCount(mail.data.history || [], days) : null,
        mail_error: mail.ok ? null : mail.error,
      });
    },
  },
  // ---------- reading ----------
  {
    name: "overview",
    scope: "read",
    ui: { page: "today" },
    schema: z.object({}),
    run: async (ctx) => {
      const [statuses, data] = await Promise.all([
        ctx.fetchJson(`${ctx.social}/status`),
        ctx.assets("/admin/data.json"),
      ]);
      return ok({ statuses, pinterest: data?.truth?.pinterest ?? null, data, worker_alive: !!statuses });
    },
  },
  {
    name: "videos",
    scope: "read",
    ui: { page: "content.video" },
    schema: z.object({
      q: z.string().describe(t("fields.videos.q")).optional(),
      platform: z.enum(["tiktok", "youtube", "instagram"]).describe(t("fields.videos.platform")).optional(),
      year: z.int().describe(t("fields.videos.year")).optional(),
      kind: z.enum(["short", "long"]).describe(t("fields.videos.kind")).optional(),
      limit: z.int().describe(t("fields.videos.limit")).default(50),
    }),
    run: async (ctx, input = {}) => {
      const j = await ctx.assets("/admin/videos.json");
      if (!j) return problem("build_file_missing", { path: "/admin/videos.json" });
      const q = lower(input.q);
      let rows = (j.videos || []).filter(
        (r) =>
          (!q || lower(r.title).includes(q) || (r.tags || []).some((t) => lower(t).includes(q))) &&
          (!input.platform || (r.platforms || []).includes(input.platform)) &&
          (!input.year || r.year === Number(input.year)) &&
          (!input.kind || r.kind === input.kind),
      );
      rows = rows.slice().sort((a, b) => (b.views || 0) - (a.views || 0));
      const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 1000);
      return ok({
        generated_at: j.generated_at,
        total: j.count,
        matched: rows.length,
        videos: rows.slice(0, limit).map((r) => ({ ...r, no_text: !r.subtitles })),
      });
    },
  },
  {
    name: "video",
    scope: "read",
    ui: { page: "content.video" },
    schema: z.object({ id: z.string().describe(t("fields.video.id")) }),
    run: async (ctx, { id } = /** @type {any} */ ({})) => {
      const j = await ctx.assets("/admin/videos.json");
      if (!j) return problem("build_file_missing", { path: "/admin/videos.json" });
      const key = lower(id);
      // short link names of a video by network — a pure function of the network and id, no database needed (like videoSlug in the go worker)
      const withLinks = async (r, extra = {}) => {
        const links = {};
        for (const [platform, b] of Object.entries(r.by || {}))
          if (b) links[platform] = `${platform}/${await linkCode(sourceOf(platform, b))}`;
        const transcript = await transcriptOf(ctx, r);
        // merge overrides concerning the copies of this sketch: from the repository file (in the build) and from the sketch page (site KV)
        const site = await readMerge(ctx.env);
        const manual = decisionsFor(
          Object.values(links).map((l) => l.split("/")[1]),
          j.merge_file || {},
          site,
        );
        return ok({ ...r, id: sketchId(r), links, transcript, no_text: transcript == null, manual, ...extra });
      };
      for (const r of j.videos || []) {
        if (lower(r.title) === key) return withLinks(r);
        for (const [platform, b] of Object.entries(r.by || {})) {
          if (!b) continue;
          if (lower(b.id) === key || (key.length > 6 && lower(b.url).includes(key))) return withLinks(r);
          if (/^[a-z0-9]{6,12}$/.test(key) && (await linkCode(sourceOf(platform, b))) === key)
            return withLinks(r, { link_code: key, link_platform: platform });
        }
      }
      // id or address of a Pinterest pin not attached to the sketch (by.pinterest exists only for attached ones): the pin and why it is not attached
      const pin = (j.pins || []).find((p) => lower(p.id) === key || (key.length > 6 && lower(p.url).includes(key)));
      if (pin) {
        const row =
          pin.sketch && (j.videos || []).find((r) => r.key === pin.sketch.key && r.by?.pinterest?.id === pin.id);
        return row ? withLinks(row) : ok({ pin, sketch: null, reason: pin.sketch_reason });
      }
      return problem("sketch_not_found", { id: text(id) });
    },
  },
  {
    name: "subtitles",
    scope: "read",
    ui: { page: "content.video" },
    schema: z.object({
      q: z.string().describe(t("fields.subtitles.q")).optional(),
      id: z
        .string()
        .describe(t("fields.subtitles.id", { lt: "<", gt: ">" }))
        .optional(),
      quality: z.enum(["ok", "review", "empty", "none"]).describe(t("fields.subtitles.quality")).optional(),
      text: z.boolean().describe(t("fields.subtitles.text")).default(false),
      limit: z.int().describe(t("fields.subtitles.limit")).default(50),
    }),
    run: async (ctx, input = {}) => {
      // the build's texts and, over them, the ones the NAS transcribed by itself (task 850): they come through the inbox with no
      // build, so a fresh video is found here before the next deploy; the inbox not answering leaves the build's texts as they are
      const [j, inbox] = await Promise.all([
        ctx.assets("/admin/subtitles.json"),
        Promise.resolve()
          .then(() => ctx.callGo(`/api/inbox/${SUBS_READY_KIND}?limit=${SUBS_READ}`))
          .catch(() => null),
      ]);
      if (!j) return problem("build_file_missing", { path: "/admin/subtitles.json" });
      const nas = withNasSubs(j.entries, inbox?.ok ? nasItems(inbox.data?.history) : []);
      const q = lower(input.q),
        id = lower(input.id);
      let rows = nas.entries.filter(
        (e) =>
          (!id ||
            lower(e.id) === id ||
            lower(e.tiktok_id) === id ||
            lower(e.youtube_id) === id ||
            lower(e.title) === id) &&
          (!input.quality || e.quality === input.quality) &&
          (!q ||
            lower(e.text).includes(q) ||
            lower(e.title).includes(q) ||
            (e.tracks || []).some((t) => lower(t.text).includes(q))),
      );
      rows = rows.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
      const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 1000);
      const full = input.text === true || input.text === "true";
      const card = (e) => {
        const tracks = (e.tracks || []).map(({ cues_list, text, ...t }) => t);
        /** @type {Record<string, any>} */
        const base = {
          id: e.id,
          title: e.title,
          date: e.date,
          tiktok_id: e.tiktok_id,
          youtube_id: e.youtube_id,
          duration_s: e.duration_s,
          sketch: e.sketch,
          source: e.source,
          quality: e.quality,
          flags: e.flags,
          manual: e.manual,
          cues: e.cues.length,
          words: e.words,
          vtt: e.vtt,
          srt: e.srt,
          tracks,
          // a text of the NAS whose video is not among the build's yet: the file it was made from and that it waits
          ...(e.pending ? { pending: true, path: e.path, model: e.model } : {}),
        };
        if (q) {
          const hit = (source, list) =>
            list
              .filter((c) => lower(c.text).includes(q))
              .map((c) => ({ source, start: c.start, end: c.end, text: c.text }));
          base.hits = [
            ...hit(e.source, e.cues),
            ...(e.tracks || []).filter((t) => !t.primary).flatMap((t) => hit(t.source, t.cues_list || [])),
          ];
        }
        if (!full) return base;
        // the whole text: the main track and the others (if the video has both NAS and YouTube)
        return {
          ...base,
          text: e.text,
          lines: e.cues,
          other: (e.tracks || [])
            .filter((t) => !t.primary)
            .map((t) => ({ source: t.source, text: t.text, lines: t.cues_list || [] })),
        };
      };
      return ok({
        generated_at: j.generated_at,
        total: j.count,
        with_text: j.with_text,
        words: j.words,
        matched: rows.length,
        // texts the NAS made by itself: tied to a video of the build (a whisper-nas track) and waiting for theirs to come out
        nas: inbox?.ok ? { linked: nas.linked, waiting: nas.waiting } : null,
        entries: rows.slice(0, limit).map(card),
      });
    },
  },
  {
    name: "posts_feed",
    scope: "read",
    ui: { page: "content.video.posts" },
    schema: z.object({ limit: z.int().describe(t("fields.posts_feed.limit")).default(50) }),
    run: async (ctx, input = {}) => {
      const j = await ctx.assets("/admin/posts.json");
      if (!j) return problem("build_file_missing", { path: "/admin/posts.json" });
      const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 1000);
      return ok({
        generated_at: j.generated_at,
        total: (j.posts || []).length,
        posts: (j.posts || []).slice(0, limit),
      });
    },
  },
  {
    name: "links_stats",
    scope: "read",
    ui: { page: "analytics.links" },
    schema: z.object({ ...DAYS }),
    run: (ctx, input = {}) => ctx.callGo(`/api/stats?days=${clampDays(input.days)}`).then(fromGo),
  },
  {
    name: "links",
    scope: "read",
    ui: { page: "analytics.links" },
    schema: z.object({
      q: z.string().describe(t("fields.links.q")).optional(),
      limit: z.int().describe(t("fields.links.limit")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const r = await ctx.callGo("/api/links");
      if (!r.ok || !r.data?.links) return workerFailed("go", r, r.data);
      const q = lower(input.q);
      let links = q ? r.data.links.filter((l) => linkMatches(l, q)) : r.data.links;
      const total = links.length;
      if (input.limit) links = links.slice(0, Math.max(1, Number(input.limit)));
      return ok({ generated_at: r.data.generated_at, total, links, check: r.data.check ?? null });
    },
    summary: (d) =>
      t("registry.links.summary", { total: d.total, check: d.check?.line || t("registry.links.noCheck") }),
  },
  {
    name: "link",
    scope: "read",
    ui: { page: "analytics.links" },
    app: "link", // MCP app window (MCP Apps): src/mcp-apps/link.mjs, functions/_lib/mcp-server.mjs
    schema: z.object({
      name: z.string().describe(t("fields.link.name")),
    }),
    run: async (ctx, { name } = /** @type {any} */ ({})) => {
      const n = lower(name);
      const summary = (slug) => ctx.callGo(`/api/links/${slug}`).then(fromGo).then(named(namedLink));
      if (NAME_RE.test(n)) return summary(n);
      if (!SHORT_ADDRESS_RE.test(n)) return problem("link_name_or_address");
      const found = await ctx.callGo(`/api/links?url=${encodeURIComponent(n)}`); // only the worker knows the name by address: the rule is the same as for the redirect
      return found.ok && found.data?.slug ? summary(found.data.slug) : fromGo(found);
    },
  },
  {
    name: "clicks",
    scope: "read",
    schema: z.object({
      slug: z.string().describe(t("fields.clicks.slug")).optional(),
      app: z.string().describe(t("fields.clicks.app")).optional(),
      country: z.string().describe(t("fields.clicks.country")).optional(),
      platform: z.enum(["tiktok", "youtube", "instagram", "pinterest"]).optional(),
      visitor: z.string().describe(t("fields.clicks.visitor")).optional(),
      since: z.string().describe(t("fields.clicks.since")).optional(),
      bots: z.boolean().describe(t("fields.clicks.bots")).default(false),
      limit: z.int().describe(t("fields.clicks.limit")).default(200),
    }),
    run: (ctx, input = {}) => {
      const p = new URLSearchParams();
      for (const k of ["slug", "app", "country", "platform", "visitor", "since", "limit"])
        if (input[k] != null && input[k] !== "") p.set(k, String(input[k]));
      if (input.bots) p.set("bots", "1");
      return ctx.callGo(`/api/clicks?${p}`).then(fromGo);
    },
  },
  {
    name: "links_backup",
    scope: "read",
    schema: z.object({}),
    run: async (ctx) => {
      const j = await ctx.assets("/admin/links.json");
      return j ? ok(j) : problem("build_file_missing", { path: "/admin/links.json" });
    },
  },
  {
    name: "traffic",
    scope: "read",
    ui: { page: "analytics.site" },
    schema: z.object({ ...DAYS }),
    run: (ctx, input = {}) => ctx.callGo(`/api/traffic?days=${clampDays(input.days)}`).then(fromGo),
  },
  {
    name: "behavior",
    scope: "read",
    ui: { page: "analytics.site" },
    schema: z.object({ ...DAYS }),
    run: (ctx, input = {}) =>
      ctx
        .callGo(`/api/behavior?days=${clampDays(input.days)}`)
        .then(fromGo)
        .then(named(namedBehavior)),
  },
  {
    name: "visitor",
    scope: "read",
    ui: { page: "analytics.site" },
    schema: z.object({
      code: z.string().describe(t("fields.visitor.code")).optional(),
      codes: z
        .array(z.string())
        .max(VISITOR_BATCH)
        .describe(t("fields.visitor.codes", { batch: VISITOR_BATCH }))
        .optional(),
    }),
    run: async (ctx, { code, codes } = /** @type {any} */ ({})) => {
      const bad = problem("visitor_code_invalid");
      if (Array.isArray(codes) && codes.length) {
        const list = [...new Set(codes.map(lower))].slice(0, VISITOR_BATCH);
        if (!list.every((c) => /^[a-f0-9]{8,16}$/.test(c))) return bad;
        const got = await Promise.all(list.map((c) => ctx.callGo(`/api/behavior/visitor/${c}`)));
        return ok({
          visitors: Object.fromEntries(
            list.map((c, i) => [
              c,
              got[i].ok
                ? got[i].data
                : { error: got[i].data?.error || t("registry.visitor.status", { status: got[i].status }) },
            ]),
          ),
        });
      }
      return /^[a-f0-9]{8,16}$/.test(lower(code))
        ? ctx.callGo(`/api/behavior/visitor/${lower(code)}`).then(fromGo)
        : bad;
    },
  },
  {
    name: "youtube_analytics",
    scope: "read",
    schema: z.object({}),
    run: (ctx) =>
      ctx
        .callSocial("/youtube/analytics.json")
        .then((r) =>
          r.ok && r.data ? ok(r.data) : r.status === 404 ? problem("youtube_not_connected") : fromSocial(r),
        ),
  },
  {
    name: "autocomment",
    scope: "read",
    ui: { page: "content.queue" },
    schema: z.object({}),
    run: (ctx) => ctx.callSocial("/autocomment.json").then(fromSocial),
    summary: (d) =>
      Object.entries(d.networks || {})
        .map(
          ([p, n]) =>
            `${NET_NAMES[p] || p}: ${!n.connected ? t("registry.autocomment.off") : n.error ? t("registry.autocomment.error", { error: n.error }) : n.preview ? `${n.preview.action} — ${n.preview.reason}` : t("registry.autocomment.none")}`,
        )
        .join("; ") || t("registry.autocomment.noNetworks"),
  },
  {
    name: "autocomment_text",
    scope: "write",
    ui: { page: "content.queue" },
    schema: z.object({
      network: z.enum(["youtube", "instagram"]).describe(t("fields.autocomment_text.network")),
      text: z.string().describe(t("fields.autocomment_text.text")),
      video_id: z.string().describe(t("fields.autocomment_text.video_id")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      if (!isFull(ctx.role) && !AUTOCOMMENT_WRITERS.includes(ctx.role.id)) return problem("autocomment_text_denied");
      const r = await ctx.callSocial("/autocomment/text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          network: input.network,
          text: input.text,
          ...(input.video_id ? { video_id: input.video_id } : {}),
        }),
      });
      return r.ok && r.data?.ok ? ok(r.data) : workerError("social", r);
    },
    summary: (d) =>
      d.where === "video"
        ? t("registry.autocomment_text.video", { network: NET_NAMES[d.network] || d.network, video: d.video_id })
        : t("registry.autocomment_text.queue", {
            network: NET_NAMES[d.network] || d.network,
            queued: d.queued,
            max: d.max,
          }),
  },
  {
    name: "telegram",
    scope: "read",
    schema: z.object({
      limit: z.int().min(1).max(1000).describe(t("fields.telegram.limit")).default(50),
      links: z.boolean().describe(t("fields.telegram.links")).default(false),
    }),
    run: async (ctx, input = {}) => {
      const [r, inbox] = await Promise.all([
        ctx.callSocial("/telegram/feed.json"),
        ctx.callGo(`/api/inbox/${TG_COMMENTS}?limit=1`),
      ]);
      if (!(r.ok && r.data)) return r.status === 404 ? problem("telegram_not_synced") : fromSocial(r);
      const { counts, source } = commentCounts(inbox);
      const all = (r.data.posts || []).map((p) => ({ ...p, comments: counts?.[p.id] ?? null }));
      const untracked = (p) => (p.links || []).filter((l) => !l.short);
      const limit = Math.min(Math.max(Math.round(Number(input.limit) || 50), 1), 1000);
      const posts = (input.links ? all.filter((p) => untracked(p).length) : all).slice(0, limit);
      const totals = {
        posts: all.length,
        returned: posts.length,
        links: all.reduce((n, p) => n + (p.links || []).length, 0),
        untracked: new Set(all.flatMap((p) => untracked(p).map((l) => l.href))).size,
        comments: counts ? all.reduce((n, p) => n + (p.comments ?? 0), 0) : null,
      };
      return ok({ ...r.data, posts, totals, comments_source: source });
    },
    summary: (d) =>
      t("registry.telegram.summary", {
        posts: d.totals.posts,
        links: d.totals.links,
        untracked: d.totals.untracked,
        comments: d.totals.comments ?? t("registry.telegram.noData"),
      }),
  },
  {
    name: "tg_comments",
    scope: "read",
    schema: z.object({ post: z.int().min(1).describe(t("fields.tg_comments.post")).optional() }),
    run: async (ctx, input = {}) => {
      const r = await ctx.callGo(`/api/inbox/tg-comment-texts?limit=1`);
      if (!(r.ok && r.data)) return fromGo(r);
      const last = r.data.history?.[0];
      if (!last) return problem("tg_comment_texts_missing");
      const all = last.body?.comments || [],
        meta = { generated_at: last.body?.generated_at ?? null, received_at: last.received_at };
      const post = Math.round(Number(input.post)) || null;
      if (post) {
        const comments = all
          .filter((c) => c.post === post)
          .sort((a, b) => a.id - b.id)
          .map(({ id, at, text, reply_to }) => ({ id, at, text, reply_to }));
        return ok({ post, ...meta, total: comments.length, comments });
      }
      const counts = {};
      for (const c of all) counts[c.post] = (counts[c.post] || 0) + 1;
      return ok({
        ...meta,
        total: all.length,
        posts: Object.entries(counts)
          .map(([id, n]) => ({ post: Number(id), comments: n }))
          .sort((a, b) => b.post - a.post),
      });
    },
    summary: (d) =>
      d.posts
        ? t("registry.tg_comments.posts", { posts: d.posts.length, total: d.total })
        : t("registry.tg_comments.post", { post: d.post, total: d.total }),
  },
  {
    name: "tg_drafts",
    scope: "read",
    schema: z.object({}),
    run: async (ctx) => {
      const last = await lastDrafts(ctx);
      if (last.failed) return last.failed;
      const [posts, files] = await Promise.all([ctx.callGo("/api/tg-posts"), draftFileIds(ctx)]);
      const model = posts.data;
      // a post with a text-only draft carries no draft field in the feed: its id is in picks, so the model gives it as draft_msg_id too
      const used = new Set(
        [...(model?.drafts || []), ...(model?.decided || [])]
          // the further frames of a post's album (draft.more) are taken by that post as well
          .flatMap((p) => [p.draft?.msg_id ?? p.draft_msg_id, ...(p.draft?.more || [])])
          .filter(Boolean),
      );
      const skipped = new Map((model?.skipped_drafts || []).map((k) => [k.msg_id, k.reason]));
      // file_id — the picture or file of the message in the file storage: file_get opens it by a short link
      const messages = last.messages.map((m) => ({
        ...m,
        ...(files.has(m.msg_id) ? { file_id: files.get(m.msg_id) } : {}),
        used: used.has(m.msg_id) || skipped.has(m.msg_id),
        ...(skipped.has(m.msg_id) ? { skipped: skipped.get(m.msg_id) } : {}),
      }));
      return ok({ generated_at: last.generated_at, received_at: last.received_at, total: messages.length, messages });
    },
    summary: (d) =>
      t("registry.tg_drafts.summary", {
        total: d.total,
        media: d.messages.filter((m) => m.media).length,
        used: d.messages.filter((m) => m.used).length,
      }),
  },
  {
    name: "instagram_account",
    scope: "read",
    schema: z.object({}),
    run: async (ctx) => {
      const r = await ctx.callSocial("/instagram/account.json");
      if (!r.ok || !r.data) return r.status === 404 ? problem("instagram_not_connected") : fromSocial(r);
      const { fetched_at, user, account, history } = r.data;
      return ok({ fetched_at, user: user || null, account: account || null, history: history || [] });
    },
  },
  {
    name: "audience_snapshot",
    scope: "read",
    ui: { page: "analytics.growth" },
    schema: z.object({}),
    run: async (ctx) => {
      const j = await ctx.assets("/admin/audience.json");
      return j ? ok(j) : problem("build_file_missing", { path: "/admin/audience.json" });
    },
  },
];
