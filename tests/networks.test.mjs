// Справочник сетей (shared/networks.mjs): один список на все экраны и воркеры — раньше их было три (8 сетей в автопостинге, 9 в
// «Подключениях», 5 в «Обзоре» и «Фидах»; этап 3 плана рефакторинга админки). Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { NETWORKS, NETWORK, FEED_NETWORKS, PUBLISH_IDS, networkName, capabilities } from "../shared/networks.mjs";
import { NETWORK_IDS, NETWORKS as METRIC_NETWORKS } from "../shared/metrics.mjs";
import { CONNECTIONS } from "../shared/connections.mjs";
import { AUTOPOST_NETWORKS } from "../workers/social/src/autopost.mjs";
import { NET_NAMES } from "../functions/_lib/commands.mjs";
import { formHtml } from "../functions/_lib/publish.mjs";

test("один список: формулы, подключения, очередь публикаций и названия берут сети из справочника", () => {
  assert.equal(new Set(NETWORKS.map((n) => n.id)).size, NETWORKS.length, "id сетей не повторяются");
  assert.deepEqual(
    NETWORK_IDS,
    FEED_NETWORKS.map((n) => n.id),
    "метрики — сети с лентой",
  );
  assert.deepEqual(
    NETWORK_IDS,
    ["tiktok", "youtube", "instagram", "pinterest", "telegram"],
    "порядок сетей с лентой прежний: по нему пишется история",
  );
  assert.deepEqual(Object.keys(NET_NAMES), NETWORK_IDS);
  assert.equal(METRIC_NETWORKS.telegram.kind, "channel");
  assert.deepEqual(
    CONNECTIONS.map((c) => c.id),
    NETWORKS.map((n) => n.id),
    "«Подключения» — все сети справочника",
  );
  assert.deepEqual(AUTOPOST_NETWORKS, PUBLISH_IDS, "воркер social принимает в очередь те же сети");
  assert.deepEqual(
    [
      ...formHtml({ q: { storage: true, picker: { configured: true } } }).matchAll(/name="networks" value="([a-z]+)"/g),
    ].map((m) => m[1]),
    PUBLISH_IDS,
    "форма публикации — те же сети",
  );
  assert.deepEqual(
    [...PUBLISH_IDS].sort(),
    ["facebook", "instagram", "pinterest", "snapchat", "threads", "tiktok", "x", "youtube"],
    "восемь сетей очереди — как в плане автопостинга",
  );
});

test("запись сети: что умеет и как подключается; название по id", () => {
  assert.deepEqual(capabilities(NETWORK.tiktok), ["лента", "аудитория", "публикация"]);
  assert.deepEqual(capabilities(NETWORK.telegram), ["лента"]);
  assert.deepEqual(capabilities(NETWORK.gdrive), ["файлы"]);
  assert.ok(NETWORK.telegram.login === false && !NETWORK.telegram.planned, "Telegram читается без входа");
  assert.ok(
    NETWORKS.filter((n) => n.planned).every((n) => !n.login && !n.feed),
    "не подключённые — без входа и ленты",
  );
  assert.equal(networkName("youtube"), "YouTube");
  assert.equal(networkName("vk"), "vk", "незнакомая сеть — как есть");
});

test("вторых списков сетей в коде нет: названия сетей словарём — только из справочника", () => {
  const offenders = [];
  for (const dir of ["functions/_lib", "workers/social/src", "workers/go/src", "shared"]) {
    for (const f of fs.readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((x) => x.endsWith(".mjs"))) {
      if (f === "networks.mjs") continue;
      const src = fs.readFileSync(new URL(`../${dir}/${f}`, import.meta.url), "utf8");
      // словарь или массив, где подряд названы TikTok, YouTube и Instagram с id — это ещё один список сетей
      if (
        /tiktok: ?"TikTok"[^\n]*youtube: ?"YouTube"|id: ?"tiktok", name: ?"TikTok"/.test(src) &&
        !/APP_NAMES/.test(src.match(/[^\n]*tiktok: ?"TikTok"[^\n]*/)?.[0] || "")
      )
        offenders.push(`${dir}/${f}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "список сетей — shared/networks.mjs (APP_NAMES в ui.mjs — источники переходов, это другое)",
  );
});
