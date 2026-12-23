// Decision of Tyoma 14.12 (#2993, task 805): one address on the site, no representatives, no commission line.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("data/links.json has one address: no agent, no manager, no extra letters", () => {
  const links = JSON.parse(read("data/links.json"));
  assert.equal(links.agent, undefined);
  assert.equal(links.manager, undefined);
  assert.deepEqual(
    Object.keys(links.mail).filter((k) => k !== "_help"),
    ["collab"],
  );
});

test("catalogs and templates name no representative and no commission line", () => {
  const files = [
    "src/i18n/ru/acting.json",
    "src/i18n/ru/contact.json",
    "src/i18n/ru/llms.json",
    "src/pages/acting.astro",
    "src/pages/llms.txt.ts",
  ];
  for (const f of files)
    assert.doesNotMatch(
      read(f),
      /\u0420\u0430\u0434\u0435\u0446\u043a|\u041e\u0440\u043b\u043e\u0432|casting@|pr@|\u043d\u0430 \u0437\u0430\u043a\u0430\u0437|links\.(agent|manager)|s\.casting/,
      f,
    );
});

test("the three sketches on the collabs page carry the paid mark", () => {
  assert.match(read("src/i18n/ru/collabs.json"), /"paid": "\u043e\u043f\u043b\u0430\u0447\u0435\u043d\u043e"/);
  assert.equal(read("src/pages/collabs.astro").match(/t\.product\.paid/g)?.length, 2);
});
