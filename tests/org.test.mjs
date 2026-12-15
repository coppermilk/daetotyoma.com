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

test("подчинённые и круг: прямые и через цепочку, сама роль — тоже круг", () => {
  assert.deepEqual([...descendants(roles, "ceo")].sort(), ["director", "marketer", "old", "seo"]);
  assert.deepEqual([...descendants(roles, "marketer")], []);
  assert.ok(
    wouldCycle(roles, "ceo", "marketer") && wouldCycle(roles, "ceo", "ceo") && !wouldCycle(roles, "marketer", "ceo"),
  );
  // corrupted data (a loop in the database) does not hang the traversal
  const loop = [R("a", "worker", "b"), R("b", "worker", "a")];
  assert.deepEqual([...descendants(loop, "a")].sort(), ["b"]);
});

test("начальник: почему нельзя и кого предлагать", () => {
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
    "ceo нет — вешаем на Тёму",
  );
  assert.equal(
    bossProblem(roles, "new", "director", { kind: "worker" }),
    null,
    "новая роль (ещё не в списке) — по своему виду",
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

test("дерево: от владельца вниз, расставшиеся отдельно, потерянные — на корень", () => {
  const tree = buildTree(roles);
  assert.equal(tree.root.id, "admin");
  assert.deepEqual(
    tree.kids.get("admin").map((r) => r.id),
    ["ceo", "security", "mail"],
    "порядок братьев: ceo, контролёр, человек",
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
  assert.deepEqual([...reach].sort(), ["a", "admin", "b", "free", "kid", "lost"], "в граф попадают все живые");
  assert.equal(buildTree([]).root, null);
});

test("размер команды — одно определение (teamSize): Тёма и нанятые роли; «в плане» и «расстались» — отдельно; Тёма — человек", () => {
  assert.deepEqual(
    teamSize(roles),
    { team: 7, hired: 6, agents: 5, humans: 2, planned: 0, fired: 1 },
    "Тёма + почта, ceo, директор, маркетолог, сеошник, проверка; расставшийся — отдельно",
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
    "на паузе — в команде; в плане и расставшиеся — нет; «кто делает: человек» — человек, «вместе» — агент",
  );
  assert.deepEqual(
    teamSize(mixed.filter((r) => r.kind !== "owner")),
    { team: 3, hired: 3, agents: 2, humans: 1, planned: 1, fired: 1 },
    "без владельца в списке Тёма не придумывается",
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
    "числа сходятся: команда = Тёма + нанятые = агенты + люди",
  );
});

test("граф: узлы, плюс, флаги; владельца не таскают, у людей нет плюса; имена экранированы", () => {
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
  assert.equal((html.match(/class="og-node /g) || []).length, 7, "живые роли; расставшиеся — в списке");
  assert.ok(
    html.includes('id="og"') &&
      html.includes('class="og-tree"') &&
      html.includes('data-cfg="{&quot;base&quot;:&quot;/admin/dashboard&quot;,&quot;query&quot;:&quot;&quot;}"'),
  );
  assert.ok(!/id="r-admin"[^>]*draggable/.test(html), "владельца не перетаскивают");
  assert.ok(/id="r-ceo"[^>]*draggable="true"/.test(html) && html.includes('data-boss="director"'));
  assert.ok(
    html.includes('href="/admin/team/staff/?add=ceo#og-panel"') && !html.includes("add=mail"),
    "у людей «+» нет",
  );
  assert.ok(html.includes("&lt;i&gt;маркетолог&lt;/i&gt;") && !html.includes("<i>маркетолог"), "имена экранированы");
  assert.ok(
    html.includes('og-st bad">пауза') &&
      !html.includes("испытание") &&
      html.includes('<span class="og-st bad">без ключа</span>') &&
      !html.includes('og-st bad">без токена') &&
      html.includes("очередь 3"),
  );
  assert.ok(
    html.includes('<a class="og-st og-queue" href="/admin/team/board/?who=marketer" draggable="false"') &&
      html.includes(">очередь 3</a>"),
    "очередь — ссылка на доску с фильтром по исполнителю",
  );
  assert.ok(!html.includes("?who=ceo"), "нет очереди — нет ссылки");
  assert.ok(html.includes("Расстались · 1") && html.includes("не тянет"));
  assert.ok(
    /<details class="og-fired"><summary>Расстались · 1<\/summary><ul><li><a href="\/admin\/team\/staff\/old\/"><b>old<\/b><\/a> /.test(
      html,
    ),
    "расставшаяся роль — ссылкой на свою карточку: там её можно удалить насовсем",
  );
  assert.ok(html.includes("на паузе") && html.includes("без ключа: 1"), "строка состояния");
  // team size has one definition (shared/org.mjs teamSize): the team is Tyoma and hired roles (paused too), departed ones separately
  assert.ok(
    html.includes(
      '<p class="kb-status" role="note">&gt; в команде <b>7</b>: Тёма и 6 ролей <span>(агентов 5, людей с Тёмой 2)</span> · в плане <b>0</b> · <span class="bad">1 на паузе</span> · <span class="bad">без ключа: 1</span> · расстались: <b>1</b></p>',
    ),
    "строка состояния целиком",
  );
  assert.ok(!html.includes("нанято <b>"), "прежнего счёта «нанято N» без Тёмы нет");
  assert.ok(html.includes('id="kb-overlay" hidden') && html.includes('id="kb-toast"'));
  assert.ok(
    orgSection({ t: null }).includes("воркер go ещё не отвечает"),
    "без ответа воркера — сообщение, а не пустая страница",
  );
  assert.ok(orgInner([]).includes("никого нет"));
  // admin breakpoints are 600 · 900 · 1200: the staff tree is vertical up to 900px, horizontal from 901px (a pair with no gap)
  assert.ok(
    /@media\(max-width:900px\)\{\.og-scroll\{overflow-x:visible\}[^@]*\.og-tree ul>li::before\{/.test(ORG_CSS) &&
      ORG_CSS.includes(".og-tree ul>li::before"),
    "на телефоне — вертикальное дерево",
  );
  assert.ok(
    /@media\(min-width:901px\)\{\.og-tree\{display:flex;/.test(ORG_CSS),
    "горизонтальное дерево — со следующего пикселя, без зазора между правилами",
  );
});

test("карточка роли: правка, ключ роли, пауза, увольнение, удаление расставшейся; без скриптов всё — формы", () => {
  const t = { days: 30, roles };
  const html = rolePanel({ t, roles, base: "/admin/dashboard", id: "director" });
  assert.ok(
    html.includes('class="ph rp-head"') && html.includes("← Штат"),
    "карточка — страница со своей шапкой и возвратом в штат",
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
    "права — галочками, без поля «вид»",
  );
  assert.ok(!/>(контролёр|тимлид|работник)</.test(html) && !/[Ии]сполнител/.test(html), "ярлыков вида в карточке нет");
  // the boss — without the role itself and its subordinates
  const sel = html.match(/<select name="reports_to">([\s\S]*?)<\/select>/)[1];
  assert.ok(
    sel.includes('value="ceo" selected') &&
      !sel.includes('value="admin"') &&
      !sel.includes('value="marketer"') &&
      !sel.includes('value="director"') &&
      !sel.includes('value="mail"') &&
      !sel.includes('value="old"'),
    "руководителю — только ceo",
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
      html.includes("подчинённые (2) перейдут к «ceo»"),
  );
  assert.ok(html.includes("add=director") && html.includes("+ роль под этой"));
  assert.deepEqual(
    [...html.matchAll(/<h2 class="rp-tabname">([^<]*)<\/h2>/g)].map((m) => m[1]),
    ["Сейчас", "Инструкции", "Запуск", "Отдел и права"],
    "вкладки карточки агента; «Запуск» — без «и доступ»",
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
    "удаление — с подтверждением",
  );
  assert.equal(gone.split("<form").length - 1, 1, "других форм у расставшейся роли нет");
  for (const act of ["update", "rotate", "pause", "resume", "fire", "activate"])
    assert.ok(!gone.includes(`/team/old/${act}"`), `у расставшейся роли нет действия ${act}`);
  assert.ok(
    !html.includes('/team/director/remove"') && !human.includes('/team/mail/remove"') && !owner.includes('/remove"'),
    "«удалить» — только у расставшихся",
  );
  assert.ok(rolePanel({ t, roles, base: "/admin/dashboard", id: "zzz" }).includes("Нет такой роли"));
});

test("найм: форма под выбранным узлом, начальник по умолчанию — выбранный; без такого — ceo", () => {
  const html = hirePanel({ roles, base: "/admin/dashboard", boss: "director" });
  assert.ok(
    html.includes('action="/admin/dashboard/hire"') &&
      html.includes("под «director»") &&
      html.includes('value="director" selected'),
  );
  const sel = html.match(/<select name="reports_to">([\s\S]*?)<\/select>/)[1];
  assert.ok(!sel.includes('value="mail"') && !sel.includes('value="old"'), "ни людей, ни расставшихся");
  assert.ok(
    hirePanel({ roles, base: "/admin/dashboard", boss: "mail" }).includes('value="ceo" selected'),
    "под человека нельзя — предлагается ceo",
  );
  assert.ok(
    hirePanel({ roles: roles.filter((r) => r.id !== "ceo"), base: "/admin/dashboard", boss: "mail" }).includes(
      'value="admin" selected',
    ),
    "без ceo — Тёма",
  );
  assert.ok(
    orgSection({ t: { roles }, add: "ceo" }).includes('id="og-panel"') &&
      orgSection({ t: { roles } }).includes('href="/admin/team/staff/ceo/"'),
    "панель — только найм; роль открывается своей страницей",
  );
  assert.ok(!orgSection({ t: { roles } }).includes('id="og-panel"'), "без выбора панели нет");
});

test("отделы: граф ветвится по отделам, роли в плане приглушены, фильтры и бейджи А/Ч/Ф; слов «контролёр/тимлид/работник» нет", () => {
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
    "пять отделов под ceo плюс «Без отдела» для почты на Тёме",
  );
  assert.ok(
    /<li class="og-hub">[^]*id="r-strateg"[^]*<ul class="og-depts">/.test(html),
    "отделы ветвятся под Стратегом-CEO",
  );
  assert.ok(html.includes("<b>Без отдела</b>"));
  for (const d of DEPARTMENTS) assert.ok(html.includes(`<b>${d.name}</b>`), d.name);
  assert.ok(
    html.includes("og-node k-worker st-planned") &&
      html.includes(">в плане</span>") &&
      !html.includes("m-agent") &&
      !/>Ф\d</.test(html) &&
      !/[Фф]аз/.test(html),
    "фаз в админке нет (30.11.2026); агентам бейдж «кто делает» не рисуется",
  );
  assert.ok(
    html.includes('m-human" title="человек">Ч<') && !html.includes(">А+Ч<"),
    "Ч — только у почты; в схеме людей нет",
  );
  assert.ok(
    orgSection({ t: T([...all, R("mix", "worker", "strateg", { mode: "mixed" })]) }).includes(">А+Ч<"),
    "бейдж «вместе» остаётся для роли с таким режимом",
  );
  // the code has no team schema — and no «Завести схему» / «Подтянуть по схеме» buttons either
  assert.ok(!html.includes("og-import") && !html.includes("схему") && !html.includes("по схеме"), "кнопок схемы нет");
  assert.ok(
    !html.includes("по Тиньков") && !/mentor/.test(html),
    "«чей метод» на сайте нет (24.11.2026): это дело промптов",
  );
  assert.ok(
    html.includes(
      `&gt; в команде <b>3</b>: Тёма и 2 роли <span>(агентов 1, людей с Тёмой 2)</span> · в плане <b>${CHART.length - 1}</b> · пауз нет · расстались: <b>0</b></p>`,
    ),
    "строка состояния: в команде Тёма и нанятые (почта и аналитик), в плане — отдельно",
  );
  assert.ok(!html.includes("без ключа: ") && !html.includes("без токена: "), "у ролей в плане нет пометки «без ключа»");
  assert.ok(
    html.includes('/admin/team/staff/?dept=audience"') &&
      !html.includes("phase=") &&
      html.includes('/admin/team/staff/?planned=0"'),
    "чипы отделов и «в плане» — ссылки, чипов фаз нет",
  );
  // no kind labels in badges or hints (role names from Tyoma's schema — «Финконтролёр», «Тимлид сайта» — are his words and stay)
  assert.ok(
    !/og-sub">[^<]*(контролёр|тимлид|работник)/.test(html) &&
      !/[Ии]сполнител/.test(html) &&
      !/>(контролёр|тимлид|работник|владелец)</.test(html),
    "ярлыков вида в интерфейсе нет",
  );
  // filters: only Audience; no "planned"; ?phase= from old bookmarks does not cut the graph
  const onlyAud = orgSection({ t: T(all), filters: staffFilters(new URLSearchParams("dept=audience"), DEPARTMENTS) });
  assert.equal((onlyAud.match(/class="og-dept"/g) || []).length, 1);
  assert.ok(onlyAud.includes('id="r-analyst"') && !onlyAud.includes('id="r-strateg"'));
  const f1 = orgSection({ t: T(all), filters: staffFilters(new URLSearchParams("phase=1")) });
  assert.ok(f1.includes('id="r-strateg"') && f1.includes('id="r-merch"'), "старый ?phase=1 ничего не скрывает");
  const noPlan = orgSection({ t: T(all), filters: staffFilters(new URLSearchParams("planned=0")) });
  assert.ok(
    noPlan.includes('id="r-analyst"') &&
      !noPlan.includes('id="r-strateg"') &&
      noPlan.includes("&quot;query&quot;:&quot;planned=0&quot;"),
    "в плане скрыты, запрос для обновления графа сохраняет фильтр",
  );
  assert.deepEqual(staffFilters(new URLSearchParams("dept=zzz&phase=9")), { dept: "", planned: true });
  // the card of a planned role: the main button "hire", no token or pause; for a human — just "hire"
  const planned = rolePanel({ t: T(all), roles: all, base: "/admin/dashboard", id: "strateg" });
  assert.ok(
    planned.includes('action="/admin/dashboard/team/strateg/activate"') &&
      planned.includes(">Нанять и выдать ключ</button>") &&
      !planned.includes("/team/strateg/rotate") &&
      !planned.includes("/team/strateg/pause") &&
      planned.includes("Убрать из плана"),
  );
  assert.ok(!/[Фф]аз|>Ф\d|name="phase"/.test(planned), "в карточке роли нет фазы");
  assert.ok(
    planned.includes("Права: " + RIGHTS.ceo) && planned.includes("Штаб") && !planned.includes("Чей метод"),
    "в карточке нет поля «чей метод»",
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
    "человека без ключа нанимают без ключа",
  );
  const agent = rolePanel({ t: T(all), roles: all, base: "/admin/dashboard", id: "editor" });
  assert.ok(
    agent.includes(">Нанять и выдать ключ</button>") && agent.includes("Агенту выдаётся ключ — один раз"),
    "агент в плане: найм с ключом роли",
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
    "независимая проверка в графе — под руководителем отдела",
  );
  assert.deepEqual(
    bossOptions(all, "audience-head").map((r) => r.id),
    ["strateg"],
  );
  const taken = headProblem(all, "x", { kind: "lead", dept: "audience" });
  assert.equal(taken.error, "org.head_taken");
  assert.equal(taken.params.head, "Руководитель аудитории");
  assert.equal(headProblem(all, "audience-head", { kind: "lead", dept: "audience" }), null, "сам себе не мешает");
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
    assert.equal(bossProblem(all, r.id, r.reports_to), null, `тестовый состав по правилу: ${r.id}`);
  for (const d of DEPARTMENTS) assert.ok(deptHead(all, d.id), `у отдела ${d.id} есть руководитель`);
  // the hire form under a department role suggests the boss of its department, and its department
  const underAnalyst = hirePanel({ roles: all, base: "/admin/dashboard", boss: "analyst", departments: DEPARTMENTS });
  assert.ok(
    underAnalyst.includes('value="audience-head" selected') &&
      underAnalyst.includes('<option value="audience" selected') &&
      !underAnalyst.includes('<option value="analyst"'),
    "начальники в форме — только руководители",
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
    "отделы — из базы, роли без известного отдела — в «Без отдела»",
  );
  assert.ok(
    /data-dept="sales"[^]*<b>Продажи<\/b> <small>сделки<\/small>[^]*пусто/.test(own),
    "только что заведённый пустой отдел виден в графе",
  );
  assert.ok(
    own.includes('href="/admin/team/staff/?add=strateg&amp;in=sales#og-panel"') &&
      own.includes('href="/admin/team/staff/?deptcard=sales#og-panel"'),
    "«+ роль» в отдел (под ceo, пока нет руководителя) и «править»",
  );
  assert.ok(
    own.includes('href="/admin/team/staff/?add=strateg&amp;in=hq#og-panel"'),
    "в Штабе «+ роль» — под его руководителя (ceo)",
  );
  assert.ok(
    !orgSection({
      t: { days: 30, roles: all, departments: custom },
      filters: staffFilters(new URLSearchParams("dept=hq"), custom),
    }).includes('data-dept="sales"'),
    "фильтр отдела прячет и пустые чужие",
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
    "пустой — можно убрать; «+ роль в отдел» — в окне",
  );
  const busy = deptPanel({ roles: all, base: "/admin/dashboard", departments: custom, id: "hq" });
  assert.ok(
    !busy.includes("dept/hq/remove") &&
      busy.includes("сначала переведите роли") &&
      busy.includes("руководитель: Стратег-CEO"),
    "отдел с ролями не убрать: сказано, что делать",
  );
  assert.ok(
    deptPanel({ roles: all, base: "/admin/dashboard", departments: custom, id: "zzz" }).includes("Нет такого отдела"),
  );
  const fresh = orgSection({ t: { days: 30, roles: all, departments: custom }, deptnew: true });
  assert.ok(
    fresh.includes("Новый отдел") &&
      fresh.includes('action="/admin/dashboard/dept"') &&
      fresh.includes('name="id" required') &&
      fresh.includes('name="name" required') &&
      fresh.includes('name="note"'),
  );
  assert.ok(
    headBar("/admin/dashboard", "staff").includes('href="/admin/team/staff/?deptnew=1#og-panel">+ Отдел</a>') &&
      !headBar("/admin/dashboard", "board").includes("+ Отдел"),
    "«+ Отдел» — в шапке «Штата»",
  );
  assert.ok(
    hirePanel({ roles: all, base: "/admin/dashboard", boss: "admin", departments: custom }).includes(
      '<option value="sales">Продажи</option>',
    ),
  );
  assert.deepEqual(staffFilters(new URLSearchParams("dept=sales"), custom).dept, "sales");
  // the code has no team schema: empty staff — an empty graph without a «завести схему» button; departments are added with "+ Department"
  assert.ok(
    !orgInner([R("admin", "owner"), R("ceo", "ceo", "admin")]).includes("/team/import") &&
      !orgInner(all).includes("/team/import"),
  );
});

test("id роли заметен: чип на узле графа, в заголовке карточки, в списке «расстались»; мелкой строки с id нет", () => {
  const html = orgSection({ t: { days: 30, roles } });
  for (const r of roles.filter((x) => x.state !== "fired")) {
    assert.ok(
      new RegExp(`id="r-${r.id}"[^]*?<span class="og-sub"><span class="og-id"[^>]*>${r.id}</span>`).test(html),
      `у узла ${r.id} чип с id`,
    );
  }
  assert.ok(
    html.includes('<span class="og-id"') &&
      html.includes('· <span class="og-id"') &&
      /Расстались[^]*og-id[^>]*>old</.test(html),
    "расставшиеся тоже с чипом",
  );
  const panel = rolePanel({ t: { days: 30, roles }, roles, base: "/admin/dashboard", id: "director" });
  assert.ok(/<h1>[^]*<span class="og-id"[^>]*>director<\/span><\/h1>/.test(panel), "id в заголовке карточки");
  assert.ok(
    !/ id director/.test(panel) && !/id director ·/.test(panel),
    "из мелкой строки id убран — он только в чипе",
  );
  assert.ok(ORG_CSS.includes(".og-id{") && /user-select:all/.test(ORG_CSS), "чип стилизован и выделяется целиком");
  assert.ok(!/<span class="og-id" style=/.test(html), "id роли — нейтральная рамка: цвет только у квадрата аватарки");
});

test("линии графа: у последнего узла ветки вертикаль одна (правая половина без своей левой границы, угол сдвинут на столбец остальных)", () => {
  assert.ok(
    /\.og-tree li:last-child::after\{border-left:0\}/.test(ORG_CSS),
    "двойной линии и выступа над скруглением быть не должно",
  );
  assert.ok(
    /\.og-tree li:last-child::before\{right:calc\(50% - 1px\);width:calc\(50% \+ 1px\);border-right:/.test(ORG_CSS),
    "падение у последнего узла — в том же столбце, что у остальных",
  );
});

test("отделов и схемы команды в коде нет: всё заводится в «Штате», команды MCP не держат списка отделов", async () => {
  const org = await import("../shared/org.mjs");
  for (const name of ["DEPARTMENTS", "DEPT_IDS", "deptName", "CHART", "RETIRED_BY_CHART"])
    assert.ok(!(name in org), `shared/org.mjs снова экспортирует ${name}`);
  const { COMMANDS } = await import("../functions/_lib/commands.mjs");
  assert.ok(!COMMANDS.some((c) => c.name === "team_import"), "команды «завести схему» нет");
  for (const c of COMMANDS)
    assert.ok(!c.input?.properties?.dept?.enum, `${c.name}: список отделов в схеме входа — отделы живут в базе`);
  const team = await import("../workers/go/src/team.mjs");
  assert.deepEqual(
    team.DEFAULT_ROLES.map((r) => r.id),
    ["admin", "mail"],
    "новая база — только системные роли",
  );
  assert.ok(!("seedDepts" in team) && !("importChart" in team));
});

test("на связи: зелёная точка у агента по токену и у владельца в админке — за последние пять минут", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  const ago = (ms) => new Date(now - ms).toISOString();
  const agent = (extra = {}) => R("marketer", "worker", "director", { last_seen_at: ago(60_000), ...extra });
  assert.equal(LIVE_MS, POLICY.runningMs, "то же окно, что у будильника: пока роль на связи, её не будят");
  assert.ok(isLive(agent(), now) && isLive(agent({ last_seen_at: ago(LIVE_MS - 1) }), now));
  assert.ok(
    !isLive(agent({ last_seen_at: ago(LIVE_MS) }), now) && !isLive(agent({ last_seen_at: ago(3_600_000) }), now),
    "давно не заходила — не на связи",
  );
  assert.ok(
    !isLive(agent({ last_seen_at: null }), now) &&
      !isLive(agent({ last_seen_at: "не дата" }), now) &&
      !isLive(null, now),
    "нет входа или мусор — не на связи",
  );
  assert.ok(
    !isLive(agent({ last_seen_at: new Date(now + 3_600_000).toISOString() }), now),
    "время «из будущего» (часы разошлись) — не на связи",
  );
  for (const extra of [
    { state: "paused" },
    { state: "planned" },
    { state: "fired" },
    { has_token: false },
    { kind: "human" },
    { mode: "human" },
  ]) {
    assert.ok(!isLive(agent(extra), now), `не на связи: ${JSON.stringify(extra)}`);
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
  assert.ok(isLive(owner(), now), "владелец, открывавший админку минуту назад, — на связи, токен не нужен");
  assert.ok(
    !isLive(owner({ last_seen_at: ago(LIVE_MS) }), now) &&
      !isLive(owner({ last_seen_at: null }), now) &&
      !isLive(owner({ state: "fired" }), now),
    "давно не заходил, не заходил, расстались — не на связи",
  );
  assert.ok(!isLive({ ...owner(), kind: "human", id: "mail" }, now), "другим людям (почта) точка не положена");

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
    "точка одна — на аватарке агента; почте (человеку без входа) она не положена",
  );
  const withOwner = orgSection({
    t: { days: 30, roles: roles.map((r) => (r.kind === "owner" ? { ...r, last_seen_at: seen } : r)) },
  });
  assert.ok(
    /id="r-admin"[^]*?class="av md top on"/.test(withOwner) && withOwner.includes("на связи: в админке с "),
    "у владельца точка на чёрной плитке, подсказка — про админку, а не токен",
  );
  assert.ok(
    /id="r-marketer"/.test(html) && /class="og-node k-worker st-active live"/.test(html),
    "узел помечен классом live",
  );
  assert.ok(
    html.includes('<span class="sr-only"> (на связи)</span>') &&
      html.includes("на связи: вход по ключу в ") &&
      !html.includes("вход по токену"),
    "не только цвет: текст для читалок и подсказка с временем",
  );
  assert.ok(!/class="av md[^"]*\bon\b/.test(orgSection({ t: { days: 30, roles } })), "без входа по токену точки нет");
  assert.ok(
    !html.includes("og-live") && !ORG_CSS.includes("og-live") && !ORG_CSS.includes("kb-dot"),
    "отдельной лампы и старой плитки нет: точка — часть аватарки (html.mjs)",
  );
});
