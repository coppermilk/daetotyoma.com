// The networks list (shared/networks.mjs): one list for all screens and workers — there used to be three (8 networks in autopost,
// 9 in Connections, 5 in Overview and Feeds). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { NETWORKS, NETWORK, FEED_NETWORKS, PUBLISH_IDS, networkName, capabilities } from "../shared/networks.mjs";
import { NETWORK_IDS, NETWORKS as METRIC_NETWORKS } from "../shared/metrics.mjs";
import { CONNECTIONS } from "../shared/connections.mjs";
import { AUTOPOST_NETWORKS } from "../workers/social/src/autopost.mjs";
import { NET_NAMES } from "../functions/_lib/commands.mjs";
import { formHtml } from "../functions/_lib/publish.mjs";

test("one list: formulas, connections, the publishing queue and names take networks from the registry", () => {
  assert.equal(new Set(NETWORKS.map((n) => n.id)).size, NETWORKS.length, "network ids do not repeat");
  assert.deepEqual(
    NETWORK_IDS,
    FEED_NETWORKS.map((n) => n.id),
    "metrics use networks with a feed",
  );
  assert.deepEqual(
    NETWORK_IDS,
    ["tiktok", "youtube", "instagram", "pinterest", "telegram"],
    "the order of feed networks is unchanged: history is written by it",
  );
  assert.deepEqual(Object.keys(NET_NAMES), NETWORK_IDS);
  assert.equal(METRIC_NETWORKS.telegram.kind, "channel");
  assert.deepEqual(
    CONNECTIONS.map((c) => c.id),
    NETWORKS.map((n) => n.id),
    "Connections lists all registry networks",
  );
  assert.deepEqual(AUTOPOST_NETWORKS, PUBLISH_IDS, "the social worker queues the same networks");
  assert.deepEqual(
    [
      ...formHtml({ q: { storage: true, picker: { configured: true } } }).matchAll(/name="networks" value="([a-z]+)"/g),
    ].map((m) => m[1]),
    PUBLISH_IDS,
    "the publish form has the same networks",
  );
  assert.deepEqual(
    [...PUBLISH_IDS].sort(),
    ["facebook", "instagram", "pinterest", "snapchat", "threads", "tiktok", "x", "youtube"],
    "eight queue networks, as in the autopost plan",
  );
});

test("network entry: what it can do and how it connects; name by id", () => {
  assert.deepEqual(capabilities(NETWORK.tiktok), ["feed", "audience", "publish"]);
  assert.deepEqual(capabilities(NETWORK.telegram), ["feed"]);
  assert.deepEqual(capabilities(NETWORK.gdrive), ["files"]);
  assert.ok(NETWORK.telegram.login === false && !NETWORK.telegram.planned, "Telegram is read without sign-in");
  assert.ok(
    NETWORKS.filter((n) => n.planned).every((n) => !n.login && !n.feed),
    "unconnected ones have no sign-in and no feed",
  );
  assert.equal(networkName("youtube"), "YouTube");
  assert.equal(networkName("vk"), "vk", "an unknown network as is");
});

test("no second network lists in code: network name dictionaries only from the registry", () => {
  const offenders = [];
  for (const dir of ["functions/_lib", "workers/social/src", "workers/go/src", "shared"]) {
    for (const f of fs.readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((x) => x.endsWith(".mjs"))) {
      if (f === "networks.mjs") continue;
      const src = fs.readFileSync(new URL(`../${dir}/${f}`, import.meta.url), "utf8");
      // a dictionary or array naming TikTok, YouTube and Instagram with ids in a row is one more network list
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
    "the network list is shared/networks.mjs (APP_NAMES in ui.mjs are click sources, a different thing)",
  );
});
