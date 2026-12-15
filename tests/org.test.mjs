// Staff as a graph: the tree and reporting rules (shared/org.mjs), the graph markup, the role card and hiring (functions/_lib/org.mjs).
// The deciding loop and firing checks are in the worker (tests/board-db.test.mjs); here — pure logic and what Tyoma sees.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  descendants,
  wouldCycle,
  bossProblem,
  bossOptions,
  headProblem,
  deptHead,
  defaultBoss,
  buildTree,
  kindFor,
  hired,
  isLive,
  teamSize,
  LIVE_MS,
} from "../shared/org.mjs";
import { POLICY } from "../workers/go/src/wake.mjs";
import { RIGHTS } from "../functions/_lib/labels.mjs";
import { orgSection, orgInner, hirePanel, deptPanel, staffFilters } from "../functions/_lib/org.mjs";
import { roleBody } from "../functions/_lib/role.mjs";
/** The role card is a page (role.mjs); in tests — all tabs in a row. */
const rolePanel = (o) => roleBody({ tab: "all", tasks: [], ...o });
import { ADMIN_CSS } from "./setup/admin-css.mjs";
const ORG_CSS = ADMIN_CSS; // staff styles are in the shared file
import { headBar } from "../functions/_lib/kanban.mjs";
import { DEPARTMENTS, CHART } from "./fixtures/team.mjs"; // test staff: the site's code has no departments or schema
import { t as phrase } from "../shared/phrases/admin.mjs";

const R = (id, kind, reports_to, extra = {}) => ({
  id,
  name: id,
  kind,
  reports_to: reports_to ?? null,
  state: "active",
  has_token: kind !== "human" && kind !== "owner",
  stats: {},
  ...extra,
});
const roles = [
  R("admin", "owner"),
  R("mail", "human", "admin"),
  R("ceo", "ceo", "admin"),
  R("director", "lead", "ceo"),
  R("marketer", "worker", "director"),
  R("seo", "worker", "director"),
  R("security", "controller", "admin"),
  R("old", "worker", "director", { state: "fired", pause_note: "не тянет" }),
];

test("subordinates and loops: direct and through a chain, the role itself is a loop too", () => {
  assert.deepEqual([...descendants(roles, "ceo")].sort(), ["director", "marketer", "old", "seo"]);
  assert.deepEqual([...descendants(roles, "marketer")], []);
  assert.ok(
    wouldCycle(roles, "ceo", "marketer") && wouldCycle(roles, "ceo", "ceo") && !wouldCycle(roles, "marketer", "ceo"),
  );
  // corrupted data (a loop in the database) does not hang the traversal
  const loop = [R("a", "worker", "b"), R("b", "worker", "a")];
  assert.deepEqual([...descendants(loop, "a")].sort(), ["b"]);
});

test("boss: why not, and whom to offer", () => {
  assert.equal(bossProblem(roles, "marketer", "ceo"), null);
  // a rule refusal is a code with params (shared/refusal.mjs), the edge builds the phrase
  assert.equal(bossProblem(roles, "marketer", "").error, "org.boss_required");
  assert.deepEqual(bossProblem(roles, "marketer", "nobody"), {
    error: "org.boss_not_found",
    params: { boss: "nobody" },
  });
  assert.equal(bossProblem(roles, "marketer", "old").error, "org.boss_fired");
  assert.equal(bossProblem(roles, "marketer", "mail").error, "org.boss_human");
  assert.equal(bossProblem(roles, "marketer", "marketer").error, "org.boss_self");
  assert.equal(bossProblem(roles, "ceo", "seo").error, "org.boss_cycle");
  // only ceo reports to Tyoma, a department boss only to ceo, ceo only to Tyoma; with no ceo in the team — to Tyoma
  assert.equal(bossProblem(roles, "marketer", "admin").error, "org.owner_over_ceo_only");
  assert.equal(bossProblem(roles, "director", "security").error, "org.lead_under_ceo_only");
  assert.equal(bossProblem(roles, "ceo", "security").error, "org.ceo_under_owner_only");
  assert.equal(bossProblem(roles, "ceo", "admin"), null);
  assert.equal(
    bossProblem(
      roles.filter((r) => r.id !== "ceo"),
      "marketer",
      "admin",
    ),
    null,
    "no ceo — hang it on Tyoma",
  );
  assert.equal(
    bossProblem(roles, "new", "director", { kind: "worker" }),
    null,
    "a new role (not yet in the list) — by its own kind",
  );
  assert.equal(bossProblem(roles, "new", "admin", { kind: "lead" }).error, "org.lead_under_ceo_only");
  // the boss list has neither the role itself, nor its subordinates, humans, departed roles or those the rule does not let in
  assert.deepEqual(
    bossOptions(roles, "director").map((r) => r.id),
    ["ceo"],
  );
  assert.deepEqual(
    bossOptions(roles, null)
      .map((r) => r.id)
      .sort(),
    ["ceo", "director", "marketer", "security", "seo"],
  );
  assert.deepEqual(
    bossOptions(roles, "ceo").map((r) => r.id),
    ["admin"],
  );
});

