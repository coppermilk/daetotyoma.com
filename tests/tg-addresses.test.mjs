// Addresses in a post author's text: the go. host and a video address with a code instead of a readable name — a refusal with a reason.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { checkAddresses, checkAuthorLine } from "../shared/tgtext.mjs";
import { NAME_RE } from "../shared/linknames.mjs";
import { checkPackage } from "../shared/tgedit.mjs";

test("хост go. в тексте — отказ", () => {
  // a rule refusal is a code and params (shared/refusal.mjs); the site builds the phrase from them
  const [e] = checkAddresses("сотрудничество: go.daetotyoma.com/tg-collabs?s=tg-post");
  assert.deepEqual(e, { error: "tgtext.address_go_host", params: { address: "go.daetotyoma.com/tg-collabs" } });
});

test("адрес ролика с кодом — отказ, с читаемым именем — можно", () => {
  assert.deepEqual(checkAddresses("смотри tiktok.daetotyoma.com/jb4nw3g")[0], {
    error: "tgtext.address_is_code",
    params: { address: "tiktok.daetotyoma.com/jb4nw3g" },
  });
  assert.deepEqual(checkAddresses("смотри https://pinterest.daetotyoma.com/5u95ysg2z")[0], {
    error: "tgtext.address_is_code",
    params: { address: "pinterest.daetotyoma.com/5u95ysg2z" },
  });
  assert.deepEqual(checkAddresses("смотри tiktok.daetotyoma.com/odna-krasavitsa"), []);
  assert.deepEqual(checkAddresses("смотри instagram.daetotyoma.com/chast и daetotyoma.com/collabs/?s=tg-post"), []);
});

test("короткое слово с цифрой не код, чужой хост не трогаем", () => {
  assert.deepEqual(checkAddresses("amazon.daetotyoma.com/k4kc и example.com/jb4nw3g"), []);
});

test("post_text/tgedit_edit проверяют адреса через checkAuthorLine", () => {
  const r = checkAuthorLine("новый скетч youtube.daetotyoma.com/6vk4hdd");
  assert.equal(r.markup, null);
  assert.deepEqual(r.errors[0], {
    error: "tgtext.address_is_code",
    params: { address: "youtube.daetotyoma.com/6vk4hdd" },
  });
});

test("пакеты №539: ссылки ведут на читаемое имя без цифр, код заменяется на тот же хост", () => {
  for (const file of ["539-1182-href.json", "539-readable-names.json"]) {
    const pkg = JSON.parse(readFileSync(new URL(`../data/tgedit/${file}`, import.meta.url), "utf8"));
    assert.deepEqual(checkPackage(pkg, file), []);
    for (const e of pkg.edits) assert.equal(e.action, "link");
  }
  const pkg = JSON.parse(readFileSync(new URL("../data/tgedit/539-readable-names.json", import.meta.url), "utf8"));
  const seen = new Set();
  for (const e of pkg.edits) {
    const [, host, code] = e.old.match(/^https:\/\/(\w+)\.daetotyoma\.com\/([a-z0-9]{7})$/);
    const [, nhost, name] = e.new.match(/^https:\/\/(\w+)\.daetotyoma\.com\/([a-z-]+)$/);
    assert.equal(nhost, host, `${e.old}: сеть не меняется`);
    assert.match(name, NAME_RE);
    assert.ok(!seen.has(e.old), `${e.old} повторён`);
    seen.add(e.old);
    assert.ok(code);
  }
});
