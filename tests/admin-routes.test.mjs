// Admin routes that must not break (docs/ADMIN.md, «Не ломать»): agents rely on them (/admin/api/…), so do the wake signal
// (/admin/dashboard/N, /admin/dashboard/task/N), NAS and Windows reports (PUT /admin/versions/<project>), sign-in
// (password and Google) and page scripts. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS } from "../functions/_lib/commands.mjs";

import { withAdmin, PASSWORD, auth, NOTE } from "./setup/admin.mjs";

test("do not break: /admin/api/ is the table of contents of read commands, /admin/api/<command> answers JSON without a redirect", async () => {
  await withAdmin(async ({ hit }) => {
    const index = await hit("/admin/api/");
    assert.equal(index.status, 200);
    const j = await index.json();
    const read = COMMANDS.filter((c) => c.scope === "read").map((c) => c.name);
    assert.deepEqual(
      j.commands.map((c) => c.name),
      read,
      "all read commands, in registry order",
    );
    assert.ok(j.commands.every((c) => c.url === `https://daetotyoma.com/admin/api/${c.name}`));
    for (const name of ["feeds", "growth", "board", "team", "links", "usage"]) {
      const r = await hit(`/admin/api/${name}`);
      assert.ok(![301, 302, 303, 307, 308].includes(r.status), `${name}: no redirect`);
      assert.match(r.headers.get("content-type"), /application\/json/, name);
    }
    assert.equal((await hit("/admin/api/nope")).status, 404);
  });
});

test("do not break: registry command names referenced by role prompts and pages", () => {
  const names = new Set(COMMANDS.map((c) => c.name));
  for (const n of [
    "start",
    "memo",
    "team",
    "board",
    "board_post",
    "board_status",
    "board_plan",
    "board_vote",
    "board_archive",
    "ask",
    "catchup",
    "runs",
    "overview",
    "feeds",
    "feeds_log",
    "connections",
    "growth",
    "audience",
    "videos",
    "video",
    "subtitles",
    "site",
    "traffic",
    "links",
    "link",
    "links_stats",
    "create_link",
    "versions",
    "version_report",
    "usage",
    "autopost_queue",
    "post_drafts",
    "post_approve",
    "post_release",
    "post_revoke",
    "post_text",
    "post_archive",
    "posts_feed",
    "tgedit",
    "site_pages",
    "refresh",
  ])
    assert.ok(names.has(n), `command ${n}`);
});

test("do not break: wake links /admin/dashboard/task/N and /admin/dashboard/N open the thread instead of leading to another section", async () => {
  await withAdmin(async ({ hit }) => {
    const old = await hit("/admin/dashboard/task/390");
    assert.deepEqual(
      [old.status, old.headers.get("location")],
      [302, "/admin/team/board/task/390"],
      "the wake link to a task goes under the board (step 8 of the 08.12.2026 plan)",
    );
    const byNo = await hit("/admin/team/board/task/390");
    assert.equal(byNo.status, 200, "a task by number is the thread page under the board");
    assert.ok((await byNo.text()).includes("№390"));
    const byId = await hit("/admin/dashboard/1255");
    assert.equal(byId.status, 302, "the old task address by id goes to its number");
    assert.equal(byId.headers.get("location"), "/admin/team/board/task/390");
    const json = await hit("/admin/dashboard/task/390.json", { headers: { accept: "application/json" } });
    assert.equal(json.status, 200);
    assert.equal((await json.json()).note.task_no, 390, "machine formats are at the same address");
  });
});

