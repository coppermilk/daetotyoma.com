// The first word of an address people see is where the link leads; a service host (go., link., short., l.)
// is not issued or shown, but old go. addresses keep working. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { publicUrl } from "../workers/go/src/index.mjs";
import { LINK_DOMAIN, SITE_URL, PROFILES } from "../shared/site.mjs";
import { NETWORKS } from "../shared/networks.mjs";
import { STYLE, composePost, plainOf } from "../shared/tgpost.mjs";
import { postPlacement } from "../workers/go/src/postlinks.mjs";
import { migratedEnv } from "./setup/d1.mjs";
import { refuse } from "../shared/refusal.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const AUTH = {
  authorization: `Basic ${Buffer.from("admin:secret").toString("base64")}`,
  "content-type": "application/json",
};
const api = async (env, path, init = {}) =>
  worker.fetch(new Request(`https://go.daetotyoma.com${path}`, { headers: AUTH, ...init }), env, {
    waitUntil: () => {},
  });
const makeEnv = async () => Object.assign(await migratedEnv(), { DASHBOARD_PASSWORD: "secret" });

// Allowed display hosts: the site root, network and profile hosts, the brand word of a foreign address (amazon., revolut.). Everything else — refusal.
const SERVICE = new Set(["go", "link", "short", "l", "www", "social"]);
const ALLOWED = new Set([
  LINK_DOMAIN,
  ...NETWORKS.map((n) => `${n.id}.${LINK_DOMAIN}`),
  ...Object.keys(PROFILES).map((n) => `${n}.${LINK_DOMAIN}`),
]);
const hostOk = (addr) => {
  const h = new URL(addr).hostname;
  return ALLOWED.has(h) || (h.endsWith(`.${LINK_DOMAIN}`) && !SERVICE.has(h.slice(0, -LINK_DOMAIN.length - 1)));
};

test("create_link to an address with the go. host — a refusal with a reason, nothing created", { skip }, async () => {
  const env = await makeEnv();
  const res = await api(env, "/api/links", {
    method: "POST",
    body: JSON.stringify({ url: "https://go.daetotyoma.com/tg-collabs" }),
  });
  assert.equal(res.status, 400);
  // a refusal is a code (shared/refusal.mjs); the site puts the phrase together
  assert.deepEqual(await res.json(), refuse("go.go_host_address"));
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 0);
});

test("a link name for a site page shows as the page's direct address, without a service host", { skip }, async () => {
  const env = await makeEnv();
  const res = await api(env, "/api/links", {
    method: "POST",
    body: JSON.stringify({ url: `${SITE_URL}/collabs/`, slug: "tg-collabs" }),
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).short, `${SITE_URL}/collabs/`);
});

test(
  "a custom name for a foreign address without a brand or a site page — no public address (null), neither telegram. nor go.",
  { skip },
  async () => {
    const env = await makeEnv();
    const res = await api(env, "/api/links", {
      method: "POST",
      body: JSON.stringify({ url: "https://example.com/shop", slug: "moy-mikrofon", reuse: false }),
    });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).short, null);
  },
);

test("the link list has neither go. nor other service hosts", { skip }, async () => {
  const env = await makeEnv();
  for (const body of [
    { url: `${SITE_URL}/collabs/`, slug: "tg-collabs" },
    { url: "https://www.amazon.com/dp/x" },
    { url: "https://www.tiktok.com/@da_eto_tyoma/video/7708801898266004758" },
    { url: "https://at.pinterest.com/da_eto_tyoma/" },
  ])
    assert.equal((await api(env, "/api/links", { method: "POST", body: JSON.stringify(body) })).status < 300, true);
  const list = (await (await api(env, "/api/links")).json()).links;
  assert.ok(list.length >= 4);
  for (const l of list) assert.ok(l.short === null || hostOk(l.short), `${l.slug}: ${l.short}`);
});

test("no name gets a service host, even a service word", () => {
  for (const [slug, source, target] of [
    ["mikrofon", null, "https://example.com/"],
    ["youtube-sub", "url:https://example.com/", "https://example.com/"],
    ["www", "url:https://example.com/", "https://example.com/"],
    ["login", "url:https://example.com/", "https://example.com/"],
    ["go", "url:https://example.com/", "https://example.com/"],
    ["link-k7mq", "url:https://link.example.com/", "https://link.example.com/"],
    ["social-k7mq", "url:https://social.example.com/", "https://social.example.com/"],
    ["tg-collabs", null, `${SITE_URL}/collabs/`],
  ]) {
    const a = publicUrl({}, slug, source, null, target);
    assert.ok(a === null || hostOk(a), `${slug}: ${a}`);
  }
});

test("a foreign address with a compound brand (at-pinterest-wgab) — the brand word on the subdomain, the same code", () => {
  assert.equal(
    publicUrl(
      {},
      "at-pinterest-wgab",
      "url:https://at.pinterest.com/da_eto_tyoma",
      null,
      "https://at.pinterest.com/da_eto_tyoma/",
    ),
    `https://pinterest.${LINK_DOMAIN}/wgab`,
  );
});

test(
  "the old go. address and the new page address lead to the same place, a click through go. is written to the same link",
  { skip },
  async () => {
    const env = await makeEnv();
    env.DB.raw
      .prepare("INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)")
      .run("tg-collabs", "https://daetotyoma.com/collabs/", "", "2026-11-01T10:00:00.000Z");
    const res = await worker.fetch(new Request("https://go.daetotyoma.com/tg-collabs?s=tg-post"), env, {
      waitUntil: (p) => p,
    }); // old posts and the pinned one
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /^https:\/\/daetotyoma\.com\/collabs\//);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 1, "no new row appeared");
  },
);

test("a channel post has no collaboration line and no visible addresses: only the title, links as words and the author's text", () => {
  // the post's look follows the template; the channel's old style (including the collaboration line) is not kept
  const text = composePost(
    {
      title: "Ролик",
      links: { tiktok: `https://tiktok.${LINK_DOMAIN}/rolik`, youtube: `https://youtube.${LINK_DOMAIN}/rolik` },
    },
    {},
  );
  assert.equal(STYLE.footer, undefined);
  assert.ok(
    !plainOf(text).includes("go.") && !plainOf(text).includes("collabs") && !plainOf(text).includes("http"),
    plainOf(text),
  );
});

test("a visit with a tg-… tag and no source is Telegram (the tag comes from a link in a post, the pinned post or the description)", () => {
  for (const tag of ["tg-post", "tg-pin", "tg-desc"])
    assert.deepEqual(postPlacement({ app: "direct", campaign: tag }, false), { app: "telegram", campaign: tag });
  assert.deepEqual(postPlacement({ app: "direct", campaign: null }, false), { app: "direct", campaign: null });
});
