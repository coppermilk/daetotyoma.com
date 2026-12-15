// Robots in the beacon: an event from a data-center network (hosting.mjs, the same list as for clicks) is written with bot = 1, and
// the behavior summary counts people without robots — and without codes that had a robot click on a short link the same day
// (rows from before the bot column are split this way too). Robots are a separate field, robots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { handleEvents, behaviorStats } from "../workers/go/src/behavior.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const HOSTING_ASN = 16509; // Amazon (AWS) — Boardman
const HOME_ASN = 8447; // A1 Telekom Austria — a home provider

const memoryCache = () => {
  const m = new Map();
  return {
    match: async (k) => m.get(k.url)?.clone() ?? null,
    put: async (k, r) => {
      m.set(k.url, r);
    },
  };
};

async function beacon(env, { asn, org, ip, visitor }) {
  globalThis.caches = globalThis.caches || { default: memoryCache() };
  const request = new Request("https://go.example/api/events", {
    method: "POST",
    headers: {
      origin: "https://daetotyoma.com",
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
      "accept-language": "de-AT",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({
      h: "daetotyoma.com",
      p: "/",
      s: `s${ip.replace(/\D/g, "")}`,
      e: [{ t: "view" }, { t: "click", u: "mailto:hello@daetotyoma.com" }],
    }),
  });
  Object.defineProperty(request, "cf", { value: { asn, asOrganization: org, country: "AT" } });
  const pending = [];
  const helpers = {
    isBot: () => false,
    visitorOf: async () => visitor,
    ensureSchema: async () => {},
    deviceOf: () => "phone",
    osOf: () => "iOS",
    browserOf: () => "Safari",
    sourceApp: () => null,
    campaignOf: () => null,
  };
  const res = await handleEvents(request, env, { waitUntil: (p) => pending.push(p) }, helpers);
  assert.equal(res.status, 204);
  await Promise.all(pending);
}

test("событие из сети хостинга пишется с bot = 1, из домашней сети — с bot = 0", { skip }, async () => {
  const env = await migratedEnv();
  globalThis.fetch = async () => new Response("", { status: 404 });
  await beacon(env, { asn: HOSTING_ASN, org: "Amazon.com, Inc.", ip: "3.1.1.1", visitor: "robot" });
  await beacon(env, { asn: HOME_ASN, org: "A1 Telekom Austria AG", ip: "81.1.1.1", visitor: "human" });
  const rows = env.DB.raw
    .prepare("SELECT visitor, MAX(bot) AS bot FROM events GROUP BY visitor ORDER BY visitor")
    .all();
  assert.deepEqual(
    rows.map((r) => [r.visitor, r.bot]),
    [
      ["human", 0],
      ["robot", 1],
    ],
  );
});

test("сводка: люди и цели — без роботов, роботы — отдельным полем", { skip }, async () => {
  const env = await migratedEnv();
  globalThis.fetch = async () => new Response("", { status: 404 });
  await beacon(env, { asn: HOSTING_ASN, org: "Amazon.com, Inc.", ip: "3.1.1.1", visitor: "robot" });
  await beacon(env, { asn: HOME_ASN, org: "A1 Telekom Austria AG", ip: "81.1.1.1", visitor: "human" });
  const b = await behaviorStats(env, 7);
  assert.equal(b.totals.visitors, 1);
  assert.equal(b.totals.views, 1);
  assert.deepEqual(
    b.people.map((p) => p.visitor),
    ["human"],
  );
  const mail = b.goals.find((g) => g.key === "contact");
  assert.equal(mail.visitors, 1);
  assert.equal(mail.conversion, 1, "знаменатель конверсии — только люди");
  assert.deepEqual(b.robots, { visitors: 1, views: 1, clicks: 1 });
});

test(
  "строки без колонки bot: код с переходом-роботом в те же сутки — робот, код с обычным переходом — человек",
  { skip },
  async () => {
    const env = await migratedEnv();
    globalThis.fetch = async () => new Response("", { status: 404 });
    const db = env.DB.raw,
      now = new Date().toISOString();
    db.prepare(
      "INSERT INTO links (slug, url, note, created_at) VALUES ('tg-post', 'https://daetotyoma.com/', '', ?)",
    ).run(now);
    const click = db.prepare("INSERT INTO clicks (ts, slug, bot, visitor, asn) VALUES (?, ?, ?, ?, ?)");
    click.run(now, "tg-post", 1, "preview", 32934); // Meta — the preview fetcher
    click.run(now, "tg-post", 0, "reader", HOME_ASN);
    const event = db.prepare(
      "INSERT INTO events (ts, visitor, host, path, type, session) VALUES (?, ?, 'daetotyoma.com', '/', 'view', ?)",
    );
    event.run(now, "preview", "s1");
    event.run(now, "reader", "s2");
    const b = await behaviorStats(env, 7);
    assert.equal(b.totals.visitors, 1);
    assert.deepEqual(
      b.people.map((p) => p.visitor),
      ["reader"],
    );
    assert.deepEqual(b.robots, { visitors: 1, views: 1, clicks: 0 });
    assert.equal(b.via_links.visitors, 1, "по короткой ссылке пришёл один человек");
  },
);

// ---------- owner visits and the "brief sent" goal ----------

async function beaconWith(env, { ip, visitor, o, events }) {
  globalThis.caches = globalThis.caches || { default: memoryCache() };
  const request = new Request("https://go.example/api/events", {
    method: "POST",
    headers: {
      origin: "https://daetotyoma.com",
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
      "accept-language": "de-AT",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({
      h: "daetotyoma.com",
      p: "/contact/",
      s: `s${ip.replace(/\D/g, "")}`,
      ...(o ? { o } : {}),
      e: events,
    }),
  });
  Object.defineProperty(request, "cf", {
    value: { asn: HOME_ASN, asOrganization: "A1 Telekom Austria AG", country: "AT" },
  });
  const pending = [];
  const helpers = {
    isBot: () => false,
    visitorOf: async () => visitor,
    ensureSchema: async () => {},
    deviceOf: () => "phone",
    osOf: () => "iOS",
    browserOf: () => "Safari",
    sourceApp: () => null,
    campaignOf: () => null,
  };
  const res = await handleEvents(request, env, { waitUntil: (p) => pending.push(p) }, helpers);
  assert.equal(res.status, 204);
  await Promise.all(pending);
}

test("заход с меткой владельца пишется с own = 1, не считается людьми и целями, а лежит в own", { skip }, async () => {
  const env = await migratedEnv();
  globalThis.fetch = async () => new Response("", { status: 404 });
  await beaconWith(env, {
    ip: "81.1.1.1",
    visitor: "guest",
    events: [{ t: "view" }, { t: "click", g: "бриф отправлен", u: "brief:sent" }],
  });
  await beaconWith(env, {
    ip: "81.2.2.2",
    visitor: "tyoma",
    o: 1,
    events: [{ t: "view" }, { t: "view" }, { t: "click", g: "бриф отправлен", u: "brief:sent" }],
  });
  const rows = env.DB.raw
    .prepare("SELECT visitor, MAX(own) AS own, MAX(bot) AS bot FROM events GROUP BY visitor ORDER BY visitor")
    .all();
  assert.deepEqual(
    rows.map((r) => [r.visitor, r.own, r.bot]),
    [
      ["guest", 0, 0],
      ["tyoma", 1, 0],
    ],
  );
  const b = await behaviorStats(env, 7);
  assert.deepEqual(
    b.people.map((p) => p.visitor),
    ["guest"],
  );
  assert.equal(b.totals.visitors, 1);
  assert.equal(b.totals.views, 1);
  assert.deepEqual(b.own, { visitors: 1, views: 2, clicks: 1 });
  assert.deepEqual(b.robots, { visitors: 0, views: 0, clicks: 0 }, "владелец — не робот");
  const brief = b.goals.find((g) => g.key === "brief");
  assert.ok(brief, "цель «бриф отправлен» есть в сводке");
  assert.equal(brief.visitors, 1, "бриф владельца в цель не идёт, чужой — идёт");
  assert.equal(brief.conversion, 1);
  // a goal is its key in the worker's answer; the commands behavior and site name it (labels.mjs), the page shows the name
  assert.equal("title" in brief, false, "названия цели в ответе воркера нет");
  const { sitePage } = await import("../functions/_lib/site.mjs");
  const { namedBehavior } = await import("../functions/_lib/labels.mjs");
  const html = await sitePage({ s: { behavior: namedBehavior(b) }, days: 7 }).text();
  assert.ok(html.includes("<b>Отправить бриф</b>"), "на странице «Сайт» цель названа словами");
});

test("цель «бриф отправлен»: событие brief:sent считается, обычное нажатие на кнопку — нет", { skip }, async () => {
  const env = await migratedEnv();
  globalThis.fetch = async () => new Response("", { status: 404 });
  await beaconWith(env, {
    ip: "81.3.3.3",
    visitor: "sender",
    events: [{ t: "view" }, { t: "click", g: "Отправить бриф", u: "" }],
  });
  assert.equal(
    (await behaviorStats(env, 7)).goals.find((g) => g.key === "brief"),
    undefined,
    "пока брифа нет, цель в сводке не показывается",
  );
  await beaconWith(env, {
    ip: "81.3.3.3",
    visitor: "sender",
    events: [{ t: "click", g: "бриф отправлен", u: "brief:sent" }],
  });
  const g = (await behaviorStats(env, 7)).goals.find((x) => x.key === "brief");
  assert.equal(g.visitors, 1);
  assert.equal(g.clicks, 1);
});
