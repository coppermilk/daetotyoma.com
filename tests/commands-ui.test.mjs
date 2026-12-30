// Team → Commands (/admin/team/commands/, functions/_lib/commands-page.mjs) and registry parity with the interface:
// every command has a form from its schema, an admin page (ui.page: a menu item or a page inside an item — SUBPAGES) or the mark
// "only agents or machines call it" (ui.caller); irreversible (confirm) is marked ui.danger. A new command without an interface
// fails this test — there is no "later". Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { PAGES, SUBPAGES, href } from "../functions/_lib/nav.mjs";
import { fieldsOf, formable, parseInput, tableRows, formHtml } from "../functions/_lib/commands-page.mjs";
import { withAdmin } from "./setup/admin.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ui.page — the id of a menu item or a page inside an item: anything href(id) knows, nothing beyond the section map
const ids = new Set([...PAGES.map((p) => p.id), ...Object.keys(SUBPAGES)]);
const post = (hit, path, fields, headers = {}) =>
  hit(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields),
  });

test("parity: every registry command has an interface — a page, a form from the schema or the «agents/machines only» mark", () => {
  assert.ok(COMMANDS.length >= 82, "the registry did not shrink");
  for (const c of COMMANDS) {
    const ui = c.ui || {};
    assert.ok(
      ui.page || ui.caller || formable(c),
      `${c.name}: neither ui.page nor ui.caller, and a form from the schema cannot run it — give the command an interface`,
    );
    if (ui.page) {
      assert.ok(ids.has(ui.page), `${c.name}: ui.page «${ui.page}» — no such page in nav.mjs`);
      assert.match(
        href(ui.page),
        /^\/admin\/[a-z-]+\/(?:[a-z-]+\/)*$/,
        `${c.name}: href(«${ui.page}») gives the page address`,
      );
    }
    if (ui.caller) assert.ok(["agent", "machine"].includes(ui.caller), `${c.name}: ui.caller is agent or machine`);
    assert.ok(!(ui.page && ui.caller), `${c.name}: either its own page or «agents/machines only»`);
    if (c.confirm)
      assert.equal(
        ui.danger,
        true,
        `${c.name}: the command has confirm — it needs ui.danger (confirmation and reason)`,
      );
    if (ui.danger)
      assert.equal(typeof c.confirm, "function", `${c.name}: ui.danger without confirm — nothing to ask with`);
  }
});

test("parity: 10 commands without a page run through a form from the schema (4 writes and 6 reads; the competitor card is written by the form on «Competitors»), the rest — from a page or agents/machines only", () => {
  const bare = COMMANDS.filter((c) => !c.ui?.page && !c.ui?.caller)
    .map((c) => c.name)
    .sort();
  assert.deepEqual(bare, [
    "clicks",
    "inbox",
    "instagram_account",
    "links_backup",
    "poll",
    "post_archive",
    "post_own",
    "post_revoke",
    "post_text",
    "telegram",
    "tg_about",
    "tg_comments",
    "tg_dm",
    "tg_dm_replies",
    "tg_draft_skip",
    "tg_drafts",
    "tg_pin",
    "tgedit_edit",
    "youtube_analytics",
  ]);
  assert.deepEqual(
    COMMANDS.filter((c) => c.ui?.caller)
      .map((c) => `${c.name}:${c.ui.caller}`)
      .sort(),
    [
      "ask:agent",
      "brief_propose:agent",
      "collab_request:agent",
      "doc_get:agent",
      "doc_list:agent",
      "doc_put:agent",
      "drive_read:agent",
      "drive_search:agent",
      "file_delete:agent",
      "file_get:agent",
      "file_list:agent",
      "file_put:agent",
      "grant_give:agent",
      "grant_list:agent",
      "grant_revoke:agent",
      "inbox_report:machine",
      "media_kit:agent",
      "memo:agent",
      "session_fail:machine",
      "skill_add:agent",
      "skill_propose:agent",
      "start:agent",
      "team_text:agent",
      "tokens_report:machine",
      "tool_help:agent",
      "version_report:machine",
    ],
  );
  assert.deepEqual(
    COMMANDS.filter((c) => c.ui?.danger)
      .map((c) => c.name)
      .sort(),
    ["delete_link", "oauth_revoke", "team_dept", "team_state", "wake_test"],
  );
});

