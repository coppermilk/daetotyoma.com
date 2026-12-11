// «Извне» (№584): свой телефон, проверки из облака и дата-центры читаются по хранящимся полям (правила audience-head, заметка №1580)
// и не входят в людей, цели и конверсию; everyone = outside + own + checks + robots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { behaviorStats } from "../workers/go/src/behavior.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const base = { os: "Android", lang: "ru", screen: "360x804@3", city: "Berlin", browser: "Chrome 151", bot: 0, own: 0 };

function seed(env, visitor, fields, withMail = false) {
  const f = { ...base, ...fields },
    ts = new Date().toISOString();
  const ins = env.DB.raw.prepare(
    "INSERT INTO events (ts, visitor, host, path, type, url, session, os, lang, screen, city, browser, bot, own) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  ins.run(
    ts,
    visitor,
    "daetotyoma.com",
    "/",
    "view",
    null,
    `s-${visitor}`,
    f.os,
    f.lang,
    f.screen,
    f.city,
    f.browser,
    f.bot,
    f.own,
  );
  if (withMail)
    ins.run(
      ts,
      visitor,
      "daetotyoma.com",
      "/contact/",
      "click",
      "mailto:hello@daetotyoma.com",
      `s-${visitor}`,
      f.os,
      f.lang,
      f.screen,
      f.city,
      f.browser,
      f.bot,
      f.own,
    );
}

test("люди делятся на извне, своих, проверки и роботов без пересечений", { skip }, async () => {
  const env = await migratedEnv();
  globalThis.fetch = async () => new Response("", { status: 404 });
  seed(env, "outside", {}, true);
  seed(env, "phone", { os: "iOS", lang: "en-GB", screen: "430x932@3", city: "Vienna", browser: "TikTok (встроенный)" });
  seed(env, "phone-flag", { own: 1, city: "Ebreichsdorf" });
  seed(env, "check", { os: "Windows", browser: "Edge 158", lang: "en-US", screen: "1920x1080@1", city: "Myyrmäki" });
  seed(env, "dc", { city: "Boardman" });
  seed(env, "bot", { bot: 1, city: null });
  seed(env, "other-vienna-phone", { os: "iOS", lang: "de-AT", screen: "390x844@3", city: "Vienna" }); // чужой человек из Вены — извне
  const b = await behaviorStats(env, 7);
  assert.deepEqual(b.outside, { visitors: 2, views: 2, clicks: 1 });
  assert.equal(b.totals.visitors, 2);
  assert.deepEqual(b.own, { visitors: 2, views: 2, clicks: 0 });
  assert.deepEqual(b.checks, { visitors: 1, views: 1, clicks: 0 });
  assert.deepEqual(b.robots, { visitors: 2, views: 2, clicks: 0 });
  assert.deepEqual(b.everyone, { visitors: 7, views: 7, clicks: 1 });
  assert.equal(b.goals.find((g) => g.key === "contact").conversion, 0.5, "знаменатель конверсии — только «извне»");
});

test("строка без города, языка и экрана не пропадает из «извне»", { skip }, async () => {
  const env = await migratedEnv();
  globalThis.fetch = async () => new Response("", { status: 404 });
  seed(env, "bare", { os: null, lang: null, screen: null, city: null, browser: null });
  const b = await behaviorStats(env, 7);
  assert.deepEqual(b.outside, { visitors: 1, views: 1, clicks: 0 });
});
