// Autopost, stage 1: parsing input, the queue, the copy from Drive to R2, the admin page and registry commands.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseAdd,
  checkFile,
  pushItem,
  sortQueue,
  summary,
  pickerConfig,
  objectKey,
  handleAutopost,
  AUTOPOST_KEY,
  MAX_QUEUE,
} from "../workers/social/src/autopost.mjs";
import { queueView, PUBLISH_CSP } from "../functions/_lib/publish.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { t as phrase } from "../shared/phrases/admin.mjs";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const good = {
  file_id: "1AbCdEfGhIjKlMnOp",
  access_token: "ya29.token",
  networks: ["instagram", "youtube", "youtube"],
  at: "2026-12-04T17:00:00+01:00",
  caption: "  подпись \r\n ",
};

test("parseAdd: Drive id, token, networks without repeats in plan order, ISO time, caption without surrounding spaces", () => {
  const r = parseAdd(good, NOW);
  assert.ok(r.ok);
  assert.deepEqual(r.value, {
    file_id: good.file_id,
    token: "ya29.token",
    networks: ["youtube", "instagram"],
    at: "2026-12-04T16:00:00.000Z",
    caption: "подпись",
    captions: {},
  });
  // a network's own caption: only for the chosen networks, cut to the network's limit (the networks list), empty — the shared one
  const own = parseAdd(
    { ...good, networks: ["x", "youtube"], captions: { x: "я".repeat(400), youtube: "  ", tiktok: "не выбрана" } },
    NOW,
  ).value;
  assert.deepEqual(Object.keys(own.captions), ["x"]);
  assert.equal([...own.captions.x].length, 280, "X — 280 characters");
  assert.deepEqual(
    parseAdd({ ...good, captions: "строка" }, NOW).value.captions,
    {},
    "not an object — as without own captions",
  );
  assert.ok(
    parseAdd({ ...good, networks: "tiktok, x" }, NOW).ok,
    "networks as a comma-separated string — from the form",
  );
  for (const [bad, why] of [
    [{ file_id: "../etc" }, "id"],
    [{ access_token: "" }, "токен"],
    [{ networks: ["myspace"] }, "сеть"],
    [{ networks: [] }, "пусто"],
    [{ at: "завтра" }, "время"],
    [{ at: "2026-11-30T10:00:00Z" }, "прошлое"],
    [{ at: "2028-01-01T00:00:00Z" }, "дальше года"],
  ]) {
    assert.equal(parseAdd({ ...good, ...bad }, NOW).ok, false, why);
  }
});

test("checkFile: only a video with a size and no larger than 1 GB", () => {
  assert.deepEqual(checkFile({ name: "скетч.mp4", mimeType: "video/mp4", size: "1048576" }), {
    ok: true,
    name: "скетч.mp4",
    mime: "video/mp4",
    size: 1048576,
  });
  assert.equal(checkFile({ name: "a.jpg", mimeType: "image/jpeg", size: "10" }).ok, false);
  assert.equal(checkFile({ name: "doc", mimeType: "video/mp4" }).ok, false, "no size — not an uploaded file");
  assert.equal(checkFile({ name: "big", mimeType: "video/mp4", size: String(2 * 1024 ** 3) }).ok, false);
  assert.equal(objectKey("ab12", "мой ролик (1).mp4"), "autopost/ab12/_1_.mp4");
});

test("queue: open ones by time on top, closed ones below; the limit drops old closed ones", () => {
  const it = (id, status, at, updated_at = at) => ({ id, status, at, updated_at });
  const items = [
    it("c", "cancelled", "2026-12-02T00:00:00Z"),
    it("b", "ready", "2026-12-05T00:00:00Z"),
    it("a", "ready", "2026-12-03T00:00:00Z"),
    it("e", "error", "2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z"),
  ];
  assert.deepEqual(
    sortQueue(items).map((x) => x.id),
    ["a", "b", "e", "c"],
  );
  assert.deepEqual(summary(items), {
    counts: { copying: 0, ready: 2, publishing: 0, published: 0, error: 1, cancelled: 1 },
    next_at: "2026-12-03T00:00:00Z",
  });
  const full = Array.from({ length: MAX_QUEUE }, (_, i) =>
    it(`x${i}`, i < 2 ? "cancelled" : "ready", `2026-12-10T00:00:${String(i % 60).padStart(2, "0")}Z`),
  );
  const r = pushItem(full, it("new", "copying", "2026-12-20T00:00:00Z"));
  assert.ok(r.ok && r.items.length === MAX_QUEUE && r.items.some((x) => x.id === "new"));
  const busy = full.map((x) => ({ ...x, status: "ready" }));
  assert.equal(pushItem(busy, it("new", "copying", "2026-12-20T00:00:00Z")).ok, false, "already 200 open — refused");
});

