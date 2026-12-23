// The type check (npm run typecheck: tsc with checkJs, tsconfig.check.json) covers shared/ and the command registry and runs in
// CI. tsc itself is not started here (the `types` job does it); this guards that nobody narrows the check quietly. Run: npm test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const config = JSON.parse(read("tsconfig.check.json"));

test("typecheck: checkJs is on, shared/ and the command registry are checked", () => {
  assert.equal(config.compilerOptions.checkJs, true);
  assert.equal(config.compilerOptions.noEmit, true);
  for (const part of ["shared/**/*.mjs", "functions/_lib/commands.mjs", "functions/_lib/commands/*.mjs"])
    assert.ok(config.include.includes(part), `${part} dropped out of tsconfig.check.json`);
  assert.ok(
    !config.exclude?.length,
    "no exclusions in the type check: a folder is either in include or not reached yet",
  );
});

test("typecheck: the npm command exists, ci runs it, astro check does not enter foreign declarations", () => {
  assert.equal(JSON.parse(read("package.json")).scripts.typecheck, "tsc -p tsconfig.check.json");
  assert.match(read(".github/workflows/ci.yml"), /run: npm run typecheck/);
  assert.ok(
    JSON.parse(read("tsconfig.json")).exclude.includes("types"),
    "types/ holds declarations for tsc, not for astro check",
  );
});

test("typecheck: no @ts-nocheck or @ts-ignore in checked folders", () => {
  const files = [
    ...fs.readdirSync(new URL("../shared/", import.meta.url)).map((f) => `shared/${f}`),
    ...fs
      .readdirSync(new URL("../functions/_lib/commands/", import.meta.url))
      .map((f) => `functions/_lib/commands/${f}`),
    "functions/_lib/commands.mjs",
  ].filter((f) => f.endsWith(".mjs"));
  const muted = files.filter((f) => /@ts-(nocheck|ignore|expect-error)/.test(read(f)));
  assert.deepEqual(muted, [], "a tsc complaint is fixed with a type, not silenced");
});
