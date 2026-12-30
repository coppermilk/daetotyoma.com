// Editing one's own published announcements without the site lead: the tgedit_edit command and the go worker (workers/go/src/tgedits.mjs).
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { STYLE } from "../shared/tgpost.mjs";
import { checkPackage } from "../shared/tgedit.mjs";
import { handleTgPosts, tgPostsTick } from "../workers/go/src/tgposts.mjs";
import {
  handleTgEdits,
  cellsOf,
  checkEdit,
  checkLinkTo,
  builtEditsOf,
  EDITS_PER_POST,
} from "../workers/go/src/tgedits.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const H = 3_600_000,
  T0 = Date.parse("2026-12-03T16:30:00Z");
const OLD = {
  id: "old1111",
  title: "Старый ролик",
  cover: null,
  links: { tiktok: "https://tiktok.daetotyoma.com/staryy" },
};
const NEW = {
  id: "n23x885",
  title: "Кот & пылесос",
  cover: null,
  links: { tiktok: "https://tiktok.daetotyoma.com/kot", youtube: "https://youtube.daetotyoma.com/kot" },
};
const BASIS = "образец — пост 1170 канала; короче худших по просмотрам; транскрипта нет";
const PREMIUM = '<tg-emoji emoji-id="5413397065008981625">🤭</tg-emoji>';
const LINE = "новый скетч, смотри где удобно, ну правда";

const run = async (...a) => (await import("../functions/_lib/commands.mjs")).run(...a);
const as = async (pages, role) => {
  const { context } = await import("../functions/_lib/commands.mjs");
  return context(pages, new Request("https://daetotyoma.com/mcp"), {
    actor: "mcp",
    role: { id: role, name: role, kind: role === "admin" ? "owner" : "lead" },
  });
};

/** Tyoma's grant: the tgedit.edit action for a role in an area (this is how the rights page writes it through the go worker).
 *  Rights go top-down, so the role's lead (site-lead in this roster) holds the action first, in the widest scope. */
const give = async (env, role, scope = "own", action = "tgedit.edit") => {
  const put = (id, area) =>
    env.DB.prepare(
      "INSERT OR IGNORE INTO role_grants (role_id, action, scope, granted_at, granted_by) VALUES (?1, ?3, ?2, '2026-12-01T00:00:00Z', 'admin')",
    )
      .bind(id, area, action)
      .run();
  if (role !== "site-lead") await put("site-lead", "all");
  return put(role, scope);
};

/** A pretend go worker and site: the post is approved ("yes"), published in the channel as number 1182. */
async function published() {
  const env = await migratedEnv();
  const state = { posts: [OLD], channel: { fetched_at: new Date(T0).toISOString(), posts: [] } };
  const fetchFn = async (url) =>
    String(url).endsWith("/posts.json")
      ? new Response(JSON.stringify({ posts: state.posts }))
      : new Response(JSON.stringify(state.channel));
  const tick = (now) => tgPostsTick(env, { fetchFn, now, rng: () => 0 });
  const empty = () => new Response(JSON.stringify({ history: [] }));
  const go = async (req) => {
    const url = new URL(req.url);
    if (url.pathname === "/api/tg-posts") return handleTgPosts(req, env, url);
    if (url.pathname === "/api/tg-edits") return handleTgEdits(req, env);
    if (url.pathname === "/telegram/feed.json")
      return state.channelDown ? new Response("{}", { status: 503 }) : new Response(JSON.stringify(state.channel));
    return url.pathname.startsWith("/api/versions") || url.pathname.startsWith("/api/inbox")
      ? empty()
      : new Response('{"error":"not found"}', { status: 404 });
  };
  const built = { version: 1, rules: {}, packages: [] };
  const pages = {
    DASHBOARD_PASSWORD: "p".repeat(24),
    GO_URL: "https://go.test",
    ASSETS: { fetch: async () => new Response(JSON.stringify(built)) },
  };
  await tick(T0);
  state.posts = [NEW, OLD];
  await tick(T0 + H);
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  const ah = await as(pages, "audience-head");
  const [draft] = (await run("post_drafts", ah)).data.drafts;
  const text = await run("post_text", ah, { id: NEW.id, rev: draft.rev, text: `${PREMIUM} ${LINE}`, basis: BASIS });
  assert.equal(text.ok, true, text.error);
  assert.equal((await run("post_approve", ah, { id: NEW.id, verdict: "yes", rev: text.data.draft.rev })).ok, true);
  state.channel.posts.push({ id: 1182, date: "2026-12-03T18:00:00Z", links: [{ href: NEW.links.tiktok }] });
  assert.deepEqual((await tick(T0 + 3 * H)).channel.published, [NEW.id]);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at) VALUES ('audience-head', 'Голова аудитории', 'worker', 'site-lead', 'active', '2026-12-01', '2026-12-01')",
  ).run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at) VALUES ('site-lead', 'Тимлид сайта', 'lead', 'admin', 'active', '2026-12-01', '2026-12-01')",
  ).run();
  return {
    env,
    pages,
    ah,
    built,
    state,
    done: () => {
      globalThis.fetch = real;
    },
  };
}

