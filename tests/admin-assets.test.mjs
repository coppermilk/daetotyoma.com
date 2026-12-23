// Shared admin shell files (public/admin/assets/): the content version matches the files, tokens pass WCAG 2.2 AA
// contrast, function pages have no inline CSS. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { render, TARGET, contrastFailures, tokens, contrast, pairs } from "../scripts/admin-assets.mjs";
import { ADMIN_CSS_RAW } from "./setup/admin-css.mjs";

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("functions/_lib/assets.gen.mjs matches public/admin/assets/ (fix: npm run admin:assets)", () => {
  assert.equal(
    fs.readFileSync(TARGET, "utf8"),
    render(),
    "the shared files version is stale: run npm run admin:assets and commit the file",
  );
});

test("token contrast: text on every background at least 4.5:1, control borders 3:1; a failure names the pair", () => {
  assert.deepEqual(contrastFailures(ADMIN_CSS_RAW), []);
  const t = tokens(ADMIN_CSS_RAW);
  assert.ok(pairs().length >= 40 && contrast(t.ctl, t.panel2) >= 3 && contrast(t.mute, t.panel2) >= 4.5);
  const broken = ADMIN_CSS_RAW.replace("--mute:#9096c4", "--mute:#4a505a");
  assert.ok(
    contrastFailures(broken).some((x) => x.fg === "mute" && x.bg === "bg" && x.need === 4.5),
    "dim text fails",
  );
});

test("styles are one file: no inline CSS in the function renderers, typography and spacing tokens are set", () => {
  const dir = new URL("../functions/_lib/", import.meta.url);
  const inline = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) => /<style[\s>]|_CSS = `/.test(fs.readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(inline, [], "page styles are in public/admin/assets/admin.css, not a string in a module");
  const t = tokens(ADMIN_CSS_RAW);
  for (const k of ["s1", "s2", "s3", "s4", "r-s", "r-m", "r-l", "fs", "fs-s", "fs-xs", "tap", "sans", "mono"])
    assert.ok(t[k], `token --${k}`);
  assert.deepEqual([t.s1, t.s2, t.s3, t.s4], ["4px", "8px", "16px", "24px"], "spacing steps 4/8/16/24");
  assert.equal(t.tap, "44px", "tap target on the phone");
  assert.ok(
    !/font-size:(9|10|11)px/.test(ADMIN_CSS_RAW.replace(/\.av\.xs\{[^}]*\}|\.ts-n\{[^}]*\}/g, "")),
    "text no smaller than 12 px (exceptions: the letter in a 16 px tile and the number in an hour cell)",
  );
  assert.ok(/body\{[^}]*font:var\(--fs\)\/1\.5 var\(--sans\)/.test(ADMIN_CSS_RAW), "body text uses the regular font");
  assert.ok(/prefers-reduced-motion:reduce/.test(ADMIN_CSS_RAW), "animations turn off with the system setting");
});

test("static admin pages and the MCP sign-in link the same file instead of embedding styles", () => {
  for (const f of [
    "src/pages/admin/team/docs/start.astro",
    "src/pages/admin/team/docs/index.astro",
    "src/pages/admin/team/docs/[doc].astro",
    "src/pages/admin/content/video/posts.astro",
    "src/pages/admin/content/video/index.astro",
  ]) {
    const src = read(f);
    assert.ok(src.includes("headAssets()") && src.includes("bottomNav(") && !/\$\{CSS\}/.test(src), f);
  }
  assert.ok(
    read("src/pages/developers.astro").includes("STYLE_LINK") &&
      !read("src/pages/developers.astro").includes("header('"),
    "/developers/ is public: shared styles, no admin menu",
  );
  assert.ok(read("functions/_lib/oauth.mjs").includes("${STYLE_LINK}"));
});

test("shell fonts are preloaded: the same files and version as in @font-face (otherwise a file downloads twice or on a second pass)", async () => {
  const { HEAD_ASSETS, FONT_FILES, FONT_V } = await import("../functions/_lib/html.mjs");
  const faces = [...ADMIN_CSS_RAW.matchAll(/@font-face\{[^}]*src:url\(([a-z0-9-]+)\.woff2\?v=(\d+)\)/g)].map((m) => [
    m[1],
    m[2],
  ]);
  assert.deepEqual(
    faces.map((f) => f[0]).sort(),
    [...FONT_FILES].sort(),
    "every @font-face file is in the preload list",
  );
  assert.ok(
    faces.every((f) => f[1] === FONT_V),
    "the version in the font address is the same in styles and preload",
  );
  for (const f of FONT_FILES) {
    assert.ok(
      HEAD_ASSETS.includes(
        `<link rel="preload" as="font" type="font/woff2" href="/admin/assets/${f}.woff2?v=${FONT_V}" crossorigin>`,
      ),
      `preload ${f}`,
    );
    assert.ok(
      fs.existsSync(new URL(`../public/admin/assets/${f}.woff2`, import.meta.url)),
      `file ${f}.woff2 is in place`,
    );
  }
  assert.ok(
    HEAD_ASSETS.indexOf('rel="preload"') < HEAD_ASSETS.indexOf('rel="stylesheet"'),
    "preload comes before styles",
  );
  assert.ok(
    !/^html\{--i-/m.test(ADMIN_CSS_RAW) &&
      !/^td\{transition/m.test(ADMIN_CSS_RAW) &&
      !/^body::before/m.test(ADMIN_CSS_RAW),
    "render cost: icons not in shared variables, no transition on cells, background without a fixed layer",
  );
  assert.ok(
    !/^\.bar[{:.]/m.test(ADMIN_CSS_RAW) && /^\.chart \.bar:hover\{/m.test(ADMIN_CSS_RAW),
    "chart bar rules are bound to .chart: a bare .bar matched the phone's bottom nav.bar and made it transparent",
  );
});
