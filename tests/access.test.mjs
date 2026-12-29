// Team → Commands → rights matrix (/admin/team/commands/access/): the role × MCP tool table is built from the same check the
// server makes (visible / refusal in mcp-server.mjs, the role's right — resolveRole in mcp-tokens.mjs), not from a second copy of rights.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accessModel, accessBody, whoOfRole } from "../functions/_lib/access.mjs";
import { ADMIN_CSS } from "./setup/admin-css.mjs";
import { refusal } from "../functions/_lib/mcp-server.mjs";
import { resolveRole, forgetRoles } from "../functions/_lib/mcp-tokens.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { headBar } from "../functions/_lib/kanban.mjs";
import { header, sectionOf, href } from "../functions/_lib/html.mjs";
import { viewHref } from "../functions/_lib/nav.mjs";
import { boardAdmin } from "../functions/_lib/board-http.mjs";
import { RIGHTS } from "../functions/_lib/labels.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

const DEPTS = [
  { id: "hq", name: "Штаб" },
  { id: "site", name: "Сайт" },
];
const ROLES = [
  { id: "admin", name: "админ", kind: "owner", mode: "human", state: "active" },
  { id: "dev", name: "Разработчик", kind: "worker", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "lead", name: "Тимлид", kind: "lead", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "ceo", name: "CEO", kind: "ceo", mode: "agent", state: "active", dept: "hq", has_token: true },
  { id: "arch", name: "Страж", kind: "controller", mode: "agent", state: "active", dept: "site", has_token: true },
  { id: "design", name: "Дизайнер", kind: "worker", mode: "agent", state: "paused", dept: "site", has_token: true },
  { id: "plan", name: "В плане", kind: "worker", mode: "agent", state: "planned", dept: "site" },
  { id: "gone", name: "Ушёл", kind: "worker", mode: "agent", state: "fired", dept: "site" },
  { id: "mail", name: "Почта", kind: "human", mode: "human", state: "active" },
];

/** Who is behind a role as the server sees it: a role — by token through resolveRole, Tyoma — by the owner's OAuth. */
async function serverWho(role) {
  forgetRoles();
  if (role.kind === "owner")
    return resolveRole({}, async () => ({ ok: true, status: 200, data: { owner: true } }), "Bearer dto_owner");
  return resolveRole({}, async () => ({ ok: true, status: 200, data: { role } }), `Bearer dt_${role.id}`);
}

test("access: every cell of the table matches the MCP server's refusal for that role", async () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  assert.equal(
    m.groups.reduce((n, g) => n + g.tools.length, 0),
    COMMANDS.filter((c) => c.scope !== "public").length,
    "the table has every tool of the registry",
  );
  for (const [j, col] of m.cols.entries()) {
    const who = await serverWho(col);
    const mine = whoOfRole(col);
    assert.deepEqual(
      [mine.right, !!mine.admin, mine.kind],
      [who.right, !!who.admin, who.kind],
      `${col.id}: the table sees the role the same way as the MCP entry`,
    );
    for (const g of m.groups)
      for (const t of g.tools) {
        const c = COMMANDS.find((x) => x.name === t.name);
        assert.equal(
          t.can[j],
          refusal(c, who, { paused: col.state === "paused" ? "" : null }) === null,
          `${col.id} · ${t.name}`,
        );
      }
  }
  const at = (id) => m.cols.findIndex((c) => c.id === id);
  assert.equal(m.counts[at("admin")], COMMANDS.filter((c) => c.scope !== "public").length, "Tyoma can do everything");
  assert.equal(
    m.counts[at("dev")],
    COMMANDS.filter((c) => c.scope !== "admin" && c.scope !== "public").length,
    'a role — everything except "Tyoma only"',
  );
  assert.equal(m.counts[at("design")], COMMANDS.filter((c) => c.scope === "read").length, "pause — read only");
});

test("access: columns are Tyoma and hired agents by department from the database, the lead first; humans, planned and fired roles are not", () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  assert.deepEqual(
    m.cols.map((c) => c.id),
    ["admin", "ceo", "lead", "design", "dev", "arch"],
  );
  assert.deepEqual(
    m.cols.map((c) => c.dept_name),
    ["", "Штаб", "Сайт", "Сайт", "Сайт", "Сайт"],
  );
  assert.deepEqual(
    accessModel({}).cols.map((c) => c.kind),
    ["owner"],
    "staff not received — Tyoma stays",
  );
});

