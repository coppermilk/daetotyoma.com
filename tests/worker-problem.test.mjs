// Who answered 429/5xx to a site→worker call: call() on a non-JSON answer records Cloudflare signs (body type,
// cf-mitigated, retry-after, the error code from the body), workerProblem appends them in one parenthesis. Secrets, IPs and cf-ray do not reach the text.
// Code 1015 (the WAF Rate limiting rule) is its own reason: retry after retry-after, without «00:00 UTC» and D1.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { call, workerProblem, LOCK_ERROR } from "../functions/_lib/html.mjs";

const env = { DASHBOARD_PASSWORD: "секрет-пароль-42" };
async function withFetch(status, body, headers, fn) {
  const real = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = init;
    return new Response(body, { status, headers });
  };
  try {
    return await fn(() => sent);
  } finally {
    globalThis.fetch = real;
  }
}

test("429 text/html «error code: 1015» → «не JSON» и «код 1015», без пароля, IP и cf-ray", async () => {
  await withFetch(
    429,
    "<html>error code: 1015 Ray ID: 8f00aa11bb22cc33 · Your IP: 203.0.113.7</html>",
    {
      "content-type": "text/html; charset=UTF-8",
      "cf-mitigated": "challenge",
      "retry-after": "30",
      "cf-ray": "8f00aa11bb22cc33-VIE",
    },
    async (sent) => {
      const r = await call(env, "https://go.example/api/board");
      assert.equal(r.status, 429);
      assert.equal(r.data, null);
      const t = workerProblem(r, "go");
      assert.match(t, /не JSON/);
      assert.match(t, /код 1015/);
      assert.match(t, /text\/html/);
      assert.match(t, /cf-mitigated: challenge/);
      assert.match(t, /retry-after: 30 с/);
      assert.match(t, /не пароль/);
      const auth = sent().headers.Authorization;
      assert.ok(auth && !t.includes(auth), "значение Authorization попало в текст");
      for (const leak of [env.DASHBOARD_PASSWORD, "203.0.113.7", "8f00aa11bb22cc33", "<html", "go.example"])
        assert.ok(!t.includes(leak), `в тексте ${leak}`);
    },
  );
});

test("#315: 429 «error code: 1015» с retry-after 10 → «Rate limiting» и «10 с», без «00:00» и D1", async () => {
  await withFetch(
    429,
    "error code: 1015",
    { "content-type": "text/plain; charset=UTF-8", "retry-after": "10" },
    async () => {
      const r = await call(env, "https://go.example/api/board");
      const t = workerProblem(r, "go");
      assert.match(t, /Rate limiting/);
      assert.match(t, /повтор через 10 с/);
      assert.match(t, /\(не JSON, text\/plain, retry-after: 10 с, код 1015\)/);
      assert.ok(!t.includes("00:00") && !t.includes("D1"), t);
    },
  );
});

test("429 не-JSON без кода 1015 → прежний текст про лимит до 00:00 UTC", async () => {
  await withFetch(429, "", { "content-type": "text/plain" }, async () => {
    const t = workerProblem(await call(env, "https://go.example/api/board"), "go");
    assert.match(t, /00:00 UTC/);
    assert.ok(!t.includes("Rate limiting"));
  });
});

test("429 JSON too many attempts → прежний текст про замок, без скобки", async () => {
  await withFetch(429, JSON.stringify({ error: LOCK_ERROR }), { "content-type": "application/json" }, async () => {
    const r = await call(env, "https://go.example/api/board");
    assert.equal(r.raw, undefined);
    const t = workerProblem(r, "go");
    assert.match(t, /неверных попыток входа/);
    assert.ok(!t.includes("не JSON"));
    assert.ok(!t.includes("Rate limiting") && !t.includes("00:00"));
  });
});

test("пустое тело 503 и мусор в заголовках: тип и «тело пустое», мусор отброшен", async () => {
  await withFetch(
    503,
    "",
    { "content-type": "text/plain", "cf-mitigated": "<script>", "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" },
    async () => {
      const r = await call(env, "https://go.example/api/board");
      const t = workerProblem(r, "go");
      assert.match(t, /\(не JSON, text\/plain, тело пустое\)/);
      assert.ok(!t.includes("script") && !t.includes("GMT"));
    },
  );
});

test("нет связи (status 0) — без скобки", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  try {
    const r = await call(env, "https://go.example/api/board");
    assert.ok(!workerProblem(r, "go").includes("не JSON"));
  } finally {
    globalThis.fetch = real;
  }
});
