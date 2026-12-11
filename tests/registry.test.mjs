// The command registry is assembled from domain files (functions/_lib/commands/<domain>.mjs); the registry file itself only
// builds the list. This guards the layout: nothing defines a command outside a domain file, order and names stay stable, the
// registry stays small, and the rest of the code keeps importing the single address functions/_lib/commands.mjs. Run: npm test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const DIR = "functions/_lib/commands";
const SHARED = ["core.mjs", "resources.mjs", "schema.mjs", "errors.mjs", "brief.mjs"];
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
  assert.deepEqual(imports("schema.mjs"), [], "schema.mjs не импортирует соседей");
  assert.deepEqual(imports("errors.mjs"), [], "errors.mjs не импортирует соседей");
  assert.deepEqual(imports("brief.mjs"), [], "brief.mjs не импортирует соседей");
  assert.deepEqual(
    imports("core.mjs").filter((x) => !["resources", "errors"].includes(x)),
    [],
    "core.mjs импортирует только resources.mjs и errors.mjs",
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

test("вход команды описан один раз: схема zod, JSON Schema выводится из неё", async () => {
  const z = await import("zod");
  const { jsonSchema } = await import(`../${DIR}/schema.mjs`);
  for (const c of COMMANDS) {
    assert.ok(c.schema instanceof z.ZodObject, `${c.name}: поле schema — z.object(...)`);
    assert.deepEqual(c.input, jsonSchema(c.schema), `${c.name}: input выведен из schema`);
    assert.equal(c.input, c.input, `${c.name}: вывод считается один раз`);
    assert.equal(c.input.type, "object");
    assert.ok(c.input.properties && typeof c.input.properties === "object", `${c.name}: у входа есть properties`);
    assert.ok(!("$schema" in c.input) && !("additionalProperties" in c.input), `${c.name}: без служебных ключей zod`);
  }
});

test("рукописной JSON Schema в файлах команд нет", () => {
  for (const d of domains) {
    const src = read(`${DIR}/${d}.mjs`);
    assert.ok(!/^\s+input:\s/m.test(src), `${d}.mjs: поле input пишет реестр, команда задаёт schema`);
    assert.ok(
      !/\btype:\s*"(object|string|integer|boolean|array|number)"/.test(src),
      `${d}.mjs: кусок JSON Schema руками`,
    );
  }
  const core = read(`${DIR}/core.mjs`);
  assert.ok(!/\btype:\s*"(object|integer|boolean|array)"/.test(core), "core.mjs: общие куски схем — тоже zod");
});

test("вывод JSON Schema: то, что zod добавляет от себя, убрано; порядок ключей — тип и описание первыми", async () => {
  const z = await import("zod");
  const { jsonSchema } = await import(`../${DIR}/schema.mjs`);
  const s = jsonSchema(
    z.object({
      days: z.int().describe("Период").default(30),
      n: z.int().min(1).max(5).optional(),
      period: z.literal([7, 30]).optional(),
      kind: z.enum(["a", "b"]).default("a"),
      who: z.union([z.number(), z.string()]).describe("номер или id").optional(),
      body: z.record(z.string(), z.any()).describe("поля").optional(),
      names: z.record(z.string(), z.string()).optional(),
      list: z
        .array(z.object({ id: z.int(), note: z.string().optional() }))
        .max(3)
        .optional(),
      must: z.string(),
    }),
  );
  assert.deepEqual(s, {
    type: "object",
    properties: {
      days: { type: "integer", description: "Период", default: 30 },
      n: { type: "integer", minimum: 1, maximum: 5 },
      period: { type: "integer", enum: [7, 30] },
      kind: { type: "string", enum: ["a", "b"], default: "a" },
      who: { type: ["number", "string"], description: "номер или id" },
      body: { type: "object", description: "поля" },
      names: { type: "object", additionalProperties: { type: "string" } },
      list: {
        type: "array",
        items: { type: "object", properties: { id: { type: "integer" }, note: { type: "string" } }, required: ["id"] },
        maxItems: 3,
      },
      must: { type: "string" },
    },
    required: ["must"],
  });
  assert.deepEqual(Object.keys(s.properties.days), ["type", "description", "default"]);
});
