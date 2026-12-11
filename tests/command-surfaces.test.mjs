// Счёт вызовов команд по поверхностям (admin-usage.mjs, этап 2 плана реорганизации 08.12.2026): форма, страница, JSON и машина
// считаются в run() реестра; MCP остаётся у воркера go. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  surfaceOf,
  noteCommand,
  flushCommands,
  readCommands,
  COMMANDS_PREFIX,
  viennaDay,
} from "../functions/_lib/admin-usage.mjs";
import { commandsUsage, commandsBlock } from "../functions/_lib/usage.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { withAdmin } from "./setup/admin.mjs";

const req = (path, method = "GET") => new Request(`https://daetotyoma.com${path}`, { method });
const kvOf = () => {
  const store = new Map();
  return {
    store,
    get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null),
    put: async (k, v) => {
      store.set(k, v);
    },
  };
};

test("поверхность вызова: токен MCP — mcp, /admin/api/ — api, POST — form, GET страницы — page, ключи и открытые фиды — machine", () => {
  assert.equal(surfaceOf(req("/mcp", "POST"), "mcp"), "mcp");
  assert.equal(surfaceOf(req("/admin/api/links"), "admin"), "api");
  assert.equal(surfaceOf(req("/admin/analytics/links/"), "admin"), "page");
  assert.equal(surfaceOf(req("/admin/refresh", "POST"), "admin"), "form");
  assert.equal(surfaceOf(req("/admin/versions/nas", "PUT"), "key"), "machine");
  assert.equal(surfaceOf(req("/tgedit.json"), "public"), "machine");
});

test("счёт за запрос сбрасывается одной записью дня; mcp не пишется; без KV и без вызовов — ноль", async () => {
  const kv = kvOf(),
    env = { ADMIN_KV: kv },
    now = Date.parse("2026-12-08T12:00:00Z");
  const r = req("/admin/today/");
  noteCommand(r, "board", "page");
  noteCommand(r, "board", "page");
  noteCommand(r, "feeds", "page", false);
  noteCommand(r, "team", "mcp");
  assert.equal(await flushCommands(env, r, now), 3);
  assert.equal(await flushCommands(env, r, now), 0, "второй сброс пуст");
  const f = req("/admin/refresh", "POST");
  noteCommand(f, "refresh", "form");
  await flushCommands(env, f, now);
  const day = JSON.parse(kv.store.get(`${COMMANDS_PREFIX}${viennaDay(now).day}`));
  assert.deepEqual(day.board, { p: 2 });
  assert.deepEqual(day.feeds, { p: 1, e: 1 });
  assert.deepEqual(day.refresh, { f: 1 });
  assert.equal(day.team, undefined);
  assert.equal(await flushCommands({}, r, now), 0);
  const sum = await readCommands(env, 7, now);
  assert.deepEqual(sum.board, { form: 0, api: 0, page: 2, machine: 0, errors: 0 });
  assert.equal(await readCommands({}, 7), null);
});

test("через роутер: страница, форма и JSON считаются по своей поверхности; команда usage отдаёт строку «MCP · админка · JSON»", async () => {
  await withAdmin(async ({ hit, kv }) => {
    await hit("/admin/api/links");
    await hit("/admin/api/links");
    await hit("/admin/analytics/links/");
    await hit("/admin/team/commands/links_backup/", {});
    const day = JSON.parse([...kv].find(([k]) => k.startsWith(COMMANDS_PREFIX))[1]);
    assert.equal(day.links.a, 2, "два вызова JSON");
    assert.ok(day.links.p >= 1, "отрисовка страницы ссылок");
    const usage = await (await hit("/admin/api/usage?days=7")).json();
    const row = usage.commands.rows.find((x) => x.name === "links");
    assert.equal(row.api, 2);
    assert.ok(row.page >= 1);
    assert.equal(row.mcp, 0);
    assert.equal(row.total, row.mcp + row.admin + row.api + row.machine);
    assert.equal(usage.commands.rows.length, COMMANDS.length, "каждая команда реестра — одна строка");
  });
});

test("блок «Команды: откуда вызывают»: строка на команду, без вызовов — в свёрнутом списке", () => {
  const mcp = { days: 30, tools: [{ tool: "a", n: 5, errors: 1 }] };
  const u = commandsUsage(mcp, { a: { form: 2, page: 1, api: 0, machine: 0, errors: 0 }, b: { api: 3 } }, [
    { name: "a", scope: "read" },
    { name: "b", scope: "write" },
    { name: "c", scope: "admin" },
  ]);
  assert.deepEqual(
    u.rows.map((r) => [r.name, r.mcp, r.admin, r.api, r.total]),
    [
      ["a", 5, 3, 0, 8],
      ["b", 0, 0, 3, 3],
      ["c", 0, 0, 0, 0],
    ],
  );
  assert.deepEqual(u.never, ["c"]);
  const html = commandsBlock(u, 30);
  assert.match(html, /откуда вызывают за 30 дн/);
  assert.match(html, /Без вызовов ни с одной поверхности \(1\)/);
  assert.match(html, /\/admin\/team\/commands\/a\//);
  assert.equal(commandsBlock(null, 30), "");
});
