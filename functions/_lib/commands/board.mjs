// Registry commands — the team board: notes, tasks, asks, votes, statuses, archive. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { LEVELS as TEAM_LEVELS } from "../team.mjs";
import { TASK_TYPES } from "../../../shared/org.mjs";
import {
  ok,
  fromGo,
  BOARD_KINDS,
  BOARD_STATUSES,
  clientHeaders,
  actorBody,
  agentVoter,
  ASK_WAIT,
  REVIEW,
  mayReview,
  mayArchive,
  noteRef,
  STATUS_WORDS,
  noteLabel,
  boardAction,
  NO_PROP,
  LINK_PROPS,
  roleOk,
} from "./core.mjs";
import { problem, workerError } from "./errors.mjs";
import { t } from "../../../shared/phrases/admin.mjs";

export const commands = [
  // ---------- team board and team (workers/go/src/board.mjs, team.mjs; team rules — docs/TEAM.md) ----------
  {
    name: "board",
    scope: "read",
    ui: { page: "team.board" },
    app: "board", // MCP app window (MCP Apps): src/mcp-apps/board.mjs, functions/_lib/mcp-server.mjs
    schema: z.object({
      no: z.int().describe(t("fields.board.no")).optional(),
      id: z.int().describe(t("fields.board.id")).optional(),
      parent: z.int().describe(t("fields.board.parent")).optional(),
      kind: z.enum(BOARD_KINDS).optional(),
      status: z.enum(BOARD_STATUSES).optional(),
      assignee: z.string().describe(t("fields.board.assignee")).optional(),
      role: z.string().describe(t("fields.board.role")).optional(),
      level: z.enum(TEAM_LEVELS).optional(),
      tag: z.string().describe(t("fields.board.tag")).optional(),
      type: z.enum(TASK_TYPES).describe(t("fields.board.type")).optional(),
      parent_no: z.int().describe(t("fields.board.parent_no")).optional(),
      q: z.string().describe(t("fields.board.q")).optional(),
      sort: z.enum(["new", "top", "active"]).default("new"),
      since: z.string().describe(t("fields.board.since")).optional(),
      limit: z.int().min(1).max(500).default(50),
      all: z.boolean().default(false),
      archived: z.enum(["only", "all", "none"]).describe(t("fields.board.archived")).optional(),
    }),
    run: (ctx, input = {}) => {
      const one = noteRef(input),
        id = one ? 1 : 0;
      const q = new URLSearchParams({ board: "admin" });
      for (const k of [
        "parent",
        "kind",
        "status",
        "type",
        "parent_no",
        "assignee",
        "role",
        "tag",
        "sort",
        "since",
        "before",
        "q",
      ])
        if (input[k] != null && input[k] !== "") q.set(k, String(input[k]).slice(0, 200));
      q.set("limit", String(Math.min(Math.max(Math.round(Number(input.limit) || 50), 1), 500)));
      if (input.all === true || input.all === "true" || input.all === "1") q.set("all", "1");
      if (input.archived === "only" || input.archived === "1" || input.archived === true) q.set("archived", "1");
      else if (input.archived === "all") q.set("archived", "all");
      else if (input.archived === "none" || input.archived === "0" || input.archived === false) q.set("archived", "0");
      return ctx.callGo(one ? `/api/board/${one.path}?board=admin` : `/api/board?${q}`).then((r) => {
        if (!(r.ok && r.data && !r.data.error))
          return r.status === 404 && id ? problem(input.no ? "task_not_found" : "note_not_found") : fromGo(r);
        // level is a filter on the Pages side (the worker has none): small lists
        if (!id && TEAM_LEVELS.includes(input.level))
          return ok({ ...r.data, notes: (r.data.notes || []).filter((n) => n.level === input.level) });
        return ok(r.data);
      });
    },
    summary: (d) =>
      d.note
        ? t("registry.board.thread", { note: noteLabel(d.note), replies: d.replies?.length ?? 0 })
        : d.q
          ? t("registry.board.found", { q: d.q, found: d.found ?? d.notes?.length ?? 0 })
          : t("registry.board.notes", { notes: d.notes?.length ?? 0 }),
  },
  {
    name: "board_post",
    scope: "write",
    ui: { page: "team.board" },
    schema: z.object({
      text: z.string(),
      kind: z.enum(BOARD_KINDS).default("note"),
      assignee: z.string().describe(t("fields.board_post.assignee")).optional(),
      due: z.string().describe(t("fields.board_post.due")).optional(),
      start: z.string().describe(t("fields.board_post.start")).optional(),
      expect: z.string().describe(t("fields.board_post.expect")).optional(),
      metric: z.string().describe(t("fields.board_post.metric")).optional(),
      estimate: z.string().describe(t("fields.board_post.estimate")).optional(),
      repeat_days: z.string().optional(),
      ...LINK_PROPS,
      level: z.enum(TEAM_LEVELS).describe(t("fields.board_post.level")).optional(),
      tags: z.string().optional(),
      parent: z.int().describe(t("fields.board_post.parent")).optional(),
      no: z.int().describe(t("fields.board_post.no")).optional(),
      status: z.enum(BOARD_STATUSES).optional(),
      ref: z.string().describe(t("fields.board_post.ref")).optional(),
      dup_checked: z.boolean().describe(t("fields.board_post.dup_checked")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      if (REVIEW.includes(input.status) && !mayReview(ctx)) return problem("review_only");
      let parent = input.parent;
      if (Number(input.no) > 0) {
        // a reply into a task thread by number: the task id is at the worker (task by №)
        const t = await ctx.callGo(`/api/board/task/${Number(input.no)}?board=admin`);
        if (!t.data?.note) return t.status === 404 ? problem("task_not_found") : workerError("go", t, null);
        parent = t.data.note.id;
      }
      /** @type {Record<string, any>} */
      const body = {
        board: "admin",
        text: input.text,
        author: input.author,
        kind: input.kind,
        tags: input.tags,
        parent,
        status: input.status,
        source: input.source,
        ref: input.ref,
        ...actorBody(ctx),
      };
      for (const k of [
        "assignee",
        "due",
        "start",
        "expect",
        "metric",
        "estimate",
        "repeat_days",
        "level",
        "type",
        "parent_no",
        "related",
        "dup_checked",
      ])
        if (input[k] !== undefined) body[k] = input[k];
      const voter = agentVoter(ctx);
      if (voter) body.voter = voter;
      const r = await ctx.callGo("/api/board", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
        body: JSON.stringify(body),
      });
      return r.data?.note ? ok({ ...r.data, code: r.status }) : workerError("go", r);
    },
    summary: (d) =>
      d.existing
        ? t("registry.board_post.existing", { note: noteLabel(d.note) })
        : t("registry.board_post.written", { note: noteLabel(d.note) }),
  },
  {
    // Ask: agents must be able to clarify things with each other on the fly; rules are in the go worker (workers/go/src/ask.mjs), here —
    // waiting for the answer in the same call. The command waits, not the model: waiting spends no turns or tokens; a client with a
    // progressToken gets progress every ASK_WAIT.progressMs — the stream is not cut and the client timer does not expire.
    name: "ask",
    scope: "write",
    ui: { caller: "agent" },
    schema: z.object({
      to: z.string().describe(t("fields.ask.to")),
      question: z.string().describe(t("fields.ask.question")),
      parent: z.int().describe(t("fields.ask.parent")).optional(),
      wait: z.int().min(0).max(540).describe(t("fields.ask.wait")).optional(),
    }),
    run: async (ctx, input = {}) => {
      const no = roleOk(ctx);
      if (no) return no;
      const r = await ctx.callGo("/api/board/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...clientHeaders(ctx) },
        body: JSON.stringify({
          to: input.to,
          text: input.question,
          parent: input.parent,
          ...actorBody(ctx),
          ...(agentVoter(ctx) ? { voter: agentVoter(ctx) } : {}),
        }),
      });
      const q = r.data;
      if (!q?.note) return workerError("go", r);
      const base = {
        question: q.note,
        to: String(input.to || "")
          .trim()
          .toLowerCase()
          .replace(/^@/, ""),
        live: !!q.live,
        wake: q.wake || null,
        // the worker gives the reason as a refusal with a code; the edge has put its phrase into `error` (an older worker: a string)
        ...(q.reason ? { reason: q.reason?.error ?? q.reason } : {}),
      };
      const limit = Math.min(
        Math.max(Number.isFinite(Number(input.wait)) ? Math.round(Number(input.wait)) : ASK_WAIT.defaultS, 0),
        q.wait_max_s || ASK_WAIT.maxS,
      );
      if (!q.waitable || !limit) return ok({ ...base, answered: false, waited_s: 0 });
      const now = ctx.now || Date.now,
        sleep = ctx.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
      const t0 = now(),
        deadline = t0 + limit * 1000;
      let said = t0,
        nudged = false;
      await ctx.progress?.(
        0,
        limit,
        q.wake?.state === "inflight"
          ? t("registry.ask.inflight", { id: q.note.id, to: base.to, limit })
          : t("registry.ask.waking", { id: q.note.id, to: base.to, limit }),
      );
      for (;;) {
        const a = await ctx.callGo(`/api/board/ask/${q.note.id}`);
        const waited = Math.round((now() - t0) / 1000);
        if (a.data?.answered)
          return ok({
            ...base,
            answered: true,
            answer: a.data.answer,
            waited_s: waited,
            ...(nudged ? { nudged: true } : {}),
          });
        if (now() >= deadline) break;
        // the addressee's running session never saw the question (apparently it already ended) — wake it with a new one, once
        if (a.data?.nudge_due && !nudged) {
          nudged = true;
          const n = await ctx.callGo(`/api/board/ask/${q.note.id}/nudge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(actorBody(ctx)),
          });
          base.wake = n.data?.wake || base.wake;
          await ctx.progress?.(
            Math.min(waited, limit),
            limit,
            t("registry.ask.nudged", { to: base.to, state: n.data?.wake?.state || "?" }),
          );
        }
        if (now() - said >= ASK_WAIT.progressMs) {
          said = now();
          await ctx.progress?.(
            Math.min(waited, limit),
            limit,
            t("registry.ask.waiting", { to: base.to, waited, limit }),
          );
        }
        await sleep(Math.min(ASK_WAIT.pollMs, deadline - now()));
      }
      return ok({
        ...base,
        answered: false,
        waited_s: limit,
        ...(nudged ? { nudged: true } : {}),
        reason: t("registry.ask.timeout", { to: base.to, limit, thread: q.note.parent_id || q.note.id }),
      });
    },
    summary: (d) =>
      d.answered
        ? t("registry.ask.answered", { to: d.to, waited: d.waited_s, answer: noteLabel(d.answer) })
        : t("registry.ask.unanswered", {
            question: noteLabel(d.question),
            queued: d.live ? "" : t("registry.ask.queued"),
            reason: d.reason ? ` (${d.reason})` : "",
          }),
  },
  {
    name: "board_vote",
    scope: "write",
    ui: { page: "team.board" },
    schema: z.object({ id: z.int().optional(), no: NO_PROP, dir: z.enum(["up", "down", "none"]) }),
    run: (ctx, input = {}) => boardAction(ctx, input, "vote", { dir: input.dir }),
    summary: (d) =>
      t("registry.board_vote.summary", {
        note: noteLabel(d.note),
        score: `${d.note.score > 0 ? "+" : ""}${d.note.score}`,
      }),
  },
  {
    name: "board_status",
    scope: "write",
    ui: { page: "team.board" },
    schema: z.object({
      no: NO_PROP,
      id: z.int().describe(t("fields.board_status.id")).optional(),
      status: z.enum(BOARD_STATUSES),
    }),
    run: (ctx, input = {}) => {
      if (REVIEW.includes(input.status) && !mayReview(ctx)) return problem("review_only");
      return boardAction(ctx, input, "status", { status: input.status });
    },
    summary: (d) =>
      `${noteLabel(d.note)}: ${STATUS_WORDS[d.from] || d.from} → ${STATUS_WORDS[d.note.status] || d.note.status}`,
  },
  {
    name: "board_plan",
    scope: "write",
    ui: { page: "team.board" },
    schema: z.object({
      no: NO_PROP,
      id: z.int().describe(t("fields.board_plan.id")).optional(),
      assignee: z.string().optional(),
      due: z.string().optional(),
      start: z.string().describe(t("fields.board_plan.start")).optional(),
      level: z.enum([...TEAM_LEVELS, ""]).optional(),
      expect: z.string().optional(),
      metric: z.string().optional(),
      estimate: z.string().optional(),
      repeat_days: z.string().optional(),
      ...LINK_PROPS,
    }),
    run: (ctx, input = {}) => {
      const body = {};
      for (const k of [
        "assignee",
        "due",
        "start",
        "level",
        "expect",
        "metric",
        "estimate",
        "repeat_days",
        "type",
        "parent_no",
        "related",
      ])
        if (input[k] !== undefined) body[k] = input[k];
      return boardAction(ctx, input, "plan", body);
    },
    summary: (d) =>
      t("registry.board_plan.summary", {
        note: noteLabel(d.note),
        start: d.note.start ? t("registry.board_plan.start", { start: d.note.start }) : "",
        due: d.note.due ? t("registry.board_plan.due", { due: d.note.due }) : "",
        estimate: d.note.estimate ? t("registry.board_plan.estimate", { estimate: d.note.estimate }) : "",
      }),
  },
  {
    name: "board_archive",
    scope: "write",
    ui: { page: "team.board" },
    schema: z.object({
      id: z.int().optional(),
      no: NO_PROP,
      archived: z.boolean().default(true),
      reason: z.string().describe(t("fields.board_archive.reason")).optional(),
      remove: z.boolean().describe(t("fields.board_archive.remove")).default(false),
    }),
    run: (ctx, input = {}) => {
      if (!mayArchive(ctx)) return problem("archive_only");
      if (input.remove === true || input.remove === "true" || input.remove === "1")
        return boardAction(ctx, input, "archive", { remove: true });
      const archived = !(input.archived === false || input.archived === "false" || input.archived === "0");
      return boardAction(ctx, input, "archive", { archived, reason: input.reason });
    },
    summary: (d) =>
      d.note.removed
        ? t("registry.board_archive.removed", { note: d.note.task_no ? `№${d.note.task_no}` : `#${d.note.id}` })
        : d.note.archived
          ? t("registry.board_archive.archived", { note: noteLabel(d.note), reason: d.note.archive_note })
          : t("registry.board_archive.restored", { note: noteLabel(d.note) }),
  },
];
