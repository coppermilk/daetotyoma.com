// Registry commands — the Telegram channel: drafts and post approval, polls, channel edits. Registry and rules — ../commands.mjs.
import * as z from "zod";
import { t } from "../../../shared/phrases/admin.mjs";
import {
  readReports,
  splitFeed,
  mergeReportHistory,
  checkPackage,
  REPORT_PROJECT,
  REPORT_KIND,
} from "../../../shared/tgedit.mjs";
import {
  DUPLICATE_DAYS,
  OPTIONS_MAX,
  OPTIONS_MIN,
  OPTION_LIMIT,
  POLLS_PER_DAY,
  POLLS_PER_WEEK,
  QUESTION_LIMIT,
} from "../../../shared/tgpoll.mjs";
import { ok, findDraftMessage, fromGo, text, actorBody } from "./core.mjs";
import { US, chatsOf } from "../../../shared/dm.mjs";
import { problem, workerError, workerFailed } from "./errors.mjs";

/**
 * How to schedule a post (task №641): one memo in the descriptions of post_own, post_text, post_approve, post_drafts and
 * post_revoke, so that every role sees the rule in the tool itself. Their phrases end with {publishAtHelp}: the getter reads the
 * memo (catalog `channel`) in the reader's language when the registry fills the phrase. The hint of the field publish_at of
 * post_own, post_text and post_approve is one phrase of `fields` (publishAt).
 */
const SCHEDULING = {
  get publishAtHelp() {
    return t("channel.publishAtHelp");
  },
};

/** draft_more: further frames of the post's album. Each is a message WITH media of the latest @draft_tg file, as the photo of the post itself;
 *  the worker checks the list (size, repeats) and that no other post holds a frame. No field — { body: {} }. */
async function draftMoreOf(ctx, input) {
  if (input.draft_more == null) return { body: {} };
  // a client with a cached schema sends the list as a string ("[99]" or "99,96"): coerced here, as other commands do with numbers
  const list = Array.isArray(input.draft_more)
    ? input.draft_more
    : String(input.draft_more)
        .replace(/[[\]\s]/g, "")
        .split(",")
        .filter(Boolean);
  const ids = list.map((n) => Math.round(Number(n)));
  for (const id of ids) {
    const found = await findDraftMessage(ctx, id);
    if (found.failed) return found;
  }
  return { body: { draft_more: ids } };
}

/** comment_draft_msg_id (task 732): the picture of the first comment is a message WITH media of the latest @draft_tg file; 0 (post_text) removes it.
 *  → { body } to merge into the worker request, or { failed }. */
async function commentDraftOf(ctx, input) {
  if (input.comment_draft_msg_id == null) return { body: {} };
  const id = Math.round(Number(input.comment_draft_msg_id));
  if (id) {
    const found = await findDraftMessage(ctx, id);
    if (found.failed) return found;
  }
  return { body: { comment_draft_msg_id: id } };
}

