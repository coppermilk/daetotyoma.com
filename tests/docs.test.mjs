// Документация — один источник (docs/DECISIONS.md, 20.11.2026): markdown в репозитории, /developers/ и ресурсы MCP — его зеркала.
// Проверяет, что каждый документ из RESOURCES реестра существует, начинается с заголовка и не содержит генерируемых блоков,
// а в developers.astro нет собственного текста о сервисах — только рендер файлов и таблица реестра. Запуск: npm test.
import { test } from "node:test";
import { hasCode } from "./setup/source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RESOURCES, LIVE_RESOURCES, COMMANDS, PROMPTS, TOOL_DOC_TEMPLATE } from "../functions/_lib/commands.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

test("каждый ресурс MCP — существующий markdown с заголовком первого уровня и описанием", () => {
  assert.ok(RESOURCES.length >= 5);
  for (const r of RESOURCES) {
    assert.ok(fs.existsSync(new URL(r.file, root)), `${r.file} нет в репозитории`);
    const text = read(r.file);
    assert.match(text, /^# \S/, `${r.file} должен начинаться с «# Заголовок»`);
    assert.ok(/^## /m.test(text), `${r.file}: нет ни одного раздела «## …» для оглавления`);
    // docs://<ключ> у всех, кроме внутреннего регламента команды: его адрес team://rules знают промпты ролей
    if (r.key === "team") assert.equal(r.uri, "team://rules");
    else {
      assert.match(r.uri, /^docs:\/\/[a-z]+(-[a-z]+)*$/);
      assert.equal(r.key, r.uri.slice("docs://".length));
    }
    assert.ok(r.title && r.description.length > 40, `${r.uri}: нужны title и описание для агента`);
  }
  assert.equal(new Set(RESOURCES.map((r) => r.key)).size, RESOURCES.length, "ключи ресурсов уникальны");
});

// 24.11.2026: регламент лежал под адресом по схеме docs://<ключ>, а промпты ролей, подсказки и документы звали team://rules — агенты получали
// «Нет ресурса team://rules» и работали без регламента. Каждый адрес ресурса, названный в коде и документах, должен быть в RESOURCES.
test("каждый адрес ресурса MCP, который называют код, промпты и документы, есть в RESOURCES", () => {
  const uris = new Set([...RESOURCES, ...LIVE_RESOURCES].map((r) => r.uri)); // LIVE_RESOURCES — ресурсы из базы (docs://competitors), без файла
  uris.add(TOOL_DOC_TEMPLATE.split("/{")[0]); // docs://tools/<имя> — шаблон: полное описание каждого инструмента
  const walk = (dir) =>
    fs
      .readdirSync(new URL(dir, root), { withFileTypes: true })
      .flatMap((e) =>
        e.isDirectory()
          ? e.name === "node_modules"
            ? []
            : walk(`${dir}${e.name}/`)
          : /\.(mjs|js|ts|astro|md)$/.test(e.name)
            ? [`${dir}${e.name}`]
            : [],
      );
  const files = [
    ...["functions/", "shared/", "src/", "docs/", "scripts/", "workers/go/src/", "workers/social/src/"].flatMap(walk),
    "AGENTS.md",
    "workers/go/README.md",
    "workers/social/README.md",
  ];
  const missing = [];
  for (const f of files)
    for (const m of read(f).matchAll(/\b(?:docs|team):\/\/[a-z_-]+/g))
      if (!uris.has(m[0])) missing.push(`${f}: ${m[0]}`);
  assert.deepEqual(missing, [], `адресов нет в RESOURCES (functions/_lib/commands.mjs): ${missing.join(", ")}`);
});

test("README воркеров — ресурсы MCP: книга о ссылках слита в workers/go/README.md", () => {
  const files = RESOURCES.map((r) => r.file);
  assert.ok(files.includes("workers/go/README.md"));
  assert.ok(files.includes("workers/social/README.md"));
  const go = read("workers/go/README.md");
  for (const h of [
    "Что происходит при переходе",
    "Что записывается о переходе",
    "API",
    "Восстановление и хранение",
    "Деплой",
  ]) {
    assert.ok(go.includes(`## ${h}`), `workers/go/README.md: нет раздела «${h}»`);
  }
});

test("в документах нет генерируемых блоков и ссылок на упразднённый npm run mcp-doc", () => {
  for (const f of [...RESOURCES.map((r) => r.file), "AGENTS.md", "README.md", "docs/ADMIN.md", "docs/DEPLOY.md"]) {
    const text = read(f);
    assert.ok(
      !text.includes("registry:start"),
      `${f}: сгенерированный блок реестра — таблица строится на /developers/ из кода`,
    );
    assert.ok(!text.includes("mcp-doc"), `${f}: упоминает npm run mcp-doc`);
  }
  assert.ok(!fs.existsSync(new URL("scripts/mcp-doc.mjs", root)));
  assert.ok(!JSON.parse(read("package.json")).scripts["mcp-doc"]);
});

test("зеркала документов: /developers/, «Регламент» и «Все документы» — из файлов и кода, без собственного текста о сервисах", () => {
  // Документы в HTML переводит один модуль (src/lib/docs.ts), разметку раздела — один компонент; страницы только выбирают, что показать
  const lib = read("src/lib/docs.ts");
  assert.ok(lib.includes("import.meta.glob") && lib.includes("compiledContent") && lib.includes("RESOURCES"));
  const src = read("src/pages/developers.astro");
  assert.ok(src.includes("mirrorDocs('public'"), "/developers/ — открытые документы");
  assert.ok(src.includes("RESOURCES") && src.includes("COMMANDS") && src.includes("PROMPTS"));
  const rules = read("src/pages/admin/team/docs/start.astro");
  assert.ok(
    rules.includes("mirrorDocs('rules'"),
    "«Правила» — регламент команды; рабочие документы — в «Документации»",
  );
  assert.ok(
    hasCode(lib, "r.uri.startsWith('team://')"),
    "что идёт в «Правила», решает адрес ресурса в реестре, а не второй список",
  );
  assert.deepEqual(
    RESOURCES.filter((r) => r.internal && r.uri.startsWith("team://")).map((r) => r.file),
    ["docs/TEAM.md"],
  );
  assert.ok(
    RESOURCES.filter((r) => r.internal && !r.uri.startsWith("team://")).length >= 3,
    "живой текст, эмодзи Telegram и субтитры читают в «Документации»",
  );
  // что получает агент — из тех же функций и констант, которыми это отдаёт сервер, а не пересказом
  for (const name of ["tokenPrompt", "wakeText", "MCP_INSTRUCTIONS", "RIGHTS"])
    assert.ok(rules.includes(name), `«Регламент» показывает ${name} из кода`);
  assert.ok(
    RESOURCES.some((r) => r.internal),
    "есть внутренний документ для «Регламента»",
  );
  const all = read("src/pages/admin/team/docs/index.astro");
  assert.ok(
    all.includes("mirrorAll(") && all.includes("docGroups("),
    "«Документация» — каждый markdown репозитория, списком по читателю",
  );
  const one = read("src/pages/admin/team/docs/[doc].astro");
  assert.ok(
    one.includes("getStaticPaths") && one.includes("mirrorAll(") && one.includes("<DocMirror docs={[doc]} />"),
    "у каждого документа своя страница из того же зеркала",
  );
  assert.ok(
    read("src/pages/admin/docs-index.json.ts").includes("searchIndex(await mirrorAll("),
    "указатель поиска строится из тех же документов",
  );
  assert.ok(
    all.includes('<script src="/admin/docs.js" defer></script>') &&
      all.includes("data-docs-find") &&
      !/<script(?![^>]*\ssrc=)/.test(all),
    "поиск — внешним скриптом (CSP)",
  );
  // В шаблонах не должно быть глав и описаний API руками: только разметка страницы, оглавление и таблица из реестра
  const tpl = (text) =>
    text.slice(text.indexOf("---", 3) + 3, text.includes("<style") ? text.indexOf("<style") : undefined);
  const pages = [
    ["developers.astro", tpl(src)],
    ["admin/team/docs/start.astro", tpl(rules)],
    ["admin/team/docs/index.astro", tpl(all)],
    ["admin/team/docs/[doc].astro", tpl(one)],
    ["DocMirror.astro", tpl(read("src/components/DocMirror.astro"))],
  ];
  for (const [file, template] of pages) {
    for (const marker of [
      "Глава ",
      "/api/links",
      "waitUntil",
      "FEED_TOKEN",
      "posts.json",
      "ceo",
      "assignee",
      "Стратег",
    ]) {
      assert.ok(
        !template.includes(marker),
        `${file} описывает сервисы или правила сам («${marker}») — это место markdown`,
      );
    }
  }
});

test("«Все документы» — действительно все: каждый markdown репозитория попадает в зеркало", () => {
  const lib = read("src/lib/docs.ts");
  const patterns = [
    "../../docs/*.md",
    "../../workers/*/README.md",
    "../../AGENTS.md",
    "../../README.md",
    "../../skills/*/SKILL.md",
  ];
  for (const p of patterns) assert.ok(hasCode(lib, `'${p}'`), `зеркало берёт ${p}`);
  const covered = (f) =>
    /^docs\/[^/]+\.md$/.test(f) ||
    /^workers\/[^/]+\/README\.md$/.test(f) ||
    /^skills\/[^/]+\/SKILL\.md$/.test(f) ||
    f === "AGENTS.md" ||
    f === "README.md";
  const skip = new Set(["node_modules", "dist", ".astro", ".git", ".wrangler", ".claude"]); // .claude: agent worktrees are whole copies of the repo
  const walk = (dir) =>
    fs
      .readdirSync(new URL(dir || "./", root), { withFileTypes: true })
      .flatMap((e) =>
        e.isDirectory()
          ? skip.has(e.name)
            ? []
            : walk(`${dir}${e.name}/`)
          : e.name.endsWith(".md")
            ? [`${dir}${e.name}`]
            : [],
      );
  // CLAUDE.md — одна строка «@AGENTS.md»: указатель, сам документ — AGENTS.md
  const missing = walk("").filter((f) => f !== "CLAUDE.md" && !covered(f));
  assert.deepEqual(missing, [], `markdown вне зеркала «Все документы» (src/lib/docs.ts): ${missing.join(", ")}`);
  assert.equal(read("CLAUDE.md").trim(), "@AGENTS.md", "CLAUDE.md — только указатель на AGENTS.md");
});

test("регламент не перечисляет структуру: отделы и роли — только из команды team (MCP)", async () => {
  const { CHART, DEPARTMENTS } = await import("./fixtures/team.mjs"); // названия ролей и отделов штата — снимок для проверки
  const text = read("docs/TEAM.md");
  const named = [
    ...CHART.map((r) => r.name),
    ...DEPARTMENTS.map((d) => `«${d.name}»`),
    ...DEPARTMENTS.map((d) => `(${d.name},`),
  ].filter((n) => text.includes(n));
  assert.deepEqual(
    named,
    [],
    `docs/TEAM.md называет конкретные роли или отделы — они устаревают, их источник — team: ${named.join(", ")}`,
  );
  assert.ok(text.includes("`team`") && text.includes("`rights`"), "регламент отсылает к team и rights");
});

test("реестр: у каждой команды название, описание, право и схема входа", () => {
  for (const c of COMMANDS) {
    assert.match(c.name, /^[a-z_]+$/);
    assert.ok(c.title && c.description.length > 30, `${c.name}: нужны title и description`);
    assert.ok(["read", "write", "admin"].includes(c.scope), `${c.name}: scope`);
    assert.equal(typeof c.run, "function");
  }
  assert.equal(new Set(COMMANDS.map((c) => c.name)).size, COMMANDS.length);
  for (const p of PROMPTS) assert.equal(typeof p.text, "function", `${p.name}: text()`);
});
