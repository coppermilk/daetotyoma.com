// The command registry is assembled from domain files (functions/_lib/commands/<domain>.mjs); the registry file itself only
// builds the list. This guards the layout: nothing defines a command outside a domain file, order and names stay stable, the
// registry stays small, and the rest of the code keeps importing the single address functions/_lib/commands.mjs. Run: npm test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const DIR = "functions/_lib/commands";
const SHARED = ["core.mjs", "resources.mjs"];
const registry = read("functions/_lib/commands.mjs");
const files = fs.readdirSync(new URL(`../${DIR}/`, import.meta.url)).filter((f) => f.endsWith(".mjs"));
const domains = files.filter((f) => !SHARED.includes(f)).map((f) => f.replace(/\.mjs$/, ""));
const { COMMANDS } = await import("../functions/_lib/commands.mjs");

test("реестр — только сборка: не длиннее 300 строк и без команд внутри", () => {
  assert.ok(
    registry.split("\n").length <= 300,
    "functions/_lib/commands.mjs вырос: команды живут в commands/<область>.mjs",
  );
  assert.ok(!/^\s+name: "[a-z_]+",$/m.test(registry), "в реестре описана команда — перенесите её в файл области");
});

test("каждая область подключена к реестру один раз, порядок сборки — порядок импортов", () => {
  const imported = [...registry.matchAll(/^import \{ commands as (\w+) \} from "\.\/commands\/(\w+)\.mjs";$/gm)];
  assert.deepEqual(
    imported.map((m) => m[2]).sort(),
    [...domains].sort(),
    "файл области лежит в commands/, но реестр его не собирает (или наоборот)",
  );
  for (const m of imported) assert.equal(m[1], m[2], "область импортируется под своим именем");
  const pushed = registry.match(/COMMANDS\.push\(([\s\S]*?)\);/)?.[1].match(/\.\.\.(\w+)/g) || [];
  assert.deepEqual(
    pushed.map((x) => x.slice(3)),
    imported.map((m) => m[2]),
    "COMMANDS.push собирает области в порядке импортов, без пропусков и повторов",
  );
});

test("список команд = команды областей подряд; имена не повторяются", async () => {
  const order = [...registry.matchAll(/^import \{ commands as (\w+) \}/gm)].map((m) => m[1]);
  const built = [];
  for (const d of order) {
    const { commands } = await import(`../${DIR}/${d}.mjs`);
    assert.ok(Array.isArray(commands) && commands.length > 0, `${d}.mjs: пустая область`);
    built.push(...commands);
  }
  assert.equal(COMMANDS.length, built.length);
  COMMANDS.forEach((c, i) => assert.equal(c, built[i], `команда ${c.name}: тот же объект, то же место`));
  const names = COMMANDS.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, "имена команд уникальны");
});

test("общие файлы от областей не зависят, а ресурсы — и от core: циклов внутри папки нет", () => {
  const imports = (f) => [...read(`${DIR}/${f}`).matchAll(/from "\.\/(\w+)\.mjs"/g)].map((m) => m[1]);
  assert.deepEqual(imports("resources.mjs"), [], "resources.mjs не импортирует соседей");
  assert.deepEqual(
    imports("core.mjs").filter((x) => x !== "resources"),
    [],
    "core.mjs импортирует только resources.mjs",
  );
  for (const d of domains)
    for (const dep of imports(`${d}.mjs`))
      assert.ok(SHARED.includes(`${dep}.mjs`), `${d}.mjs импортирует область ${dep}: общее выносится в core.mjs`);
});

test("снаружи папки команды берут только из реестра, не из файлов областей", () => {
  const walk = (dir) =>
    fs.readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap((e) => {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) return p === DIR || e.name === "node_modules" || e.name === "dist" ? [] : walk(p);
      return /\.(mjs|js|ts|astro)$/.test(e.name) ? [p] : [];
    });
  const direct = ["functions", "src", "scripts", "shared", "workers"]
    .flatMap(walk)
    .filter((p) => p !== "functions/_lib/commands.mjs")
    .filter((p) => /from\s+["'][^"']*\/commands\/\w+\.mjs["']/.test(read(p)));
  assert.deepEqual(direct, [], "импорт мимо реестра: берите из functions/_lib/commands.mjs");
});
