// Errors of commands are { code, params }; the phrase is assembled at the edge (functions/_lib/commands/errors.mjs). This guards
// the contract and works as a ratchet: the number of failures that still carry only a phrase may only go down. Run: npm test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { run, COMMANDS } from "../functions/_lib/commands.mjs";
import {
  ERRORS,
  FREE_TEXT,
  WORKER_REFUSED,
  problem,
  workerFailed,
  workerRefused,
  coded,
} from "../functions/_lib/commands/errors.mjs";
import { fromGo, fromSocial, NO_ROLE, REVIEW_ONLY } from "../functions/_lib/commands/core.mjs";
import {
  workerProblem,
  workerProblemCode,
  WORKER_PROBLEM_CODES,
  GO_NAME,
  SOCIAL_NAME,
} from "../functions/_lib/html.mjs";
import { NO_STORAGE } from "../functions/_lib/plan.mjs";
import { refusalPhrase } from "../shared/phrases/refusals.mjs";

const DIR = new URL("../functions/_lib/commands/", import.meta.url);
const sources = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith(".mjs"))
  .map((f) => [f, fs.readFileSync(new URL(f, DIR), "utf8")]);

/** Сколько отказов в командах ещё несут только фразу (fail("…")). Число можно только уменьшать: новая ошибка — код в ERRORS и
 *  problem(код, параметры); перевели старую — уменьшите число здесь. */
const FREE_TEXT_CEILING = 119;