test("a form from the schema: enum — a select, boolean — a checkbox, number — a field with bounds, array — one per line, required ones are marked", () => {
  const poll = COMMANDS.find((c) => c.name === "poll");
  const f = Object.fromEntries(fieldsOf(poll).map((x) => [x.name, x]));
  assert.equal(f.question.kind, "area");
  assert.equal(f.options.kind, "list");
  assert.equal(f.quiz.kind, "bool");
  const html = formHtml(poll);
  assert.match(html, /<textarea[^>]*name="options"/);
  assert.match(html, /type="checkbox"[^>]*name="quiz"/);
  assert.match(html, /name="_form"/);
  const feeds = COMMANDS.find((c) => c.name === "feeds_log");
  assert.match(formHtml(feeds), /<select[^>]*name="platform"/);
  assert.match(formHtml(feeds), /type="number"[^>]*name="days"/);
  assert.match(formHtml(feeds), /method="get"/, "a read is GET: the answer opens by address");
  assert.match(formHtml(poll), /method="post"/);
});

test("form parsing: empty values stay out of the input, numbers and lists are converted, errors are per field", () => {
  const links = COMMANDS.find((c) => c.name === "links");
  assert.deepEqual(parseInput(links, new URLSearchParams("q=снейп&limit=5")).input, { q: "снейп", limit: 5 });
  assert.deepEqual(parseInput(links, new URLSearchParams("q=&limit=")).input, {});
  assert.match(parseInput(links, new URLSearchParams("limit=abc")).errors.limit, /число/);
  const poll = COMMANDS.find((c) => c.name === "poll");
  const ok = parseInput(poll, new URLSearchParams("question=Что лучше?&options=раз%0Aдва%0A%0Aтри&quiz=1&_form=1"));
  assert.equal(ok.input.question, "Что лучше?");
  assert.deepEqual(ok.input.options, ["раз", "два", "три"]);
  assert.equal(ok.input.quiz, true);
  assert.equal(ok.input.multiple_choice, false, "the form is submitted, the checkbox is unchecked — false");
  assert.equal(
    parseInput(poll, new URLSearchParams("question=x")).input.quiz,
    undefined,
    "an address without the form leaves checkboxes alone",
  );
  const visitor = COMMANDS.find((c) => c.name === "visitor");
  assert.equal(typeof parseInput(visitor, new URLSearchParams("_form=1&code=")).errors, "object");
  const rows = tableRows({
    total: 2,
    links: [
      { slug: "a", n: 1 },
      { slug: "b", n: 2 },
    ],
  });
  assert.equal(rows.key, "links");
  assert.equal(rows.rows.length, 2);
  assert.equal(tableRows({ a: 1 }), null);
});

test("routes: a list with all commands and search, a command page, a read runs at once, the menu knows the address", async () => {
  await withAdmin(async ({ hit }) => {
    const list = await hit("/admin/team/commands/");
    assert.equal(list.status, 200);
    const html = await list.text();
    for (const c of COMMANDS) assert.ok(html.includes(`/admin/team/commands/${c.name}/`), `the list has ${c.name}`);
    assert.match(
      html,
      new RegExp(escapeRe(`<title>${phrase("commandsPage.title")} — ${phrase("shell.titleSuffix")}</title>`)),
    );
    assert.match(
      html,
      new RegExp(
        `<a href="/admin/team/commands/"[^>]*aria-current="page">${escapeRe(phrase("nav.team.commands"))}</a>`,
      ),
      "the menu item is highlighted",
    );
    assert.ok(
      html.includes(
        `<label>${phrase("commandsPage.list.filter")}<input name="q" value="" placeholder="telegram" type="search"></label><button type="submit">${phrase("commandsPage.list.apply")}</button>`,
      ) && !new RegExp(`<button[^>]*>${escapeRe(phrase("search.submit"))}</button>`).test(html),
      "the local search is «Filter» with an «Apply» button",
    );
    assert.ok(
      html.includes(
        `<a class="btn ghost" href="/admin/team/commands/access/">${phrase("commandsPage.list.matrix")}</a>`,
      ) && !/>Доступы<\/a>/.test(html),
      "rights open with the «Rights matrix» button, not with an «Access» menu item",
    );
    const found = await (await hit("/admin/team/commands/?q=poll")).text();
    assert.ok(found.includes("/admin/team/commands/poll/") && !found.includes("/admin/team/commands/feeds/"));
    assert.equal((await hit("/admin/team/commands")).status, 200, "and without the trailing «/»");
    for (const [was, now] of [
      ["/admin/system/commands/", "/admin/team/commands/"],
      ["/admin/system/commands/poll/", "/admin/team/commands/poll/"],
      ["/admin/system/commands/?q=poll", "/admin/team/commands/?q=poll"],
    ]) {
      const r = await hit(was);
      assert.deepEqual([r.status, r.headers.get("location")], [302, now], `the old address ${was} moved`);
    }
    const one = await hit("/admin/team/commands/poll/");
    assert.equal(one.status, 200);
    assert.match(await one.text(), /name="options"/);
    assert.equal((await hit("/admin/team/commands/nope/")).status, 404);
    const read = await hit("/admin/team/commands/links/?limit=3&_form=1");
    assert.equal(read.status, 200);
    assert.match(
      await read.text(),
      /Готово|не получилось/,
      "the read ran at once, the result or the reason is on the page",
    );
    const agent = await (await hit("/admin/team/commands/memo/")).text();
    assert.match(agent, /только агенты/);
    assert.doesNotMatch(agent, /<form method="post" action="\/admin\/team\/commands\/memo\/"/);
  });
});

