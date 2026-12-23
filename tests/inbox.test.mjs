// The shared NAS → site channel: the go worker's inbox (workers/go/src/inbox.mjs), sign-in by key on Pages
// (PUT /admin/versions/<project>/<kind>, the inbox_report command) and the channel editor's result from the inbox (the tgedit command);
// IFTTT events: an email (mail-in) and a new video (video-new) with their own key.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateMessage, handleInbox, INBOX_KINDS, BODY_LIMIT } from "../workers/go/src/inbox.mjs";
import { mergeReportHistory, readReports, REPORT_KIND } from "../shared/tgedit.mjs";
import { refuse } from "../shared/refusal.mjs";
import INBOX_PHRASES from "../shared/phrases/ru/refusals/inbox.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";
const { migratedEnv } = sqlite ? await import("./setup/d1.mjs") : {};

const KEY = "k".repeat(32);
const IFTTT = "i".repeat(32);
const REPORT = {
  v: 1,
  generated_at: "2026-11-26T14:25:00Z",
  packages: [{ id: "576-viewer-pin", mode: "on", at: "2026-11-26T11:46:00Z", items: [[0, "pin_new", "applied"]] }],
};

/** Pages and the go worker in one process: functions' fetch goes straight to handleInbox / versions on the test database. */
async function stack() {
  const env = await migratedEnv();
  const { handleVersions } = await import("../workers/go/src/versions.mjs");
  const go = async (req) => {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[1] === "inbox") return handleInbox(req, env, url, parts);
    if (parts[1] === "versions") return handleVersions(req, env, url, parts);
    return new Response('{"error":"not found"}', { status: 404 });
  };
  const kv = () => {
    const m = new Map();
    return {
      get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null),
      put: async (k, v) => {
        m.set(k, v);
      },
    };
  };
  const assets = {
    fetch: async (u) =>
      new URL(u).pathname === "/tgedit.json"
        ? Response.json({
            version: 1,
            rules: {},
            packages: [
              {
                id: "576-viewer-pin",
                author: "site-lead",
                why: "закреп",
                edits: [{ post: 0, action: "pin_new", new: "привет" }],
              },
            ],
          })
        : new Response("", { status: 404 }),
  };
  const pages = {
    VERSIONS_KEY: KEY,
    IFTTT_KEY: IFTTT,
    DASHBOARD_PASSWORD: "p".repeat(24),
    ADMIN_KV: kv(),
    GO_URL: "https://go.test",
    ASSETS: assets,
  };
  return { env, pages, go };
}