test("храповик: отказов без кода в командах не становится больше", () => {
  // errors.mjs только рассказывает про fail("…") в комментарии; объявление fail в core.mjs под образец не подходит
  const count = sources.reduce(
    (n, [f, src]) => n + (f === "errors.mjs" ? 0 : (src.match(/\bfail\(/g) || []).length),
    0,
  );
  assert.ok(
    count <= FREE_TEXT_CEILING,
    `fail("…") стало ${count} (было ${FREE_TEXT_CEILING}): новая ошибка — problem(код, параметры) и строка в ERRORS`,
  );
  assert.equal(count, FREE_TEXT_CEILING, `стало меньше (${count}) — уменьшите FREE_TEXT_CEILING в этом тесте`);
});

test("каждый код, который называют команды, есть в словаре; у каждого кода словаря есть фраза", () => {
  const used = new Set(sources.flatMap(([, src]) => [...src.matchAll(/\bproblem\("([a-z_]+)"/g)].map((m) => m[1])));
  for (const code of used) assert.ok(code in ERRORS, `problem("${code}") — такого кода нет в ERRORS`);
  const sample = { name: "x", title: "Команда", message: "boom" };
  for (const [code, phrase] of Object.entries(ERRORS)) {
    assert.match(code, /^[a-z][a-z0-9_]*$/, `код ${code}: строчные латинские буквы, цифры, подчёркивание`);
    const s = phrase(sample);
    assert.ok(typeof s === "string" && s.length > 3 && !s.includes("undefined"), `${code}: фраза собирается`);
  }
  for (const code of [...WORKER_PROBLEM_CODES, WORKER_REFUSED, FREE_TEXT])
    assert.ok(!(code in ERRORS), `${code} — служебный код, в словаре фраз его нет`);
});

test("фразы общих отказов те же, что были: словарь — их единственное место", () => {
  assert.equal(problem("no_role").error, NO_ROLE);
  assert.equal(problem("review_only").error, REVIEW_ONLY);
  assert.equal(problem("archive_only").error, refusalPhrase("org.archive_denied"));
  assert.match(problem("archive_only").error, /^В архив убирает и возвращает руководство/);
  assert.equal(problem("no_storage").error, NO_STORAGE);
  assert.deepEqual(problem("no_role"), { ok: false, code: "no_role", params: {}, error: NO_ROLE, data: null });
});

test("воркер не ответил как надо: код причины, фраза прежняя; отказ воркера своими словами — worker_refused", () => {
  const cases = [
    [{ ok: false, status: 401, data: null }, "worker_auth"],
    [{ ok: false, status: 429, data: { error: "too many attempts" } }, "worker_locked"],
    [{ ok: false, status: 429, data: null, raw: { code: "1015", retryAfter: "10" } }, "worker_rate_limited"],
    [{ ok: false, status: 429, data: null }, "worker_platform_limit"],
    [{ ok: false, status: 500, data: null }, "worker_crashed"],
    [{ ok: false, status: 503, data: { error: "не настроен" } }, "worker_unconfigured"],
    [{ ok: false, status: 404, data: { error: "not found" } }, "worker_stale"],
    [{ ok: false, status: 0, error: "нет связи", data: null }, "worker_unreachable"],
  ];
  assert.deepEqual(cases.map(([, code]) => code).sort(), [...WORKER_PROBLEM_CODES].sort(), "проверены все причины");
  for (const [r, code] of cases) {
    assert.equal(workerProblemCode(r), code);
    const f = workerFailed("go", r);
    assert.equal(f.code, code);
    assert.equal(f.error, workerProblem(r, GO_NAME), "фраза — та же, что у workerProblem");
    assert.deepEqual(f.params, { worker: "go", status: r.status });
  }
  // правило доски: воркер ответил 400 со своим текстом — команда отдаёт его как есть
  const refused = fromGo({ ok: false, status: 400, data: { error: "Задача без срока" } });
  assert.deepEqual(
    { code: refused.code, error: refused.error, params: refused.params },
    {
      code: WORKER_REFUSED,
      error: "Задача без срока",
      params: { worker: "go", status: 400, message: "Задача без срока" },
    },
  );
  assert.equal(workerRefused("go", { status: 409, data: { error: "занято" } }).error, "занято");
  // а 401 и лимиты — причина, даже если в теле есть текст
  assert.equal(fromGo({ ok: false, status: 401, data: { error: "unauthorized" } }).code, "worker_auth");
  const social = fromSocial({ ok: false, status: 500, data: null });
  assert.equal(social.code, "worker_crashed");
  assert.equal(social.error, workerProblem({ ok: false, status: 500, data: null }, SOCIAL_NAME));
  assert.deepEqual(fromGo({ ok: true, status: 200, data: { a: 1 } }), { ok: true, data: { a: 1 } });
});

test("run(): у отказа всегда есть code и params; у успеха их нет", async () => {
  const ctx = { env: {}, role: null, callGo: async () => ({ ok: false, status: 401, data: null }) };
  const unknown = await run("no_such_command", ctx);
  assert.deepEqual(
    { ok: unknown.ok, code: unknown.code, params: unknown.params, error: unknown.error },
    { ok: false, code: "unknown_command", params: { name: "no_such_command" }, error: "Нет команды no_such_command" },
  );
  const noRole = await run("board_post", ctx, { text: "привет" });
  assert.equal(noRole.code, "no_role");
  assert.equal(noRole.error, NO_ROLE);
  assert.equal(noRole.summary, NO_ROLE, "summary отказа — его фраза, как раньше");
  // команда, которая упала исключением: код crashed, фраза «Название: сообщение»
  const boom = COMMANDS.find((c) => c.name === "board");
  const crashed = await run("board", {
    env: {},
    role: { id: "x" },
    callGo: () => {
      throw new Error("сеть");
    },
  });
  assert.equal(crashed.code, "crashed");
  assert.equal(crashed.error, `${boom.title}: сеть`);
  assert.deepEqual(crashed.params, { title: boom.title, message: "сеть" });
  // отказ, у которого пока только фраза
  assert.deepEqual(coded({ ok: false, error: "что-то", data: null }), {
    ok: false,
    error: "что-то",
    data: null,
    code: FREE_TEXT,
    params: {},
  });
  assert.deepEqual(coded({ ok: true, data: 1 }), { ok: true, data: 1 });
});