test("post characters: premium emoji are marked, links and escaping are removed", () => {
  const c = cellsOf(`@da_eto_tyoma ${PREMIUM} a &amp; b\n\n<a href="https://x.y">Посмотреть</a>`);
  assert.equal(c.text, "@da_eto_tyoma 🤭 a & b\n\nПосмотреть");
  assert.deepEqual([c.prot[13], c.prot[14], c.prot[15], c.prot[16]], [false, true, true, false]);
});

test("edit rules: once, first line, not touching premium emoji, new follows the author line rules", () => {
  const c = cellsOf(`@da_eto_tyoma ${PREMIUM} ку ку, смотри где удобно\n\nПост ку`);
  assert.deepEqual(checkEdit(c, "смотри где удобно", "посмотри").ok, true);
  // a refusal is a code and params (shared/refusal.mjs); the site builds the phrase from them. The author line rules — the tgtext refusal list
  assert.deepEqual(checkEdit(c, "ку", "я"), { error: "tgedits.old_repeated", params: { count: 3 } });
  assert.equal(checkEdit(c, "нет такого", "я").error, "tgedits.old_not_found");
  assert.equal(checkEdit(c, "Пост", "я").error, "tgedits.old_outside_first_line");
  assert.equal(checkEdit(c, "@da_eto_tyoma", "я").error, "tgedits.old_outside_first_line");
  assert.equal(checkEdit(c, "🤭", "я").error, "tgedits.old_touches_emoji");
  const listed = (r) => [r.error, r.problems?.map((p) => p.error)];
  assert.deepEqual(listed(checkEdit(c, "смотри где удобно", "🤭 ну")), ["tgedits.new_rules", ["tgtext.plain_emoji"]]);
  assert.deepEqual(listed(checkEdit(c, "смотри где удобно", "ну ⬇️")), ["tgedits.new_rules", ["tgtext.arrow_down"]]);
  assert.equal(checkEdit(c, "смотри где удобно", "<b>ну</b>").error, "tgedits.new_angle_brackets");
  assert.equal(checkEdit(c, "смотри где удобно", "смотри где удобно").error, "tgedits.new_same");
  assert.equal(checkEdit(c, "смотри где удобно", "а\nб").error, "tgedits.new_multiline");
});

