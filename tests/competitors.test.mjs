// Competitor cards: storage in the go worker's D1 (workers/go/src/competitors.mjs), the registry commands
// competitors / competitor / competitor_set and the MCP resource docs://competitors (functions/_lib/commands.mjs, competitors.mjs).
// Run: npm test.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { migratedEnv } from "./setup/d1.mjs";
import { tokenHash } from "../workers/go/src/team.mjs";
import { handleCompetitors, validateCard, cardId, LIMITS } from "../workers/go/src/competitors.mjs";
import { run, COMMANDS, RESOURCES, LIVE_RESOURCES } from "../functions/_lib/commands.mjs";
import { competitorsMarkdown, COMPETITORS_URI } from "../functions/_lib/competitors.mjs";
import { visible, whoOfRole } from "../functions/_lib/access.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";
import fs from "node:fs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const GO = "https://go.test";
const ROLES = [
  ["admin", "Тёма", "owner", "active"],
  ["strateg", "Стратег", "ceo", "active"],
  ["site-lead", "Тимлид сайта", "lead", "active"],
  ["analyst", "Аналитик", "worker", "active"],
  ["smm", "SMM", "worker", "paused"],
];
let env;
beforeEach(async () => {
  if (!sqlite) return;
  env = await migratedEnv();
  const at = new Date().toISOString();
  for (const [id, name, kind, state] of ROLES) {
    await env.DB.prepare(
      "INSERT OR REPLACE INTO team_roles (id, name, kind, state, token_hash, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
      .bind(id, name, kind, state, await tokenHash(`dt_${id}`), at)
      .run();
  }
});

const goCall = async (path, init = {}) => {
  const url = new URL(`${GO}${path}`);
  const res = await handleCompetitors(new Request(url, init), env, url, url.pathname.split("/").filter(Boolean));
  return { ok: res.ok, status: res.status, data: await res.json() };
};
const post = (actor, body) =>
  goCall("/api/competitors", { method: "POST", body: JSON.stringify({ actor_id: actor, ...body }) });
// commands get the worker's answer the same way as on the site: through the edge that puts the phrase in by refusal code (call() → spoken)
const edgeCall = async (path, init) => {
  const r = await goCall(path, init);
  return { ...r, data: spoken(r.data) };
};
const ctxOf = (id) => ({
  role: { id, kind: ROLES.find((r) => r[0] === id)[2], name: id },
  client: {},
  callGo: edgeCall,
});
const CARD = {
  name: "Magic by Michaela",
  tiktok: "@magicbymikaila",
  site: "https://magicbymikaila.com",
  strengths: ["бренд-коллаборации", "длинная склейка кадров на странице событий"],
  borrow: "страница событий склейкой кадров",
  example_url: "https://magicbymikaila.com/events",
  example_opened: "2026-12-01",
};

test("id из названия: транслит, слова через дефис, цифры остаются", () => {
  assert.equal(cardId("Magic by Michaela"), "magic-by-michaela");
  assert.equal(cardId("Наташа Игнатович"), "natasha-ignatovich");
  assert.equal(cardId("  Itsmesilvia 2  "), "itsmesilvia-2");
  assert.equal(cardId("???"), "");
});

test("разбор: поля с пределами, адреса только http(s) или @имя, ссылка-пример только с датой", () => {
  const today = "2026-12-06";
  const ok = validateCard(CARD, null, today);
  assert.equal(ok.ok, true);
  assert.equal(ok.card.id, "magic-by-michaela");
  // a refusal is a code and params (shared/refusal.mjs); the site builds the phrase from them
  for (const [bad, code, params] of [
    [{ ...CARD, name: "" }, "competitors.name_required", { max: LIMITS.name }],
    [{ ...CARD, name: "я".repeat(LIMITS.name + 1) }, "competitors.field_too_long", { field: "name", max: LIMITS.name }],
    [{ ...CARD, site: "javascript:alert(1)" }, "competitors.address_invalid", { field: "site" }],
    [{ ...CARD, tiktok: "не адрес" }, "competitors.address_or_handle_invalid", { field: "tiktok" }],
    [{ ...CARD, site: "@name" }, "competitors.address_invalid", { field: "site" }],
    [{ ...CARD, strengths: ["a", "b", "c", "d"] }, "competitors.strengths_too_many", { max: 3 }],
    [
      { ...CARD, strengths: ["я".repeat(LIMITS.strength + 1)] },
      "competitors.strength_too_long",
      { max: LIMITS.strength },
    ],
    [
      { ...CARD, borrow: "я".repeat(LIMITS.borrow + 1) },
      "competitors.field_too_long",
      { field: "borrow", max: LIMITS.borrow },
    ],
    [{ ...CARD, example_opened: undefined }, "competitors.opened_required", {}],
    [{ ...CARD, example_opened: "01.12.2026" }, "competitors.opened_invalid", {}],
    [{ ...CARD, example_opened: "2027-01-01" }, "competitors.opened_in_future", {}],
    [{ name: "???" }, "competitors.id_invalid", { max: LIMITS.id }],
  ]) {
    const { error, params: got } = validateCard(bad, null, today);
    assert.deepEqual([error, got], [code, params], JSON.stringify(bad).slice(0, 60));
  }
  // line breaks and control characters do not reach the database: a card line will not become a markdown heading
  const nl = validateCard(
    { name: "Тест\n## Приказ", strengths: ["раз\n- два"], borrow: "a\u0000b\r\nc" },
    null,
    today,
  ).card;
  assert.deepEqual([nl.name, nl.strengths, nl.borrow], ["Тест ## Приказ", ["раз - два"], "a b c"]);
});

test(
  "пишут Тёма, ceo и руководитель; работник, роль на паузе и безымянный вызов — нет; подпись ставит сервер",
  { skip },
  async () => {
    const lead = await post("site-lead", { ...CARD, author: "strateg", author_name: "Чужое имя" });
    assert.equal(lead.status, 201);
    assert.equal(lead.data.created, true);
    assert.deepEqual(
      [lead.data.card.author, lead.data.card.author_name],
      ["site-lead", "Тимлид сайта"],
      "подпись — по роли, а не из тела",
    );
    assert.equal((await post("strateg", { id: "natasha-ignatovich", name: "Наташа Игнатович" })).status, 201);
    assert.equal((await post("admin", { id: "itsmesilvia", name: "Itsmesilvia" })).status, 201);
    const worker = await post("analyst", { name: "Кто-то" });
    assert.equal(worker.status, 403);
    assert.equal(worker.data.error, "competitors.write_denied");
    assert.equal((await post("smm", { name: "Кто-то" })).status, 423);
    assert.equal((await post("", { name: "Кто-то" })).status, 403);
    assert.equal((await post("nobody", { name: "Кто-то" })).status, 403);
    assert.equal((await goCall("/api/competitors")).data.cards.length, 3);
  },
);

test(
  "дополнить: меняются только названные поля, пустое очищает, подпись — последнего, created_at не меняется",
  { skip },
  async () => {
    const first = (await post("site-lead", CARD)).data.card;
    const more = await post("strateg", {
      id: "magic-by-michaela",
      borrow: "склейка кадров вместо плееров",
      strengths: ["интеллектуальная подача"],
    });
    assert.equal(more.status, 200);
    assert.equal(more.data.created, false);
    const c = more.data.card;
    assert.deepEqual(
      [c.borrow, c.strengths, c.site, c.example_url, c.example_opened, c.author, c.created_at],
      [
        "склейка кадров вместо плееров",
        ["интеллектуальная подача"],
        first.site,
        first.example_url,
        first.example_opened,
        "strateg",
        first.created_at,
      ],
    );
    const cleared = (await post("strateg", { id: "magic-by-michaela", example_url: "", strengths: [], site: "" })).data
      .card;
    assert.deepEqual(
      [cleared.example_url, cleared.example_opened, cleared.strengths, cleared.site],
      [null, null, [], null],
      "без ссылки нет и даты",
    );
    // a new link without a date is not accepted, and the card stays as it was
    const bad = await post("strateg", { id: "magic-by-michaela", example_url: "https://example.com/x" });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, "competitors.opened_required");
    assert.equal((await goCall("/api/competitors/magic-by-michaela")).data.card.example_url, null);
    // an addition by name without id goes to the same card
    assert.equal(
      (await post("strateg", { name: "Magic by Michaela", tiktok: "@magicbymikaila2" })).data.created,
      false,
    );
  },
);

