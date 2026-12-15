// The go worker's "who is a robot" rule (workers/go/src/bots.mjs): by User-Agent, by a missing Accept-Language and by the hosting network (ASN). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { botOf, acceptLanguages, BOT_RE } from "../workers/go/src/bots.mjs";
import { hostingNet } from "../workers/go/src/hosting.mjs";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
const TIKTOK_APP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_34.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/ru Region/AT";

test("acceptLanguages: порядок без весов, пусто для пустого заголовка", () => {
  assert.deepEqual(acceptLanguages("ru-RU,ru;q=0.9,en;q=0.8"), ["ru-RU", "ru", "en"]);
  assert.deepEqual(acceptLanguages(" en-US , en "), ["en-US", "en"]);
  assert.deepEqual(acceptLanguages(null), []);
  assert.deepEqual(acceptLanguages(""), []);
  assert.deepEqual(acceptLanguages(" , ;q=0.5"), []);
});

test("botOf: человек — браузер с языком, в том числе встроенный браузер TikTok", () => {
  assert.equal(botOf(CHROME, "de-AT,de;q=0.9,en;q=0.8"), 0);
  assert.equal(botOf(TIKTOK_APP, "ru"), 0);
});

test("botOf: робот по User-Agent — даже с языком", () => {
  assert.equal(botOf("TelegramBot (like TwitterBot)", "en"), 1);
  assert.equal(botOf("curl/8.5.0", "en-US"), 1);
  assert.equal(botOf("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "en"), 1);
  assert.equal(botOf("python-requests/2.32", "ru"), 1);
  assert.ok(BOT_RE.test("facebookexternalhit/1.1"));
});

test("botOf: робот без Accept-Language — сканер под видом Chrome с сервера хостинга", () => {
  assert.equal(botOf(CHROME, null), 1);
  assert.equal(botOf(CHROME, ""), 1);
  assert.equal(botOf(CHROME, undefined), 1);
  assert.equal(botOf("", ""), 1, "пустой User-Agent и без языка — робот");
});

// Data-center networks (workers/go/src/hosting.mjs): ASNs from a sample of clicks; AS202448 and the network name added later
test("hostingNet: хостинги и облака по номеру — робот", () => {
  for (const asn of [14061, 209413, 396982, 16509, 24940, 16276, 18779, 135377, 51167, 62041, 202448])
    assert.equal(hostingNet(asn), true, `AS${asn}`);
  assert.equal(hostingNet("14061"), true, "номер строкой — как число");
});

test("hostingNet: домашние и мобильные провайдеры, WARP и Private Relay — не хостинг", () => {
  for (const asn of [8412, 8447, 3320, 25255, 13335, 36183]) assert.equal(hostingNet(asn), false, `AS${asn}`);
  assert.equal(hostingNet(47513, "home ISP"), false, "AS47513 — домашний провайдер из выборки 26.11");
});

test("hostingNet: сканер в транзитной сети — по имени организации, без учёта регистра", () => {
  assert.equal(hostingNet(3356, "Palo Alto Networks, Inc"), true, "имя как в cf.asOrganization");
  assert.equal(hostingNet(null, "PALO ALTO NETWORKS"), true, "регистр не важен, номер не нужен");
  assert.equal(hostingNet(3356, "Level 3 Parent, LLC"), false, "обычный клиент той же сети Lumen — человек");
});

test("hostingNet: нет ни номера, ни имени — решают другие правила", () => {
  for (const asn of [null, undefined, 0, "", "abc"]) assert.equal(hostingNet(asn), false, String(asn));
  for (const org of [null, undefined, ""]) assert.equal(hostingNet(null, org), false, String(org));
});