test(
  "tgedit_edit: an edit of a published announcement becomes a package in the feed; other roles and other posts are refused",
  { skip },
  async () => {
    const { pages, ah, env, done } = await published();
    try {
      await give(env, "audience-head");
      const base = { id: NEW.id, post: 1182, old: "ну правда", new: "честно-честно", basis: BASIS };
      // another role of the same lead has no row of its own (the lead itself holds the action: rights go top-down)
      await env.DB.prepare(
        "INSERT INTO team_roles (id, name, kind, reports_to, state, created_at, updated_at) VALUES ('peer', 'peer', 'worker', 'site-lead', 'active', '2026-12-01', '2026-12-01')",
      ).run();
      assert.match((await run("tgedit_edit", await as(pages, "peer"), base)).error, /не может tgedit\.edit/);
      assert.match((await run("tgedit_edit", ah, { ...base, id: OLD.id })).error, /нет среди согласованных/);
      assert.match((await run("tgedit_edit", ah, { ...base, post: 5 })).error, /post: номер поста канала/);
      assert.match((await run("tgedit_edit", ah, { ...base, basis: "коротко" })).error, /basis/);
      assert.match(
        (await run("tgedit_edit", ah, { ...base, old: "TikTok" })).error,
        /не найден/,
        "the author text has no such piece (the site does not add the links line)",
      );
      assert.match((await run("tgedit_edit", ah, { ...base, new: "🤭 ну" })).error, /обычный эмодзи/);
      const r = await run("tgedit_edit", ah, base);
      assert.equal(r.ok, true, r.error);
      assert.match(r.data.edit.id, /^\d+-self$/);
      const feed = (await run("tgedit", ah)).data.feed;
      const pkg = feed.packages.find((p) => p.id === r.data.edit.id);
      assert.deepEqual(pkg.edits, [{ post: 1182, action: "edit", old: "ну правда", new: "честно-честно" }]);
      assert.equal(pkg.author, "audience-head");
      assert.deepEqual(checkPackage(pkg), [], "the package follows the engine schema");
      // the second edit applies to the text with the first; the post number may be omitted when there is one
      const second = await run("tgedit_edit", ah, {
        id: NEW.id,
        old: "честно-честно",
        new: `${PREMIUM} правда`,
        basis: BASIS,
      });
      assert.equal(second.ok, true, second.error);
      assert.match(
        (await run("tgedit_edit", ah, { id: NEW.id, old: "🤭 правда", new: "х", basis: BASIS })).error,
        /премиум/,
        "emoji from the first edit are protected too",
      );
      assert.equal((await run("tgedit", ah)).data.feed.packages.length, 2);
    } finally {
      done();
    }
  },
);

test(
  "tgedit_edit: no more than EDITS_PER_POST edits per post; refused until the post is published",
  { skip },
  async () => {
    const { pages, ah, env, state, done } = await published();
    try {
      await give(env, "audience-head");
      for (let i = 0; i < EDITS_PER_POST; i++) {
        const r = await run("tgedit_edit", ah, {
          id: NEW.id,
          old: i ? `слово${i - 1}` : "ну правда",
          new: `слово${i}`,
          basis: BASIS,
        });
        assert.equal(r.ok, true, r.error);
        await env.DB.prepare("UPDATE tg_edits SET id = ?1 || id WHERE id = ?2").bind(`${i}0`, r.data.edit.id).run(); // different seconds for the test edits
      }
      assert.match(
        (await run("tgedit_edit", ah, { id: NEW.id, old: `слово${EDITS_PER_POST - 1}`, new: "х", basis: BASIS })).error,
        /уже 10 правок/,
      );
      await env.DB.prepare("UPDATE tg_posts SET published_at = NULL WHERE id = ?1").bind(NEW.id).run();
      state.channelDown = true; // no channel snapshot: nothing to check publication against
      assert.match(
        (await run("tgedit_edit", ah, { id: NEW.id, old: "слово9", new: "х", basis: BASIS })).error,
        /ещё не вышел/,
      );
    } finally {
      done();
    }
  },
);

test(
  "tgedit_edit by channel post number (№667): Tyoma's post without approval is edited by the command, without a PR; needs a grant with scope all",
  { skip },
  async () => {
    const { pages, ah, env, state, done } = await published();
    try {
      state.channel.posts.push(
        { id: 1190, date: "2026-12-03T19:00:00Z", text: "☀️ рассвет жатвы\n\nпоставь лайк, ну правда" },
        { id: 1191, date: "2026-12-03T19:10:00Z", text: "", poll: { question: "кто?" } },
      );
      const base = { post: 1190, old: "рассвет жатвы", new: "закат жатвы", basis: BASIS };
      // a role without a grant — a refusal with a request; own is not enough: a post without approval has no author role
      assert.match((await run("tgedit_edit", ah, base)).error, /не может tgedit\.edit/);
      await give(env, "audience-head", "own");
      assert.match(
        (await run("tgedit_edit", ah, base)).error,
        /не может tgedit\.edit/,
        "own covers only the role's own announcements",
      );
      await env.DB.prepare("UPDATE role_grants SET scope = 'all' WHERE role_id = 'audience-head'").run();
      assert.match((await run("tgedit_edit", ah, { ...base, post: undefined })).error, /нужен id согласованного/);
      assert.match((await run("tgedit_edit", ah, { ...base, post: 999 })).error, /поста 999 нет в снимке канала/);
      assert.match((await run("tgedit_edit", ah, { ...base, post: 1191 })).error, /опрос/);
      assert.match((await run("tgedit_edit", ah, { ...base, old: "нет такого" })).error, /не найден/);
      assert.match((await run("tgedit_edit", ah, { ...base, old: "рассвет\n\nпоставь" })).error, /без переносов/);
      assert.match((await run("tgedit_edit", ah, { ...base, new: "<b>закат</b>" })).error, /знаки < и >/);
      assert.match((await run("tgedit_edit", ah, { ...base, new: "🤭 закат" })).error, /обычный эмодзи/);
      state.channelDown = true;
      assert.match((await run("tgedit_edit", ah, base)).error, /снимок канала недоступен \(ответ 503\)/);
      state.channelDown = false;
      const r = await run("tgedit_edit", ah, base);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.edit.draft_id, "channel");
      const pkg = (await run("tgedit", ah)).data.feed.packages.find((p) => p.id === r.data.edit.id);
      assert.deepEqual(pkg.edits, [{ post: 1190, action: "edit", old: "рассвет жатвы", new: "закат жатвы" }]);
      assert.deepEqual(checkPackage(pkg), [], "the package follows the engine schema");
      assert.match(pkg.why, /правка поста 1190 канала командой, без пакета в PR/);
      // any line of the post, not only the first; the second edit applies to the text with the first while the channel snapshot does not know it
      const second = await run("tgedit_edit", ah, { ...base, old: "ну правда", new: "честно-честно" });
      assert.equal(second.ok, true, second.error);
      assert.match(
        (await run("tgedit_edit", ah, { ...base, old: "рассвет", new: "х" })).error,
        /не найден/,
        "the first edit is already in the text",
      );
    } finally {
      done();
    }
  },
);

