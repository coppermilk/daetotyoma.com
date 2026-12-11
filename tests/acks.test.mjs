// Отметки Тёмы «принято» и «закрыто» (functions/_lib/acks.mjs): одно хранилище для тревог «Сегодня» и ошибок «Очереди».
// Число — принято до этого времени (на сутки); { closed, sig } — закрыто, пока отпечаток причины тот же и не вышел срок CLOSE_MS.
// План упрощения админки 08.12.2026, шаг 7. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACKS_KEY, ACK_MS, CLOSE_MS, isHidden, pruneAcks, readAcks, setMark } from "../functions/_lib/acks.mjs";
import * as today from "../functions/_lib/today.mjs";

const NOW = Date.parse("2026-12-08T16:07:00Z");
/** Подставное хранилище сайта: Map со строками, как KV (get с типом "json" разбирает значение). */
const fakeKv = (store = new Map()) => ({
  store,
  puts: [],
  async get(k, type) {
    return store.has(k) ? (type === "json" ? JSON.parse(store.get(k)) : store.get(k)) : null;
  },
  async put(k, v, opts) {
    this.puts.push([k, opts]);
    store.set(k, v);
  },
});
const saved = (kv) => JSON.parse(kv.store.get(ACKS_KEY));

test("сроки и ключ: принято — на сутки, закрыто — не дольше 90 дней; today.mjs отдаёт те же имена", () => {
  assert.deepEqual([ACKS_KEY, ACK_MS, CLOSE_MS], ["today:acks", 24 * 3_600_000, 90 * 86_400_000]);
  assert.deepEqual(
    [today.ACKS_KEY, today.ACK_MS, today.pruneAcks, today.readAcks],
    [ACKS_KEY, ACK_MS, pruneAcks, readAcks],
    "реэкспорт «Сегодня» — те же значения и функции, а не копии",
  );
});

test("isHidden, отметка-число («принято»): прячет до своего времени, отпечаток причины не важен", () => {
  assert.equal(isHidden(NOW + 1, "", NOW), true, "срок ещё не вышел");
  assert.equal(isHidden(NOW + ACK_MS, "любая причина", NOW), true, "принятое держится и при новой причине");
  assert.equal(isHidden(NOW, "", NOW), false, "ровно в срок — уже видно");
  assert.equal(isHidden(NOW - 1, "", NOW), false, "срок вышел");
  for (const none of [undefined, null, 0, "", "да", true])
    assert.equal(isHidden(none, "", NOW), false, `отметки нет или она не отметка: ${JSON.stringify(none)}`);
});

test("isHidden, отметка { closed, sig } («закрыто»): прячет, пока отпечаток причины тот же; новая причина или вышедший срок — снова видно", () => {
  const mark = { closed: NOW - 3_600_000, sig: "2026-12-08T10:00:00Z" };
  assert.equal(isHidden(mark, "2026-12-08T10:00:00Z", NOW), true, "та же причина — спрятано");
  assert.equal(isHidden(mark, "2026-12-08T15:00:00Z", NOW), false, "причина изменилась — строка возвращается сама");
  assert.equal(isHidden(mark, "", NOW), false);
  assert.equal(isHidden(mark, undefined, NOW), false, "отпечатка нет — это не та же причина");
  assert.equal(
    isHidden({ closed: NOW, sig: "" }, undefined, NOW),
    true,
    "закрыто без отпечатка — прячет строку без отпечатка",
  );
  assert.equal(isHidden({ closed: NOW, sig: "" }, "x", NOW), false);
  // срок: забытая отметка не прячет поломку навсегда
  assert.equal(
    isHidden({ closed: NOW - CLOSE_MS + 1, sig: "s" }, "s", NOW),
    true,
    "за миллисекунду до срока — ещё спрятано",
  );
  assert.equal(
    isHidden({ closed: NOW - CLOSE_MS, sig: "s" }, "s", NOW),
    false,
    "старше CLOSE_MS — видно, хотя причина та же",
  );
  assert.equal(isHidden({ closed: NOW - CLOSE_MS - 86_400_000, sig: "s" }, "s", NOW), false);
  // отпечаток сравнивается так же, как пишется: не длиннее 160 знаков
  const long = "я".repeat(400);
  assert.equal(isHidden({ closed: NOW, sig: long.slice(0, 160) }, long, NOW), true);
  assert.equal(isHidden({ closed: NOW, sig: 7 }, "7", NOW), true, "отпечаток — строкой");
  assert.equal(isHidden({ sig: "s" }, "s", NOW), false, "без времени закрытия — не отметка");
  assert.equal(isHidden({}, "", NOW), false);
});