async function withGo(go, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => go(new Request(input, init));
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

const put = (onRequest, pages, path, body, headers = { "X-Board-Key": KEY }) =>
  onRequest({
    request: new Request(`https://daetotyoma.com/admin/versions/${path}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    env: pages,
  });

test("parsing: an allowed kind passes, an unknown one — 422, a body without v:1 or over the limit — a refusal with a reason", () => {
  const okMsg = validateMessage(
    { host: "nas-ds", sent_at: "2026-11-26T15:00:00+01:00", body: REPORT },
    "Minion2-NAS",
    REPORT_KIND,
  );
  assert.equal(okMsg.ok, true);
  assert.deepEqual(
    [okMsg.message.project, okMsg.message.sent_at, JSON.parse(okMsg.message.body)],
    ["minion2-nas", "2026-11-26T14:00:00.000Z", REPORT],
  );
  assert.equal(validateMessage({ body: REPORT }, "minion2-nas", "emoji-catalog").status, 422);
  assert.equal(validateMessage({ body: REPORT }, "minion2-nas", "Плохой вид").status, 400);
  // a refusal is a code and params (shared/refusal.mjs); the site builds the phrase from them
  const noVersion = validateMessage({ body: { generated_at: "x" } }, "minion2-nas", REPORT_KIND);
  assert.deepEqual([noVersion.error, noVersion.params], ["inbox.version_invalid", { version: 1 }]);
  assert.equal(validateMessage({ body: [REPORT] }, "minion2-nas", REPORT_KIND).error, "inbox.body_required");
  assert.equal(
    validateMessage({ body: { v: 1, pad: "x".repeat(BODY_LIMIT) } }, "minion2-nas", REPORT_KIND).status,
    413,
  );
  assert.ok(INBOX_KINDS[REPORT_KIND], "the channel editor's report is an allowed kind");
});

test(
  "outside entry: no key — 401, an unknown kind — 422 to the sender and a line in the worker log",
  { skip },
  async () => {
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { pages, go } = await stack();
    const warned = [];
    const warn = console.warn;
    console.warn = (m) => warned.push(String(m));
    try {
      await withGo(go, async () => {
        assert.equal((await put(onRequest, pages, `minion2-nas/${REPORT_KIND}`, { body: REPORT }, {})).status, 401);
        assert.equal(
          (await put(onRequest, pages, `minion2-nas/${REPORT_KIND}`, { body: REPORT }, { "X-Board-Key": "wrong" }))
            .status,
          401,
        );
        const res = await put(onRequest, pages, "minion2-nas/emoji-catalog", { body: { v: 1 } });
        assert.equal(res.status, 422);
        assert.match((await res.json()).error, /emoji-catalog/);
      });
    } finally {
      console.warn = warn;
    }
    assert.ok(
      warned.some((m) => /inbox: отвергнут вид emoji-catalog/.test(m)),
      warned.join("\n"),
    );
  },
);

test(
  "a new message kind passes NAS → site as one line in INBOX_KINDS — without touching routes, commands or conf",
  { skip },
  async () => {
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { pages, go } = await stack();
    INBOX_KINDS["emoji-catalog"] = { about: "каталог премиум-эмодзи", history: 3 };
    try {
      await withGo(go, async () => {
        for (let n = 1; n <= 5; n++)
          assert.equal(
            (await put(onRequest, pages, "minion2-nas/emoji-catalog", { host: "nas-ds", body: { v: 1, n } })).status,
            201,
          );
        const { run, context } = await import("../functions/_lib/commands.mjs");
        const ctx = context(pages, new Request("https://daetotyoma.com/admin/api/inbox"));
        const hist = await run("inbox", ctx, { kind: "emoji-catalog", limit: 50 });
        assert.deepEqual(
          hist.data.history.map((m) => m.body.n),
          [5, 4, 3],
          "the last history entries are kept, newest on top",
        );
        assert.equal(hist.data.history[0].host, "nas-ds");
        const all = await run("inbox", ctx);
        assert.equal(all.data.kinds.find((k) => k.kind === "emoji-catalog").latest.body.n, 5);
        assert.equal(all.data.kinds.find((k) => k.kind === REPORT_KIND).latest, null);
        // what a kind is about: the worker gives a code, the edge the line it was before the codes
        assert.deepEqual(INBOX_KINDS[REPORT_KIND].about, refuse("inbox.about_tgedit_report"));
        const report = all.data.kinds.find((k) => k.kind === REPORT_KIND);
        assert.equal(report.about_code, "inbox.about_tgedit_report");
        assert.equal(report.about, INBOX_PHRASES.about_tgedit_report);
        assert.equal(all.data.kinds.find((k) => k.kind === "emoji-catalog").about, "каталог премиум-эмодзи");
      });
    } finally {
      delete INBOX_KINDS["emoji-catalog"];
    }
  },
);

test(
  "tgedit: a report from the inbox removes the done package from the feed, as the report from version reports did",
  { skip },
  async () => {
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { pages, go } = await stack();
    await withGo(go, async () => {
      const { run, context } = await import("../functions/_lib/commands.mjs");
      const ctx = context(pages, new Request("https://daetotyoma.com/admin/api/tgedit"));
      assert.equal(
        (await run("tgedit", ctx)).data.feed.packages.length,
        1,
        "no report yet — the package is in the feed",
      );
      assert.equal((await put(onRequest, pages, `minion2-nas/${REPORT_KIND}`, { body: REPORT })).status, 201);
      const t = (await run("tgedit", ctx)).data;
      assert.equal(t.feed.packages.length, 0);
      assert.deepEqual(
        t.archive.map((a) => [a.package, a.action]),
        [["576-viewer-pin", "pin_new"]],
      );
      assert.ok(t.reported_at);
    });
  },
);

test("two report histories merge by time: the fresh report from either channel wins", () => {
  const older = {
    reported_at: "2026-11-26T10:00:00Z",
    details: { v: 1, packages: [{ id: "1-a", mode: "dry", items: [] }] },
  };
  const newer = {
    received_at: "2026-11-26T12:00:00Z",
    body: { v: 1, packages: [{ id: "1-a", mode: "on", items: [] }] },
  };
  const merged = mergeReportHistory([older], [newer]);
  assert.deepEqual(
    merged.map((r) => r.reported_at),
    ["2026-11-26T12:00:00Z", "2026-11-26T10:00:00Z"],
  );
  assert.equal(readReports(merged).packages.get("1-a").mode, "on");
  assert.equal(readReports(mergeReportHistory([], [])).reported_at, null);
});

test(
  "tgedit: a worker without /api/inbox (the window between deploys) does not break the command — the report comes from version reports",
  { skip },
  async () => {
    const { pages, go } = await stack();
    const noInbox = async (req) =>
      new URL(req.url).pathname.startsWith("/api/inbox")
        ? new Response('{"error":"not found"}', { status: 404 })
        : go(req);
    await withGo(noInbox, async () => {
      const { run, context } = await import("../functions/_lib/commands.mjs");
      const t = await run("tgedit", context(pages, new Request("https://daetotyoma.com/admin/api/tgedit")));
      assert.equal(t.ok, true, t.error);
      assert.equal(t.data.feed.packages.length, 1);
    });
  },
);

// ---------- IFTTT (№184) ----------
const ifttt = (onRequest, pages, kind, body, headers = { "X-Board-Key": IFTTT }, waitUntil) =>
  onRequest({
    request: new Request(`https://daetotyoma.com/admin/versions/ifttt/${kind}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ body }),
    }),
    env: pages,
    waitUntil,
  });