test(
  "tgedit_edit by post number: an edit the channel snapshot already has is not applied twice",
  { skip },
  async () => {
    const { ah, env, state, done } = await published();
    try {
      await give(env, "audience-head", "all");
      state.channel.posts.push({ id: 1190, date: "2026-12-03T19:00:00Z", text: "кот" });
      const first = await run("tgedit_edit", ah, { post: 1190, old: "кот", new: "кот и пёс", basis: BASIS });
      assert.equal(first.ok, true, first.error);
      // the engine applied the edit, the nightly channel snapshot was taken after it: it already has the edited text
      state.channel.posts[state.channel.posts.length - 1].text = "кот и пёс";
      state.channel.fetched_at = new Date(Date.now() + H).toISOString();
      const second = await run("tgedit_edit", ah, { post: 1190, old: "пёс", new: "лиса", basis: BASIS });
      assert.equal(second.ok, true, second.error);
    } finally {
      done();
    }
  },
);

test(
  "tg_pin (№692): pinning an existing post becomes a package with action=pin; needs the tg.pin grant, the post in the channel snapshot, state on or off",
  { skip },
  async () => {
    const { ah, env, state, done } = await published();
    try {
      state.channel.posts.push({ id: 1190, date: "2026-12-03T19:00:00Z", text: "кот" });
      const base = { post: 1190, state: "on", basis: BASIS };
      assert.match(
        (await run("tg_pin", ah, base)).error,
        /не может tg\.pin/,
        "without a grant: refused with a request",
      );
      await give(env, "audience-head", "all", "tgedit.edit");
      assert.match((await run("tg_pin", ah, base)).error, /не может tg\.pin/, "tgedit.edit does not allow pinning");
      await give(env, "audience-head", "all", "tg.pin");
      assert.match((await run("tg_pin", ah, { ...base, state: "yes" })).error, /state/);
      assert.match((await run("tg_pin", ah, { ...base, post: 999 })).error, /поста 999 нет в снимке канала/);
      assert.match((await run("tg_pin", ah, { ...base, basis: "коротко" })).error, /basis/);
      const r = await run("tg_pin", ah, base);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.edit.action, "pin");
      const off = await run("tg_pin", ah, { ...base, state: "off" });
      assert.equal(off.ok, true, off.error);
      const feed = (await run("tgedit", ah)).data.feed.packages;
      const pkg = feed.find((p) => p.id === r.data.edit.id);
      assert.deepEqual(pkg.edits, [{ post: 1190, action: "pin", new: "on" }]);
      assert.deepEqual(checkPackage(pkg), [], "the package follows the engine schema");
      assert.match(pkg.why, /закреп или открепление поста 1190/);
      // a pin does not block a text edit of the same post: previous edits are counted only among edit
      const edit = await run("tgedit_edit", ah, { post: 1190, old: "кот", new: "кот и пёс", basis: BASIS });
      assert.equal(edit.ok, true, edit.error);
    } finally {
      done();
    }
  },
);

