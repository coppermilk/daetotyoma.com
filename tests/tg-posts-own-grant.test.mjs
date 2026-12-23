// The post_own right is granted to a role through grants: smm puts a personal post as author, and only audience-head or Tyoma says "yes".
// Without a grant — 403 with the same code as before; a grant is a role_grants row (as the rights page writes it); an author who
// was also granted post_approve does not say "yes" to their own post. Other post rules — tg-posts*.test.mjs. Run: npm test.
import { ACTIONS, checkGrant, isForbidden } from "../shared/grants.mjs";
import { ACTION_TITLES } from "../functions/_lib/labels.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { isVideoSlotDay, weekdayOf, weekdayName } from "../shared/schedule.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";
import { handleTgPosts, DRAFT_WATCH_DAYS } from "../workers/go/src/tgposts.mjs";
import { messageHistory } from "../workers/go/src/inbox.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const H = 3_600_000,
  DAY = 24 * H,
  WED = Date.parse("2026-12-02T16:30:00Z"), // Wednesday, 17:30 in Vienna
  THU = Date.parse("2026-12-03T16:30:00Z"), // Thursday
  MON = Date.parse("2026-12-07T16:30:00Z"); // Monday
const BASIS = "образец — пост 1170 канала; короче худших по просмотрам; транскрипта нет";
const OWN = "тёплый пост про съёмки {e3}\n\nсегодня снимали ночью, соседи не в восторге";
const msg = (msg_id, extra = {}) => ({
  msg_id,
  at: new Date(WED - H).toISOString(),
  text: `черновик ${msg_id}`,
  media: true,
  grouped_id: null,
  ...extra,
});

