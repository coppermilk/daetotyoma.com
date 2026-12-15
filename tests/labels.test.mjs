// The go worker answers with keys (phase 3, step M4); the commands name them for pages and agents (functions/_lib/labels.mjs),
// so an MCP answer reads the same as before the worker stopped writing Russian: goals with title, devices by name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { command } from "../functions/_lib/commands.mjs";
import { deviceOsName, goalTitle } from "../functions/_lib/labels.mjs";
import { t } from "../shared/phrases/admin.mjs";

const behavior = {
  goals: [
    { key: "telegram", clicks: 4 },
    { key: "new-goal", clicks: 1 },
  ],
  by_device: [],
};

test("names: a device or goal key becomes a word, an unknown key stays as is", () => {
  assert.equal(deviceOsName("phone · iOS 17"), `${t("labels.devicePhone")} · iOS 17`);
  assert.equal(deviceOsName("desktop"), t("labels.deviceDesktop"));
  assert.equal(deviceOsName("watch · wearOS"), "watch · wearOS");
  assert.equal(goalTitle("brief"), t("labels.goalBrief"));
  assert.equal(goalTitle("new-goal"), "new-goal");
});

test("the behavior and site commands give goals with a title, link gives devices with the OS in words", async () => {
  const ctx = {
    callGo: async (path) =>
      path.startsWith("/api/behavior")
        ? { ok: true, status: 200, data: behavior }
        : path.startsWith("/api/links/")
          ? { ok: true, status: 200, data: { slug: "x", by_device_os: [{ key: "phone · Android 14", n: 2 }] } }
          : { ok: true, status: 200, data: {} },
    callSocial: async () => ({ ok: false, status: 503, data: null }),
  };
  const b = await command("behavior").run(ctx, { days: 30 });
  assert.deepEqual(
    b.data.goals.map((g) => g.title),
    [t("labels.goalTelegram"), "new-goal"],
  );
  assert.equal(b.data.goals[0].key, "telegram", "the goal key stays next to the title");
  const s = await command("site").run(ctx, { days: 30 });
  assert.equal(s.data.behavior.goals[0].title, t("labels.goalTelegram"));
  const l = await command("link").run(ctx, { name: "x" });
  assert.deepEqual(l.data.by_device_os, [{ key: `${t("labels.devicePhone")} · Android 14`, n: 2 }]);
  const refused = await command("behavior").run({ callGo: async () => ({ ok: false, status: 503, data: null }) }, {});
  assert.equal(refused.ok, false, "the refusal passes as is");
});
