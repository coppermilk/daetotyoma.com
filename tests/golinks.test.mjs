// The public form of a link name in the go worker (workers/go/src/index.mjs → publicUrl): a video — word and code on the subdomain,
// a profile and an own page under a word name — the subdomain root, other own names — a site page or no public address (null). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { publicUrl, ROOT_RESERVED } from "../workers/go/src/index.mjs";

const env = {}; // the worker takes the domain, profiles and service subdomains from shared/site.mjs (data/links.json), not from the environment

test("publicUrl: a video — the network word and the code on the subdomain", () => {
  assert.equal(publicUrl(env, "tiktok/n23x885", "tiktok:7708801898266004758"), "https://tiktok.daetotyoma.com/n23x885");
  assert.equal(publicUrl(env, "youtube/jt5ukdv"), "https://youtube.daetotyoma.com/jt5ukdv");
});

test("publicUrl: a profile from PROFILES — the subdomain root", () => {
  assert.equal(publicUrl(env, "telegram", "url:https://t.me/da_eto_tyoma"), "https://telegram.daetotyoma.com/");
  assert.equal(publicUrl(env, "youtube"), "https://youtube.daetotyoma.com/");
});

test("publicUrl: an own page under a word name — the subdomain root (revolut.daetotyoma.com)", () => {
  assert.equal(publicUrl(env, "revolut", "url:https://revolut.me/da_eto_tyoma"), "https://revolut.daetotyoma.com/");
  assert.equal(
    publicUrl(env, "amazon", "url:https://www.amazon.com/shop/da_eto_tyoma"),
    "https://amazon.daetotyoma.com/",
  );
});

test("publicUrl: a foreign address brand-hash — the word and four characters on the subdomain", () => {
  assert.equal(publicUrl(env, "amazon-k7mq", "url:https://www.amazon.com/dp/x"), "https://amazon.daetotyoma.com/k7mq");
});

test("publicUrl: anything else has no public address unless the name leads to a site page", () => {
  assert.equal(
    publicUrl(
      env,
      "youtube-sub",
      "url:https://www.youtube.com/@da_eto_tyoma?sub_confirmation=1",
      null,
      "https://www.youtube.com/@da_eto_tyoma",
    ),
    null,
    "a hyphen is not a word",
  );
  assert.equal(
    publicUrl(env, "revolut", null, null, "https://revolut.me/da_eto_tyoma"),
    null,
    "without a url source the name is not an own page",
  );
  assert.equal(
    publicUrl(env, "www", "url:https://example.com/"),
    null,
    "service subdomains (PASS_HOSTS) are not taken",
  );
  assert.equal(publicUrl(env, "social", "url:https://example.com/"), null);
  assert.equal(publicUrl(env, "go", "url:https://example.com/"), null);
});

test("publicUrl: a name leading to a site page — the page's direct address", () => {
  assert.equal(
    publicUrl(env, "tg-collabs", null, null, "https://daetotyoma.com/collabs/"),
    "https://daetotyoma.com/collabs/",
  );
});

test("publicUrl: a reserved word (login, admin, mail…) does not become a subdomain root and gets no address", () => {
  for (const w of ["login", "admin", "mail", "mcp", "secure"])
    assert.equal(publicUrl(env, w, "url:https://example.com/"), null, w);
  assert.equal(
    publicUrl(env, "revolut", "url:https://revolut.me/da_eto_tyoma"),
    "https://revolut.daetotyoma.com/",
    "an ordinary word works as before",
  );
});

test("ROOT_RESERVED: does not overlap with profiles and service subdomains", () => {
  for (const w of ["tiktok", "telegram", "youtube", "instagram", "letterboxd", "revolut", "link", "www", "social"])
    assert.equal(ROOT_RESERVED.has(w), false, w);
});