test("tree: from the owner down, departed roles separately, lost ones to the root", () => {
  const tree = buildTree(roles);
  assert.equal(tree.root.id, "admin");
  assert.deepEqual(
    tree.kids.get("admin").map((r) => r.id),
    ["ceo", "security", "mail"],
    "sibling order: ceo, controller, human",
  );
  assert.deepEqual(
    tree.kids.get("director").map((r) => r.id),
    ["marketer", "seo"],
  );
  assert.deepEqual(
    tree.fired.map((r) => r.id),
    ["old"],
  );
  // a departed boss → the nearest active one above; a chain to nowhere and a loop → the root
  const odd = [
    R("admin", "owner"),
    R("boss", "lead", "admin", { state: "fired" }),
    R("kid", "worker", "boss"),
    R("lost", "worker", "nobody"),
    R("a", "worker", "b"),
    R("b", "worker", "a"),
    R("free", "worker", null),
  ];
  const t = buildTree(odd);
  // loop a ↔ b: the first role goes to the root, the second stays under it — both visible
  assert.deepEqual(
    ["kid", "lost", "a", "b", "free"].map((id) => t.parent.get(id)),
    ["admin", "admin", "admin", "a", "admin"],
  );
  const reach = new Set();
  const walk = (r) => {
    reach.add(r.id);
    (t.kids.get(r.id) || []).forEach(walk);
  };
  walk(t.root);
  assert.deepEqual(
    [...reach].sort(),
    ["a", "admin", "b", "free", "kid", "lost"],
    "every live role gets into the graph",
  );
  assert.equal(buildTree([]).root, null);
});

test('team size has one definition (teamSize): Tyoma and hired roles; "planned" and "departed" separately; Tyoma is a human', () => {
  assert.deepEqual(
    teamSize(roles),
    { team: 7, hired: 6, agents: 5, humans: 2, planned: 0, fired: 1 },
    "Tyoma + mail, ceo, director, marketer, seo, security; the departed one separately",
  );
  const mixed = [
    R("admin", "owner"),
    R("ceo", "ceo", "admin", { state: "paused" }),
    R("soon", "worker", "ceo", { state: "planned" }),
    R("gone", "worker", "ceo", { state: "fired" }),
    R("hand", "worker", "ceo", { mode: "human" }),
    R("duo", "worker", "ceo", { mode: "mixed" }),
  ];
  assert.deepEqual(
    teamSize(mixed),
    { team: 4, hired: 3, agents: 2, humans: 2, planned: 1, fired: 1 },
    'paused is in the team; planned and departed are not; "who does it: human" is a human, "together" is an agent',
  );
  assert.deepEqual(
    teamSize(mixed.filter((r) => r.kind !== "owner")),
    { team: 3, hired: 3, agents: 2, humans: 1, planned: 1, fired: 1 },
    "without the owner in the list, Tyoma is not made up",
  );
  assert.deepEqual(
    [teamSize([]), teamSize(null)],
    [
      { team: 0, hired: 0, agents: 0, humans: 0, planned: 0, fired: 0 },
      { team: 0, hired: 0, agents: 0, humans: 0, planned: 0, fired: 0 },
    ],
  );
  const n = teamSize(mixed);
  assert.deepEqual(
    [n.team, n.agents + n.humans],
    [n.hired + 1, n.team],
    "numbers add up: team = Tyoma + hired = agents + humans",
  );
});