test("do not break: board writes and version reports are not redirected (only a page GET gets a redirect)", async () => {
  await withAdmin(async ({ hit, calls, env }) => {
    const post = await hit("/admin/dashboard/1255/status/doing", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: "{}",
    });
    assert.ok(![301, 302, 307, 308].includes(post.status), "a status POST is handled in place");
    assert.ok(
      calls.some((c) => c.method !== "GET" && c.path.startsWith("/api/board")),
      "the request reached the worker",
    );
    const put = await hit("/admin/versions/minion2-nas", {
      method: "PUT",
      headers: { authorization: "", "x-board-key": env.VERSIONS_KEY, "content-type": "application/json" },
      body: JSON.stringify({ event: "heartbeat", ok: true }),
    });
    assert.ok(
      ![301, 302, 303, 307, 308, 401].includes(put.status),
      `the report PUT was accepted with a token, without a password and without a redirect (status ${put.status})`,
    );
    assert.match(put.headers.get("content-type"), /application\/json/);
    const inbox = await hit("/admin/versions/minion2-nas/note", {
      method: "PUT",
      headers: { authorization: "", "x-board-key": env.VERSIONS_KEY, "content-type": "application/json" },
      body: '{"body":"x"}',
    });
    assert.ok(![301, 302, 303, 307, 308, 401].includes(inbox.status), "a message to the inbox too");
  });
});

test("do not break: sign-in — the password and Google addresses before the password; JSON outputs and page scripts after it", async () => {
  await withAdmin(async ({ hit }) => {
    assert.equal((await hit("/admin/", { headers: { authorization: "" } })).status, 401, "no password — 401");
    assert.equal((await hit("/admin/")).status, 302, "with the password — to the first screen");
    const google = await hit("/admin/auth/google", { headers: { authorization: "" } });
    assert.notEqual(
      google.status,
      401,
      "the Google sign-in address answers before the password (not configured — its own page, not a password prompt)",
    );
    const logout = await hit("/admin/auth/logout", { method: "POST", headers: { authorization: "" } });
    assert.notEqual(logout.status, 404, "sign-out at its own address");
    for (const f of [
      "data.json",
      "videos.json",
      "videos.csv",
      "posts.json",
      "links.json",
      "audience.json",
      "docs.json",
      "subtitles.json",
      "docs-index.json",
      "board.js",
      "staff.js",
      "mention.js",
      "autopost.js",
      "access.js",
      "docs.js",
    ]) {
      assert.equal((await hit(`/admin/${f}`)).status, 200, `${f}: after the password`);
      assert.equal(
        (await hit(`/admin/${f}`, { headers: { authorization: "" } })).status,
        401,
        `${f}: no password — 401`,
      );
    }
  });
});

// ---------- pages moved to /admin/<section>/… ----------
import {
  SECTIONS,
  PAGES,
  SUBPAGES,
  MOVED_PAGES,
  MOVED_VIEWS,
  MOVED_PERMANENT,
  moved,
  href,
  viewHref,
} from "../functions/_lib/nav.mjs";

