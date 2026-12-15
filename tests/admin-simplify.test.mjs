// Admin simplification: shared definitions that keep screens from drifting apart again — the section map, status and
// period dictionaries, the date format, team size, search in documents and commands, width breakpoints and long lists in portions.
import { test } from "node:test";
import { hasCode } from "./setup/source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { SECTIONS, PAGES, SUBPAGES, SUBPAGE_NAMES, BAR, href, taskPage, moved } from "../functions/_lib/nav.mjs";
import { PERIOD_NAMES, periodList } from "../functions/_lib/periods.mjs";
import { STATUS_NAMES, STEP_LABELS } from "../functions/_lib/board.mjs";
import { when, whenDay } from "../functions/_lib/html.mjs";
import { findDocs, findCommands } from "../functions/_lib/search.mjs";
import { teamSize } from "../shared/org.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("карта: пять разделов, 15 страниц, не глубже двух уровней; страницы внутри пункта имеют хозяина и название", () => {
  assert.deepEqual(
    SECTIONS.map((s) => [s.name, s.pages.map((p) => p.name)]),
    [
      ["Контент", ["Контент-план", "Видео", "Очередь"]],
      ["Сегодня", ["Сегодня"]],
      ["Команда", ["Доска", "Штат", "Расход", "Документы", "Команды"]],
      ["Аналитика", ["Рост", "Сайт", "Ссылки"]],
      ["Настройки", ["Подключения", "Состояние", "Страницы сайта"]],
    ],
  );
  assert.equal(PAGES.length, 15);
  assert.deepEqual(BAR, ["content", "today", "team"]);
  for (const [id, to] of Object.entries(SUBPAGES)) {
    assert.equal(href(id), to);
    assert.ok(SUBPAGE_NAMES[id], `${id}: у страницы внутри пункта есть название для ссылок`);
    assert.ok(
      PAGES.some((p) => to.startsWith(p.href) && to !== p.href),
      `${id}: живёт под страницей меню`,
    );
  }
  assert.equal(taskPage(390), "/admin/team/board/task/390", "задача — под доской");
  assert.equal(moved("/dashboard/task/390"), "/admin/team/board/task/390");
});

test("каждая команда реестра со страницей указывает на страницу сегодняшней карты", () => {
  for (const c of COMMANDS)
    if (c.ui?.page) assert.doesNotThrow(() => href(c.ui.page), `${c.name}: ui.page «${c.ui.page}»`);
});

test("слитые страницы: прежний адрес ведёт на якорь блока, и блок с таким id есть в коде страницы", () => {
  const anchors = {
    "/team/activity": ["spend.mjs", "activity"],
    "/team/limit": ["spend.mjs", "limit"],
    "/system/tokens": ["spend.mjs", "tokens"],
    "/system/data/log": ["status.mjs", "log"],
    "/feeds/log": ["status.mjs", "log"],
    "/system/usage": ["status.mjs", "usage"],
    "/analytics/audience": ["../admin/[[path]].js", "audience"],
  };
  for (const [old, [file, id]] of Object.entries(anchors)) {
    assert.ok(moved(old).endsWith(`#${id}`), `${old} → #${id}`);
    const src = read(`functions/_lib/${file}`);
    assert.ok(hasCode(src, `block("${id}"`) || src.includes(`id="${id}"`), `${file}: блок #${id}`);
  }
});