test("pruneAcks: просроченные «принято» и «закрыто», чужие ключи и мусор не хранятся", () => {
  const acks = {
    "feed:fresh": NOW + 1,
    "feed:old": NOW - 1,
    "feed:now": NOW,
    "queue:video:a1": { closed: NOW - 1000, sig: "2026-12-03T16:00:00Z" },
    "queue:video:a2": { closed: NOW - CLOSE_MS, sig: "s" },
    "queue:video:a3": { closed: NOW - CLOSE_MS + 1, sig: "" },
    "version:site:failed": { sig: "abc1234" },
    "conn:tiktok:expired": "да",
    "conn:x:off": null,
    "<x>": NOW + 1,
    "без-двоеточия": NOW + 1,
    [`feed:${"a".repeat(121)}`]: NOW + 1,
  };
  assert.deepEqual(pruneAcks(acks, NOW), {
    "feed:fresh": NOW + 1,
    "queue:video:a1": { closed: NOW - 1000, sig: "2026-12-03T16:00:00Z" },
    "queue:video:a3": { closed: NOW - CLOSE_MS + 1, sig: "" },
  });
  assert.deepEqual([pruneAcks(undefined, NOW), pruneAcks(null, NOW), pruneAcks({}, NOW)], [{}, {}, {}]);
  assert.deepEqual(
    pruneAcks({ [`feed:${"a".repeat(120)}`]: NOW + 1 }, NOW),
    { [`feed:${"a".repeat(120)}`]: NOW + 1 },
    "ключ до 120 знаков после двоеточия — годится",
  );
  const kept = pruneAcks(acks, NOW);
  for (const [k, m] of Object.entries(acks))
    assert.equal(
      k in kept,
      isHidden(m, m?.sig, NOW) && /^[a-z]+:[\w.:-]{1,120}$/i.test(k),
      `остаётся ровно то, что ещё прячет строку: ${k}`,
    );
});

test("setMark и readAcks: принять на сутки, закрыть с отпечатком причины, вернуть — в одном ключе хранилища", async () => {
  // setMark читает хранилище через readAcks, а тот отсеивает просроченное по настоящим часам: время отметок — от текущего, не фиксированное
  const kv = fakeKv(),
    env = { ADMIN_KV: kv },
    t1 = Date.now();
  assert.deepEqual(await readAcks(env), {}, "пустое хранилище — отметок нет");
  // ack: число «принято до»
  assert.equal(
    await setMark(env, "feed:fresh", "ack", { now: t1 }),
    "Принято к сведению на сутки: если причина останется, тревога загорится снова",
  );
  assert.deepEqual(saved(kv), { "feed:fresh": t1 + ACK_MS });
  // close: { closed, sig }; прежняя отметка на месте
  assert.equal(
    await setMark(env, "queue:video:a1", "close", { sig: "2026-12-03T16:00:00Z", now: t1 }),
    "Закрыто: строка вернётся сама, если причина изменится",
  );
  assert.deepEqual(saved(kv), {
    "feed:fresh": t1 + ACK_MS,
    "queue:video:a1": { closed: t1, sig: "2026-12-03T16:00:00Z" },
  });
  assert.deepEqual([...kv.store.keys()], [ACKS_KEY], "всё — в одном ключе");
  assert.deepEqual(
    kv.puts.at(-1),
    [ACKS_KEY, { expirationTtl: CLOSE_MS / 1000 }],
    "ключ живёт не дольше срока закрытия",
  );
  // чтение: readAcks отсеивает просроченное по настоящим часам, поэтому для чтения отметки ставим от текущего времени
  const live = fakeKv(),
    liveEnv = { ADMIN_KV: live },
    t0 = Date.now();
  await setMark(liveEnv, "feed:fresh", "ack", { now: t0 });
  await setMark(liveEnv, "queue:video:a1", "close", { sig: "причина", now: t0 });
  const read = await readAcks(liveEnv);
  assert.deepEqual(
    read,
    { "feed:fresh": t0 + ACK_MS, "queue:video:a1": { closed: t0, sig: "причина" } },
    "readAcks возвращает обе отметки как записаны",
  );
  assert.ok(
    isHidden(read["feed:fresh"], "", t0) &&
      isHidden(read["queue:video:a1"], "причина", t0) &&
      !isHidden(read["queue:video:a1"], "другая причина", t0),
  );
  // закрыть поверх «принято» и наоборот — отметка заменяется, а не копится
  await setMark(liveEnv, "feed:fresh", "close", { sig: "x", now: t0 });
  assert.deepEqual((await readAcks(liveEnv))["feed:fresh"], { closed: t0, sig: "x" });
  await setMark(liveEnv, "feed:fresh", "ack", { now: t0 });
  assert.equal((await readAcks(liveEnv))["feed:fresh"], t0 + ACK_MS);
  // open: вернуть — отметка снята, соседняя цела
  assert.equal(await setMark(liveEnv, "queue:video:a1", "open"), "Возвращено");
  assert.deepEqual(await readAcks(liveEnv), { "feed:fresh": t0 + ACK_MS });
  assert.equal(await setMark(liveEnv, "feed:fresh", "open"), "Возвращено");
  assert.deepEqual([await readAcks(liveEnv), JSON.parse(live.store.get(ACKS_KEY))], [{}, {}]);
  assert.equal(await setMark(liveEnv, "feed:none", "open"), "Возвращено", "вернуть то, чего нет, — не ошибка");
  // отпечаток режется до 160 знаков; без отпечатка — пустая строка
  await setMark(liveEnv, "publish:a1", "close", { sig: "я".repeat(400), now: t0 });
  await setMark(liveEnv, "publish:a2", "close", { now: t0 });
  assert.deepEqual(await readAcks(liveEnv), {
    "publish:a1": { closed: t0, sig: "я".repeat(160) },
    "publish:a2": { closed: t0, sig: "" },
  });
});