test(
  "IFTTT: a letter with the key — 201, and the database keeps only the domain, without address, name, subject and text",
  { skip },
  async () => {
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { env, pages, go } = await stack();
    await withGo(go, async () => {
      const res = await ifttt(onRequest, pages, "mail-in", {
        v: 1,
        from: '"Анна Бренд" <anna.k@Brand-Agency.co.uk>',
        subject: "Коллаборация",
        body: "текст письма",
      });
      assert.equal(res.status, 201);
      const { run, context } = await import("../functions/_lib/commands.mjs");
      const hist = (
        await run("inbox", context(pages, new Request("https://daetotyoma.com/admin/api/inbox")), { kind: "mail-in" })
      ).data.history;
      assert.deepEqual(
        hist.map((m) => m.body),
        [{ v: 1, domain: "brand-agency.co.uk" }],
      );
    });
    const raw = JSON.stringify((await env.DB.prepare("SELECT * FROM inbox").all()).results);
    assert.doesNotMatch(
      raw,
      /anna|Анна|Коллаборация|текст письма/,
      "address, name, subject and text do not get into the database",
    );
  },
);

test(
  "IFTTT: no key or the key in the address — 401, the IFTTT key on another kind and on a version report — refused, the NAS key on an IFTTT kind — 422",
  { skip },
  async () => {
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { pages, go } = await stack();
    const warn = console.warn;
    console.warn = () => {};
    try {
      await withGo(go, async () => {
        const mail = { v: 1, from: "a@b.com" };
        assert.equal((await ifttt(onRequest, pages, "mail-in", mail, {})).status, 401);
        const inQuery = await onRequest({
          request: new Request(`https://daetotyoma.com/admin/versions/ifttt/mail-in?key=${IFTTT}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body: mail }),
          }),
          env: pages,
        });
        assert.equal(inQuery.status, 401, "the key goes only in the header");
        assert.equal(
          (await ifttt(onRequest, pages, REPORT_KIND, REPORT)).status,
          422,
          "the IFTTT key does not write the channel editor's report",
        );
        assert.equal(
          (await ifttt(onRequest, pages, "mail-in", mail, { "X-Board-Key": KEY })).status,
          422,
          "the NAS key does not write letters",
        );
        const version = await onRequest({
          request: new Request("https://daetotyoma.com/admin/versions/minion2-nas", {
            method: "PUT",
            headers: { "Content-Type": "application/json", "X-Board-Key": IFTTT },
            body: '{"event":"deploy"}',
          }),
          env: pages,
        });
        assert.equal(version.status, 401, "the IFTTT key does not write version reports");
        const { run, context } = await import("../functions/_lib/commands.mjs");
        const asRole = await run(
          "inbox_report",
          context(pages, new Request("https://daetotyoma.com/mcp"), { actor: "mcp" }),
          { project: "ifttt", kind: "mail-in", body: mail, sender: "ifttt" },
        );
        assert.equal(asRole.data.code, 422, "a role token does not write a letter, even calling itself ifttt");
      });
    } finally {
      console.warn = warn;
    }
  },
);

test(
  "IFTTT: a letter without an address — 400, a body over 2000 characters — 413, over 30 letters an hour — 429",
  { skip },
  async () => {
    assert.equal(validateMessage({ body: { v: 1, from: "без собаки" } }, "ifttt", "mail-in", "ifttt").status, 400);
    assert.equal(
      validateMessage({ body: { v: 1, from: "a@b.com", pad: "x".repeat(2000) } }, "ifttt", "mail-in", "ifttt").status,
      413,
    );
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { pages, go } = await stack();
    await withGo(go, async () => {
      for (let n = 0; n < INBOX_KINDS["mail-in"].perHour; n++)
        assert.equal((await ifttt(onRequest, pages, "mail-in", { v: 1, from: `x${n}@b.com` })).status, 201);
      assert.equal((await ifttt(onRequest, pages, "mail-in", { v: 1, from: "y@b.com" })).status, 429);
    });
  },
);

test(
  "IFTTT: a new video — a rebuild of its network in the background; a second one of the same network within 10 minutes — without it, of another network — with it",
  { skip },
  async () => {
    const { onRequest } = await import("../functions/admin/[[path]].js");
    const { pages, go } = await stack();
    pages.SOCIAL_URL = "https://social.test";
    const refreshed = [],
      background = [];
    const both = async (req) => {
      if (new URL(req.url).host !== "social.test") return go(req);
      refreshed.push((await req.formData()).get("platform"));
      return Response.json({ ok: true, message: "ок" });
    };
    await withGo(both, async () => {
      const send = async (network) => {
        const res = await ifttt(onRequest, pages, "video-new", { v: 1, network }, undefined, (p) => background.push(p));
        assert.equal(res.status, 201);
        return (await res.json()).message.refresh;
      };
      assert.deepEqual([await send("YouTube"), await send("youtube"), await send("instagram")], [true, false, true]);
      await Promise.all(background);
      assert.equal(validateMessage({ body: { v: 1, network: "vk" } }, "ifttt", "video-new", "ifttt").status, 400);
    });
    assert.deepEqual(refreshed, ["youtube", "instagram"]);
  },
);

test(
  "IFTTT: no more than 12 rebuilds a day for new videos — even with different networks and a leaked key",
  { skip },
  async () => {
    const { env } = await stack();
    const { recordMessage } = await import("../workers/go/src/inbox.mjs");
    const { perDay } = INBOX_KINDS["video-new"].refresh;
    const old = new Date(Date.now() - 20 * 60_000).toISOString(); // older than 10 minutes: the network lock no longer holds
    for (let n = 0; n < perDay; n++)
      await env.DB.prepare("INSERT INTO inbox (kind, project, body, received_at) VALUES ('video-new', 'ifttt', ?1, ?2)")
        .bind(JSON.stringify({ v: 1, network: "tiktok", refresh: true }), old)
        .run();
    const m = validateMessage({ body: { v: 1, network: "youtube" } }, "ifttt", "video-new", "ifttt").message;
    assert.equal((await recordMessage(env, m)).refresh, false);
  },
);

test("letters for a period: counted by received_at, domains by count, counted_since is the oldest in the history", async () => {
  const { mailCount } = await import("../functions/_lib/commands.mjs");
  const now = Date.parse("2026-11-26T12:00:00Z");
  const h = [
    ["2026-11-26T10:00:00Z", "gmail.com"],
    ["2026-11-22T10:00:00Z", "brand.com"],
    ["2026-11-20T10:00:00Z", "gmail.com"],
    ["2026-11-10T10:00:00Z", "old.com"],
  ].map(([received_at, domain]) => ({ received_at, body: { v: 1, domain } }));
  assert.deepEqual(mailCount(h, 7, now), {
    source: "IFTTT",
    letters: 3,
    by_domain: { "gmail.com": 2, "brand.com": 1 },
    counted_since: "2026-11-10T10:00:00Z",
  });
  assert.equal(mailCount([], 7, now).counted_since, null);
});