test(
  "tg_dm (№788): one private message is action=dm, post 0; needs the tg.dm grant, a valid @username, plain text up to 1000 characters, at most 3 per role per 24 hours",
  { skip },
  async () => {
    const { ah, env, done } = await published();
    try {
      const base = { to: "@venue_booking", text: "Hello! Writing about a collaboration.", basis: BASIS };
      assert.match((await run("tg_dm", ah, base)).error, /tg\.dm/, "without a grant: refused with a request");
      await give(env, "audience-head", "all", "tgedit.edit");
      assert.match((await run("tg_dm", ah, base)).error, /tg\.dm/, "tgedit.edit does not allow messaging");
      await give(env, "audience-head", "all", "tg.dm");
      assert.match((await run("tg_dm", ah, { ...base, to: "venue" })).error, /to:/);
      assert.match((await run("tg_dm", ah, { ...base, to: "@ab" })).error, /to:/, "too short");
      assert.match((await run("tg_dm", ah, { ...base, text: "  " })).error, /new/);
      assert.match((await run("tg_dm", ah, { ...base, text: "x".repeat(1001) })).error, /1000/);
      assert.match((await run("tg_dm", ah, { ...base, text: "see <a href='x'>here</a>" })).error, /text:/);
      assert.match((await run("tg_dm", ah, { ...base, basis: "short" })).error, /basis/);
      const exact = await run("tg_dm", ah, { ...base, text: "x".repeat(1000) });
      assert.equal(exact.ok, true, "1000 characters is the edge and passes");
      const again = await run("tg_dm", ah, base);
      assert.match(
        again.error,
        /followup=true/,
        "the last word in the chat is ours: a second message is not sent by itself",
      );
      assert.match(again.error, /@venue_booking/);
      const next = { ...base, followup: true };
      for (let i = 0; i < 2; i++)
        assert.equal((await run("tg_dm", ah, next)).ok, true, "a deliberate new message passes");
      assert.match((await run("tg_dm", ah, next)).error, /3/, "the fourth in 24 hours is refused");
      assert.equal(
        (await run("tg_dm", ah, { ...base, to: "@Another_Venue" })).error.includes("followup"),
        false,
        "a chat nobody wrote to is not held: only the daily limit answers",
      );
      const feed = (await run("tgedit", ah)).data.feed.packages;
      const pkg = feed.find((p) => p.id === exact.data.edit.id);
      assert.deepEqual(pkg.edits, [{ post: 0, action: "dm", old: "@venue_booking", new: "x".repeat(1000) }]);
      assert.deepEqual(checkPackage(pkg), [], "the package follows the engine schema");
      assert.match(pkg.why, /@venue_booking/);
    } finally {
      done();
    }
  },
);

test(
  "tg_about (№692): the whole channel description is action=about, post 0; needs the tg.about grant; old and new required, up to 255 characters, no premium emoji",
  { skip },
  async () => {
    const { ah, env, done } = await published();
    try {
      const base = { old: "Скетчи Тёмы", new: "Скетчи Тёмы из Вены. Смотри, где удобно", basis: BASIS };
      assert.match((await run("tg_about", ah, base)).error, /не может tg\.about/);
      await give(env, "audience-head", "all", "tg.about");
      assert.match((await run("tg_about", ah, { ...base, old: "" })).error, /old/);
      assert.match((await run("tg_about", ah, { ...base, new: "x".repeat(256) })).error, /255/);
      assert.match((await run("tg_about", ah, { ...base, new: base.old })).error, /совпадает/);
      assert.match((await run("tg_about", ah, { ...base, new: `ну ${PREMIUM}` })).error, /tg-emoji/);
      const r = await run("tg_about", ah, base);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.edit.post, 0);
      const pkg = (await run("tgedit", ah)).data.feed.packages.find((p) => p.id === r.data.edit.id);
      assert.deepEqual(pkg.edits, [{ post: 0, action: "about", old: base.old, new: base.new }]);
      assert.deepEqual(checkPackage(pkg), [], "the package follows the engine schema");
      assert.match(pkg.why, /замена описания канала/);
      assert.equal((await run("tg_about", ah, { ...base, new: "x".repeat(255) })).ok, true, "exactly 255 is allowed");
    } finally {
      done();
    }
  },
);

