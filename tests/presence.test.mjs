// "Tyoma in the admin" (functions/_lib/presence.mjs): page visits and actions mark it, background script requests do not;
// to the worker at most once a minute per isolate; a worker failure does not affect the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isActivity, touchAdmin } from "../functions/_lib/presence.mjs";

const req = (method = "GET", dest = "") =>
  new Request("https://daetotyoma.com/admin/dashboard/", { method, headers: dest ? { "Sec-Fetch-Dest": dest } : {} });

test("что считается присутствием: переход на страницу и действие — да, фоновый fetch и статика — нет", () => {
  assert.equal(isActivity(req("GET", "document")), true, "переход по ссылке");
  assert.equal(isActivity(req("GET")), true, "браузер без Sec-Fetch-Dest — как переход");
  assert.equal(isActivity(req("POST", "empty")), true, "кнопка доски: статус, план, ответ");
  assert.equal(
    isActivity(req("GET", "empty")),
    false,
    "граф на открытой вкладке обновляется сам раз в минуту — это не присутствие",
  );
  for (const dest of ["script", "style", "image", "font"])
    assert.equal(isActivity(req("GET", dest)), false, `статика (${dest})`);
});

test("в воркер уходит один POST /api/team/presence в минуту; сбой воркера не ломает страницу", async () => {
  const calls = [],
    real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init?.method]);
    return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const env = { DASHBOARD_PASSWORD: "p", GO_URL: "https://go.example" };
    const t0 = Date.now() + 10 * 3_600_000; // "now" after any marks from other tests in this isolate
    assert.equal(await touchAdmin(env, req("GET", "script"), t0), false, "статика воркера не будит");
    assert.equal(await touchAdmin(env, req("GET", "document"), t0), true);
    assert.deepEqual(calls, [["https://go.example/api/team/presence", "POST"]]);
    assert.equal(
      await touchAdmin(env, req("POST", "empty"), t0 + 30_000),
      false,
      "в пределах минуты — второго вызова нет",
    );
    assert.equal(await touchAdmin(env, req("GET", "document"), t0 + 61_000), true, "через минуту — снова");
    assert.equal(calls.length, 2);
    globalThis.fetch = async () => {
      throw new Error("воркер недоступен");
    };
    assert.equal(await touchAdmin(env, req("GET", "document"), t0 + 130_000), true, "ошибка воркера проглочена");
  } finally {
    globalThis.fetch = real;
  }
});