test("setMark и readAcks: просроченное не читается и вычищается при записи; чужой ключ и отсутствие хранилища — словами, без записи", async () => {
  const t0 = Date.now();
  const kv = fakeKv(
      new Map([
        [
          ACKS_KEY,
          JSON.stringify({
            "feed:old": t0 - 1,
            "queue:video:old": { closed: t0 - CLOSE_MS - 1, sig: "s" },
            "feed:fresh": t0 + 60_000,
            "<x>": t0 + 60_000,
          }),
        ],
      ]),
    ),
    env = { ADMIN_KV: kv };
  assert.deepEqual(await readAcks(env), { "feed:fresh": t0 + 60_000 }, "читаются только действующие отметки");
  await setMark(env, "publish:a1", "close", { sig: "s", now: t0 });
  assert.deepEqual(
    saved(kv),
    { "feed:fresh": t0 + 60_000, "publish:a1": { closed: t0, sig: "s" } },
    "хвост просроченного при записи не сохраняется",
  );
  const before = kv.store.get(ACKS_KEY),
    puts = kv.puts.length;
  for (const bad of ["", "<script>", "без-двоеточия", "feed:", ":x", "feed:a b", undefined, null]) {
    for (const mode of ["ack", "close", "open"])
      assert.equal(await setMark(env, bad, mode, { sig: "s" }), "Нет такой строки", `${mode}: ${JSON.stringify(bad)}`);
  }
  assert.deepEqual([kv.store.get(ACKS_KEY), kv.puts.length], [before, puts], "чужой ключ ничего не пишет");
  for (const none of [{}, undefined, null])
    assert.equal(
      await setMark(none, "feed:fresh", "ack"),
      "Хранилище настроек сайта не подключено: отметку негде сохранить",
    );
  assert.deepEqual(
    [await readAcks({}), await readAcks(undefined)],
    [{}, {}],
    "без хранилища — отметок нет, а не падение",
  );
  assert.deepEqual(
    await readAcks({
      ADMIN_KV: {
        get: async () => {
          throw new Error("KV недоступно");
        },
      },
    }),
    {},
    "хранилище не ответило — отметок нет",
  );
  assert.deepEqual(await readAcks({ ADMIN_KV: fakeKv(new Map([[ACKS_KEY, "null"]])) }), {});
});
