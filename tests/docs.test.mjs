// Documentation has one source: markdown in the repository; /developers/ and MCP resources mirror it.
// Checks that every document in the registry's RESOURCES exists, starts with a heading and has no generated blocks,
// and that developers.astro has no text of its own about services — only rendered files and the registry table. Run: npm test.
import { test } from "node:test";
import { hasCode } from "./setup/source.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { RESOURCES, LIVE_RESOURCES, COMMANDS, PROMPTS, TOOL_DOC_TEMPLATE } from "../functions/_lib/commands.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

test("every MCP resource is an existing markdown file with a first-level heading and a description", () => {
  assert.ok(RESOURCES.length >= 5);
  for (const r of RESOURCES) {
    assert.ok(fs.existsSync(new URL(r.file, root)), `${r.file} is not in the repository`);
    const text = read(r.file);
    assert.match(text, /^# \S/, `${r.file} must start with «# Heading»`);
    assert.ok(/^## /m.test(text), `${r.file}: no «## …» section for the table of contents`);
    // docs://<key> for all but the internal team rules: role prompts know their address team://rules
    if (r.key === "team") assert.equal(r.uri, "team://rules");
    else {
      assert.match(r.uri, /^docs:\/\/[a-z]+(-[a-z]+)*$/);
      assert.equal(r.key, r.uri.slice("docs://".length));
    }
    assert.ok(r.title && r.description.length > 40, `${r.uri}: a title and a description for the agent are needed`);
  }
  assert.equal(new Set(RESOURCES.map((r) => r.key)).size, RESOURCES.length, "resource keys are unique");
});

// The team rules once lived at docs://<key> while role prompts, hints and documents called team://rules — agents got
// «Нет ресурса team://rules» and worked without the rules. Every resource address named in code and documents must be in RESOURCES.
test("every MCP resource address named by code, prompts and documents is in RESOURCES", () => {
  const uris = new Set([...RESOURCES, ...LIVE_RESOURCES].map((r) => r.uri)); // LIVE_RESOURCES — resources from the database (docs://competitors), no file
  uris.add(TOOL_DOC_TEMPLATE.split("/{")[0]); // docs://tools/<name> — a template: the full description of each tool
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
  assert.deepEqual(
    missing,
    [],
    `addresses missing from RESOURCES (functions/_lib/commands.mjs): ${missing.join(", ")}`,
  );
});

test("the workers' READMEs are MCP resources: the links book is merged into workers/go/README.md", () => {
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
    assert.ok(go.includes(`## ${h}`), `workers/go/README.md: no section «${h}»`);
  }
});

test("documents have no generated blocks and no references to the removed npm run mcp-doc", () => {
  for (const f of [...RESOURCES.map((r) => r.file), "AGENTS.md", "README.md", "docs/ADMIN.md", "docs/DEPLOY.md"]) {
    const text = read(f);
    assert.ok(
      !text.includes("registry:start"),
      `${f}: a generated registry block — the table is built on /developers/ from code`,
    );
    assert.ok(!text.includes("mcp-doc"), `${f}: mentions npm run mcp-doc`);
  }
  assert.ok(!fs.existsSync(new URL("scripts/mcp-doc.mjs", root)));
  assert.ok(!JSON.parse(read("package.json")).scripts["mcp-doc"]);
});

test("document mirrors: /developers/, «Rules» and «All documents» come from files and code, with no own text about services", () => {
  // One module (src/lib/docs.ts) turns documents into HTML, one component draws the section; pages only choose what to show
  const lib = read("src/lib/docs.ts");
  assert.ok(lib.includes("import.meta.glob") && lib.includes("compiledContent") && lib.includes("RESOURCES"));
  const src = read("src/pages/developers.astro");
  assert.ok(src.includes("mirrorDocs('public'"), "/developers/ shows the public documents");
  assert.ok(src.includes("RESOURCES") && src.includes("COMMANDS") && src.includes("PROMPTS"));
  const rules = read("src/pages/admin/team/docs/start.astro");
  assert.ok(
    rules.includes("mirrorDocs('rules'"),
    "«Rules» is the team rules; working documents are in «Documentation»",
  );
  assert.ok(
    hasCode(lib, "r.uri.startsWith('team://')"),
    "what goes to «Rules» is decided by the resource address in the registry, not by a second list",
  );
  assert.deepEqual(
    RESOURCES.filter((r) => r.internal && r.uri.startsWith("team://")).map((r) => r.file),
    ["docs/TEAM.md"],
  );
  assert.ok(
    RESOURCES.filter((r) => r.internal && !r.uri.startsWith("team://")).length >= 3,
    "live text, Telegram emoji and subtitles are read in «Documentation»",
  );
  // what the agent gets — from the same functions and constants the server uses to hand it out, not a retelling
  for (const name of ["tokenPrompt", "wakeText", "MCP_INSTRUCTIONS", "RIGHTS"])
    assert.ok(rules.includes(name), `«Rules» shows ${name} from code`);
  assert.ok(
    RESOURCES.some((r) => r.internal),
    "there is an internal document for «Rules»",
  );
  const all = read("src/pages/admin/team/docs/index.astro");
  assert.ok(
    all.includes("mirrorAll(") && all.includes("docGroups("),
    "«Documentation» is every markdown file of the repository, listed by reader",
  );
  const one = read("src/pages/admin/team/docs/[doc].astro");
  assert.ok(
    one.includes("getStaticPaths") && one.includes("mirrorAll(") && one.includes("<DocMirror docs={[doc]}"),
    "every document has its own page from the same mirror",
  );
  assert.ok(
    read("src/pages/admin/docs-index.json.ts").includes("searchIndex(await mirrorAll("),
    "the search index is built from the same documents",
  );
  assert.ok(
    all.includes('<script src="/admin/docs.js" defer></script>') &&
      all.includes("data-docs-find") &&
      !/<script(?![^>]*\ssrc=)/.test(all),
    "search runs as an external script (CSP)",
  );
  // Templates must not hold hand-written API chapters and descriptions: only page markup, the table of contents and the registry table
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
        `${file} describes services or rules itself («${marker}») — that is the place of markdown`,
      );
    }
  }
});