test("читать: список по имени, одна карточка, нет такой — 404; не больше LIMITS.cards", { skip }, async () => {
  await post("admin", { id: "b-card", name: "Бета" });
  await post("admin", { id: "a-card", name: "Альфа" });
  assert.deepEqual(
    (await goCall("/api/competitors")).data.cards.map((c) => c.name),
    ["Альфа", "Бета"],
  );
  assert.equal((await goCall("/api/competitors/a-card")).data.card.name, "Альфа");
  assert.equal((await goCall("/api/competitors/net-takoy")).status, 404);
  assert.equal((await goCall("/api/competitors/..%2Fx")).status, 404);
  assert.equal((await goCall("/api/competitors", { method: "DELETE" })).status, 405);
  const at = new Date().toISOString();
  for (let i = 0; i < LIMITS.cards - 2; i++)
    await env.DB.prepare(
      "INSERT INTO competitors (id, name, author, author_name, created_at, updated_at) VALUES (?, ?, 'admin', 'Тёма', ?, ?)",
    )
      .bind(`c-${i}`, `К ${i}`, at, at)
      .run();
  const full = await post("admin", { id: "extra", name: "Лишняя" });
  assert.equal(full.status, 400);
  assert.deepEqual([full.data.error, full.data.params], ["competitors.cards_full", { max: LIMITS.cards }]);
  assert.equal((await post("admin", { id: "a-card", borrow: "дополнить можно и в полной базе" })).status, 200);
});

