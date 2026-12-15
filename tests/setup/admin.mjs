// A shared helper for admin tests: the router with a fake go worker (a task thread and notes are found, the rest — an empty answer),
// password sign-in and KV storage in memory. Lives apart from tests/admin-routes.test.mjs so importing it does not rerun those tests.
export const PASSWORD = "p".repeat(24);
export const auth = { authorization: `Basic ${Buffer.from(`tema:${PASSWORD}`).toString("base64")}` };
export const NOTE = {
  id: 1255,
  board: "admin",
  kind: "task",
  status: "open",
  parent_id: null,
  author: "админ",
  role: "admin",
  human: true,
  text: "ЧТО: проверить маршрут",
  tags: [],
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  ups: 0,
  downs: 0,
  score: 0,
  replies: 0,
  task_no: 390,
  assignee: "admin",
  due: "2026-12-05",
  expect: "маршрут открывается",
  level: "week",
  returns: 0,
  archived: false,
  related: [],
};

/** The admin router with a fake go worker: a task thread and notes are found, the rest — an empty answer. */
export async function withAdmin(fn, { kv = new Map() } = {}) {
  const { onRequest } = await import("../../functions/admin/[[path]].js");
  const real = globalThis.fetch,
    calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(typeof input === "string" ? input : input.url);
    calls.push({
      method: init.method || "GET",
      path: u.pathname,
      query: u.searchParams,
      body: typeof init.body === "string" ? init.body : null,
    });
    if (/^\/api\/board\/(task\/390|1255)$/.test(u.pathname))
      return Response.json({ note: NOTE, replies: [], refs: {} });
    if (/^\/api\/board\/(task\/)?\d+$/.test(u.pathname)) return Response.json({ error: "not found" }, { status: 404 });
    if (u.pathname === "/api/versions" && (init.method === "PUT" || init.method === "POST"))
      return Response.json({ ok: true, id: 1 }, { status: 201 });
    return Response.json({});
  };
  const env = {
    DASHBOARD_PASSWORD: PASSWORD,
    VERSIONS_KEY: "k".repeat(32),
    GO_URL: "https://go.test",
    SOCIAL_URL: "https://social.test",
    ADMIN_KV: {
      get: async (k, type) => (kv.has(k) ? (type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => {
        kv.set(k, v);
      },
    },
    ASSETS: {
      fetch: async (req) =>
        new Response(/\.json$/.test(new URL(req.url).pathname) ? "{}" : "// файл сборки", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    },
  };
  const hit = (path, init = {}) =>
    onRequest({
      request: new Request(`https://daetotyoma.com${path}`, {
        ...init,
        headers: { accept: "text/html", "sec-fetch-site": "same-origin", ...auth, ...(init.headers || {}) },
      }),
      env,
    });
  try {
    return await fn({ hit, calls, env, kv });
  } finally {
    globalThis.fetch = real;
  }
}
