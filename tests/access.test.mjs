// «Команда» → «Команды» → матрица прав (/admin/team/commands/access/, бывш. «Табель» → «Доступы»; №330, просьба Тёмы №272): таблица роль × инструмент MCP строится из той же проверки, что делает
// сервер (visible / refusal в mcp-server.mjs, право роли — вход resolveRole в mcp-tokens.mjs), а не второй копией прав.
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

/** Кто за ролью так, как его увидит сервер: роль — по токену через resolveRole, Тёма — по OAuth владельца. */
async function serverWho(role) {
  forgetRoles();
  if (role.kind === "owner")
    return resolveRole({}, async () => ({ ok: true, status: 200, data: { owner: true } }), "Bearer dto_owner");
  return resolveRole({}, async () => ({ ok: true, status: 200, data: { role } }), `Bearer dt_${role.id}`);
}

test("доступы: каждая клетка таблицы совпадает с отказом сервера MCP для этой роли", async () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  assert.equal(
    m.groups.reduce((n, g) => n + g.tools.length, 0),
    COMMANDS.length,
    "в таблице все инструменты реестра",
  );
  for (const [j, col] of m.cols.entries()) {
    const who = await serverWho(col);
    const mine = whoOfRole(col);
    assert.deepEqual(
      [mine.right, !!mine.admin, mine.kind],
      [who.right, !!who.admin, who.kind],
      `${col.id}: таблица видит роль так же, как вход MCP`,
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
  assert.equal(m.counts[at("admin")], COMMANDS.length, "Тёма может всё");
  assert.equal(
    m.counts[at("dev")],
    COMMANDS.filter((c) => c.scope !== "admin").length,
    "роль — всё, кроме «только Тёма»",
  );
  assert.equal(m.counts[at("design")], COMMANDS.filter((c) => c.scope === "read").length, "пауза — только чтение");
});

test("доступы: колонки — Тёма и нанятые агенты по отделам из базы, руководитель первым; люди, план и уволенные — нет", () => {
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
    "штат не получен — остаётся Тёма",
  );
});