test("один словарь: статусы и действия задачи, периоды — по одному определению на все экраны", () => {
  assert.deepEqual(STATUS_NAMES, {
    open: "в бэклоге",
    doing: "в процессе",
    done: "на ревью",
    approved: "сделано",
    rejected: "возврат",
  });
  assert.deepEqual(Object.keys(STEP_LABELS), Object.keys(STATUS_NAMES), "у каждого статуса — действие");
  assert.deepEqual(periodList([7, 30, 365, 3660]), [
    [7, "7 дней"],
    [30, "30 дней"],
    [365, "год"],
    [3660, "всё время"],
  ]);
  assert.equal(PERIOD_NAMES[1], "сегодня");
  // pages have no period lists of their own: labels come from periods.mjs
  const dir = new URL("../functions/_lib/", import.meta.url);
  const own = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".mjs") && f !== "periods.mjs")
    .filter((f) =>
      /\[\s*(7|30|90)\s*,\s*"(7 дней|30 дней|90 дней|неделя|месяц)"\s*\]/.test(
        fs.readFileSync(new URL(f, dir), "utf8"),
      ),
    );
  assert.deepEqual(own, [], "подписи периодов — только periodList()");
  // old status words do not come back into the markup
  for (const f of ["today.mjs", "role.mjs", "kanban.mjs"])
    assert.ok(
      !/на проверке|на приёмке у|>Ревью</.test(
        read(`functions/_lib/${f}`)
          .replace(/\/\/.*$/gm, "")
          .replace(/\/\*[\s\S]*?\*\//g, ""),
      ),
      `${f}: статус «на ревью» — одним словом`,
    );
});

test("один формат даты: «ДД.ММ.ГГГГ» и «ДД.ММ.ГГГГ, ЧЧ:ММ» по Вене", () => {
  assert.equal(whenDay("2026-12-08T23:30:00Z"), "09.12.2026", "день считается по Вене, а не по UTC");
  assert.equal(when("2026-12-08T16:07:00Z"), "08.12.2026, 17:07");
  assert.equal(whenDay("2026-12-15"), "15.12.2026");
  assert.equal(when(null), "—");
  // no short "DD.MM" without the year and no month names in words in the admin markup
  const dir = new URL("../functions/_lib/", import.meta.url);
  const bad = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) =>
      /month:\s*"(long|short)"|\{\s*day:\s*"2-digit",\s*month:\s*"2-digit"\s*\}|day:\s*"2-digit",\s*month:\s*"2-digit",\s*hour/.test(
        fs.readFileSync(new URL(f, dir), "utf8"),
      ),
    );
  assert.deepEqual(bad, [], "формат даты — when()/whenDay() из html.mjs");
});

test("размер команды — одно определение: в команде Тёма и нанятые роли; «в плане» и «расстались» — отдельно", () => {
  const roles = [
    { id: "admin", kind: "owner", mode: "human", state: "active" },
    { id: "ceo", kind: "ceo", mode: "agent", state: "active" },
    { id: "dev", kind: "worker", mode: "agent", state: "paused" },
    { id: "mail", kind: "human", mode: "human", state: "active" },
    { id: "new", kind: "worker", mode: "agent", state: "planned" },
    { id: "old", kind: "worker", mode: "agent", state: "fired" },
  ];
  assert.deepEqual(teamSize(roles), { team: 4, hired: 3, agents: 2, humans: 2, planned: 1, fired: 1 });
  assert.deepEqual(teamSize([]), { team: 0, hired: 0, agents: 0, humans: 0, planned: 0, fired: 0 });
});

test("поиск в шапке ищет и по документам, и по командам реестра", () => {
  const index = {
    docs: [
      {
        key: "admin",
        title: "Админка",
        sections: [
          { id: "razdely", title: "Разделы", text: "Пять разделов и четырнадцать страниц: карта в nav.mjs" },
          { id: "", title: "Вход", text: "Пароль или Google" },
        ],
      },
    ],
  };
  const hits = findDocs(index, "четырнадцать");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].href, "/admin/team/docs/admin/#razdely");
  assert.ok(
    hits[0].snippet.includes("четырнадцать страниц") && hits[0].doc === "Админка" && hits[0].section === "Разделы",
  );
  assert.equal(findDocs(index, "вход")[0].title, true, "совпадение в заголовке раздела — первым");
  assert.deepEqual(findDocs(index, "па"), [], "короче трёх знаков по документам не ищем");
  assert.deepEqual(findDocs(null, "пароль"), []);
  const cmds = findCommands(COMMANDS, "board_post");
  assert.ok(cmds.some((c) => c.name === "board_post"));
  assert.deepEqual(findCommands(COMMANDS, ""), []);
});

