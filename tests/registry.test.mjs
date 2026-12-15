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

test("the registry only assembles: no longer than 300 lines and no commands inside", () => {
  assert.ok(
    registry.split("\n").length <= 300,
    "functions/_lib/commands.mjs grew: commands live in commands/<area>.mjs",
  );
  assert.ok(
    !/^\s+name: "[a-z_]+",$/m.test(registry),
    "a command is described in the registry — move it to its area file",
  );
});

test("every area is wired into the registry once, the assembly order is the import order", () => {
  const imported = [...registry.matchAll(/^import \{ commands as (\w+) \} from "\.\/commands\/(\w+)\.mjs";$/gm)];
  assert.deepEqual(
    imported.map((m) => m[2]).sort(),
    [...domains].sort(),
    "an area file is in commands/, but the registry does not assemble it (or the other way round)",
  );
  for (const m of imported) assert.equal(m[1], m[2], "an area is imported under its own name");
  const pushed = registry.match(/COMMANDS\.push\(([\s\S]*?)\);/)?.[1].match(/\.\.\.(\w+)/g) || [];
  assert.deepEqual(
    pushed.map((x) => x.slice(3)),
    imported.map((m) => m[2]),
    "COMMANDS.push assembles the areas in import order, with no gaps or repeats",
  );
});

test("command list = the areas' commands in a row; names do not repeat", async () => {
  const order = [...registry.matchAll(/^import \{ commands as (\w+) \}/gm)].map((m) => m[1]);
  const built = [];
  for (const d of order) {
    const { commands } = await import(`../${DIR}/${d}.mjs`);
    assert.ok(Array.isArray(commands) && commands.length > 0, `${d}.mjs: empty area`);
    built.push(...commands);
  }
  assert.equal(COMMANDS.length, built.length);
  COMMANDS.forEach((c, i) => assert.equal(c, built[i], `command ${c.name}: the same object, the same place`));
  const names = COMMANDS.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, "command names are unique");
});

test("shared files do not depend on areas, and resources not on core either: no cycles inside the folder", () => {
  const imports = (f) => [...read(`${DIR}/${f}`).matchAll(/from "\.\/(\w+)\.mjs"/g)].map((m) => m[1]);
  assert.deepEqual(imports("resources.mjs"), [], "resources.mjs does not import its neighbours");
  assert.deepEqual(imports("schema.mjs"), [], "schema.mjs does not import its neighbours");
  assert.deepEqual(imports("errors.mjs"), [], "errors.mjs does not import its neighbours");
  assert.deepEqual(imports("brief.mjs"), [], "brief.mjs does not import its neighbours");
  assert.deepEqual(
    imports("core.mjs").filter((x) => !["resources", "errors"].includes(x)),
    [],
    "core.mjs imports only resources.mjs and errors.mjs",
  );
  for (const d of domains)
    for (const dep of imports(`${d}.mjs`))
      assert.ok(SHARED.includes(`${dep}.mjs`), `${d}.mjs imports area ${dep}: shared code goes to core.mjs`);
});

test("outside the folder commands are taken only from the registry, not from area files", () => {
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
  assert.deepEqual(direct, [], "an import bypassing the registry: take it from functions/_lib/commands.mjs");
});

test("a command's input is described once: a zod schema, the JSON Schema is derived from it", async () => {
  const z = await import("zod");
  const { jsonSchema } = await import(`../${DIR}/schema.mjs`);
  for (const c of COMMANDS) {
    assert.ok(c.schema instanceof z.ZodObject, `${c.name}: the schema field is z.object(...)`);
    assert.deepEqual(c.input, jsonSchema(c.schema), `${c.name}: input is derived from schema`);
    assert.equal(c.input, c.input, `${c.name}: the derivation runs once`);
    assert.equal(c.input.type, "object");
    assert.ok(c.input.properties && typeof c.input.properties === "object", `${c.name}: the input has properties`);
    assert.ok(!("$schema" in c.input) && !("additionalProperties" in c.input), `${c.name}: no zod service keys`);
  }
});

test("no handwritten JSON Schema in command files", () => {
  for (const d of domains) {
    const src = read(`${DIR}/${d}.mjs`);
    assert.ok(!/^\s+input:\s/m.test(src), `${d}.mjs: the registry writes the input field, the command sets schema`);
    assert.ok(
      !/\btype:\s*"(object|string|integer|boolean|array|number)"/.test(src),
      `${d}.mjs: a handwritten piece of JSON Schema`,
    );
  }
  const core = read(`${DIR}/core.mjs`);
  assert.ok(!/\btype:\s*"(object|integer|boolean|array)"/.test(core), "core.mjs: shared schema pieces are zod too");
});

test("JSON Schema output: what zod adds on its own is removed; key order — type and description first", async () => {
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
