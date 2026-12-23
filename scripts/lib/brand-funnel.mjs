// The brand funnel lock (tests/brand-funnel.test.mjs, scripts/brand-funnel.mjs). The site is for brands, studios and casting:
// every page has one target action — the letter. Buttons and links to Telegram, to the social profiles, to the Links page and to
// Support belong to the viewer page (link.<domain>), not to the site. This module counts them in the templates of the
// brand side: each `href` of a template whose address is one of the four kinds is one call to action. The numbers per file
// may only go down (the fixture tests/fixtures/brand-funnel.json); the text links that prove numbers are named in EXCEPTIONS.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { isBrandTemplate } from "../../shared/pages.mjs";

export const KINDS = ["telegram", "profile", "links", "donate"];

/** Which kind of address an `href` expression is, or null (a page of the site, a video, a policy, an email). */
const KIND_PATTERNS = [
  ["telegram", /\blinks\.telegram\b|\bTELEGRAM_CHANNEL\b|\bt\.me\//],
  [
    "profile",
    /\blinks\.(tiktok|instagram|youtube)\b|\byoutubeUrl\b|\bprofiles\b|\bPROFILES\b|(?:\/\/|www\.)(tiktok|instagram|youtube)\.com\/(?!legal\b)/,
  ],
  ["links", /\bLINKS_URL\b|\blink\.daetotyoma\.com\b/],
  ["donate", /\bDONATE_(URL|PATH)\b|\/donate\//],
];
export const kindOf = (expr) => KIND_PATTERNS.find(([, re]) => re.test(expr))?.[0] ?? null;

/**
 * Text links that prove a number or name the handle in a machine-facing block — not buttons, not calls to action. Named by file
 * and kind with the exact count, so an exception cannot grow unnoticed: the count here is subtracted from the file's total.
 * JSON-LD (`sameAs`), llms.txt and media-kit.json are not templates with `href`, so the counter does not see them at all.
 */
export const EXCEPTIONS = Object.freeze([
  { file: "src/pages/media-kit.astro", kind: "profile", count: 1, why: "handle link in the media kit footer" },
  {
    file: "src/components/ForeignPage.astro",
    kind: "profile",
    count: 1,
    why: "handle link in the media kit footer abroad",
  },
]);

/** Brand-side templates: pages (all languages), components and the layout; not the admin, not the Links page. */
export const brandTemplates = (root) =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(
      (f) =>
        f.endsWith(".astro") &&
        /^src\/(pages|components|layouts)\//.test(f) &&
        !/^src\/(pages|components)\/admin\//.test(f) &&
        isBrandTemplate(f),
    )
    .sort();

/** Comments are not links: HTML comments, block comments and whole-line `//` comments are cut out before counting. */
const stripComments = (src) =>
  src
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");

const HREF = /\bhref=(?:\{([^{}]*)\}|"([^"]*)"|'([^']*)')/g;

/** Calls to action by kind in one template's source (a kind with none is left out). */
export function countSource(src) {
  const counts = {};
  for (const m of stripComments(src).matchAll(HREF)) {
    const kind = kindOf(m[1] ?? m[2] ?? m[3] ?? "");
    if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

/** { file: { kind: n } } for every brand template with at least one call to action, the named exceptions already subtracted. */
export function measure(root) {
  const table = {};
  for (const file of brandTemplates(root)) {
    const counts = countSource(fs.readFileSync(`${root}/${file}`, "utf8"));
    for (const ex of EXCEPTIONS) if (ex.file === file) counts[ex.kind] = (counts[ex.kind] ?? 0) - ex.count;
    const left = Object.fromEntries(Object.entries(counts).filter(([, n]) => n !== 0));
    if (Object.keys(left).length) table[file] = left;
  }
  return table;
}

export const totalOf = (table) =>
  Object.values(table).reduce((sum, kinds) => sum + Object.values(kinds).reduce((a, b) => a + b, 0), 0);

/** Where the number grew against the table (a new file, a new kind): lines for the failure message. */
export const grown = (now, table) =>
  Object.entries(now).flatMap(([file, kinds]) =>
    Object.entries(kinds)
      .filter(([kind, n]) => n > (table[file]?.[kind] ?? 0))
      .map(([kind, n]) => `${file} ${kind} ${table[file]?.[kind] ?? 0} → ${n}`),
  );

/** Where the number fell below the table: the fixture must follow it down, so the lock stays tight. */
export const fallen = (now, table) => grown(table, now);
