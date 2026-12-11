// Кэш хешевых имён воркера go (workers/go/src/index.mjs → makeHashCache): промах по коду свежего ролика перечитывает фиды сразу,
// но не чаще раза в минуту; полный набор живёт 10 минут; пустой ответ фидов не затирает прошлый. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeHashCache, HASH_TTL_MS, MISS_REFRESH_MS } from "../workers/go/src/index.mjs";

const clock = () => {
  let t = 1_000_000;
  return {
    now: () => t,
    tick: (ms) => {
      t += ms;
    },
  };
};
const loader = (sets) => {
  let i = 0;
  const calls = [];
  return {
    calls,
    load: async (env) => {
      calls.push(env);
      return new Map(sets[Math.min(i++, sets.length - 1)]);
    },
  };
};

test("makeHashCache: промах — одно перечитывание сразу, а не через 10 минут", async () => {
  const c = clock(),
    l = loader([
      [["old1234", "A"]],
      [
        ["old1234", "A"],
        ["new5678", "B"],
      ],
    ]);
  const get = makeHashCache(l.load, c.now);
  assert.equal(await get("env", "old1234"), "A");
  c.tick(MISS_REFRESH_MS);
  assert.equal(await get("env", "new5678"), "B", "свежий ролик находится через минуту, не через десять");
  assert.equal(l.calls.length, 2);
});

test("makeHashCache: второй промах в ту же минуту — без запроса", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]]]);
  const get = makeHashCache(l.load, c.now);
  await get("env", "a234567");
  c.tick(MISS_REFRESH_MS);
  assert.equal(await get("env", "zzzzzzz"), null);
  assert.equal(l.calls.length, 2);
  c.tick(MISS_REFRESH_MS - 1);
  assert.equal(await get("env", "yyyyyyy"), null);
  assert.equal(l.calls.length, 2, "сканер с выдуманными кодами не долбит social");
});

test("makeHashCache: попадание не перечитывает до истечения 10 минут", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]]]);
  const get = makeHashCache(l.load, c.now);
  await get("env", "a234567");
  c.tick(HASH_TTL_MS);
  await get("env", "a234567");
  assert.equal(l.calls.length, 1);
  c.tick(1);
  await get("env", "a234567");
  assert.equal(l.calls.length, 2);
});

test("makeHashCache: пустой ответ фидов не затирает прошлый набор", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]], []]);
  const get = makeHashCache(l.load, c.now);
  await get("env", "a234567");
  c.tick(HASH_TTL_MS + 1);
  assert.equal(await get("env", "a234567"), "A");
});

test("makeHashCache: одновременные промахи — один запрос", async () => {
  const c = clock(),
    l = loader([[["a234567", "A"]]]);
  const get = makeHashCache(l.load, c.now);
  await Promise.all([get("env", "x234567"), get("env", "y234567"), get("env", "a234567")]);
  assert.equal(l.calls.length, 1);
});
