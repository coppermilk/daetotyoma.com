// Shared files of the admin shell (public/admin/assets/admin.css and admin.js): version by content and a contrast check
// of the tokens.
// 1) Writes functions/_lib/assets.gen.mjs — a short hash of each file: pages include /admin/assets/<file>?v=<hash>, the
//    router serves that address with a long cache, and a new deploy changes the address by itself. The Pages Functions
//    bundler does not read files from public/, so the hash is a separate module (the same trick as shared/links.gen.mjs).
//    prebuild rebuilds it on every site build, and tests/admin-assets.test.mjs does not let a mismatch be committed (the
//    local admin and the tests take the committed file).
// 2) Checks the contrast of the :root token colors (WCAG 2.2 AA): text on every background at least 4.5:1, field and
//    button borders 3:1. A failure fails the build: changing a token color means passing the check.
//    Run: npm run admin:assets.
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
export const FILES = { css: "public/admin/assets/admin.css", js: "public/admin/assets/admin.js" };
export const TARGET = fileURLToPath(new URL("functions/_lib/assets.gen.mjs", root));
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, root)), "utf8");
export const hashOf = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 10);

export function render(texts = { css: read(FILES.css), js: read(FILES.js) }) {
  return `// ГЕНЕРИРУЕТСЯ: npm run admin:assets (scripts/admin-assets.mjs) из public/admin/assets/ — руками не править.
// Версии общих файлов оболочки админки по содержимому; сверку делает tests/admin-assets.test.mjs.
export const ASSETS_V = ${JSON.stringify({ css: hashOf(texts.css), js: hashOf(texts.js) })};
`;
}

// ---------- contrast ----------
/** :root tokens of the shared stylesheet: { name: value } (only #rrggbb colors go into the check). */
export function tokens(css) {
  const body = css.match(/:root\{([^}]*)\}/)?.[1] || "";
  return Object.fromEntries(
    body
      .split(";")
      .map((d) => d.split(":"))
      .filter((p) => p.length >= 2 && p[0].trim().startsWith("--"))
      .map(([k, ...v]) => [k.trim().slice(2), v.join(":").trim()]),
  );
}
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const x = lum(a),
    y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** Backgrounds that text and controls sit on. */
export const SURFACES = ["bg", "panel", "panel2", "col", "field"];
/** Text and state colors: normal, muted, accent, "ok", "on fire", warning, info. */
export const TEXTS = ["text", "mute", "accent", "ok", "bad", "warn", "info"];
/** Pairs [what, on what, threshold]: text 4.5:1; field and button borders, control icons 3:1; main button text on the accent. */
export function pairs() {
  return [
    ...TEXTS.flatMap((t) => SURFACES.map((s) => [t, s, 4.5])),
    ...SURFACES.map((s) => ["ctl", s, 3]),
    ["on-accent", "accent", 4.5],
    ["on-accent", "accent2", 4.5],
  ];
}
/** Contrast violations: [{ fg, bg, ratio, need }]; an empty list — everything passes. */
export function contrastFailures(css) {
  const t = tokens(css),
    bad = [];
  for (const [fg, bg, need] of pairs()) {
    const a = t[fg],
      b = t[bg];
    if (!/^#[0-9a-f]{6}$/i.test(a || "") || !/^#[0-9a-f]{6}$/i.test(b || "")) {
      bad.push({ fg, bg, ratio: 0, need, why: "токен не задан цветом #rrggbb" });
      continue;
    }
    const ratio = contrast(a, b);
    if (ratio < need) bad.push({ fg, bg, ratio: Math.round(ratio * 100) / 100, need });
  }
  return bad;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const css = read(FILES.css);
  const bad = contrastFailures(css);
  if (bad.length) {
    console.error("[admin:assets] контраст токенов ниже порога WCAG 2.2 AA:");
    for (const x of bad) console.error(`  --${x.fg} на --${x.bg}: ${x.why || `${x.ratio}:1 при пороге ${x.need}:1`}`);
    process.exit(1);
  }
  const next = render({ css, js: read(FILES.js) });
  const prev = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "";
  if (next !== prev) {
    fs.writeFileSync(TARGET, next);
    console.log("[admin:assets] functions/_lib/assets.gen.mjs обновлён");
  }
  console.log(
    `[admin:assets] контраст токенов: ${pairs().length} пар проходят; admin.css ${Math.round(Buffer.byteLength(css) / 1024)} КБ`,
  );
}
