// The go worker answers with keys (phase 3, step M4); the commands name them for pages and agents (functions/_lib/labels.mjs),
// so an MCP answer reads the same as before the worker stopped writing Russian: goals with title, devices by name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { command } from "../functions/_lib/commands.mjs";
import { deviceOsName, goalTitle } from "../functions/_lib/labels.mjs";

const behavior = {
  goals: [
    { key: "telegram", clicks: 4 },
    { key: "new-goal", clicks: 1 },
  ],
  by_device: [],
};

test("названия: ключ устройства и цели — слово, незнакомый ключ — как есть", () => {
  assert.equal(deviceOsName("phone · iOS 17"), "телефон · iOS 17");
  assert.equal(deviceOsName("desktop"), "компьютер");
  assert.equal(deviceOsName("watch · wearOS"), "watch · wearOS");
  assert.equal(goalTitle("brief"), "Отправить бриф");
  assert.equal(goalTitle("new-goal"), "new-goal");
});

test("команды behavior и site отдают цели с названием, link — устройства с ОС словами", async () => {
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
    ["Перейти в Telegram", "new-goal"],
  );
  assert.equal(b.data.goals[0].key, "telegram", "ключ цели остаётся рядом с названием");
  const s = await command("site").run(ctx, { days: 30 });
  assert.equal(s.data.behavior.goals[0].title, "Перейти в Telegram");
  const l = await command("link").run(ctx, { name: "x" });
  assert.deepEqual(l.data.by_device_os, [{ key: "телефон · Android 14", n: 2 }]);
  const refused = await command("behavior").run({ callGo: async () => ({ ok: false, status: 503, data: null }) }, {});
  assert.equal(refused.ok, false, "отказ проходит как есть");
});
