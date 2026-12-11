// Справочник «где что лежит» (№629): docs/MAP.md → ресурс docs://map, хеш в start (map_hash, map_changed). Адреса в колонке «где»
// должны жить: справочник, который врёт, хуже отсутствующего. Контрольные факты — те, что роль не должна терять между запусками. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { COMMANDS, RESOURCES, LIVE_RESOURCES, MCP_INSTRUCTIONS } from "../functions/_lib/commands.mjs";

const root = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");
const MAP = read("docs/MAP.md");
const rows = MAP.split("\n")
  .filter((l) => l.startsWith("|") && !/^\|\s*(что|---)/.test(l))
  .map((l) =>
    l
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim()),
  );
const start = COMMANDS.find((c) => c.name === "start");

test("docs://map — внутренний ресурс на docs/MAP.md, адрес назван в инструкции сервера", () => {
  const r = RESOURCES.find((x) => x.uri === "docs://map");
  assert.ok(r && r.file === "docs/MAP.md" && r.internal === true, "справочник внутренний: на /developers/ его нет");
  assert.ok(MCP_INSTRUCTIONS.includes("docs://map") && MCP_INSTRUCTIONS.includes("map_hash"));
});

test("строки справочника: четыре колонки, дата ДД.ММ.ГГГГ, первая строка — черновики Тёмы в @draft_tg", () => {
  assert.ok(rows.length >= 15, `строк ${rows.length}`);
  for (const r of rows) {
    assert.equal(r.length, 4, `колонок не четыре: ${r.join(" | ")}`);
    assert.ok(r.every(Boolean), `пустая ячейка: ${r.join(" | ")}`);
    assert.match(r[3], /^\d{2}\.\d{2}\.\d{4}$/, r[0]);
  }
  assert.match(rows[0][0], /Черновики постов Тёмы/);
  assert.ok(rows[0][1].includes("@draft_tg") && rows[0][1].includes("`tg_drafts`"));
});

test("каждый адрес в колонке «где» существует: команда, файл, ресурс, страница админки, скрипт", () => {
  const cmds = new Set(COMMANDS.map((c) => c.name));
  const uris = new Set([...RESOURCES, ...LIVE_RESOURCES].map((r) => r.uri));
  const pkg = JSON.parse(read("package.json"));
  const admin = read("docs/ADMIN.md");
  const bad = [];
  for (const r of rows)
    for (const [, t] of r[1].matchAll(/`([^`]+)`/g)) {
      const ok =
        cmds.has(t) ||
        uris.has(t) ||
        t.startsWith("@") ||
        (/^(docs|data|scripts|src|shared)\//.test(t) && fs.existsSync(new URL(t, root))) ||
        ["AGENTS.md"].includes(t) ||
        (t.startsWith("/admin/") && admin.includes(t)) ||
        (t.startsWith("npm run ") && t.split(" ")[2] in pkg.scripts);
      if (!ok) bad.push(`${r[0]}: ${t}`);
    }
  assert.deepEqual(bad, [], `адресов нет в репозитории или реестре: ${bad.join("; ")}`);
});

// 10 контрольных фактов (проверка 15.12): вопрос → строка справочника, где ответ. Роль, прочитав справочник, отвечает без подсказки.
const FACTS = [
  ["Где черновики постов Тёмы?", /Черновики постов[^|]*\|[^|]*@draft_tg/],
  ["Чем читать черновики?", /`tg_drafts`/],
  ["Как приложить фото черновика к посту?", /draft_msg_id[^|]*`post_own`/],
  ["Кто даёт «да» на пост канала?", /audience-head или Тёма/],
  ["Где очередь публикаций и ролики с Диска?", /`autopost_queue`/],
  ["Где контент-план и кто его правит?", /\/admin\/content\/plan\/[^|]*\|\s*Тёма \(правит только он\)/],
  ["Где субтитры роликов?", /`subtitles`[^|]*`data\/subtitles\/`/],
  ["Из чего берутся цифры аудитории?", /`src\/lib\/truth\.ts`/],
  ["Где регламент команды?", /`team:\/\/rules`/],
  ["Где состав команды и права?", /команда `team`/],
];
test("контрольные факты: на каждый вопрос в справочнике есть строка с ответом", () => {
  for (const [q, re] of FACTS) assert.match(MAP, re, q);
  assert.equal(FACTS.length, 10);
});

test("справочник не вклеивает факты чужих документов: нет цифр аудитории и секретов", () => {
  assert.ok(!/\b\d{3,}\s*(подписчик|просмотр)/i.test(MAP), "цифры аудитории — только из truth");
  assert.ok(!/dt_[a-f0-9]{8,}/.test(MAP));
});

test("start: map_hash всегда, map_changed — только когда хеш передан; текст справочника в ответ не попадает", async () => {
  const mk = (text) => ({
    role: { id: "astro-dev", kind: "worker", skills: [] },
    client: { ua: "claude-code/2.1" },
    callGo: async (p) =>
      p.startsWith("/api/board/catchup")
        ? {
            ok: true,
            status: 200,
            data: {
              role: "astro-dev",
              since: "2026-12-11T10:00:00.000Z",
              counts: { queue: 0, overdue: 0, review: 0, handed: 0, replies: 0, events: 0 },
              queue: { items: [], more: 0 },
              events: { items: [], more: 0 },
              brief: null,
            },
          }
        : { ok: false, status: 404, data: { error: "not found" } },
    assets: async () => ({ docs: { team: { text: "# Регламент" }, map: { text } } }),
  });
  const first = await start.run(mk("# Где что лежит\nстрока"), { prompt_version: "5" });
  assert.ok(first.ok, first.error);
  assert.match(first.data.map_hash, /^[0-9a-f]{8}$/);
  assert.ok(!("map_changed" in first.data), "хеша не передали — сравнивать не с чем");
  assert.ok(!JSON.stringify(first.data).includes("строка"), "текст справочника в ответ не вклеивается");
  const same = await start.run(mk("# Где что лежит\nстрока"), { map_hash: first.data.map_hash });
  assert.equal(same.data.map_changed, false);
  assert.equal(same.data.map_hash, first.data.map_hash);
  const changed = await start.run(mk("# Где что лежит\nновая строка"), { map_hash: first.data.map_hash });
  assert.equal(changed.data.map_changed, true);
  assert.notEqual(changed.data.map_hash, first.data.map_hash);
  assert.match(start.summary(changed.data), /справочник изменился.*docs:\/\/map/);
  const none = await start.run({ ...mk(""), assets: async () => ({ docs: { team: { text: "# Р" } } }) }, {});
  assert.ok(!("map_hash" in none.data), "документа в сборке нет — хеша нет, без падения");
});