test("доступы: разметка — таблица в .scroll.wide, клетки-флажки с подписью «роль · команда», отделы шапкой, права словами из RIGHTS", () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  const html = accessBody({ m });
  // без правок различий нет, роль не выбрана, ничего не раскрыто: пустую матрицу не рисуем — тихий блок и ссылка «Показать матрицу»
  assert.ok(
    html.includes(
      '<div class="empty"><b>Различий нет</b><span>Каждая роль может всё, кроме команд, которые делает только Тёма.</span><br><a class="btn ghost" href="/admin/team/commands/access/?open=same#ac-same">Показать матрицу</a></div>',
    ),
    "тихий блок вместо матрицы",
  );
  assert.ok(
    !html.includes("<table") &&
      !html.includes('name="c"') &&
      !html.includes('action="/admin/dashboard/access/save"') &&
      !html.includes('class="savebar"'),
    "ни таблицы, ни флажков, ни формы сохранения",
  );
  assert.ok(html.includes("(сейчас: Дизайнер)"), "кто на паузе — в подводке");
  for (const text of Object.values(RIGHTS)) assert.ok(html.includes(text), text);
  assert.ok(!/<script|on[a-z]+=/i.test(html), "без скриптов и обработчиков в атрибутах");
  assert.ok(/\.ac-[a-z ]+[^{]*\{[^}]*position:sticky/.test(ADMIN_CSS), "имя инструмента не уезжает при прокрутке вбок");
  const open = accessBody({ m, open: ["same"] });
  assert.ok(
    open.includes(
      '<div class="scroll wide ac-wrap" tabindex="0" role="region" aria-label="Матрица доступов"><table class="ac-table" data-ac-grid>',
    ) && !open.includes("Показать матрицу"),
    "раскрыли — матрица в .scroll.wide вместо тихого блока",
  );
  assert.ok(
    open.includes('<th colspan="4">Сайт</th>') &&
      open.includes('<th colspan="1">Штаб</th>') &&
      open.includes(">виды ролей</th>"),
  );
  assert.ok(
    open.includes('<label class="fld ac-find"><span>Фильтр команд</span><input type="search" data-ac-find') &&
      !/Поиск|Найти/.test(open),
    "местный поиск по таблице называется «Фильтр»",
  );
  assert.ok(!/<script|on[a-z]+=/i.test(open), "и в матрице — без скриптов и обработчиков в атрибутах");
  const locked = accessBody({ m: { ...m, locked: true } });
  assert.ok(
    locked.includes("Правки прав не прочитаны") &&
      locked.includes('<table class="ac-table" data-ac-grid>') &&
      !locked.includes("Показать матрицу"),
    "правки не прочитаны — матрица показана, тихого блока нет",
  );
  assert.ok(
    open.includes(
      '<input type="checkbox" name="c" value="r:dev:board_post" checked aria-label="Разработчик · board_post"',
    ),
    "клетка — флажок с подписью",
  );
  assert.ok(
    open.includes('<td class="ac-pause" title="Дизайнер · board_post: роль на паузе') &&
      !open.includes('value="r:design:board_post"'),
    "запись у роли на паузе — не переключатель",
  );
  assert.ok(open.includes('value="r:design:board"'), "чтение у роли на паузе переключается");
  assert.ok(!open.includes('value="r:admin:'), "у Тёмы переключателей нет");
  assert.ok(
    open.includes(
      '<input type="checkbox" name="c" value="k:worker:board_post" checked aria-label="исполнители · board_post"',
    ),
    "у вида ролей свой переключатель",
  );
  const tema = accessBody({ m, open: ["owner"] });
  // матрица открыта, а «Есть у всех ролей» свёрнуто: различий нет — сказано строкой, строки «у всех да» не рисуются, флажков нет
  assert.ok(
    tema.includes("Различий нет: каждая роль может всё, кроме команд Тёмы.") &&
      tema.includes("Есть у всех ролей · ") &&
      tema.includes('<a href="/admin/team/commands/access/?open=owner%2Csame#ac-same">показать</a>') &&
      !tema.includes('name="c"'),
    "открыты только различия и команды Тёмы",
  );
  assert.ok(
    tema.includes("<code>team_hire</code>") && tema.includes('class="ac-lock"') && !tema.includes(':team_hire"'),
    "команды Тёмы показаны замком, без флажков",
  );
  const kindHeads = open.match(/<th scope="col" class="ac-kind"[^]*?<\/th>/g) || [];
  assert.ok(
    kindHeads.length === 4 && !/контрол[её]р|тимлид|работник/i.test(kindHeads.join(" ")),
    "виды ролей названы без ярлыков",
  );
  assert.ok(
    /\.ac-table input\[type=checkbox\]\{[^}]*width:18px/.test(ADMIN_CSS) &&
      /\.ac-table\.one td\{[^}]*min-width:var\(--tap\)/.test(ADMIN_CSS),
    "на телефоне клетка списка по роли — не меньше 44 px",
  );
});

test("доступы: одна колонка (?col=) — список по роли или виду с чипом в заголовке; на телефоне без выбора — чипы ролей вместо матрицы", () => {
  const m = accessModel({ roles: ROLES, departments: DEPTS });
  const all = accessBody({ m });
  assert.ok(
    all.includes('<nav class="ac-roles m-only" aria-label="Выбрать роль">') &&
      all.includes('href="/admin/team/commands/access/?col=r%3Adev"') &&
      all.includes('href="/admin/team/commands/access/?col=k%3Aworker"'),
  );
  assert.ok(all.includes('<section class="card ac-card m-hide"'), "матрица целиком на телефоне не показывается");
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
    "только клетки выбранной роли",
  );
  assert.ok(
    one.includes('<input type="hidden" name="col" value="r:dev">') && one.includes('<section class="card ac-card"'),
    "форма помнит колонку; на телефоне список виден",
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
    "незнакомая колонка — обычная матрица",
  );
  assert.ok(
    !accessBody({ m, only: "r:nobody" }).includes("<table") &&
      accessBody({ m, only: "r:nobody" }).includes("Показать матрицу"),
    "незнакомая колонка без раскрытого — как без выбора: тихий блок",
  );
  assert.ok(
    accessBody({ m, only: "r:dev" }).includes('class="ac-table one"') &&
      !accessBody({ m, only: "r:dev" }).includes("Показать матрицу"),
    "выбрана роль — её список, а не тихий блок",
  );
});