test("пороги ширины админки — только 600, 900 и 1200 px", () => {
  const css = read("public/admin/assets/admin.css");
  const widths = [...new Set([...css.matchAll(/@media\((?:max|min)-width:(\d+)px\)/g)].map((m) => Number(m[1])))].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(widths, [600, 601, 900, 901, 1200], "было 11 порогов; 601 и 901 — пары «от» к 600 и 900");
  for (const f of [
    "src/pages/admin/content/video/index.astro",
    "src/pages/admin/content/video/posts.astro",
    "src/pages/admin/team/docs/index.astro",
    "src/pages/admin/team/docs/start.astro",
    "src/pages/admin/team/docs/[doc].astro",
  ]) {
    const own = [...read(f).matchAll(/@media\s*\((?:max|min)-width:\s*(\d+)px\)/g)]
      .map((m) => Number(m[1]))
      .filter((n) => ![600, 601, 900, 901, 1200].includes(n));
    assert.deepEqual(own, [], `${f}: своих порогов нет`);
  }
});

test("длинные списки — порциями по 50: шаг один, скрипт порций внешний и без исполнения строк", () => {
  assert.match(read("src/lib/admin-video.ts"), /export const STEP = 50;/);
  for (const [file, name] of [
    ["kanban.mjs", "COL_SHOWN"],
    ["kanban.mjs", "ARCHIVE_STEP"],
    ["status.mjs", "LOG_STEP"],
  ])
    assert.match(read(`functions/_lib/${file}`), new RegExp(`export const ${name} = 50;`), name);
  assert.match(read("functions/_lib/links.mjs"), /const PAGE = 50;/);
  const more = read("public/admin/more.js");
  assert.ok(!/\beval\(|new Function|document\.write|setTimeout\(\s*["'`]/.test(more), "строки не исполняются");
  assert.ok(/fetch\(/.test(more) && !/https?:\/\//.test(more), "ходит только на свои адреса");
  for (const f of ["src/pages/admin/content/video/index.astro", "src/pages/admin/content/video/posts.astro"]) {
    const src = read(f);
    assert.ok(
      src.includes('<script src="/admin/more.js" defer></script>') && src.includes("data-more="),
      `${f}: порции подключены`,
    );
    assert.ok(
      !/<script(?![^>]*\ssrc=)[^>]*>/.test(
        src
          .slice(src.indexOf("---", 3) + 3)
          .replace(/<script>[\s\S]*?<\/script>/g, (m) => (/is:inline/.test(m) ? m : "")),
      ),
      `${f}: встроенных скриптов мимо сборки нет`,
    );
  }
});

test("в разметке админки нет «${…}» внутри обычной строки (забытый шаблон печатается на кнопке как есть)", async () => {
  // on Today a button showed literally «${STEP_LABELS.done}»: the placeholder was in a single-quoted string
  const { createRequire } = await import("node:module");
  const ts = createRequire(import.meta.url)("typescript");
  const bad = [];
  for (const dir of ["functions/_lib/", "functions/admin/", "public/admin/", "shared/"]) {
    for (const f of fs.readdirSync(new URL(`../${dir}`, import.meta.url)).filter((x) => /\.m?js$/.test(x))) {
      const sf = ts.createSourceFile(f, read(dir + f), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      const visit = (n) => {
        if (ts.isStringLiteral(n) && n.text.includes("${"))
          bad.push(`${dir}${f}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
        if (ts.isTaggedTemplateExpression(n) && ts.isStringLiteral(n.tag))
          bad.push(`${dir}${f}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} (строка как тег шаблона)`);
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
  }
  assert.deepEqual(bad, []);
});