test("write: a form from its own page runs the command, from another site — refused; field errors do not call the command", async () => {
  await withAdmin(async ({ hit, calls }) => {
    const foreign = await post(
      hit,
      "/admin/team/commands/poll",
      { question: "a", options: "x\ny" },
      { "sec-fetch-site": "cross-site" },
    );
    assert.equal(foreign.status, 403);
    const bad = await post(hit, "/admin/team/commands/poll", { question: "", options: "x" });
    assert.match(await bad.text(), new RegExp(escapeRe(phrase("commandsPage.error.required"))));
    assert.equal(calls.filter((c) => c.method === "POST").length, 0, "with a field error the command is not called");
    const ok = await post(hit, "/admin/team/commands/create_link", {
      url: "https://example.com/a",
      slug: "proba",
      note: "проба",
      _form: "1",
    });
    assert.equal(ok.status, 200);
    assert.ok(
      calls.some((c) => c.method === "POST" && /links/.test(c.path)),
      "the command reached the worker",
    );
    assert.match(await ok.text(), /Готово|не получилось/);
  });
});

test("irreversible: first a question in the command's words, without a reason it does not run, with a reason it runs and is logged", async () => {
  await withAdmin(async ({ hit, calls, kv }) => {
    const first = await post(hit, "/admin/team/commands/delete_link", { name: "snape", _form: "1" });
    const t = await first.text();
    assert.match(t, /Удалить короткую ссылку snape\?/);
    assert.match(t, /name="reason"/);
    assert.ok(
      !calls.some((c) => c.method === "DELETE" || /delete/i.test(c.path)),
      "nothing is deleted at the first step",
    );
    const noReason = await post(hit, "/admin/team/commands/delete_link", {
      name: "snape",
      _form: "1",
      confirmed: "1",
      reason: "  ",
    });
    assert.match(await noReason.text(), new RegExp(escapeRe(phrase("commandsPage.confirm.noReason"))));
    const done = await post(hit, "/admin/team/commands/delete_link", {
      name: "snape",
      _form: "1",
      confirmed: "1",
      reason: "дубль ссылки",
    });
    assert.equal(done.status, 200);
    const log = JSON.parse(kv.get("commands:danger"));
    assert.equal(log[0].name, "delete_link");
    assert.equal(log[0].reason, "дубль ссылки");
    assert.match(await (await hit("/admin/team/commands/")).text(), /дубль ссылки/, "the log is visible on the list");
  });
});

test("«Competitors»: under the cards a form from the competitor_set schema, submitted to the commands page", async () => {
  await withAdmin(async ({ hit }) => {
    const was = await hit("/admin/analytics/competitors/");
    assert.deepEqual(
      [was.status, was.headers.get("location")],
      [302, "/admin/team/docs/competitors/"],
      "the old «Competitors» address moved to «Documents»",
    );
    const html = await (await hit("/admin/team/docs/competitors/")).text();
    assert.match(html, /<form method="post" action="\/admin\/team\/commands\/competitor_set\/"/);
    assert.match(html, /name="strengths"/);
    assert.match(html, new RegExp(escapeRe(phrase("competitors.saveCard"))));
  });
});