test("package schema: pin has new on or off and post > 0; about has old and new up to 255 characters, post 0", () => {
  const pkg = (edits) => ({ id: "692-test", author: "senior-dev", why: "проверка", edits });
  assert.deepEqual(checkPackage(pkg([{ post: 5, action: "pin", new: "on" }])), []);
  assert.deepEqual(checkPackage(pkg([{ post: 0, action: "about", old: "a", new: "b" }])), []);
  const bad = (e) => checkPackage(pkg([e])).join(";");
  assert.match(bad({ post: 5, action: "pin", new: "yes" }), /on или off/);
  assert.match(bad({ post: 5, action: "pin" }), /нужен new/);
  assert.match(bad({ post: 0, action: "pin", new: "on" }), /post > 0/);
  assert.match(bad({ post: 3, action: "about", old: "a", new: "b" }), /post 0/);
  assert.match(bad({ post: 0, action: "about", new: "b" }), /нужен old/);
  assert.match(bad({ post: 0, action: "about", old: "a", new: "b".repeat(256) }), /до 255/);
});

test("checkLinkTo (№672): only an https address of the site, the site itself or its subdomain", () => {
  for (const ok of [
    "https://tiktok.daetotyoma.com/devochke-tsvety",
    "https://daetotyoma.com/collabs/?s=tg-post",
    "https://YOUTUBE.daetotyoma.com/x",
  ])
    assert.equal(checkLinkTo(ok), null, ok);
  for (const bad of [
    "",
    "tiktok.daetotyoma.com",
    "http://tiktok.daetotyoma.com/x",
    "https://a.b/ <x>",
    "https://x.y/a b",
  ])
    assert.equal(checkLinkTo(bad).error, "tgedits.link_invalid", bad);
  for (const bad of [
    "https://vm.tiktok.com/ZN8X5C98D/",
    "https://evildaetotyoma.com/x",
    "https://daetotyoma.com.evil.io/x",
    "https://daetotyoma.com@evil.io/x",
  ])
    assert.equal(checkLinkTo(bad).error, "tgedits.link_host", bad);
  const c = cellsOf("рассвет жатвы\n\nсмотри тут", false);
  const link = "https://tiktok.daetotyoma.com/x";
  assert.equal(
    checkEdit(c, "тут", "тут", { anywhere: true }).error,
    "tgedits.new_same",
    "without a link, replacing with the same is refused",
  );
  assert.equal(checkEdit(c, "тут", "тут", { anywhere: true, link }).ok, true, "with a link the words stay");
  assert.equal(checkEdit(c, "тут", "тут", { anywhere: true, link: "https://a.b/" }).error, "tgedits.link_host");
  assert.equal(
    checkEdit(c, "тут", '<tg-emoji emoji-id="5413511100685658345">🐱</tg-emoji> тут', { anywhere: true, link }).error,
    "tgedits.link_emoji",
  );
});

test(
  "tgedit_edit italic: {i}…{/i} in new goes to the package as plain words plus an italic range, later edits see the plain text",
  { skip },
  async () => {
    const { ah, env, state, done } = await published();
    try {
      await give(env, "audience-head", "all");
      state.channel.posts.push({ id: 1191, date: "2026-12-03T19:00:00Z", text: "LOUD TITLE\n\nbody words" });
      const r = await run("tgedit_edit", ah, {
        post: 1191,
        old: "LOUD TITLE",
        new: "{i}quiet{/i} title",
        basis: BASIS,
      });
      assert.equal(r.ok, true, r.error);
      const pkg = (await run("tgedit", ah)).data.feed.packages.find((p) => p.id === r.data.edit.id);
      assert.deepEqual(pkg.edits, [
        { post: 1191, action: "edit", old: "LOUD TITLE", new: "quiet title", italic: [[0, 5]] },
      ]);
      assert.deepEqual(checkPackage(pkg), []);
      // an unpaired mark is refused, and marks never reach the package text
      assert.match(
        (await run("tgedit_edit", ah, { post: 1191, old: "body", new: "{i}body", basis: BASIS })).error,
        /tgtext\.italic_unpaired|italic|\u043a\u0443\u0440\u0441\u0438\u0432/,
      );
      const next = await run("tgedit_edit", ah, { post: 1191, old: "quiet title", new: "x", basis: BASIS });
      assert.equal(next.ok, true, "the first edit applied to the plain text: old without marks is found");
    } finally {
      done();
    }
  },
);

