// Правило Тёмы 08.12.2026: первое слово адреса, который видят люди, — место, куда ведёт ссылка; служебный хост (go., link., short., l.)
// не выдаётся и не показывается, но старые go.-адреса продолжают работать. Запуск: npm test.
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
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const AUTH = {
  authorization: `Basic ${Buffer.from("admin:secret").toString("base64")}`,
  "content-type": "application/json",
};
const api = async (env, path, init = {}) =>
  worker.fetch(new Request(`https://go.daetotyoma.com${path}`, { headers: AUTH, ...init }), env, {
    waitUntil: () => {},
  });
const makeEnv = async () => Object.assign(await migratedEnv(), { DASHBOARD_PASSWORD: "secret" });

// Разрешённые хосты показа: корень сайта, хосты сетей и профилей, слово бренда чужого адреса (amazon., revolut.). Всё остальное — отказ.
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

test("create_link на адрес с хостом go. — отказ с причиной, ничего не создано", { skip }, async () => {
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

test("имя ссылки на страницу сайта показывается прямым адресом страницы, без служебного хоста", { skip }, async () => {
  const env = await makeEnv();
  const res = await api(env, "/api/links", {
    method: "POST",
    body: JSON.stringify({ url: `${SITE_URL}/collabs/`, slug: "tg-collabs" }),
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).short, `${SITE_URL}/collabs/`);
});

test(
  "своё имя на чужой адрес без бренда и без страницы сайта — публичного адреса нет (null), не telegram. и не go.",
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

test("в выдаче ссылок нет ни go., ни других служебных хостов", { skip }, async () => {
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

test("ни одно имя не получает служебный хост, даже у служебного слова", () => {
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

test("чужой адрес с составным брендом (at-pinterest-wgab) — слово бренда на поддомене, код тот же", () => {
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
  "старый go.-адрес и новый адрес страницы ведут в одно место, переход по go. пишется в ту же ссылку",
  { skip },
  async () => {
    const env = await makeEnv();
    env.DB.raw
      .prepare("INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)")
      .run("tg-collabs", "https://daetotyoma.com/collabs/", "", "2026-11-01T10:00:00.000Z");
    const res = await worker.fetch(new Request("https://go.daetotyoma.com/tg-collabs?s=tg-post"), env, {
      waitUntil: (p) => p,
    }); // старые посты и закреп
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /^https:\/\/daetotyoma\.com\/collabs\//);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 1, "новой строки не появилось");
  },
);

test("в посте канала нет строки сотрудничества и адресов на виду: только заголовок, ссылки словами и текст автора", () => {
  // решение Тёмы 08.12.2026: вид поста — по образцу, прежний стиль канала (в том числе строка «сотрудничество») не сохраняется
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

test("заход на страницу с меткой tg-… без источника — Telegram (метку ставит ссылка в посте, закрепе или описании)", () => {
  for (const tag of ["tg-post", "tg-pin", "tg-desc"])
    assert.deepEqual(postPlacement({ app: "direct", campaign: tag }, false), { app: "telegram", campaign: tag });
  assert.deepEqual(postPlacement({ app: "direct", campaign: null }, false), { app: "direct", campaign: null });
});