test('access: markup is a table in .scroll.wide, checkbox cells labeled "role · command", departments as a header, rights in words from RIGHTS', () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  const html = accessBody({ m });
  // no edits means no differences, no role chosen, nothing expanded: an empty matrix is not drawn — a quiet block and a "Show matrix" link
  assert.ok(
    html.includes(
      '<div class="empty"><b>Различий нет</b><span>Каждая роль может всё, кроме команд, которые делает только Тёма.</span><br><a class="btn ghost" href="/admin/team/commands/access/?open=same#ac-same">Показать матрицу</a></div>',
    ),
    "a quiet block instead of the matrix",
  );
  assert.ok(
    !html.includes("<table") &&
      !html.includes('name="c"') &&
      !html.includes('action="/admin/dashboard/access/save"') &&
      !html.includes('class="savebar"'),
    "no table, no checkboxes, no save form",
  );
  assert.ok(html.includes("(сейчас: Дизайнер)"), "who is paused is in the lead-in");
  for (const text of Object.values(RIGHTS)) assert.ok(html.includes(text), text);
  assert.ok(!/<script|on[a-z]+=/i.test(html), "no scripts and no handlers in attributes");
  assert.ok(/\.ac-[a-z ]+[^{]*\{[^}]*position:sticky/.test(ADMIN_CSS), "the tool name does not scroll away sideways");
  const open = accessBody({ m, open: ["same"] });
  assert.ok(
    open.includes(
      '<div class="scroll wide ac-wrap" tabindex="0" role="region" aria-label="Матрица доступов"><table class="ac-table" data-ac-grid>',
    ) && !open.includes(phrase("access.showMatrix")),
    "expanded — the matrix in .scroll.wide instead of the quiet block",
  );
  assert.ok(
    open.includes('<th colspan="4">Сайт</th>') &&
      open.includes('<th colspan="1">Штаб</th>') &&
      open.includes(">виды ролей</th>"),
  );
  assert.ok(
    open.includes('<label class="fld ac-find"><span>Фильтр команд</span><input type="search" data-ac-find') &&
      !/Поиск|Найти/.test(open),
    'the local table search is called "Filter"',
  );
  assert.ok(!/<script|on[a-z]+=/i.test(open), "the matrix too — no scripts and no handlers in attributes");
  const locked = accessBody({ m: { ...m, locked: true } });
  assert.ok(
    locked.includes(phrase("access.lockedTitle")) &&
      locked.includes('<table class="ac-table" data-ac-grid>') &&
      !locked.includes(phrase("access.showMatrix")),
    "edits not read — the matrix is shown, no quiet block",
  );
  assert.ok(
    open.includes(
      '<input type="checkbox" name="c" value="r:dev:board_post" checked aria-label="Разработчик · board_post"',
    ),
    "a cell is a labeled checkbox",
  );
  assert.ok(
    open.includes('<td class="ac-pause" title="Дизайнер · board_post: роль на паузе') &&
      !open.includes('value="r:design:board_post"'),
    "a write for a paused role is not a switch",
  );
  assert.ok(open.includes('value="r:design:board"'), "a read for a paused role switches");
  assert.ok(!open.includes('value="r:admin:'), "Tyoma has no switches");
  assert.ok(
    open.includes(
      '<input type="checkbox" name="c" value="k:worker:board_post" checked aria-label="исполнители · board_post"',
    ),
    "a role kind has its own switch",
  );
  const tema = accessBody({ m, open: ["owner"] });
  // the matrix is open but "Every role has it" is collapsed: no differences — said in one line, "yes for all" rows and checkboxes are not drawn
  assert.ok(
    tema.includes("Различий нет: каждая роль может всё, кроме команд Тёмы.") &&
      tema.includes("Есть у всех ролей · ") &&
      tema.includes('<a href="/admin/team/commands/access/?open=owner%2Csame#ac-same">показать</a>') &&
      !tema.includes('name="c"'),
    "only differences and Tyoma's commands are open",
  );
  assert.ok(
    tema.includes("<code>team_hire</code>") && tema.includes('class="ac-lock"') && !tema.includes(':team_hire"'),
    "Tyoma's commands are shown with a lock, without checkboxes",
  );
  const kindHeads = open.match(/<th scope="col" class="ac-kind"[^]*?<\/th>/g) || [];
  assert.ok(
    kindHeads.length === 4 && !/контрол[её]р|тимлид|работник/i.test(kindHeads.join(" ")),
    "role kinds are named without labels",
  );
  assert.ok(
    /\.ac-table input\[type=checkbox\]\{[^}]*width:18px/.test(ADMIN_CSS) &&
      /\.ac-table\.one td\{[^}]*min-width:var\(--tap\)/.test(ADMIN_CSS),
    "on a phone a cell of the per-role list is at least 44 px",
  );
});