test(
  "tgedit_edit link_to (№672): the post words get a link, the package carries link_to, no visible tags",
  { skip },
  async () => {
    const { ah, env, state, done } = await published();
    try {
      await give(env, "audience-head", "all");
      state.channel.posts.push({
        id: 1190,
        date: "2026-12-03T19:00:00Z",
        text: "☀️ рассвет жатвы\n\nсмотри: TikTok · YouTube",
      });
      const tiktok = "https://tiktok.daetotyoma.com/devochke-tsvety";
      const base = { post: 1190, old: "TikTok", link_to: tiktok, basis: BASIS };
      // an address not of the site, not https, with a tag — a refusal by code; <a> in new is still a refusal
      assert.match(
        (await run("tgedit_edit", ah, { ...base, link_to: "https://vm.tiktok.com/ZN8X5C98D/" })).error,
        /только на адрес сайта/,
      );
      assert.match(
        (await run("tgedit_edit", ah, { ...base, link_to: "javascript:alert(1)" })).error,
        /link_to: один адрес/,
      );
      assert.match(
        (await run("tgedit_edit", ah, { ...base, new: `<a href="${tiktok}">TikTok</a>` })).error,
        /знаки < и >/,
      );
      assert.match(
        (await run("tgedit_edit", ah, { ...base, new: "TikTok", link_to: "" })).error,
        /new совпадает с old/,
      );
      assert.match((await run("tgedit_edit", ah, { ...base, old: "нет такого" })).error, /не найден/);
      // new not given — the words stay, the link is added
      const r = await run("tgedit_edit", ah, base);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.edit.link_to, tiktok);
      assert.equal(r.data.edit.new, "TikTok");
      const pkg = (await run("tgedit", ah)).data.feed.packages.find((p) => p.id === r.data.edit.id);
      assert.deepEqual(pkg.edits, [{ post: 1190, action: "edit", old: "TikTok", new: "TikTok", link_to: tiktok }]);
      assert.deepEqual(checkPackage(pkg), [], "the package follows the engine schema");
      assert.equal(
        /<a\b|&lt;a/.test(JSON.stringify(pkg)),
        false,
        "the package has neither a link tag nor its escaped form",
      );
      // replacing words together with the link; the next edit goes by the text with the previous ones
      const second = await run("tgedit_edit", ah, {
        ...base,
        old: "YouTube",
        new: "ютуб",
        link_to: "https://youtube.daetotyoma.com/devochke-tsvety",
      });
      assert.equal(second.ok, true, second.error);
      assert.equal(second.data.edit.new, "ютуб");
      // an edit without link_to carries no key
      const plain = await run("tgedit_edit", ah, { post: 1190, old: "смотри", new: "глянь", basis: BASIS });
      assert.equal(plain.ok, true, plain.error);
      assert.equal("link_to" in plain.data.edit, false);
      const feed = (await run("tgedit", ah)).data.feed.packages;
      assert.equal("link_to" in feed.find((p) => p.id === plain.data.edit.id).edits[0], false);
      // the worker's log shows the address
      const log = await (await handleTgEdits(new Request("https://go.test/api/tg-edits"), env)).json();
      assert.equal(log.edits.filter((e) => e.link_to).length, 2);
    } finally {
      done();
    }
  },
);

test("checkEdit anywhere: any one line of the post; premium emoji and markup are not bypassed", () => {
  const c = cellsOf("первая строка\n\nвторая строка, ку", false);
  assert.equal(checkEdit(c, "вторая строка", "третья").error, "tgedits.old_outside_first_line");
  assert.equal(checkEdit(c, "вторая строка", "третья", { anywhere: true }).ok, true);
  assert.equal(checkEdit(c, "ку", "я", { anywhere: true }).ok, true);
});

test("builtEditsOf: only text edits of this post are taken from the build packages", () => {
  const raw = [
    { post: 1182, action: "edit", old: "а", new: "б" },
    { post: 1182, action: "delete" },
    { post: 1182, action: "link", old: "x", new: "y" },
    { post: 7, action: "edit", old: "в", new: "г" },
    { post: 1182, old: 5, new: "z" },
    null,
  ];
  assert.deepEqual(builtEditsOf(raw, 1182), [{ old: "а", new: "б" }]);
  assert.deepEqual(builtEditsOf("нет", 1182), []);
});