/** Old page addresses for people (two generations of the section map) → today's pages. */
const OLD = [
  ["/admin/overview/", "/admin/today/"],
  ["/admin/autopost/", "/admin/content/queue/"],
  ["/admin/feeds/posts/", "/admin/content/video/posts/"],
  ["/admin/tgedit/", "/admin/settings/status/?log=edits#log"],
  ["/admin/analytics/videos/", "/admin/content/video/"],
  ["/admin/analytics/", "/admin/analytics/growth/"],
  ["/admin/dashboard/", "/admin/team/board/"],
  ["/admin/dashboard", "/admin/team/board/"],
  ["/admin/dashboard?view=archive", "/admin/team/board/?view=archive"],
  ["/admin/dashboard?view=tools", "/admin/team/board/?view=tools"],
  ["/admin/dashboard?view=staff", "/admin/team/staff/"],
  ["/admin/dashboard?view=staff&role=strateg", "/admin/team/staff/strateg/"],
  ["/admin/dashboard?view=time", "/admin/team/spend/#activity"],
  ["/admin/dashboard?view=access", "/admin/team/commands/access/"],
  ["/admin/dashboard?view=usage", "/admin/team/commands/?calls=1#calls"],
  ["/admin/dashboard?view=rules", "/admin/team/docs/start/"],
  ["/admin/rules/", "/admin/team/docs/start/"],
  ["/admin/feeds/", "/admin/settings/connections/sources/"],
  ["/admin/feeds/log/", "/admin/settings/status/#log"],
  ["/admin/feeds/connections/", "/admin/settings/connections/"],
  ["/admin/versions/", "/admin/settings/status/"],
  ["/admin/versions/minion2-nas/", "/admin/settings/status/minion2-nas/"],
  ["/admin/pages/", "/admin/settings/site-pages/"],
  ["/admin/docs/", "/admin/team/docs/"],
  // six sections → five
  ["/admin/video/", "/admin/content/video/"],
  ["/admin/video/abc123/", "/admin/content/video/abc123/"],
  ["/admin/publish/queue/", "/admin/content/queue/"],
  ["/admin/publish/telegram/", "/admin/content/video/posts/"],
  ["/admin/publish/channel-edits/", "/admin/settings/status/?log=edits#log"],
  ["/admin/analytics/audience/", "/admin/analytics/growth/#audience"],
  ["/admin/analytics/competitors/", "/admin/team/docs/competitors/"],
  ["/admin/team/activity/", "/admin/team/spend/#activity"],
  ["/admin/team/limit/", "/admin/team/spend/#limit"],
  ["/admin/team/access/", "/admin/team/commands/access/"],
  ["/admin/team/rules/", "/admin/team/docs/start/"],
  ["/admin/system/connections/", "/admin/settings/connections/"],
  ["/admin/system/data/", "/admin/settings/connections/sources/"],
  ["/admin/system/data/log/", "/admin/settings/status/#log"],
  ["/admin/system/versions/", "/admin/settings/status/"],
  ["/admin/system/versions/minion2-nas/", "/admin/settings/status/minion2-nas/"],
  ["/admin/system/site-pages/", "/admin/settings/site-pages/"],
  ["/admin/system/commands/", "/admin/team/commands/"],
  ["/admin/system/commands/overview/", "/admin/team/commands/overview/"],
  ["/admin/system/usage/", "/admin/settings/status/?dev=1#usage"],
  ["/admin/system/tokens/", "/admin/team/spend/#tokens"],
  ["/admin/system/docs/", "/admin/team/docs/"],
  ["/admin/system/docs/admin/", "/admin/team/docs/admin/"],
  ["/admin/dashboard/task/390", "/admin/team/board/task/390"],
];

test("move: every old page address answers with a redirect to the new one, the query is kept; the redirect is temporary until acceptance", async () => {
  assert.equal(
    MOVED_PERMANENT,
    false,
    "302 until stage 2 is accepted: browsers remember 301 for a long time, a rollback would become impossible",
  );
  await withAdmin(async ({ hit }) => {
    for (const [from, to] of OLD) {
      const r = await hit(from);
      assert.equal(r.status, 302, `${from}: redirect`);
      assert.equal(r.headers.get("location"), to, from);
      assert.equal(r.headers.get("cache-control"), "no-store", `${from}: the redirect is not cached`);
    }
    assert.equal(
      (await hit("/admin/feeds/log/?days=30&platform=tiktok")).headers.get("location"),
      "/admin/settings/status/?days=30&platform=tiktok#log",
      "the query is kept, the block anchor goes at the end",
    );
    assert.equal(
      (await hit("/admin/dashboard?who=analyst&msg=ok")).headers.get("location"),
      "/admin/team/board/?who=analyst&msg=ok",
    );
    assert.equal(
      (await hit("/admin/dashboard?archived=1&kind=task")).headers.get("location"),
      "/admin/team/board/?view=archive&kind=task",
      "the old feed archive address",
    );
  });
});

