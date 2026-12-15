// The public form of a link name in the go worker (workers/go/src/index.mjs → publicUrl): a video — word and code on the subdomain,
// a profile and an own page under a word name — the subdomain root, other own names — a site page or no public address (null). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { publicUrl, ROOT_RESERVED } from "../workers/go/src/index.mjs";

const env = {}; // the worker takes the domain, profiles and service subdomains from shared/site.mjs (data/links.json), not from the environment

test("publicUrl: ролик — слово сети и код на поддомене", () => {
  assert.equal(publicUrl(env, "tiktok/n23x885", "tiktok:7708801898266004758"), "https://tiktok.daetotyoma.com/n23x885");
  assert.equal(publicUrl(env, "youtube/jt5ukdv"), "https://youtube.daetotyoma.com/jt5ukdv");
});

test("publicUrl: профиль из PROFILES — корень поддомена", () => {
  assert.equal(publicUrl(env, "telegram", "url:https://t.me/da_eto_tyoma"), "https://telegram.daetotyoma.com/");
  assert.equal(publicUrl(env, "youtube"), "https://youtube.daetotyoma.com/");
});

test("publicUrl: своя страница под именем-словом — корень поддомена (revolut.daetotyoma.com)", () => {
  assert.equal(publicUrl(env, "revolut", "url:https://revolut.me/da_eto_tyoma"), "https://revolut.daetotyoma.com/");
  assert.equal(
    publicUrl(env, "amazon", "url:https://www.amazon.com/shop/da_eto_tyoma"),
    "https://amazon.daetotyoma.com/",
  );
});

test("publicUrl: чужой адрес бренд-хеш — слово и четыре знака на поддомене", () => {
  assert.equal(publicUrl(env, "amazon-k7mq", "url:https://www.amazon.com/dp/x"), "https://amazon.daetotyoma.com/k7mq");
});

test("publicUrl: остальное — публичного адреса нет, если имя не ведёт на страницу сайта", () => {
  assert.equal(
    publicUrl(
      env,
      "youtube-sub",
      "url:https://www.youtube.com/@da_eto_tyoma?sub_confirmation=1",
      null,
      "https://www.youtube.com/@da_eto_tyoma",
    ),
    null,
    "дефис — не слово",
  );
  assert.equal(
    publicUrl(env, "revolut", null, null, "https://revolut.me/da_eto_tyoma"),
    null,
    "без источника url: имя не считается своей страницей",
  );
  assert.equal(
    publicUrl(env, "www", "url:https://example.com/"),
    null,
    "поддомены сервисов (PASS_HOSTS) не занимаются",
  );
  assert.equal(publicUrl(env, "social", "url:https://example.com/"), null);
  assert.equal(publicUrl(env, "go", "url:https://example.com/"), null);
});

test("publicUrl: имя, ведущее на страницу сайта, — прямой адрес страницы", () => {
  assert.equal(
    publicUrl(env, "tg-collabs", null, null, "https://daetotyoma.com/collabs/"),
    "https://daetotyoma.com/collabs/",
  );
});

test("publicUrl: служебное слово (login, admin, mail…) не становится корнем поддомена и не получает адрес", () => {
  for (const w of ["login", "admin", "mail", "mcp", "secure"])
    assert.equal(publicUrl(env, w, "url:https://example.com/"), null, w);
  assert.equal(
    publicUrl(env, "revolut", "url:https://revolut.me/da_eto_tyoma"),
    "https://revolut.daetotyoma.com/",
    "обычное слово — как раньше",
  );
});

test("ROOT_RESERVED: не пересекается с профилями и поддоменами сервисов", () => {
  for (const w of ["tiktok", "telegram", "youtube", "instagram", "letterboxd", "revolut", "link", "www", "social"])
    assert.equal(ROOT_RESERVED.has(w), false, w);
});
