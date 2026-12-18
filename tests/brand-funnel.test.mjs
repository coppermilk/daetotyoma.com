// The brand funnel lock (decision of Tyoma, 18.12.2026; task 764). The site is for brands, studios and casting: every page has
// one target action — the letter. Buttons and links to Telegram, the social profiles, the Links page and Support are for viewers and
// live on link.<domain>. The templates of the brand side (pages, components, the layout; not the Links page — shared/pages.mjs,
// VIEWER_TEMPLATES) are counted by kind; the numbers per file may only go down. A new button "not there" fails this test for
// any role. After a cleanup refresh the table: node scripts/brand-funnel.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  measure,
  grown,
  fallen,
  totalOf,
  countSource,
  kindOf,
  EXCEPTIONS,
  brandTemplates,
} from "../scripts/lib/brand-funnel.mjs";
import { VIEWER_TEMPLATES, isBrandTemplate } from "../shared/pages.mjs";

const TABLE = JSON.parse(fs.readFileSync(new URL("./fixtures/brand-funnel.json", import.meta.url), "utf8"));
const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

test("calls to action that lead brands anywhere but the letter do not grow in any template", () => {
  const grew = grown(measure(ROOT), TABLE);
  assert.deepEqual(
    grew,
    [],
    `The site is for brands: one target action per page — the letter. No buttons or links to Telegram, the social profiles, the Links page or Support outside link.<domain> (viewers).\n` +
      `A text link that proves a number goes into EXCEPTIONS by name (scripts/lib/brand-funnel.mjs); the rule is not weakened.\n  ${grew.join("\n  ")}`,
  );
});

test("the brand side is clean: no call to action leads anywhere but the letter", () => {
  // cleaned up on 18.12.2026 (tasks 769, 770): 12 → 0. The table stays empty; a button "not there" fails the test above.
  assert.equal(totalOf(TABLE), 0, `the table is not empty: ${JSON.stringify(TABLE)}`);
  assert.equal(totalOf(measure(ROOT)), 0);
});

test("when the number falls, the table follows it down", () => {
  const fell = fallen(measure(ROOT), TABLE);
  assert.deepEqual(fell, [], `Cleaned up — refresh the table: node scripts/brand-funnel.mjs\n  ${fell.join("\n  ")}`);
});

test("the counter tells each kind of address and ignores the rest", () => {
  assert.equal(kindOf("track(links.telegram)"), "telegram");
  assert.equal(kindOf("track(links.tiktok)"), "profile");
  assert.equal(kindOf("track(links.youtube.url)"), "profile");
  assert.equal(kindOf("track(youtubeUrl)"), "profile");
  assert.equal(kindOf("https://www.instagram.com/da_eto_tyoma/"), "profile");
  assert.equal(kindOf("https://privacycenter.instagram.com/policy"), null, "a policy page is not a profile");
  assert.equal(
    kindOf("https://www.tiktok.com/legal/page/row/privacy-policy/en"),
    null,
    "a policy page is not a profile",
  );
  assert.equal(kindOf("LINKS_URL"), "links");
  assert.equal(kindOf("to(DONATE_PATH)"), "donate");
  assert.equal(kindOf("to('/contact/')"), null);
  assert.equal(kindOf("BRIEF_HREF"), null);
  const src = [
    `<a href={track(links.tiktok)}>x</a> <Button href={LINKS_URL}>y</Button>`,
    `<a href="mailto:a@b.c">z</a> <a href={to('/privacy/')}>p</a>`,
    `<a href='https://t.me/x'>t</a><!-- <a href={LINKS_URL}>gone</a> -->`,
    `// <a href={links.telegram}>gone</a>`,
    `<a data-page={DONATE_PATH} href={to(DONATE_PATH)}>d</a>`,
  ].join("\n");
  assert.deepEqual(countSource(src), { profile: 1, links: 1, telegram: 1, donate: 1 });
});

test("the viewer page is the one place that is not counted; the exceptions are named and exact", () => {
  // the Links page with its button, and Support: one Revolut button, not linked from the site (Tyoma's session, 18.12.2026)
  assert.deepEqual(
    [...VIEWER_TEMPLATES],
    ["src/pages/links.astro", "src/components/LinkButton.astro", "src/pages/[donate].astro"],
  );
  assert.ok(!isBrandTemplate("src/pages/links.astro") && isBrandTemplate("src/pages/index.astro"));
  assert.ok(!isBrandTemplate("src/pages/[donate].astro") && isBrandTemplate("src/pages/[locale]/donate.astro"));
  const files = brandTemplates(ROOT);
  for (const f of VIEWER_TEMPLATES) assert.ok(fs.existsSync(`${ROOT}/${f}`), `${f} exists`);
  assert.ok(files.includes("src/pages/index.astro") && files.includes("src/components/Footer.astro"));
  assert.ok(files.includes("src/layouts/BaseLayout.astro") && files.some((f) => f.startsWith("src/pages/[locale]/")));
  assert.ok(!files.some((f) => VIEWER_TEMPLATES.includes(f) || f.includes("/admin/")));
  // an exception is a real link in a real brand-side template: if it is gone, the entry goes with it
  for (const ex of EXCEPTIONS) {
    assert.ok(files.includes(ex.file), `${ex.file} is a brand template`);
    const counts = countSource(fs.readFileSync(`${ROOT}/${ex.file}`, "utf8"));
    assert.ok((counts[ex.kind] ?? 0) >= ex.count, `${ex.file}: ${ex.count} ${ex.kind} link(s) to except — ${ex.why}`);
  }
  assert.ok(totalOf(TABLE) >= 0);
});