test("access: one column (?col=) — a list per role or kind with a chip in the title; on a phone with nothing chosen — role chips instead of the matrix", () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  const all = accessBody({ m });
  assert.ok(
    all.includes('<nav class="ac-roles m-only" aria-label="Выбрать роль">') &&
      all.includes('href="/admin/team/commands/access/?col=r%3Adev"') &&
      all.includes('href="/admin/team/commands/access/?col=k%3Aworker"'),
  );
  assert.ok(all.includes('<section class="card ac-card m-hide"'), "the whole matrix is not shown on a phone");
  const one = accessBody({ m, open: ["same"], only: "r:dev" });
  assert.ok(
    one.includes('class="ac-table one"') &&
      one.includes('<a class="back" href="/admin/team/commands/access/?open=same">← все роли</a>') &&
      one.includes('href="/admin/team/staff/dev/"'),
  );
  assert.ok(
    one.includes('name="c" value="r:dev:board_post"') &&
      !one.includes('name="c" value="r:lead:') &&
      !one.includes('name="c" value="k:'),
    "only the chosen role's cells",
  );
  assert.ok(
    one.includes('<input type="hidden" name="col" value="r:dev">') && one.includes('<section class="card ac-card"'),
    "the form remembers the column; on a phone the list is visible",
  );
  const kind = accessBody({ m, open: ["same"], only: "k:worker" });
  assert.ok(
    kind.includes("вид: исполнители · 2") &&
      kind.includes('name="c" value="k:worker:board_post"') &&
      !kind.includes('name="c" value="r:'),
  );
  const unknown = accessBody({ m, open: ["same"], only: "r:nobody" });
  assert.ok(
    !unknown.includes('class="ac-table one"') &&
      unknown.includes('<table class="ac-table" data-ac-grid>') &&
      unknown.includes('<input type="hidden" name="col" value="">'),
    "an unknown column — the usual matrix",
  );
  assert.ok(
    !accessBody({ m, only: "r:nobody" }).includes("<table") &&
      accessBody({ m, only: "r:nobody" }).includes(phrase("access.showMatrix")),
    "an unknown column with nothing expanded — as with no choice: the quiet block",
  );
  assert.ok(
    accessBody({ m, only: "r:dev" }).includes('class="ac-table one"') &&
      !accessBody({ m, only: "r:dev" }).includes(phrase("access.showMatrix")),
    "a role is chosen — its list, not the quiet block",
  );
});