test("«All documents» is really all: every markdown file of the repository gets into the mirror", () => {
  const lib = read("src/lib/docs.ts");
  const patterns = [
    "../../docs/*.md",
    "../../workers/*/README.md",
    "../../AGENTS.md",
    "../../README.md",
    "../../skills/*/SKILL.md",
  ];
  for (const p of patterns) assert.ok(hasCode(lib, `'${p}'`), `the mirror takes ${p}`);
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
  // CLAUDE.md is one line «@AGENTS.md»: a pointer, the document itself is AGENTS.md
  const missing = walk("").filter((f) => f !== "CLAUDE.md" && !covered(f));
  assert.deepEqual(missing, [], `markdown outside the «All documents» mirror (src/lib/docs.ts): ${missing.join(", ")}`);
  assert.equal(read("CLAUDE.md").trim(), "@AGENTS.md", "CLAUDE.md is only a pointer to AGENTS.md");
});

test("the team rules do not list the structure: departments and roles come only from the team command (MCP)", async () => {
  const { CHART, DEPARTMENTS } = await import("./fixtures/team.mjs"); // names of staff roles and departments — a snapshot for the check
  const text = read("docs/TEAM.md");
  const named = [
    ...CHART.map((r) => r.name),
    ...DEPARTMENTS.map((d) => `«${d.name}»`),
    ...DEPARTMENTS.map((d) => `(${d.name},`),
  ].filter((n) => text.includes(n));
  assert.deepEqual(
    named,
    [],
    `docs/TEAM.md names specific roles or departments — they go stale, their source is team: ${named.join(", ")}`,
  );
  assert.ok(text.includes("`team`") && text.includes("`rights`"), "the team rules refer to team and rights");
});

test("registry: every command has a title, a description, a scope and an input schema", () => {
  for (const c of COMMANDS) {
    assert.match(c.name, /^[a-z_]+$/);
    assert.ok(c.title && c.description.length > 30, `${c.name}: title and description are needed`);
    assert.ok(["read", "write", "admin", "public"].includes(c.scope), `${c.name}: scope`);
    assert.equal(typeof c.run, "function");
  }
  assert.equal(new Set(COMMANDS.map((c) => c.name)).size, COMMANDS.length);
  for (const p of PROMPTS) assert.equal(typeof p.text, "function", `${p.name}: text()`);
});