export const commands = [
  {
    name: "post_drafts",
    scope: "read",
    ui: { page: "content.queue" },
    fill: { description: SCHEDULING },
    schema: z.object({
      feed: z.boolean().describe(t("fields.post_drafts.feed")).default(false),
    }),
    run: async (ctx, input = {}) => fromGo(await ctx.callGo(`/api/tg-posts${input.feed ? "?feed=1" : ""}`)),
    summary: (d) =>
      d.posts
        ? t("registry.post_drafts.feed", { n: d.posts.length })
        : t("registry.post_drafts.summary", {
            pending: d.counts.pending,
            waiting: d.counts.waiting,
            scheduled: d.counts.scheduled ? ` (${t("registry.post_drafts.scheduled", { n: d.counts.scheduled })})` : "",
            stuck: d.counts.stuck,
          }),
  },
  {
    name: "post_approve",
    scope: "write",
    ui: { page: "content.queue" },
    fill: { description: SCHEDULING },
    schema: z.object({
      id: z.string().describe(t("fields.postId")),
      verdict: z.enum(["yes", "no"]).describe(t("fields.post_approve.verdict")),
      rev: z.string().describe(t("fields.post_approve.rev")).optional(),
      reason: z.string().describe(t("fields.post_approve.reason")).optional(),
      publish_at: z.string().describe(t("fields.publishAt")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: text(input.id),
          verdict: text(input.verdict),
          rev: text(input.rev),
          reason: input.reason,
          ...(input.publish_at ? { publish_at: String(input.publish_at) } : {}),
          ...actorBody(ctx),
        }),
      });
      return r.data?.review ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => {
      const id = d.review.id;
      if (d.review.verdict !== "yes") return t("registry.post_approve.no", { id, reason: d.review.reason });
      return d.review.publish_at
        ? t("registry.post_approve.yesAt", { id, at: d.review.publish_at })
        : t("registry.post_approve.yes", { id });
    },
  },
  {
    name: "post_revoke",
    scope: "write",
    fill: { description: SCHEDULING },
    schema: z.object({
      id: z.string().describe(t("fields.post_revoke.id")),
      reason: z.string().describe(t("fields.post_revoke.reason")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revoke: true,
          id: text(input.id),
          reason: input.reason == null ? "" : String(input.reason),
          ...actorBody(ctx),
        }),
      });
      return r.data?.review ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t(d.warning ? "registry.post_revoke.left" : "registry.post_revoke.summary", {
        id: d.review.id,
        reason: d.review.reason,
      }),
  },
  {
    // Tyoma lets the site write to a post again after the mark "edited in Telegram" (task 844). Only the owner, not the ceo: the mark
    // guards his own hand, and the worker checks the actor too
    name: "post_release",
    scope: "admin",
    ui: { page: "content.queue" },
    schema: z.object({ id: z.string().describe(t("fields.post_release.id")) }),
    run: async (ctx, input = {}) => {
      if (ctx.role?.kind !== "owner") return problem("post_release_owner_only");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ release_tg_edit: true, id: text(input.id), ...actorBody(ctx) }),
      });
      return r.data?.draft ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.post_release.summary", { id: d.draft.id }),
  },
  {
    name: "post_text",
    scope: "write",
    fill: { description: SCHEDULING },
    schema: z.object({
      id: z.string().describe(t("fields.postId")),
      rev: z.string().describe(t("fields.post_text.rev")),
      text: z
        .string()
        .describe(t("fields.post_text.text", { lb: "{", rb: "}" }))
        .optional(),
      basis: z.string().describe(t("fields.post_text.basis")).optional(),
      draft_msg_id: z.int().min(0).describe(t("fields.post_text.draft_msg_id")).optional(),
      draft_single: z.boolean().describe(t("fields.draft_single")).optional(),
      draft_more: z.array(z.int().min(1)).max(9).describe(t("fields.draft_more")).optional(),
      comment: z.string().describe(t("fields.comment")).optional(),
      comment_draft_msg_id: z.int().min(0).describe(t("fields.comment_draft_msg_id")).optional(),
      publish_at: z.string().describe(t("fields.publishAt")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const commentDraft = await commentDraftOf(ctx, input);
      if (commentDraft.failed) return commentDraft.failed;
      // the photo of the post: the same check as in post_own (a message with media of the latest @draft_tg file); 0 removes the photo
      const draftMsg = input.draft_msg_id == null ? null : Math.round(Number(input.draft_msg_id));
      if (draftMsg) {
        const found = await findDraftMessage(ctx, draftMsg);
        if (found.failed) return found.failed;
      }
      const more = await draftMoreOf(ctx, input);
      if (more.failed) return more.failed;
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: text(input.id),
          rev: text(input.rev),
          text: input.text == null ? "" : String(input.text),
          basis: input.basis == null ? "" : String(input.basis),
          ...(draftMsg === null ? {} : { draft_msg_id: draftMsg }),
          // "only this frame" of the draft's album: the worker keeps the mark and refuses a frame another post already holds
          ...(typeof input.draft_single === "boolean" ? { draft_single: input.draft_single } : {}),
          ...more.body,
          ...(input.comment == null ? {} : { comment: String(input.comment) }),
          ...commentDraft.body,
          ...(input.publish_at ? { publish_at: String(input.publish_at) } : {}),
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t(d.reopened ? "registry.post_text.reopened" : "registry.post_text.summary", {
        id: d.draft.id,
        rev: d.draft.rev,
        changed: (d.changed || ["text"]).join(", "),
      }),
  },
  {
    name: "post_archive",
    scope: "write",
    schema: z.object({
      id: z.string().describe(t("fields.post_archive.id")),
      basis: z.string().describe(t("fields.post_archive.basis")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          archive: true,
          id: text(input.id),
          basis: input.basis == null ? "" : String(input.basis),
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.post_archive.summary", { id: d.draft.id, rev: d.draft.rev }),
  },
  {
    name: "poll",
    scope: "write",
    fill: { description: { duplicateDays: DUPLICATE_DAYS, perDay: POLLS_PER_DAY, perWeek: POLLS_PER_WEEK } },
    schema: z.object({
      question: z.string().describe(t("fields.poll.question", { limit: QUESTION_LIMIT })),
      options: z
        .array(z.string())
        .min(OPTIONS_MIN)
        .max(OPTIONS_MAX)
        .describe(t("fields.poll.options", { min: OPTIONS_MIN, max: OPTIONS_MAX, limit: OPTION_LIMIT })),
      basis: z.string().describe(t("fields.poll.basis")),
      quiz: z.boolean().describe(t("fields.poll.quiz")).optional(),
      multiple_choice: z.boolean().describe(t("fields.poll.multiple_choice")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: input.question == null ? "" : String(input.question),
          options: input.options,
          basis: input.basis == null ? "" : String(input.basis),
          quiz: input.quiz,
          multiple_choice: input.multiple_choice,
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.poll.summary", {
        id: d.draft.id,
        question: d.draft.question,
        options: d.draft.options.length,
        rev: d.draft.rev,
      }),
  },
  {
    name: "post_own",
    scope: "write",
    fill: { description: SCHEDULING },
    schema: z.object({
      text: z.string().describe(t("fields.post_own.text", { lb: "{", rb: "}" })),
      basis: z.string().describe(t("fields.post_own.basis")),
      draft_msg_id: z.int().min(1).describe(t("fields.post_own.draft_msg_id")).optional(),
      draft_single: z.boolean().describe(t("fields.draft_single")).optional(),
      draft_more: z.array(z.int().min(1)).max(9).describe(t("fields.draft_more")).optional(),
      comment: z.string().describe(t("fields.comment")).optional(),
      comment_draft_msg_id: z.int().min(1).describe(t("fields.comment_draft_msg_id")).optional(),
      publish_at: z.string().describe(t("fields.publishAt")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const commentDraft = await commentDraftOf(ctx, input);
      if (commentDraft.failed) return commentDraft.failed;
      const draftMsg = input.draft_msg_id == null ? null : Math.round(Number(input.draft_msg_id));
      let textOnly = false;
      if (draftMsg !== null) {
        const found = await findDraftMessage(ctx, draftMsg, { textOk: true });
        if (found.failed) return found.failed;
        textOnly = !found.message.media;
      }
      const more = await draftMoreOf(ctx, input);
      if (more.failed) return more.failed;
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          own: true,
          text: input.text == null ? "" : String(input.text),
          basis: input.basis == null ? "" : String(input.basis),
          ...(draftMsg === null ? {} : { draft_msg_id: draftMsg }),
          ...(textOnly ? { draft_media: false } : {}),
          ...(input.draft_single === true ? { draft_single: true } : {}),
          ...more.body,
          ...(input.comment == null ? {} : { comment: String(input.comment) }),
          ...commentDraft.body,
          ...(input.publish_at ? { publish_at: String(input.publish_at) } : {}),
          ...actorBody(ctx),
        }),
      });
      return r.data?.draft ? ok(r.data) : workerError("go", r);
    },
    summary: (d) =>
      t("registry.post_own.summary", {
        id: d.draft.id,
        rev: d.draft.rev,
        at: d.draft.publish_at ? `; ${t("registry.post_own.at", { at: d.draft.publish_at })}` : "",
      }),
  },
  {
    name: "tg_draft_skip",
    scope: "write",
    schema: z.object({
      msg_id: z.int().min(1).describe(t("fields.tg_draft_skip.msg_id")),
      reason: z.string().describe(t("fields.tg_draft_skip.reason")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skip_draft: true,
          msg_id: Math.round(Number(input.msg_id)),
          reason: input.reason == null ? "" : String(input.reason),
          ...actorBody(ctx),
        }),
      });
      return r.data?.skipped ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.tg_draft_skip.summary", { id: d.skipped.msg_id, reason: d.skipped.reason }),
  },
  {
    name: "tgedit",
    scope: "read",
    ui: { page: "settings.status" },
    fill: { description: { kind: REPORT_KIND, project: REPORT_PROJECT } },
    schema: z.object({}),
    run: async (ctx) => {
      const [built, r, m, own] = await Promise.all([
        ctx.assets("/tgedit.json"),
        ctx.callGo(`/api/versions/${REPORT_PROJECT}?limit=50`),
        ctx.callGo(`/api/inbox/${REPORT_KIND}?limit=50`),
        ctx.callGo("/api/tg-edits"),
      ]);
      if (!built) return problem("tgedit_feed_missing");
      // audience-head edits live in the worker database, not in the build: they are added to the build packages, a broken one or one with a
      // foreign id is dropped. A worker failure must not bring down the feed: the build packages are returned as is
      const taken = new Set(built.packages.map((p) => p.id));
      const added = (own.ok ? own.data?.packages || [] : []).filter(
        (p) => p && !taken.has(p.id) && !checkPackage(p).length,
      );
      const feed = added.length ? { ...built, packages: [...built.packages, ...added] } : built;
      if (!r.ok) return workerFailed("go", r, { feed });
      // the inbox is still an additional source: a /api/inbox failure must not bring done packages back into the feed
      const inbox = m.ok ? m.data?.history || [] : [];
      return ok(splitFeed(feed, readReports(mergeReportHistory(r.data?.history || [], inbox))));
    },
    summary: (d) =>
      t("registry.tgedit.summary", {
        waiting: d.feed.packages.length,
        done: d.archive.length,
        skipped: d.skipped.length,
        lost: d.lost ? `; ${t("registry.tgedit.lost", { n: d.lost })}` : "",
        report: d.reported_at ? t("registry.tgedit.reported", { at: d.reported_at }) : t("registry.tgedit.notReported"),
      }),
  },
  {
    name: "tgedit_edit",
    scope: "write",
    grant: "tgedit.edit",
    schema: z.object({
      id: z.string().describe(t("fields.tgedit_edit.id")).optional(),
      post: z.int().describe(t("fields.tgedit_edit.post")).optional(),
      old: z.string().describe(t("fields.tgedit_edit.old")),
      new: z
        .string()
        .describe(t("fields.tgedit_edit.new", { lt: "<", gt: ">" }))
        .optional(),
      link_to: z.string().describe(t("fields.tgedit_edit.link_to")).optional(),
      basis: z.string().describe(t("fields.tgedit_edit.basis")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      // build packages may already have replaced a post line in the channel: the worker does not see them, the post text for old is checked against them (built)
      const built =
        (await ctx.assets("/tgedit.json"))?.packages?.flatMap((p) => (Array.isArray(p?.edits) ? p.edits : [])) || [];
      const r = await ctx.callGo("/api/tg-edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: text(input.id),
          post: input.post,
          built,
          old: input.old == null ? "" : String(input.old),
          new: input.new == null ? "" : String(input.new),
          link_to: input.link_to == null ? "" : String(input.link_to),
          basis: input.basis == null ? "" : String(input.basis),
          ...actorBody(ctx),
        }),
      });
      return r.data?.edit ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.tgedit_edit.summary", { id: d.edit.id, post: d.edit.post }),
  },
  {
    name: "tg_pin",
    scope: "write",
    grant: "tg.pin",
    schema: z.object({
      post: z.int().describe(t("fields.tg_pin.post")),
      state: z.enum(["on", "off"]).describe(t("fields.tg_pin.state")),
      basis: z.string().describe(t("fields.tg_pin.basis")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "pin",
          post: input.post,
          state: input.state == null ? "" : String(input.state),
          basis: input.basis == null ? "" : String(input.basis),
          ...actorBody(ctx),
        }),
      });
      return r.data?.edit ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.tg_pin.summary", { id: d.edit.id, post: d.edit.post, state: d.edit.new }),
  },
  {
    name: "tg_dm",
    scope: "write",
    grant: "tg.dm",
    schema: z.object({
      to: z.string().describe(t("fields.tg_dm.to")),
      text: z.string().describe(t("fields.tg_dm.text")),
      basis: z.string().describe(t("fields.tg_dm.basis")),
      followup: z.boolean().describe(t("fields.tg_dm.followup")).optional(),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "dm",
          to: input.to == null ? "" : String(input.to),
          text: input.text == null ? "" : String(input.text),
          basis: input.basis == null ? "" : String(input.basis),
          followup: input.followup === true,
          ...actorBody(ctx),
        }),
      });
      return r.data?.edit ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.tg_dm.summary", { id: d.edit.id, to: d.edit.old }),
  },
  {
    name: "tg_dm_replies",
    scope: "read",
    grant: "tg.dm_read",
    schema: z.object({ from: z.string().describe(t("fields.tg_dm_replies.from")).optional() }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo(`/api/dm-replies?actor_id=${encodeURIComponent(actorBody(ctx).actor_id)}`);
      if (!r.ok || !r.data?.replies) return workerError("go", r);
      const from = String(input.from ?? "")
        .trim()
        .toLowerCase();
      const { whole, chats: all } = chatsOf(r.data);
      const chats = all.filter((c) => !from || c.with === from);
      return ok({
        generated_at: r.data.generated_at,
        received_at: r.data.received_at,
        whole,
        // a file of an older userbot has the addressees' side only: say so, or a role takes half a conversation for all of it
        ...(whole ? {} : { note: t("registry.tg_dm_replies.partial") }),
        total: chats.reduce((n, c) => n + c.messages.length, 0),
        waiting_for_us: chats.filter((c) => c.waiting_for === US).length,
        chats,
      });
    },
    summary: (d) =>
      t(d.whole ? "registry.tg_dm_replies.summary" : "registry.tg_dm_replies.summaryPartial", {
        chats: d.chats.length,
        total: d.total,
        waiting: d.waiting_for_us,
      }),
  },
  {
    name: "tg_about",
    scope: "write",
    grant: "tg.about",
    schema: z.object({
      old: z.string().describe(t("fields.tg_about.old")),
      new: z.string().describe(t("fields.tg_about.new")),
      basis: z.string().describe(t("fields.tg_about.basis")),
    }),
    run: async (ctx, input = {}) => {
      if (!ctx.role) return problem("no_role");
      const r = await ctx.callGo("/api/tg-edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "about",
          old: input.old == null ? "" : String(input.old),
          new: input.new == null ? "" : String(input.new),
          basis: input.basis == null ? "" : String(input.basis),
          ...actorBody(ctx),
        }),
      });
      return r.data?.edit ? ok(r.data) : workerError("go", r);
    },
    summary: (d) => t("registry.tg_about.summary", { id: d.edit.id }),
  },
];