test("move: writes (POST, PUT) and machine formats are not redirected; addresses outside the move map are left alone", async () => {
  await withAdmin(async ({ hit, env }) => {
    for (const [path, body] of [
      ["/admin/refresh", "platform=all"],
      ["/admin/pages", "path=/acting/&show=1"],
      ["/admin/autopost/cancel", "id=x"],
      ["/admin/feeds/traffic-sync", ""],
      ["/admin/dashboard", "kind=note&text=привет"],
    ]) {
      const r = await hit(path, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      assert.ok(![301, 302, 307, 308].includes(r.status), `POST ${path}: handled in place (status ${r.status})`);
    }
    const json = await hit("/admin/dashboard", { headers: { accept: "application/json" } });
    assert.notEqual(json.status, 302, "the note list for machines is at the old address");
    assert.match(json.headers.get("content-type"), /application\/json/);
    assert.notEqual((await hit("/admin/dashboard.json")).status, 302);
    const put = await hit("/admin/versions/minion2-nas", {
      method: "PUT",
      headers: { authorization: "", "x-board-key": env.VERSIONS_KEY, "content-type": "application/json" },
      body: '{"event":"heartbeat","ok":true}',
    });
    assert.ok(![301, 302, 303, 307, 308].includes(put.status), "a version report PUT — no redirect");
    assert.equal(moved("/analytics/site"), null);
    assert.equal(moved("/analytics/links/tg"), null);
    assert.equal(moved("/api/feeds"), null);
    assert.equal(moved("/dashboard/390"), null, "a note thread by id stays at its address");
    assert.equal(
      (await hit("/admin/dashboard/task/390.json", { headers: { accept: "application/json" } })).status,
      200,
      "machine formats of a task are at the old address",
    );
  });
});

test("new addresses: every menu page opens (200), of the form /admin/<section>/…, with no view in the query", async () => {
  for (const p of PAGES)
    assert.match(p.href, /^\/admin\/(today|team|content|analytics|settings)\/([a-z-]+\/){0,1}$/, p.id);
  assert.deepEqual(
    [SECTIONS.length, PAGES.length],
    [5, 15],
    'five sections and 15 pages (simplification plan 08.12.2026; "Content plan" — 11.12.2026)',
  );
  for (const spec of Object.values(MOVED_PAGES)) assert.ok(href(spec.split(/[?#]/)[0]), spec);
  for (const id of Object.values(MOVED_VIEWS)) assert.ok(href(id), id);
  for (const [id, to] of Object.entries(SUBPAGES))
    assert.ok(
      PAGES.some((p) => to.startsWith(p.href) && to !== p.href),
      `${id}: a page inside a menu item`,
    );
  assert.equal(viewHref("staff", { role: "ceo" }), "/admin/team/staff/?role=ceo");
  assert.equal(viewHref("archive"), "/admin/team/board/?view=archive");
  await withAdmin(async ({ hit }) => {
    for (const p of PAGES) {
      const r = await hit(p.href);
      assert.equal(r.status, 200, `${p.id} ${p.href}`);
      if (/text\/html/.test(r.headers.get("content-type") || "")) {
        const html = await r.text();
        if (html.includes('<header class="top">'))
          assert.ok(
            new RegExp(`aria-current="page">${p.name}</a>`).test(html),
            `${p.id}: the page is marked in the menu`,
          );
      }
    }
    assert.equal((await hit("/admin/settings/status/minion2-nas/")).status, 200, "project history");
    assert.equal((await hit("/admin/team/board/?view=archive")).status, 200);
    assert.equal((await hit("/admin/nope/")).status, 404);
  });
});

test("links in page markup go straight to the new addresses, not through a redirect", async () => {
  const fs = await import("node:fs");
  const dir = new URL("../functions/_lib/", import.meta.url);
  const OLD_HREF =
    /href="\/admin\/(overview|autopost|feeds|versions|pages|tgedit|rules|docs|video|publish|system)\/|href="\/admin\/analytics\/(videos\/|audience\/|competitors\/|")|href="\/admin\/team\/(activity|limit|access|rules)\/|href="\/admin\/dashboard(\/"|\/task\/|\?view=|")/;
  const bad = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".mjs") && f !== "nav.mjs")
    .filter((f) => OLD_HREF.test(fs.readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(bad, [], "old page addresses in links: use href(id) or viewHref() from nav.mjs");
});

test("role page: /admin/team/staff/<id>/ is its own page with tabs; the old card address (?role=) leads to it; no such role — 404", async () => {
  const { roleHref } = await import("../functions/_lib/nav.mjs");
  assert.equal(roleHref("ceo"), "/admin/team/staff/ceo/");
  assert.equal(roleHref("ceo", { tab: "launch" }), "/admin/team/staff/ceo/?tab=launch");
  const { onRequest } = await import("../functions/admin/[[path]].js");
  const real = globalThis.fetch;
  const roles = [
    { id: "admin", name: "админ", kind: "owner", mode: "human", state: "active" },
    {
      id: "ceo",
      name: "Стратег",
      kind: "ceo",
      mode: "agent",
      state: "active",
      reports_to: "admin",
      has_token: true,
      skills: [],
    },
  ];
  globalThis.fetch = async (input) => {
    const u = new URL(typeof input === "string" ? input : input.url);
    if (u.pathname === "/api/team") return Response.json({ roles, departments: [], days: 30 });
    return Response.json({});
  };
  const env = {
    DASHBOARD_PASSWORD: PASSWORD,
    GO_URL: "https://go.test",
    SOCIAL_URL: "https://social.test",
    ADMIN_KV: { get: async () => null, put: async () => {} },
    ASSETS: { fetch: async () => new Response("{}", { status: 200 }) },
  };
  const hit = (path) =>
    onRequest({
      request: new Request(`https://daetotyoma.com${path}`, {
        headers: { accept: "text/html", "sec-fetch-site": "same-origin", ...auth },
      }),
      env,
    });
  try {
    const page = await hit("/admin/team/staff/ceo/");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(
      (html.includes("Стратег") && html.includes('role="tablist"')) || html.includes('class="tabs"'),
      "role page with tabs",
    );
    for (const tab of ["Сейчас", "Инструкции", "Запуск", "Отдел и права"]) assert.ok(html.includes(tab), tab);
    assert.ok(/aria-current="page">Штат<\/a>/.test(html), '"Staff" is marked in the menu');
    for (const tab of ["instructions", "launch", "org"])
      assert.equal((await hit(`/admin/team/staff/ceo/?tab=${tab}`)).status, 200, tab);
    const old = await hit("/admin/team/staff/?role=ceo");
    assert.deepEqual([old.status, old.headers.get("location")], [303, "/admin/team/staff/ceo/"]);
    assert.equal((await hit("/admin/team/staff/nobody/")).status, 404, "no such role — 404, not an empty page");
  } finally {
    globalThis.fetch = real;
  }
});

test("old page names: not in the menu (neon redesign 01.12.2026), kept as hints in search", async () => {
  const { header, bottomNav } = await import("../functions/_lib/html.mjs");
  const { PAGES: pages } = await import("../functions/_lib/nav.mjs");
  const { findPages } = await import("../functions/_lib/search.mjs");
  const renamed = {
    today: "Обзор",
    "content.video": "Ролики",
    "content.queue": "Автопостинг",
    "team.spend": "Табель",
    "team.docs": "Регламент",
    "settings.connections": "Фиды",
    "team.commands": "Вызовы",
    "settings.status": "Версии",
  };
  for (const [id, old] of Object.entries(renamed)) {
    const p = pages.find((x) => x.id === id);
    assert.ok(p && p.was.includes(old) && p.name !== old, `${id}: the old name is in the search hints`);
  }
  const menus =
    header("team.spend") + header("today") + header("settings.connections.sources") + bottomNav("team.docs.start");
  assert.ok(
    !menus.includes("data-was") && !/раньше:|\((Табель|Регламент|Обзор|Ролики|Фиды)\)/.test(menus),
    "no extra captions in the header and the bottom bar",
  );
  assert.ok(
    menus.includes('class="cur" aria-current="page">Расход</a>') &&
      menus.includes('data-i="today" class="cur" aria-current="page">Сегодня</a>'),
    "sections have an icon, the current page is marked",
  );
  assert.ok(
    findPages("табель").some((p) => p.id === "team.spend") && findPages("регламент").some((p) => p.id === "team.docs"),
    "search by the old name works",
  );
  const { ADMIN_CSS } = await import("./setup/admin-css.mjs");
  assert.ok(
    !ADMIN_CSS.includes("data-was") &&
      /\[data-i\]::before\{[^}]*mask:var\(--i\)/.test(ADMIN_CSS) &&
      ADMIN_CSS.includes('[data-i=today]{--i:url("data:image/svg+xml,') &&
      !/^html\{--i-/m.test(ADMIN_CSS),
    "section icons are drawn by the shared stylesheet",
  );
});