test("«Доступы» — матрица прав внутри «Команд» раздела «Команда» (бывш. «Табель» → «Доступы»): своего пункта меню и вкладок внутри нет; страница из команды team", async () => {
  assert.equal(sectionOf("team.commands.access").section.name, "Команда");
  assert.equal(
    sectionOf("team.commands.access").page.id,
    "team.commands",
    "страница внутри пункта подсвечивает свой пункт",
  );
  assert.equal(href("team.commands.access"), "/admin/team/commands/access/");
  assert.ok(
    /<a href="\/admin\/team\/commands\/" class="cur" aria-current="page">Команды<\/a>/.test(
      header("team.commands.access"),
    ) && /<a href="\/admin\/team\/spend\/" class="cur" aria-current="page">Расход<\/a>/.test(header("team.spend")),
    "страницы раздела — в шапке админки",
  );
  assert.ok(
    !/>Доступы<\/a>|>Активность<\/a>|>Токены<\/a>/.test(header("team.commands.access")),
    "отдельных пунктов «Доступы», «Активность», «Токены» в меню нет",
  );
  for (const v of ["time", "access", "board"])
    assert.ok(!headBar("/admin/dashboard", v).includes('class="views'), `${v}: третьего уровня вкладок нет`);
  assert.ok(headBar("/admin/dashboard", "access").includes("<h1>Матрица прав</h1>"));
  assert.deepEqual(
    [viewHref("access", { col: "r:dev" }), viewHref("time", { days: 7 })],
    ["/admin/team/commands/access/?col=r%3Adev", "/admin/team/spend/?days=7"],
    "вид «Доступы» — страница внутри «Команд», «Активность» — блок «Расхода»",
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
    // правок нет — страница открывается тихим блоком: матрица по ссылке «Показать матрицу», журнал и скрипт на месте
    assert.ok(
      html.includes(
        '<a class="btn ghost" href="/admin/team/commands/access/?open=same#ac-same">Показать матрицу</a>',
      ) &&
        !html.includes('<table class="ac-table"') &&
        !html.includes('action="/admin/dashboard/access/save"'),
    );
    assert.ok(html.includes('<script src="/admin/access.js" defer></script>') && html.includes("Журнал правок"));
    const openUrl = new URL("https://daetotyoma.com/admin/team/commands/access/?open=same");
    const full = await (
      await boardAdmin(new Request(openUrl, { headers: { accept: "text/html" } }), env, openUrl, "", { view: "access" })
    ).text();
    assert.ok(full.includes("<title>Матрица прав — админка daetotyoma.com</title>"));
    assert.ok(full.includes('<span class="ac-vn">Разработчик</span>') && full.includes(`может, из ${COMMANDS.length}`));
    assert.ok(
      full.includes('<script src="/admin/access.js" defer></script>') &&
        full.includes('action="/admin/dashboard/access/save"') &&
        full.includes("Журнал правок"),
    );
    globalThis.fetch = async () => new Response("x", { status: 503 });
    const down = await (
      await boardAdmin(new Request(url, { headers: { accept: "text/html" } }), env, url, "", { view: "access" })
    ).text();
    assert.ok(down.includes("Штат не получен"), "воркер не ответил — сказано на самой странице");
  } finally {
    globalThis.fetch = real;
  }
});

test("ceo видит все команды реестра, как Тёма, даже при выключенной команде в правках; инструкция сервера говорит ему об этом", async () => {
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
  assert.equal(visible(ceo).length, COMMANDS.length, "ceo — права Тёмы (решение 06.12.2026)");
  assert.ok(visible(ceo).some((c) => c.name === "team_brief"));
  assert.match(instructionsFor({ role: ceo }, ceo), /Права ceo такие же, как у Тёмы/);
  const dev = { id: "dev", name: "Разработчик", kind: "worker", state: "active", right: "write" };
  assert.doesNotMatch(instructionsFor({ role: dev }, dev), /Права ceo/);
  assert.ok(!visible(dev).some((c) => c.name === "team_brief"));
});