test(
  "tgedit_edit: a build package already replaced the line in the channel; old is taken from the channel, not the draft (№528)",
  { skip },
  async () => {
    const { pages, ah, built, env, done } = await published();
    try {
      await give(env, "audience-head");
      // a package like 493-cbfwq5s: replaced a piece of the first line of post 1182 in the channel; the draft in the database stayed as it was
      built.packages.push({
        id: "493-test",
        author: "audience-head",
        why: "проверка",
        edits: [{ post: 1182, action: "edit", old: "смотри где удобно", new: "всего сорок четыре зайца" }],
      });
      const base = { id: NEW.id, post: 1182, new: "ровно сорок четыре зайца", basis: BASIS };
      assert.match(
        (await run("tgedit_edit", ah, { ...base, old: "смотри где удобно" })).error,
        /не найден/,
        "the draft text is no longer in the channel",
      );
      const r = await run("tgedit_edit", ah, { ...base, old: "всего сорок четыре зайца" });
      assert.equal(r.ok, true, r.error);
      // an edit from tg_edits lands on top of the build's package
      const second = await run("tgedit_edit", ah, {
        id: NEW.id,
        old: "ровно сорок четыре зайца",
        new: "ровно сорок пять зайцев",
        basis: BASIS,
      });
      assert.equal(second.ok, true, second.error);
      // another's post and unrelated package actions do not affect the check
      built.packages.push({
        id: "494-test",
        author: "site-lead",
        why: "проверка",
        edits: [
          { post: 5, action: "edit", old: "ну правда", new: "х" },
          { post: 1182, action: "delete" },
        ],
      });
      assert.equal(
        (await run("tgedit_edit", ah, { id: NEW.id, old: "ну правда", new: "честно", basis: BASIS })).ok,
        true,
      );
    } finally {
      done();
    }
  },
);

test(
  "tgedit_edit: closed by default; without a grant refused with a reason and a ready request, even for audience-head",
  { skip },
  async () => {
    const { pages, ah, env, done } = await published();
    try {
      const base = { id: NEW.id, post: 1182, old: "ну правда", new: "честно-честно", basis: BASIS };
      const r = await run("tgedit_edit", ah, base);
      assert.equal(r.ok, false);
      assert.match(
        r.error,
        /Голова аудитории не может tgedit\.edit \(own\): причина — нет grant\. Заявка: Выдать «tgedit\.edit, own» роли audience-head/,
      );
      assert.equal(r.data.request.tags.includes("для-site-lead"), true);
      await give(env, "audience-head");
      assert.equal((await run("tgedit_edit", ah, base)).ok, true);
      await env.DB.prepare("UPDATE role_grants SET revoked_at = '2026-12-02T00:00:00Z'").run();
      assert.match(
        (await run("tgedit_edit", ah, { ...base, old: "честно-честно", new: "х" })).error,
        /нет grant/,
        "revocation takes effect at once",
      );
    } finally {
      done();
    }
  },
);

test(
  "tgedit_edit: scope own covers only posts published on the role's own yes; all covers any; a pause closes it",
  { skip },
  async () => {
    const { pages, env, done } = await published();
    try {
      const lead = await as(pages, "site-lead");
      const base = { id: NEW.id, post: 1182, old: "ну правда", new: "честно-честно", basis: BASIS };
      await give(env, "site-lead", "own");
      assert.match(
        (await run("tgedit_edit", lead, base)).error,
        /причина — область/,
        "the post was not approved by this role",
      );
      await env.DB.prepare("UPDATE role_grants SET scope = 'all'").run();
      assert.equal((await run("tgedit_edit", lead, base)).ok, true);
      await env.DB.prepare("UPDATE team_roles SET state = 'paused' WHERE id = 'site-lead'").run();
      assert.match(
        (await run("tgedit_edit", lead, { ...base, old: "честно-честно", new: "х" })).error,
        /причина — пауза/,
      );
    } finally {
      done();
    }
  },
);

test("tgedit_edit: Tyoma edits without a grant", { skip }, async () => {
  const { pages, done } = await published();
  try {
    const r = await run("tgedit_edit", await as(pages, "admin"), {
      id: NEW.id,
      post: 1182,
      old: "ну правда",
      new: "честно-честно",
      basis: BASIS,
    });
    assert.equal(r.ok, true, r.error);
  } finally {
    done();
  }
});