test("pickerConfig: the project number from the client id; no key — not configured and what is wrong", () => {
  assert.deepEqual(
    pickerConfig({ YOUTUBE_CLIENT_ID: "123456-abc.apps.googleusercontent.com", GOOGLE_PICKER_KEY: "k" }),
    {
      configured: true,
      missing: [],
      key: "k",
      client_id: "123456-abc.apps.googleusercontent.com",
      app_id: "123456",
      scope: "https://www.googleapis.com/auth/drive.file",
    },
  );
  const off = pickerConfig({ YOUTUBE_CLIENT_ID: "1-a" });
  assert.equal(off.configured, false);
  assert.deepEqual(off.missing, ["picker_key"]); // keys of what is missing; the page names them (PICKER_PARTS)
});

function fakeEnv() {
  const kv = new Map(),
    r2 = new Map();
  return {
    kv,
    r2,
    env: {
      YOUTUBE_CLIENT_ID: "99-x",
      GOOGLE_PICKER_KEY: "k",
      SOCIAL: {
        get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
        put: async (k, v) => {
          kv.set(k, v);
        },
      },
      AUTOPOST: {
        put: async (k, body, opts) => {
          r2.set(k, { body: await new Response(body).text(), opts });
        },
        delete: async (k) => {
          r2.delete(k);
        },
      },
    },
  };
}
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const post = (body, headers = {}) =>
  new Request("https://social.daetotyoma.com/autopost/x", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test('worker: add copies the file from Drive to R2 and sets "ready", does not keep the token; cancel deletes the file; a foreign site — 403', async () => {
  const { env, kv, r2 } = fakeEnv();
  const calls = [];
  const drive = async (url, init) => {
    calls.push([url, init.headers.Authorization]);
    return url.includes("alt=media")
      ? new Response("VIDEO")
      : Response.json({ name: "скетч.mp4", mimeType: "video/mp4", size: "5" });
  };
  const at = new Date(Date.now() + 86_400_000).toISOString();
  const res = await handleAutopost(env, post({ ...good, at }), "add", null, json, drive);
  const out = await res.json();
  assert.equal(res.status, 201, JSON.stringify(out));
  assert.equal(out.item.status, "ready");
  assert.equal(r2.get(out.item.key).body, "VIDEO");
  assert.ok(calls.every(([, a]) => a === "Bearer ya29.token"));
  assert.ok(!kv.get(AUTOPOST_KEY).includes("ya29"), "the Google token is not written to the queue");
  const q = await (
    await handleAutopost(env, new Request("https://s/autopost/queue.json"), "queue.json", null, json)
  ).json();
  assert.equal(q.counts.ready, 1);
  assert.equal(q.publishing, false);
  assert.equal(q.picker.app_id, "99");
  const c = await handleAutopost(env, post({ id: out.item.id }), "cancel", null, json);
  assert.equal((await c.json()).item.status, "cancelled");
  assert.equal(r2.size, 0);
  assert.equal(
    (await handleAutopost(env, post({ id: "x" }, { "Sec-Fetch-Site": "same-site" }), "cancel", null, json)).status,
    403,
  );
  const notVideo = async (url) =>
    url.includes("alt=media")
      ? new Response("x")
      : Response.json({ name: "a.pdf", mimeType: "application/pdf", size: "1" });
  const bad = await handleAutopost(env, post({ ...good, at }), "add", null, json, notVideo);
  assert.equal(bad.status, 502);
  assert.equal((await bad.json()).item.status, "error");
  const noR2 = await handleAutopost({ ...env, AUTOPOST: undefined }, post({ ...good, at }), "add", null, json, drive);
  assert.equal(noR2.status, 503);
});

test("queue page: a form with fields for the script, the queue escaped, Google allowed only by this page's CSP", () => {
  const html = queueView({
    q: {
      storage: true,
      publishing: false,
      networks: ["youtube", "x"],
      picker: { configured: true, key: "k", client_id: "1-a", app_id: "1", scope: "s" },
      counts: { ready: 1 },
      next_at: "2026-12-04T16:00:00Z",
      items: [
        {
          id: "ab",
          status: "ready",
          name: "<b>x</b>.mp4",
          size: 5 * 1024 ** 2,
          at: "2026-12-04T16:00:00Z",
          networks: ["youtube"],
          caption: "привет",
        },
      ],
    },
    now: NOW,
  });
  assert.ok(
    html.includes('id="ap"') &&
      html.includes('name="file_id"') &&
      html.includes('name="access_token"') &&
      html.includes('data-app="1"'),
  );
  assert.ok(
    html.includes('<script src="/admin/autopost.js" defer></script>') &&
      !/<script>(?!<)/.test(html) &&
      !/\son[a-z]+="/.test(html),
    "the script only as an external file, no handlers in attributes",
  );
  assert.ok(html.includes("&lt;b&gt;x&lt;/b&gt;.mp4") && html.includes('action="/admin/autopost/cancel"'));
  assert.ok(
    html.includes('<a href="/admin/content/plan/" data-i="content" class="cur" aria-current="page">Контент</a>') &&
      html.includes('<a href="/admin/content/queue/" class="cur" aria-current="page">Очередь</a>'),
    'the page is "Queue" of the "Content" section, address /admin/content/queue/',
  );
  assert.ok(
    !html.includes("/admin/publish/") && !html.includes(">Публикации</a>"),
    'the old "Publications" section and its addresses are not in the markup',
  );
  assert.ok(
    !html.includes('type="datetime-local"') &&
      html.includes('placeholder="ДД.ММ.ГГГГ ЧЧ:ММ"') &&
      html.includes(phrase("publish.viennaTime")),
    "time as DD.MM.YYYY HH:MM Vienna time, not in the browser's format",
  );
  const off = queueView({
    q: { storage: false, picker: { configured: false, missing: ["picker_key"] }, items: [] },
    now: NOW,
  });
  assert.ok(
    off.includes(phrase("publish.noStorage")) &&
      off.includes(phrase("publish.pickerKey")) &&
      off.includes(" disabled>Выбрать на Диске"),
  );
  assert.ok(
    /<details class="dev">[^]*docs\/SECRETS\.md/.test(off) && !/<p class="(lead|msg)">[^<]*docs\//.test(off),
    'file paths only in the collapsed "For developers"',
  );
  assert.equal(
    off.split('<details class="dev">').length - 1,
    1,
    'one developer hint, in the page header: warnings have no "For developers" of their own',
  );
  assert.ok(
    /<details class="dev">[^]*?привязка R2 <code>AUTOPOST<\/code> воркера social \(<code>docs\/DEPLOY\.md<\/code>\); ключи Google Picker — <code>docs\/SECRETS\.md<\/code>\.[^]*?<\/details>/.test(
      off,
    ) && off.indexOf("docs/DEPLOY.md") < off.indexOf(phrase("publish.noStorage")),
  );
  assert.match(PUBLISH_CSP, /script-src 'self' https:\/\/apis\.google\.com https:\/\/accounts\.google\.com;/);
});

test("registry: the queue is a read, adding and removing are Tyoma only (scope admin)", async () => {
  const by = Object.fromEntries(COMMANDS.map((c) => [c.name, c]));
  assert.equal(by.autopost_queue.scope, "read");
  assert.equal(by.autopost_add.scope, "admin");
  assert.equal(by.autopost_cancel.scope, "admin");
  const r = await by.autopost_add.run({ role: { kind: "worker" } }, good);
  assert.equal(r.ok, false);
});
