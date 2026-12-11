// The type check (npm run typecheck: tsc with checkJs, tsconfig.check.json) covers shared/ and the command registry and runs in
// CI. tsc itself is not started here (the `types` job does it); this guards that nobody narrows the check quietly. Run: npm test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const config = JSON.parse(read("tsconfig.check.json"));

test("typecheck: checkJs включён, shared/ и реестр команд — в проверке", () => {
  assert.equal(config.compilerOptions.checkJs, true);
  assert.equal(config.compilerOptions.noEmit, true);
  for (const part of ["shared/**/*.mjs", "functions/_lib/commands.mjs", "functions/_lib/commands/*.mjs"])
    assert.ok(config.include.includes(part), `${part} выпал из tsconfig.check.json`);
  assert.ok(
    !config.exclude?.length,
    "исключений в проверке типов нет: папка либо в include, либо ещё не дошла очередь",
  );
});

test("typecheck: команда npm есть, ci её запускает, astro check в чужие объявления не заходит", () => {
  assert.equal(JSON.parse(read("package.json")).scripts.typecheck, "tsc -p tsconfig.check.json");
  assert.match(read(".github/workflows/ci.yml"), /run: npm run typecheck/);
  assert.ok(
    JSON.parse(read("tsconfig.json")).exclude.includes("types"),
    "types/ — объявления для tsc, не для astro check",
  );
});

test("typecheck: в проверенных папках нет @ts-nocheck и @ts-ignore", () => {
  const files = [
    ...fs.readdirSync(new URL("../shared/", import.meta.url)).map((f) => `shared/${f}`),
    ...fs
      .readdirSync(new URL("../functions/_lib/commands/", import.meta.url))
      .map((f) => `functions/_lib/commands/${f}`),
    "functions/_lib/commands.mjs",
  ].filter((f) => f.endsWith(".mjs"));
  const muted = files.filter((f) => /@ts-(nocheck|ignore|expect-error)/.test(read(f)));
  assert.deepEqual(muted, [], "замечание tsc чинится типом, а не глушится");
});
