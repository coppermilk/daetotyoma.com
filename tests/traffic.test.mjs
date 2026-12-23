// The status of a sync of the traffic archive (workers/go/src/traffic.mjs) carries codes, not phrases (shared/refusal.mjs):
// which source gave nothing is the code, the words of Cloudflare are parameters, a warning is a refusal under `warning`.
// The phrase is put together at the edge (shared/phrases/refusals.mjs). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { syncTraffic, readTraffic } from "../workers/go/src/traffic.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const CF = { CF_API_TOKEN: "t", CF_ACCOUNT_ID: "acc", CF_ZONE_ID: "zone", CF_API_BASE: "https://cf.test/v4" };
const DAY = new Date().toISOString().slice(0, 10);
const ZONE_DAY = { dimensions: { date: DAY }, sum: { requests: 5, pageViews: 2 }, uniq: { uniques: 1 } };

/** Cloudflare for one sync: `zone` and `rum` say how each source answers — "ok", "empty", an HTTP status or "silent". */
async function sync(env, { zone = "ok", rum = "ok" } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const query = JSON.parse(init.body).query;
    const source = /httpRequests1dGroups/.test(query) ? zone : /rumPageloadEvents/.test(query) ? rum : "empty";
    if (source === "silent") throw new Error("");
    if (typeof source === "number") return Response.json({ errors: [{ message: "no access" }] }, { status: source });
    const days = source === "ok" ? [ZONE_DAY] : [];
    return Response.json({
      data: {
        viewer: {
          zones: [{ days, nf: [] }],
          accounts: [{ days: source === "ok" ? [{ dimensions: { date: DAY }, count: 3, sum: { visits: 2 } }] : [] }],
        },
      },
    });
  };
  try {
    return await syncTraffic(env);
  } finally {
    globalThis.fetch = real;
  }
}

test("collection not configured — a coded refusal; the phrase at the edge is the same as it was", async () => {
  const env = await migratedEnv();
  assert.deepEqual(await syncTraffic(env), { ok: false, ...refuse("traffic.not_configured") });
  assert.equal(
    spoken(await syncTraffic(env)).error,
    "Не настроено: нужны CF_API_TOKEN, CF_ACCOUNT_ID, CF_ZONE_ID (и CF_SITE_TAG для Web Analytics)",
  );
});

test("the source did not answer: the code says which, Cloudflare's words are params; the status is kept with the code", async () => {
  const env = { ...(await migratedEnv()), ...CF, CF_SITE_TAG: "tag" };
  const words = (status) => `Cloudflare API ${status}: [{"message":"no access"}]`;
  for (const [how, code, params, phrase] of [
    [{ zone: 403 }, "traffic.zone_failed", { message: words(403) }, `сеть: ${words(403)}`],
    [{ rum: 500 }, "traffic.rum_failed", { message: words(500) }, `Web Analytics: ${words(500)}`],
    [
      { zone: 403, rum: 500 },
      "traffic.both_failed",
      { zone: words(403), rum: words(500) },
      `сеть: ${words(403)}; Web Analytics: ${words(500)}`,
    ],
    [{ zone: "silent" }, "traffic.zone_failed_silent", {}, "сеть: ошибка"],
    [{ rum: "silent" }, "traffic.rum_failed_silent", {}, "Web Analytics: ошибка"],
    [
      { zone: "silent", rum: 500 },
      "traffic.both_failed_zone_silent",
      { rum: words(500) },
      `сеть: ошибка; Web Analytics: ${words(500)}`,
    ],
    [
      { zone: 403, rum: "silent" },
      "traffic.both_failed_rum_silent",
      { zone: words(403) },
      `сеть: ${words(403)}; Web Analytics: ошибка`,
    ],
    [{ zone: "silent", rum: "silent" }, "traffic.both_failed_silent", {}, "сеть: ошибка; Web Analytics: ошибка"],
  ]) {
    const status = await sync(env, how);
    assert.deepEqual([status.ok, status.error, status.params], [false, code, params], JSON.stringify(how));
    assert.equal(
      spoken(status).error,
      phrase,
      "the phrase the edge puts together is the sentence the worker used to write",
    );
    assert.deepEqual((await readTraffic(env, 1)).status, status, "the saved status is the answer of the sync");
  }
  const fine = await sync(env);
  assert.deepEqual([fine.ok, fine.error, fine.warning, fine.zone, fine.rum], [true, undefined, undefined, 1, 1]);
});

test("a warning is a coded refusal in the warning field (at the edge — a string and warning_code): no site tag; Web Analytics empty while the network is alive", async () => {
  const base = { ...(await migratedEnv()), ...CF };
  const skipped = await sync(base);
  assert.deepEqual([skipped.ok, skipped.warning], [true, refuse("traffic.rum_skipped")]);
  assert.equal(spoken(skipped).warning, "Web Analytics пропущен: у воркера нет CF_SITE_TAG");
  assert.equal(spoken(skipped).warning_code, "traffic.rum_skipped");
  const empty = await sync({ ...base, CF_SITE_TAG: "tag" }, { rum: "empty" });
  assert.deepEqual([empty.ok, empty.warning], [true, refuse("traffic.rum_empty")]);
  assert.equal(
    spoken(empty).warning,
    "Web Analytics не отдал ни одного дня при живой сети: проверьте CF_SITE_TAG (site tag сайта, не токен маячка) и право Account Analytics Read у CF_API_TOKEN",
  );
  // a failed source gives no warning about an empty one: the error already says what is wrong
  const failed = await sync({ ...base, CF_SITE_TAG: "tag" }, { rum: 500 });
  assert.equal(failed.warning, undefined);
});