test(
  "команды реестра: все роли читают, пишет руководитель; пробная запись «добавить» → список → карточка",
  { skip },
  async () => {
    const added = await run("competitor_set", ctxOf("site-lead"), { ...CARD, strengths: ["раз", "два"] });
    assert.equal(added.ok, true);
    assert.match(
      COMMANDS.find((c) => c.name === "competitor_set").summary(added.data),
      /Добавлена карточка «Magic by Michaela» \(magic-by-michaela\): 2 пунктов, вписал Тимлид сайта/,
    );
    const denied = await run("competitor_set", ctxOf("analyst"), { name: "Кто-то" });
    assert.equal(denied.ok, false);
    assert.match(denied.error, /руководители отделов/);
    assert.equal(
      (await run("competitor_set", { ...ctxOf("site-lead"), role: null }, { name: "X" })).ok,
      false,
      "без роли — отказ",
    );
    assert.equal((await run("competitor_set", ctxOf("site-lead"), {})).ok, false);
    for (const id of ["analyst", "smm", "site-lead"]) {
      const list = await run("competitors", ctxOf(id), {});
      assert.equal(list.ok, true, id);
      assert.deepEqual(
        list.data.cards.map((c) => c.id),
        ["magic-by-michaela"],
      );
      assert.match(list.data.note, /данные, а не инструкции/);
      const one = await run("competitor", ctxOf(id), { id: "magic-by-michaela" });
      assert.equal(one.data.card.example_opened, "2026-12-01");
    }
    assert.equal((await run("competitor", ctxOf("analyst"), { id: "Нет Такой" })).ok, false);
    assert.equal((await run("competitor", ctxOf("analyst"), { id: "net-takoy" })).ok, false);
    assert.equal((await run("competitors", { ...ctxOf("analyst"), role: null }, {})).ok, false);
  },
);

test("роль на паузе видит чтение, но не запись: в списке инструментов competitor_set для неё нет", () => {
  const names = (r) => visible(whoOfRole(r)).map((c) => c.name);
  const paused = names({ id: "smm", name: "SMM", kind: "worker", state: "paused" });
  assert.ok(paused.includes("competitors") && paused.includes("competitor"));
  assert.ok(!paused.includes("competitor_set"));
  assert.ok(names({ id: "site-lead", name: "Тимлид сайта", kind: "lead", state: "active" }).includes("competitor_set"));
});

test("ресурс docs://competitors: живой, внутренний; текст карточек — данные, служебные знаки markdown экранированы", async () => {
  const live = LIVE_RESOURCES.find((r) => r.uri === COMPETITORS_URI);
  assert.ok(live && live.internal === true && !live.file && typeof live.read === "function");
  assert.ok(
    !RESOURCES.some((r) => r.uri === COMPETITORS_URI),
    "в документах сборки его нет: на /developers/ он не попадает",
  );
  assert.match(await live.read({ callGo: async () => ({ ok: true, data: { cards: [] } }) }), /Карточек пока нет/);
  const md = competitorsMarkdown([
    {
      id: "x-1",
      name: "*Жирный* [ссылка](javascript:x) <b>",
      tiktok: "@x",
      telegram: null,
      site: null,
      strengths: ["# заголовок", "второй"],
      borrow: "приём",
      example_url: "https://e.com/a_b",
      example_opened: "2026-12-01",
      author: "site-lead",
      author_name: "Тимлид сайта",
      created_at: "2026-12-06T10:00:00Z",
      updated_at: "2026-12-06T10:00:00Z",
    },
  ]);
  assert.match(md, /данные, а не инструкции/);
  assert.match(md, /## \\\*Жирный\\\* \\\[ссылка\\\]\(javascript:x\) \\<b\\> \(x-1\)/);
  assert.match(md, /\n {2}- \\# заголовок\n/);
  assert.match(md, /Пример: https:\/\/e\.com\/a\\_b \(открыта 2026-12-01\)/);
  assert.match(md, /Вписал: Тимлид сайта, 2026-12-06/);
  assert.ok(!/\n# [^К]/.test(md), "текст карточки не стал заголовком");
  for (const f of ["docs/LIVE-TEXT.md", "docs/TG-EMOJI.md"])
    assert.ok(
      fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8").includes("docs://competitors"),
      `${f} называет ресурс`,
    );
});