test('"Access" is the rights matrix inside "Commands" of the "Team" section (formerly "Timesheet" → "Access"): no menu item or tabs of its own; the page comes from the team command', async () => {
  assert.equal(sectionOf("team.commands.access").section.name, "Команда");
  assert.equal(sectionOf("team.commands.access").page.id, "team.commands", "a page inside an item highlights its item");
  assert.equal(href("team.commands.access"), "/admin/team/commands/access/");
  assert.ok(
    /<a href="\/admin\/team\/commands\/" class="cur" aria-current="page">Команды<\/a>/.test(
      header("team.commands.access"),
    ) && /<a href="\/admin\/team\/spend\/" class="cur" aria-current="page">Расход<\/a>/.test(header("team.spend")),
    "section pages are in the admin header",
  );
  assert.ok(
    !/>Доступы<\/a>|>Активность<\/a>|>Токены<\/a>/.test(header("team.commands.access")),
    'no separate "Access", "Activity", "Tokens" items in the menu',
  );
  for (const v of ["time", "access", "board"])
    assert.ok(!headBar("/admin/dashboard", v).includes('class="views'), `${v}: no third level of tabs`);
  assert.ok(headBar("/admin/dashboard", "access").includes("<h1>Матрица прав</h1>"));
  assert.deepEqual(
    [viewHref("access", { col: "r:dev" }), viewHref("time", { days: 7 })],
    ["/admin/team/commands/access/?col=r%3Adev", "/admin/team/spend/?days=7"],
    'the "Access" view is a page inside "Commands", "Activity" is a block of "Usage"',
  );
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const p = new URL(String(u)).pathname;
    if (p === "/api/team")
      return new Response(JSON.stringify({ roles: ROLES, departments: DEPTS }), {
        headers: { "content-type": "application/json" },
      });
    if (p === "/api/board")
      return new Response(JSON.stringify({ notes: [] }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ error: "нет" }), { status: 404 });
  };
  try {
    const url = new URL("https://daetotyoma.com/admin/team/commands/access/");
    const env = { DASHBOARD_PASSWORD: "x", GO_URL: "https://go.test" };
    const res = await boardAdmin(new Request(url, { headers: { accept: "text/html" } }), env, url, "", {
      view: "access",
    });
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("content-security-policy").includes("script-src 'self'"));
    assert.ok(html.includes("<title>Матрица прав — админка daetotyoma.com</title>"));
    // no edits — the page opens with a quiet block: the matrix behind "Show matrix", the log and the script in place
    assert.ok(
      html.includes(
        '<a class="btn ghost" href="/admin/team/commands/access/?open=same#ac-same">Показать матрицу</a>',
      ) &&
        !html.includes('<table class="ac-table"') &&
        !html.includes('action="/admin/dashboard/access/save"'),
    );
    assert.ok(html.includes('<script src="/admin/access.js" defer></script>') && html.includes(phrase("access.log")));
    const openUrl = new URL("https://daetotyoma.com/admin/team/commands/access/?open=same");
    const full = await (
      await boardAdmin(new Request(openUrl, { headers: { accept: "text/html" } }), env, openUrl, "", { view: "access" })
    ).text();
    assert.ok(full.includes("<title>Матрица прав — админка daetotyoma.com</title>"));
    assert.ok(
      full.includes('<span class="ac-vn">Разработчик</span>') &&
        full.includes(`может, из ${COMMANDS.filter((c) => c.scope !== "public").length}`),
    );
    assert.ok(
      full.includes('<script src="/admin/access.js" defer></script>') &&
        full.includes('action="/admin/dashboard/access/save"') &&
        full.includes(phrase("access.log")),
    );
    globalThis.fetch = async () => new Response("x", { status: 503 });
    const down = await (
      await boardAdmin(new Request(url, { headers: { accept: "text/html" } }), env, url, "", { view: "access" })
    ).text();
    assert.ok(down.includes("Штат не получен"), "the worker did not answer — it says so on the page itself");
  } finally {
    globalThis.fetch = real;
  }
});

test("ceo sees every command of the registry, like Tyoma, even with a command switched off in the edits; the server instruction tells it so", async () => {
  const { visible } = await import("../functions/_lib/access.mjs");
  const { instructionsFor } = await import("../functions/_lib/mcp-server.mjs");
  const ceo = {
    id: "ceo",
    name: "CEO",
    kind: "ceo",
    state: "active",
    right: "write",
    access: { roles: { ceo: { team_brief: false } }, kinds: {} },
  };
  assert.equal(
    visible(ceo).length,
    COMMANDS.filter((c) => c.scope !== "public").length,
    "ceo has Tyoma's rights (decision 06.12.2026)",
  );
  assert.ok(visible(ceo).some((c) => c.name === "team_brief"));
  assert.match(instructionsFor({ role: ceo }, ceo), /Права ceo такие же, как у Тёмы/);
  const dev = { id: "dev", name: "Разработчик", kind: "worker", state: "active", right: "write" };
  assert.doesNotMatch(instructionsFor({ role: dev }, dev), /Права ceo/);
  assert.ok(!visible(dev).some((c) => c.name === "team_brief"));
});