async function stack(now = WED) {
  const env = await migratedEnv();
  const state = { now };
  const go = async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/tg-posts") return handleTgPosts(req, env, url, { now: state.now, rng: () => 0 });
    // the drafts file for the command on the site side (findDraftMessage): the same answer as GET /api/inbox/tg-drafts
    if (url.pathname === "/api/inbox/tg-drafts")
      return new Response(JSON.stringify({ history: await messageHistory(env, "tg-drafts", 1) }), { status: 200 });
    return new Response('{"error":"not found"}', { status: 404 });
  };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  /** The @draft_tg file as the NAS puts it: messages in a tg-drafts kind body. */
  const file = (messages) =>
    env.DB.raw
      .prepare("INSERT INTO inbox (kind, project, host, body, sent_at, received_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(
        "tg-drafts",
        "minion2-nas",
        null,
        JSON.stringify({ v: 1, generated_at: new Date(state.now).toISOString(), messages }),
        null,
        new Date(state.now).toISOString(),
      );
  return { env, state, go, pages, file };
}
async function withGo(go, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const as = async (pages, role) => {
  const { context } = await import("../functions/_lib/commands.mjs");
  return context(pages, new Request("https://daetotyoma.com/mcp"), {
    actor: "mcp",
    role: { id: role, name: role, kind: role === "admin" ? "owner" : "lead" },
  });
};
const run = async (...a) => (await import("../functions/_lib/commands.mjs")).run(...a);
const own = async (pages, extra = {}) =>
  run("post_own", await as(pages, "audience-head"), { text: OWN, basis: BASIS, ...extra });

const give = (env, role, action) =>
  env.DB.prepare(
    "INSERT INTO role_grants (role_id, action, scope, granted_at, granted_by) VALUES (?1, ?2, 'all', '2026-12-01T00:00:00Z', 'admin')",
  )
    .bind(role, action)
    .run();
const hire = (env, id) =>
  env.DB.raw
    .prepare(
      "INSERT INTO team_roles (id, name, kind, state, created_at, updated_at) VALUES (?1, ?1, 'worker', 'active', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(id);
const post = async (pages, who, extra = {}) =>
  run("post_own", await as(pages, who), { text: OWN, basis: BASIS, ...extra });

test("post_own is in ACTIONS next to post_text, scope «all» only; FORBIDDEN and self-granting are untouched", () => {
  assert.deepEqual(ACTIONS.post_own, ACTIONS.post_text);
  assert.equal(checkGrant({ roleId: "smm", action: "post_own" }).ok, true);
  assert.equal(checkGrant({ roleId: "smm", action: "post_own", scope: "own" }).error, "grants.scope_invalid");
  assert.equal(isForbidden("post_own"), false);
  for (const x of ["role_brief", "team_skills", "grants"]) assert.equal(isForbidden(x), true, x);
  assert.ok(ACTION_TITLES.post_own, "the action has a title for the rights page");
});

test(
  "smm without a post_own grant gets 403; with the grant it adds a post and a note goes to the approver; revoking closes it at once",
  { skip },
  async () => {
    const { env, go, pages } = await stack(WED);
    hire(env, "smm");
    await withGo(go, async () => {
      const no = await post(pages, "smm");
      assert.equal(no.ok, false);
      assert.equal(no.params.status, 403);
      assert.match(no.error, /кладёт только admin или audience-head \(или роль с выданным «post_own»\)/);
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0);
      await give(env, "smm", "post_own");
      const made = await post(pages, "smm");
      assert.equal(made.ok, true, made.error);
      const row = env.DB.raw.prepare("SELECT status, picks FROM tg_posts WHERE id = ?1").get(made.data.draft.id);
      assert.equal(row.status, "pending");
      assert.equal(JSON.parse(row.picks).by, "smm", "the author is recorded");
      const note = env.DB.raw
        .prepare("SELECT tags FROM board_notes WHERE ref = ?1")
        .get(`tg-post:${made.data.draft.id}`);
      assert.match(note.tags, /для-audience-head/, "audience-head approves");
      await env.DB.prepare("UPDATE role_grants SET revoked_at = '2026-12-02T00:00:00Z'").run();
      assert.equal((await post(pages, "smm", { text: "другой пост без ролика, про котов" })).params.status, 403);
    });
  },
);

test(
  "an author does not approve their own post: smm with post_own and even post_approve gets 403; audience-head and Tyoma can, no «yes» from smm appeared",
  { skip },
  async () => {
    const { env, go, pages } = await stack(WED);
    hire(env, "smm");
    await give(env, "smm", "post_own");
    await withGo(go, async () => {
      const made = await post(pages, "smm");
      assert.equal(made.ok, true, made.error);
      const { id, rev } = made.data.draft;
      const approve = async (who, verdict = "yes") =>
        run("post_approve", await as(pages, who), {
          id,
          verdict,
          rev,
          reason: "not fitting",
          ...(verdict === "yes" ? { publish_at: "2026-12-05T18:00" } : {}),
        });
      // without post_approve: the command is not in the list or the worker refuses — either way "yes" is not given
      const bare = await approve("smm");
      assert.equal(bare.ok, false, "without a post_approve grant the author cannot approve");
      await give(env, "smm", "post_approve");
      const own = await approve("smm");
      assert.equal(own.ok, false);
      assert.equal(own.params.status, 403);
      assert.equal(own.code, "tgposts.approve_own");
      assert.match(own.error, /положила эта же роль.*admin или audience-head/);
      assert.equal((await approve("smm", "no")).params.status, 403, "and the author cannot set «no» either");
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?1").get(id).status, "pending");
      const ok = await approve("audience-head");
      assert.equal(ok.ok, true, ok.error);
      assert.equal(env.DB.raw.prepare("SELECT status, by FROM tg_posts WHERE id = ?1").get(id).by, "audience-head");
    });
  },
);

test(
  "another role with a post_approve grant approves smm's post; audience-head's and Tyoma's own «yes» works as before",
  { skip },
  async () => {
    const { env, go, pages } = await stack(WED);
    hire(env, "smm");
    hire(env, "checker");
    await give(env, "smm", "post_own");
    await give(env, "checker", "post_approve");
    await withGo(go, async () => {
      const made = await post(pages, "smm");
      const { id, rev } = made.data.draft;
      const r = await run("post_approve", await as(pages, "checker"), {
        id,
        verdict: "yes",
        rev,
        publish_at: "2026-12-05T18:00",
      });
      assert.equal(r.ok, true, r.error);
      const mine = await post(pages, "audience-head", {
        text: "пост про четверг без ролика, ну вот",
        publish_at: "2026-12-04T18:00",
      });
      assert.equal(mine.ok, true, mine.error);
      const self = await run("post_approve", await as(pages, "audience-head"), {
        id: mine.data.draft.id,
        verdict: "yes",
        rev: mine.data.draft.rev,
      });
      assert.equal(self.ok, true, "audience-head approves as before: the rule is about roles with a granted right");
    });
  },
);

const POLL = {
  question: "Which sketch to shoot next?",
  options: ["The neighbour", "The courier", "The holiday"],
  basis: BASIS,
};

test("poll is in ACTIONS next to post_own, scope «all» only, and has a title for the rights page", () => {
  assert.deepEqual(ACTIONS.poll, ACTIONS.post_own);
  assert.equal(checkGrant({ roleId: "smm", action: "poll" }).ok, true);
  assert.equal(checkGrant({ roleId: "smm", action: "poll", scope: "own" }).error, "grants.scope_invalid");
  assert.equal(isForbidden("poll"), false);
  assert.ok(ACTION_TITLES.poll, "the action has a title for the rights page");
});

test(
  "smm without a poll grant gets 403; with the grant it sets a poll that waits for the approver; its own «yes» is refused; revoking closes it at once",
  { skip },
  async () => {
    const { env, go, pages } = await stack(WED);
    hire(env, "smm");
    await withGo(go, async () => {
      const poll = async (who, extra = {}) => run("poll", await as(pages, who), { ...POLL, ...extra });
      const no = await poll("smm");
      assert.equal(no.code, "tgposts.poll_denied");
      assert.equal(no.params.status, 403);
      assert.match(no.error, /admin, audience-head .* poll$/, "the refusal names the grant");
      assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM tg_posts").get().n, 0);
      await give(env, "smm", "poll");
      const made = await poll("smm");
      assert.equal(made.ok, true, made.error);
      const { id, rev } = made.data.draft;
      const row = env.DB.raw.prepare("SELECT status, kind, picks FROM tg_posts WHERE id = ?1").get(id);
      assert.deepEqual([row.status, row.kind, JSON.parse(row.picks).by], ["pending", "poll", "smm"]);
      const note = env.DB.raw.prepare("SELECT tags FROM board_notes WHERE ref = ?1").get(`tg-post:${id}`);
      assert.ok(note.tags.includes("-audience-head"), "audience-head approves");
      await give(env, "smm", "post_approve");
      const own = await run("post_approve", await as(pages, "smm"), { id, verdict: "yes", rev });
      assert.equal(own.code, "tgposts.approve_own");
      assert.equal(env.DB.raw.prepare("SELECT status FROM tg_posts WHERE id = ?1").get(id).status, "pending");
      await env.DB.prepare("UPDATE role_grants SET revoked_at = '2026-12-02T00:00:00Z'").run();
      assert.equal((await poll("smm", { question: "Which sketch to reshoot?" })).params.status, 403);
    });
  },
);