test("graph: nodes, plus, flags; the owner is not dragged, humans have no plus; names are escaped", () => {
  const html = orgSection({
    t: {
      days: 30,
      roles: roles.map((r) =>
        r.id === "marketer"
          ? { ...r, name: "<i>маркетолог</i>", state: "paused", stats: { queue: 3 } }
          : r.id === "seo"
            ? { ...r, has_token: false }
            : r,
      ),
    },
  });
  assert.equal((html.match(/class="og-node /g) || []).length, 7, "live roles; departed ones are in the list");
  assert.ok(
    html.includes('id="og"') &&
      html.includes('class="og-tree"') &&
      html.includes('data-cfg="{&quot;base&quot;:&quot;/admin/dashboard&quot;,&quot;query&quot;:&quot;&quot;}"'),
  );
  assert.ok(!/id="r-admin"[^>]*draggable/.test(html), "the owner is not dragged");
  assert.ok(/id="r-ceo"[^>]*draggable="true"/.test(html) && html.includes('data-boss="director"'));
  assert.ok(
    html.includes('href="/admin/team/staff/?add=ceo#og-panel"') && !html.includes("add=mail"),
    'humans have no "+"',
  );
  assert.ok(html.includes("&lt;i&gt;маркетолог&lt;/i&gt;") && !html.includes("<i>маркетолог"), "names are escaped");
  assert.ok(
    html.includes('og-st bad">пауза') &&
      !html.includes("испытание") &&
      html.includes('<span class="og-st bad">без ключа</span>') &&
      !html.includes('og-st bad">без токена') &&
      html.includes(phrase("org.queue", { count: 3 })),
  );
  assert.ok(
    html.includes('<a class="og-st og-queue" href="/admin/team/board/?who=marketer" draggable="false"') &&
      html.includes(">очередь 3</a>"),
    "the queue is a link to the board filtered by assignee",
  );
  assert.ok(!html.includes("?who=ceo"), "no queue — no link");
  assert.ok(html.includes(phrase("org.firedList", { count: 1 })) && html.includes("не тянет"));
  assert.ok(
    /<details class="og-fired"><summary>Расстались · 1<\/summary><ul><li><a href="\/admin\/team\/staff\/old\/"><b>old<\/b><\/a> /.test(
      html,
    ),
    "a departed role links to its card: it can be deleted for good there",
  );
  assert.ok(html.includes("на паузе") && html.includes(phrase("org.noKeyCount", { count: 1 })), "status line");
  // team size has one definition (shared/org.mjs teamSize): the team is Tyoma and hired roles (paused too), departed ones separately
  assert.ok(
    html.includes(
      '<p class="kb-status" role="note">&gt; в команде <b>7</b>: Тёма и 6 ролей <span>(агентов 5, людей с Тёмой 2)</span> · в плане <b>0</b> · <span class="bad">1 на паузе</span> · <span class="bad">без ключа: 1</span> · расстались: <b>1</b></p>',
    ),
    "the whole status line",
  );
  assert.ok(!html.includes("нанято <b>"), 'the old "hired N" count without Tyoma is gone');
  assert.ok(html.includes('id="kb-overlay" hidden') && html.includes('id="kb-toast"'));
  assert.ok(
    orgSection({ t: null }).includes("воркер go ещё не отвечает"),
    "no answer from the worker — a message, not an empty page",
  );
  assert.ok(orgInner([]).includes("никого нет"));
  // admin breakpoints are 600 · 900 · 1200: the staff tree is vertical up to 900px, horizontal from 901px (a pair with no gap)
  assert.ok(
    /@media\(max-width:900px\)\{\.og-scroll\{overflow-x:visible\}[^@]*\.og-tree ul>li::before\{/.test(ORG_CSS) &&
      ORG_CSS.includes(".og-tree ul>li::before"),
    "on a phone the tree is vertical",
  );
  assert.ok(
    /@media\(min-width:901px\)\{\.og-tree\{display:flex;/.test(ORG_CSS),
    "the horizontal tree starts at the next pixel, no gap between the rules",
  );
});

test("role card: edit, role token, pause, firing, deleting a departed role; without scripts everything is a form", () => {
  const t = { days: 30, roles };
  const html = rolePanel({ t, roles, base: "/admin/dashboard", id: "director" });
  assert.ok(
    html.includes('class="ph rp-head"') && html.includes("← Штат"),
    "the card is a page with its own header and a way back to the staff",
  );
  assert.ok(
    html.includes('action="/admin/dashboard/team/director/update"') &&
      html.includes('name="reports_to"') &&
      !html.includes('name="zone"') &&
      !html.includes('name="metric"') &&
      !html.includes('name="schedule"') &&
      html.includes('name="dept"') &&
      html.includes('name="mode"') &&
      html.includes('name="leads"') &&
      !html.includes('name="kind"'),
    'rights as checkboxes, no "kind" field',
  );
  assert.ok(!/>(контролёр|тимлид|работник)</.test(html) && !/[Ии]сполнител/.test(html), "no kind labels in the card");
  // the boss — without the role itself and its subordinates
  const sel = html.match(/<select name="reports_to">([\s\S]*?)<\/select>/)[1];
  assert.ok(
    sel.includes('value="ceo" selected') &&
      !sel.includes('value="admin"') &&
      !sel.includes('value="marketer"') &&
      !sel.includes('value="director"') &&
      !sel.includes('value="mail"') &&
      !sel.includes('value="old"'),
    "a lead gets only ceo",
  );
  assert.ok(
    html.includes('action="/admin/dashboard/team/director/rotate"') &&
      html.includes("Старый ключ перестанет работать сразу") &&
      html.includes(">Выпустить новый ключ</button>") &&
      !html.includes("Выпустить новый токен"),
  );
  assert.ok(
    html.includes('action="/admin/dashboard/team/director/pause"') &&
      html.includes('action="/admin/dashboard/team/director/fire"') &&
      html.includes(phrase("role.fireKids", { count: 2, boss: "ceo" })),
  );
  assert.ok(html.includes("add=director") && html.includes(phrase("role.addUnder")));
  assert.deepEqual(
    [...html.matchAll(/<h2 class="rp-tabname">([^<]*)<\/h2>/g)].map((m) => m[1]),
    [phrase("role.tabNow"), phrase("role.tabInstructions"), phrase("role.tabLaunch"), phrase("role.tabOrg")],
    'agent card tabs; "Run" without "and access"',
  );
  // no token — "issue token" without a question; paused — "unpause"; there is no probation — and no "probation passed" button either
  const noTok = rolePanel({
    t,
    roles: roles.map((r) => (r.id === "seo" ? { ...r, has_token: false } : r)),
    base: "/admin/dashboard",
    id: "seo",
  });
  assert.ok(
    noTok.includes(">Выдать ключ</button>") &&
      !noTok.includes("Выдать токен") &&
      !noTok.includes("Старый ключ перестанет") &&
      !noTok.includes("/confirm") &&
      !noTok.includes("испытани"),
  );
  const paused = rolePanel({
    t,
    roles: roles.map((r) => (r.id === "seo" ? { ...r, state: "paused", pause_note: "два прогона <пусто>" } : r)),
    base: "/admin/dashboard",
    id: "seo",
  });
  assert.ok(
    paused.includes("/team/seo/resume") &&
      !paused.includes("/team/seo/pause") &&
      paused.includes("два прогона &lt;пусто&gt;"),
  );
  // a human: no token or pause, no plus
  const human = rolePanel({ t, roles, base: "/admin/dashboard", id: "mail" });
  assert.ok(
    human.includes("У людей ключа и рутины нет") &&
      !human.includes("токена и рутины нет") &&
      !human.includes("/team/mail/rotate") &&
      !human.includes("/team/mail/pause") &&
      !human.includes("add=mail"),
  );
  // the owner: read only and "+ subordinate"; a departed role — read only; a nonexistent one — a message
  const owner = rolePanel({ t, roles, base: "/admin/dashboard", id: "admin" });
  assert.ok(!owner.includes("<form") && owner.includes("вершина штата") && owner.includes("add=admin"));
  const gone = rolePanel({ t, roles, base: "/admin/dashboard", id: "old" });
  assert.ok(gone.includes("добавьте роль заново") && gone.includes("ключ роли погашен"));
  // a departed role — read only and one action: "delete" for good, under confirmation (the write button is hidden under a disclosure)
  assert.ok(
    gone.includes(
      '<details class="confirm"><summary class="btn ghost">Удалить роль…</summary><form method="post" action="/admin/dashboard/team/old/remove"><p>Удалить «old» из штата насовсем?',
    ) && gone.includes('<button type="submit" class="danger">Да, удалить</button></form></details>'),
    "deleting asks for confirmation",
  );
  assert.equal(gone.split("<form").length - 1, 1, "a departed role has no other forms");
  for (const act of ["update", "rotate", "pause", "resume", "fire", "activate"])
    assert.ok(!gone.includes(`/team/old/${act}"`), `a departed role has no ${act} action`);
  assert.ok(
    !html.includes('/team/director/remove"') && !human.includes('/team/mail/remove"') && !owner.includes('/remove"'),
    '"delete" only for departed roles',
  );
  assert.ok(rolePanel({ t, roles, base: "/admin/dashboard", id: "zzz" }).includes(phrase("role.noSuchRole")));
});

test("hiring: the form under the chosen node, the default boss is the chosen one; without it — ceo", () => {
  const html = hirePanel({ roles, base: "/admin/dashboard", boss: "director" });
  assert.ok(
    html.includes('action="/admin/dashboard/hire"') &&
      html.includes("под «director»") &&
      html.includes('value="director" selected'),
  );
  const sel = html.match(/<select name="reports_to">([\s\S]*?)<\/select>/)[1];
  assert.ok(!sel.includes('value="mail"') && !sel.includes('value="old"'), "neither humans nor departed roles");
  assert.ok(
    hirePanel({ roles, base: "/admin/dashboard", boss: "mail" }).includes('value="ceo" selected'),
    "not under a human — ceo is offered",
  );
  assert.ok(
    hirePanel({ roles: roles.filter((r) => r.id !== "ceo"), base: "/admin/dashboard", boss: "mail" }).includes(
      'value="admin" selected',
    ),
    "without ceo — Tyoma",
  );
  assert.ok(
    orgSection({ t: { roles }, add: "ceo" }).includes('id="og-panel"') &&
      orgSection({ t: { roles } }).includes('href="/admin/team/staff/ceo/"'),
    "the panel is only for hiring; a role opens as its own page",
  );
  assert.ok(!orgSection({ t: { roles } }).includes('id="og-panel"'), "nothing chosen — no panel");
});

test('departments: the graph branches by department, planned roles are dimmed, filters and A/H/P badges; no "controller/lead/worker" words', () => {
  const chart = CHART.map((r) => ({ ...r, state: "planned", has_token: false, stats: {} }));
  const all = [
    R("admin", "owner", null, { mode: "human" }),
    R("mail", "human", "admin", { mode: "human" }),
    ...chart.map((r) => (r.id === "analyst" ? { ...r, state: "active", has_token: true } : r)),
  ];
  const T = (roles) => ({ days: 30, roles, departments: DEPARTMENTS }); // departments come from the database (team → departments)
  const html = orgSection({ t: T(all) });
  assert.equal(
    (html.match(/class="og-dept"/g) || []).length,
    DEPARTMENTS.length + 1,
    'five departments under ceo plus "No department" for mail under Tyoma',
  );
  assert.ok(
    /<li class="og-hub">[^]*id="r-strateg"[^]*<ul class="og-depts">/.test(html),
    "departments branch under the Strategist-CEO",
  );
  assert.ok(html.includes("<b>Без отдела</b>"));
  for (const d of DEPARTMENTS) assert.ok(html.includes(`<b>${d.name}</b>`), d.name);
  assert.ok(
    html.includes("og-node k-worker st-planned") &&
      html.includes(">в плане</span>") &&
      !html.includes("m-agent") &&
      !/>Ф\d</.test(html) &&
      !/[Фф]аз/.test(html),
    'no phases in the admin (30.11.2026); agents get no "who does it" badge',
  );
  assert.ok(
    html.includes('m-human" title="человек">Ч<') && !html.includes(">А+Ч<"),
    "H only for mail; the schema has no humans",
  );
  assert.ok(
    orgSection({ t: T([...all, R("mix", "worker", "strateg", { mode: "mixed" })]) }).includes(">А+Ч<"),
    'the "together" badge stays for a role with that mode',
  );
  // the code has no team schema — and no "Add schema" / "Pull by schema" buttons either
  assert.ok(!html.includes("og-import") && !html.includes("схему") && !html.includes("по схеме"), "no schema buttons");
  assert.ok(
    !html.includes("по Тиньков") && !/mentor/.test(html),
    'no "whose method" on the site (24.11.2026): that is for the prompts',
  );
  assert.ok(
    html.includes(
      `&gt; в команде <b>3</b>: Тёма и 2 роли <span>(агентов 1, людей с Тёмой 2)</span> · в плане <b>${CHART.length - 1}</b> · пауз нет · расстались: <b>0</b></p>`,
    ),
    "status line: the team is Tyoma and hired roles (mail and analyst), planned separately",
  );
  assert.ok(!html.includes("без ключа: ") && !html.includes("без токена: "), 'planned roles have no "no token" mark');
  assert.ok(
    html.includes('/admin/team/staff/?dept=audience"') &&
      !html.includes("phase=") &&
      html.includes('/admin/team/staff/?planned=0"'),
    'department and "planned" chips are links, no phase chips',
  );
  // no kind labels in badges or hints (role names from Tyoma's schema — "Fin-controller", "Site lead" — are his words and stay)
  assert.ok(
    !/og-sub">[^<]*(контролёр|тимлид|работник)/.test(html) &&
      !/[Ии]сполнител/.test(html) &&
      !/>(контролёр|тимлид|работник|владелец)</.test(html),
    "no kind labels in the interface",
  );
  // filters: only Audience; no "planned"; ?phase= from old bookmarks does not cut the graph
  const onlyAud = orgSection({ t: T(all), filters: staffFilters(new URLSearchParams("dept=audience"), DEPARTMENTS) });
  assert.equal((onlyAud.match(/class="og-dept"/g) || []).length, 1);
  assert.ok(onlyAud.includes('id="r-analyst"') && !onlyAud.includes('id="r-strateg"'));
  const f1 = orgSection({ t: T(all), filters: staffFilters(new URLSearchParams("phase=1")) });
  assert.ok(f1.includes('id="r-strateg"') && f1.includes('id="r-merch"'), "the old ?phase=1 hides nothing");
  const noPlan = orgSection({ t: T(all), filters: staffFilters(new URLSearchParams("planned=0")) });
  assert.ok(
    noPlan.includes('id="r-analyst"') &&
      !noPlan.includes('id="r-strateg"') &&
      noPlan.includes("&quot;query&quot;:&quot;planned=0&quot;"),
    "planned roles hidden, the graph refresh query keeps the filter",
  );
  assert.deepEqual(staffFilters(new URLSearchParams("dept=zzz&phase=9")), { dept: "", planned: true });
  // the card of a planned role: the main button "hire", no token or pause; for a human — just "hire"
  const planned = rolePanel({ t: T(all), roles: all, base: "/admin/dashboard", id: "strateg" });
  assert.ok(
    planned.includes('action="/admin/dashboard/team/strateg/activate"') &&
      planned.includes(">Нанять и выдать ключ</button>") &&
      !planned.includes("/team/strateg/rotate") &&
      !planned.includes("/team/strateg/pause") &&
      planned.includes(phrase("role.unplan")),
  );
  assert.ok(!/[Фф]аз|>Ф\d|name="phase"/.test(planned), "no phase in the role card");
  assert.ok(
    planned.includes("Права: " + RIGHTS.ceo) && planned.includes("Штаб") && !planned.includes("Чей метод"),
    'no "whose method" field in the card',
  );
  const withHuman = [
    ...all,
    R("courier", "human", "content-head", { mode: "human", state: "planned", dept: "content", has_token: false }),
  ];
  const human = rolePanel({ t: T(withHuman), roles: withHuman, base: "/admin/dashboard", id: "courier" });
  assert.ok(
    human.includes("/team/courier/activate") &&
      human.includes(">Нанять</button>") &&
      !human.includes("выдать ключ") &&
      !human.includes("выдать токен") &&
      human.includes("Человек без ключа:"),
    "a human without a token is hired without a token",
  );
  const agent = rolePanel({ t: T(all), roles: all, base: "/admin/dashboard", id: "editor" });
  assert.ok(
    agent.includes(">Нанять и выдать ключ</button>") && agent.includes("Агенту выдаётся ключ — один раз"),
    "a planned agent: hiring with a role token",
  );
  // the add form: no "kind" and "phase" fields, with department, "who does it", rights checkboxes and "plan for now"
  const hire = hirePanel({ roles: all, base: "/admin/dashboard", boss: "admin" });
  assert.ok(
    hire.includes('name="dept"') &&
      !hire.includes('name="phase"') &&
      !/[Фф]аз/.test(hire) &&
      hire.includes('name="mode"') &&
      hire.includes('name="leads"') &&
      hire.includes('name="controls"') &&
      hire.includes('name="planned"') &&
      !hire.includes('name="mentor"') &&
      !hire.includes('name="kind"'),
  );
  // a planned role may be a boss (structure is a plan); Tyoma is not offered for a new role while the team has ceo
  assert.equal(bossProblem(all, "analyst", "audience-head"), null);
  assert.ok(
    bossOptions(all, null).some((r) => r.id === "audience-head") &&
      bossOptions(all, null).some((r) => r.id === "analyst") &&
      !bossOptions(all, null).some((r) => r.kind === "owner"),
  );
  // a department has one boss: department roles go only under it, a second cannot be added; the boss — only under ceo
  assert.deepEqual(
    [
      deptHead(all, "audience")?.id,
      deptHead(all, "hq")?.id,
      deptHead(all, "revenue")?.id,
      deptHead(all, "content")?.id,
      deptHead(all, "site")?.id,
      deptHead(all, "none"),
    ],
    ["audience-head", "strateg", "revenue-head", "content-head", "site-lead", null],
  );
  const underHead = bossProblem(all, "analyst", "strateg");
  assert.equal(underHead.error, "org.dept_under_head");
  assert.equal(underHead.params.head, "Руководитель аудитории");
  assert.deepEqual(
    bossOptions(all, "analyst").map((r) => r.id),
    ["audience-head"],
  );
  assert.deepEqual(
    bossOptions(all, "site-security").map((r) => r.id),
    ["site-lead"],
    "independent security in the graph is under the department lead",
  );
  assert.deepEqual(
    bossOptions(all, "audience-head").map((r) => r.id),
    ["strateg"],
  );
  const taken = headProblem(all, "x", { kind: "lead", dept: "audience" });
  assert.equal(taken.error, "org.head_taken");
  assert.equal(taken.params.head, "Руководитель аудитории");
  assert.equal(
    headProblem(all, "audience-head", { kind: "lead", dept: "audience" }),
    null,
    "does not get in its own way",
  );
  assert.equal(headProblem(all, "x", { kind: "worker", dept: "audience" }), null);
  assert.deepEqual(
    [
      defaultBoss(all, { kind: "worker", dept: "content" }),
      defaultBoss(all, { kind: "lead", dept: "ops" }),
      defaultBoss(all, { kind: "worker" }),
      defaultBoss(all, "ceo"),
    ],
    ["content-head", "strateg", "strateg", "admin"],
  );
  for (const r of CHART)
    assert.equal(bossProblem(all, r.id, r.reports_to), null, `the test staff follows the rule: ${r.id}`);
  for (const d of DEPARTMENTS) assert.ok(deptHead(all, d.id), `department ${d.id} has a lead`);
  // the hire form under a department role suggests the boss of its department, and its department
  const underAnalyst = hirePanel({ roles: all, base: "/admin/dashboard", boss: "analyst", departments: DEPARTMENTS });
  assert.ok(
    underAnalyst.includes('value="audience-head" selected') &&
      underAnalyst.includes('<option value="audience" selected') &&
      !underAnalyst.includes('<option value="analyst"'),
    "bosses in the form are only leads",
  );
  assert.deepEqual(
    [
      kindFor({ mode: "agent", leads: true }),
      kindFor({ mode: "agent", controls: true }),
      kindFor({ mode: "human", leads: true }),
      kindFor({ mode: "mixed" }),
      kindFor({ kind: "ceo" }),
    ],
    ["lead", "controller", "human", "worker", "ceo"],
  );
  assert.ok(hired({ state: "active" }) && !hired({ state: "planned" }) && !hired({ state: "fired" }));
  // departments come only from the database: a foreign list — chips and branches by it; an empty department is visible too, the header has "+ role" and "edit"
  const custom = [
    { id: "sales", name: "Продажи", note: "сделки", sort: 5 },
    { id: "hq", name: "Штаб", note: "", sort: 10 },
  ];
  const own = orgSection({ t: { days: 30, roles: all, departments: custom } });
  assert.ok(
    own.includes('>Продажи <span class="n">0</span>') &&
      own.includes("<b>Штаб</b>") &&
      !own.includes("<b>Доход</b>") &&
      own.includes("<b>Без отдела</b>"),
    'departments come from the database, roles without a known department go to "No department"',
  );
  assert.ok(
    /data-dept="sales"[^]*<b>Продажи<\/b> <small>сделки<\/small>[^]*пусто/.test(own),
    "a freshly added empty department is visible in the graph",
  );
  assert.ok(
    own.includes('href="/admin/team/staff/?add=strateg&amp;in=sales#og-panel"') &&
      own.includes('href="/admin/team/staff/?deptcard=sales#og-panel"'),
    '"+ role" into a department (under ceo while there is no lead) and "edit"',
  );
  assert.ok(
    own.includes('href="/admin/team/staff/?add=strateg&amp;in=hq#og-panel"'),
    'in HQ "+ role" goes under its lead (ceo)',
  );
  assert.ok(
    !orgSection({
      t: { days: 30, roles: all, departments: custom },
      filters: staffFilters(new URLSearchParams("dept=hq"), custom),
    }).includes('data-dept="sales"'),
    "the department filter hides other empty ones too",
  );
  // "+ role" into a department: the hire form with this department and its boss
  const into = hirePanel({ roles: all, base: "/admin/dashboard", boss: "strateg", dept: "sales", departments: custom });
  assert.ok(into.includes('<option value="sales" selected') && into.includes('value="strateg" selected'));
  // the department card: edit, members, "+ role into department"; remove — only an empty one
  const card = orgSection({ t: { days: 30, roles: all, departments: custom }, deptcard: "sales" });
  assert.ok(
    card.includes('data-mode="dept"') &&
      card.includes('action="/admin/dashboard/dept/sales/update"') &&
      card.includes('value="Продажи"') &&
      card.includes('value="сделки"') &&
      card.includes('name="sort"'),
  );
  assert.ok(
    card.includes('action="/admin/dashboard/dept/sales/remove"') &&
      card.includes('data-confirm="Убрать отдел «Продажи»?') &&
      card.includes('add=strateg&amp;in=sales#og-panel" data-add'),
    'an empty one can be removed; "+ role into department" is in the window',
  );
  const busy = deptPanel({ roles: all, base: "/admin/dashboard", departments: custom, id: "hq" });
  assert.ok(
    !busy.includes("dept/hq/remove") &&
      busy.includes("сначала переведите роли") &&
      busy.includes("руководитель: Стратег-CEO"),
    "a department with roles cannot be removed: it says what to do",
  );
  assert.ok(
    deptPanel({ roles: all, base: "/admin/dashboard", departments: custom, id: "zzz" }).includes(
      phrase("org.noSuchDept"),
    ),
  );
  const fresh = orgSection({ t: { days: 30, roles: all, departments: custom }, deptnew: true });
  assert.ok(
    fresh.includes(phrase("org.newDept")) &&
      fresh.includes('action="/admin/dashboard/dept"') &&
      fresh.includes('name="id" required') &&
      fresh.includes('name="name" required') &&
      fresh.includes('name="note"'),
  );
  assert.ok(
    headBar("/admin/dashboard", "staff").includes('href="/admin/team/staff/?deptnew=1#og-panel">+ Отдел</a>') &&
      !headBar("/admin/dashboard", "board").includes(phrase("kanban.newDept")),
    '"+ Department" is in the Staff header',
  );
  assert.ok(
    hirePanel({ roles: all, base: "/admin/dashboard", boss: "admin", departments: custom }).includes(
      '<option value="sales">Продажи</option>',
    ),
  );
  assert.deepEqual(staffFilters(new URLSearchParams("dept=sales"), custom).dept, "sales");
  // the code has no team schema: empty staff — an empty graph without an "add schema" button; departments are added with "+ Department"
  assert.ok(
    !orgInner([R("admin", "owner"), R("ceo", "ceo", "admin")]).includes("/team/import") &&
      !orgInner(all).includes("/team/import"),
  );
});

test('the role id stands out: a chip on the graph node, in the card title, in the "departed" list; no small line with the id', () => {
  const html = orgSection({ t: { days: 30, roles } });
  for (const r of roles.filter((x) => x.state !== "fired")) {
    assert.ok(
      new RegExp(`id="r-${r.id}"[^]*?<span class="og-sub"><span class="og-id"[^>]*>${r.id}</span>`).test(html),
      `node ${r.id} has an id chip`,
    );
  }
  assert.ok(
    html.includes('<span class="og-id"') &&
      html.includes('· <span class="og-id"') &&
      /Расстались[^]*og-id[^>]*>old</.test(html),
    "departed roles have a chip too",
  );
  const panel = rolePanel({ t: { days: 30, roles }, roles, base: "/admin/dashboard", id: "director" });
  assert.ok(/<h1>[^]*<span class="og-id"[^>]*>director<\/span><\/h1>/.test(panel), "id in the card title");
  assert.ok(
    !/ id director/.test(panel) && !/id director ·/.test(panel),
    "the id is gone from the small line — it is only in the chip",
  );
  assert.ok(
    ORG_CSS.includes(".og-id{") && /user-select:all/.test(ORG_CSS),
    "the chip is styled and selects as a whole",
  );
  assert.ok(
    !/<span class="og-id" style=/.test(html),
    "the role id has a neutral border: only the avatar square has a color",
  );
});

test("graph lines: the last node of a branch has one vertical (the right half without its left border, the corner shifted to the others' column)", () => {
  assert.ok(
    /\.og-tree li:last-child::after\{border-left:0\}/.test(ORG_CSS),
    "no double line and no bump above the rounding",
  );
  assert.ok(
    /\.og-tree li:last-child::before\{right:calc\(50% - 1px\);width:calc\(50% \+ 1px\);border-right:/.test(ORG_CSS),
    "the drop at the last node is in the same column as the others",
  );
});

test("no departments or team schema in code: everything is added in Staff, MCP commands keep no department list", async () => {
  const org = await import("../shared/org.mjs");
  for (const name of ["DEPARTMENTS", "DEPT_IDS", "deptName", "CHART", "RETIRED_BY_CHART"])
    assert.ok(!(name in org), `shared/org.mjs exports ${name} again`);
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  assert.ok(!COMMANDS.some((c) => c.name === "team_import"), 'no "add schema" command');
  for (const c of COMMANDS)
    assert.ok(
      !c.input?.properties?.dept?.enum,
      `${c.name}: a department list in the input schema — departments live in the database`,
    );
  const team = await import("../workers/go/src/team.mjs");
  assert.deepEqual(
    team.DEFAULT_ROLES.map((r) => r.id),
    ["admin", "mail"],
    "a new database has only the system roles",
  );
  assert.ok(!("seedDepts" in team) && !("importChart" in team));
});

test("online: a green dot for an agent by token and for the owner in the admin — within the last five minutes", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  const ago = (ms) => new Date(now - ms).toISOString();
  const agent = (extra = {}) => R("marketer", "worker", "director", { last_seen_at: ago(60_000), ...extra });
  assert.equal(LIVE_MS, POLICY.runningMs, "the same window as the wake: while a role is online it is not woken");
  assert.ok(isLive(agent(), now) && isLive(agent({ last_seen_at: ago(LIVE_MS - 1) }), now));
  assert.ok(
    !isLive(agent({ last_seen_at: ago(LIVE_MS) }), now) && !isLive(agent({ last_seen_at: ago(3_600_000) }), now),
    "not seen for a long time — not online",
  );
  assert.ok(
    !isLive(agent({ last_seen_at: null }), now) &&
      !isLive(agent({ last_seen_at: "не дата" }), now) &&
      !isLive(null, now),
    "no sign-in or garbage — not online",
  );
  assert.ok(
    !isLive(agent({ last_seen_at: new Date(now + 3_600_000).toISOString() }), now),
    'a time "from the future" (clocks drifted) — not online',
  );
  for (const extra of [
    { state: "paused" },
    { state: "planned" },
    { state: "fired" },
    { has_token: false },
    { kind: "human" },
    { mode: "human" },
  ]) {
    assert.ok(!isLive(agent(extra), now), `not online: ${JSON.stringify(extra)}`);
  }
  // the owner (Tyoma) has no token: his presence is marked by the admin password sign-in (POST /api/team/presence), the window is the same
  const owner = (extra = {}) => ({
    id: "admin",
    name: "админ",
    kind: "owner",
    mode: "human",
    state: "active",
    has_token: false,
    last_seen_at: ago(60_000),
    ...extra,
  });
  assert.ok(isLive(owner(), now), "the owner who opened the admin a minute ago is online, no token needed");
  assert.ok(
    !isLive(owner({ last_seen_at: ago(LIVE_MS) }), now) &&
      !isLive(owner({ last_seen_at: null }), now) &&
      !isLive(owner({ state: "fired" }), now),
    "long ago, never, departed — not online",
  );
  assert.ok(!isLive({ ...owner(), kind: "human", id: "mail" }, now), "other humans (mail) get no dot");

  const seen = new Date(Date.now() - 30_000).toISOString();
  const html = orgSection({
    t: {
      days: 30,
      roles: roles.map((r) => (r.id === "marketer" || r.id === "mail" ? { ...r, last_seen_at: seen } : r)),
    },
  });
  assert.equal(
    (html.match(/class="av md[^"]*\bon\b/g) || []).length,
    1,
    "one dot — on the agent's avatar; mail (a human without sign-in) gets none",
  );
  const withOwner = orgSection({
    t: { days: 30, roles: roles.map((r) => (r.kind === "owner" ? { ...r, last_seen_at: seen } : r)) },
  });
  assert.ok(
    /id="r-admin"[^]*?class="av md top on"/.test(withOwner) && withOwner.includes("на связи: в админке с "),
    "the owner's dot is on the black tile, the hint is about the admin, not a token",
  );
  assert.ok(
    /id="r-marketer"/.test(html) && /class="og-node k-worker st-active live"/.test(html),
    "the node has the live class",
  );
  assert.ok(
    html.includes('<span class="sr-only"> (на связи)</span>') &&
      html.includes("на связи: вход по ключу в ") &&
      !html.includes("вход по токену"),
    "not only color: text for screen readers and a hint with the time",
  );
  assert.ok(!/class="av md[^"]*\bon\b/.test(orgSection({ t: { days: 30, roles } })), "no token sign-in — no dot");
  assert.ok(
    !html.includes("og-live") && !ORG_CSS.includes("og-live") && !ORG_CSS.includes("kb-dot"),
    "no separate lamp and no old tile: the dot is part of the avatar (html.mjs)",
  );
});
