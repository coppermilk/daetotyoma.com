// Autopost, publishing to networks: the queue engine, YouTube, Instagram, Facebook, Threads,
// video length, serving the file to networks, the slot of a published video, the admin block. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  publishDue,
  fileResponse,
  mp4Duration,
  captionFor,
  youtubeTitle,
  settle,
  PUBLISHERS,
  MAX_TRIES,
  LOCK_KEY,
  YT_UPLOAD_SCOPE,
} from "../workers/social/src/publish.mjs";
import {
  queueView as workerQueueView,
  handleAutopost,
  parseSettings,
  withDefaults,
  readQueue,
  readSettings,
  patchItem,
  AUTOPOST_KEY,
  SETTINGS_KEY,
} from "../workers/social/src/autopost.mjs";
import { planSlots, DEFAULT_SCHEDULE } from "../shared/slots.mjs";
import { NETWORK, PUBLISH_IDS } from "../shared/networks.mjs";
import { queueView, publications } from "../functions/_lib/publish.mjs";
import { connectionsBody } from "../functions/_lib/connections.mjs";
import { loginUrl } from "../shared/connections.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";

const NOW = Date.parse("2026-12-03T16:00:30Z"); // Thursday, 17:00 Vienna time — the start of a slot
const AT = "2026-12-03T16:00:00.000Z";
const bytes = (...parts) => Uint8Array.from(parts.flat());
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, body) => [...u32(8 + body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body];
/** A small MP4: ftyp, mdat, moov with mvhd — length in seconds at timescale 1000; v1 — 64-bit fields. */
function mp4(seconds, { v1 = false } = {}) {
  const ms = Math.round(seconds * 1000);
  const mvhd = v1
    ? [1, 0, 0, 0, ...Array(16).fill(0), ...u32(1000), ...u32(0), ...u32(ms)]
    : [0, 0, 0, 0, ...Array(8).fill(0), ...u32(1000), ...u32(ms)];
  return bytes(box("ftyp", [105, 115, 111, 109]), box("mdat", Array(40).fill(7)), box("moov", box("mvhd", mvhd)));
}
const reader = (data) => async (offset, length) => data.slice(offset, offset + length);

function fakeEnv({ file = mp4(42), settings = { publish: true }, items = [] } = {}) {
  const kv = new Map(),
    r2 = new Map();
  const env = {
    SOCIAL: {
      get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => {
        kv.set(k, v);
      },
      delete: async (k) => {
        kv.delete(k);
      },
    },
    AUTOPOST: {
      put: async (k, body) => {
        r2.set(k, new Uint8Array(await new Response(body).arrayBuffer()));
      },
      delete: async (k) => {
        r2.delete(k);
      },
      get: async (k, opts) => {
        if (!r2.has(k)) return null;
        const all = r2.get(k),
          part = opts?.range ? all.slice(opts.range.offset, opts.range.offset + opts.range.length) : all;
        return {
          size: all.length,
          httpMetadata: { contentType: "video/mp4" },
          body: new Response(part).body,
          arrayBuffer: async () => part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
        };
      },
    },
  };
  kv.set(SETTINGS_KEY, JSON.stringify({ days: [1, 4], from: "17:00", to: "19:00", ...settings }));
  for (const x of items) r2.set(x.key, file);
  kv.set(AUTOPOST_KEY, JSON.stringify(items.map((x) => ({ size: file.length, ...x }))));
  return { env, kv, r2, queue: () => JSON.parse(kv.get(AUTOPOST_KEY)) };
}
const ready = (id, networks, extra = {}) => ({
  id,
  status: "ready",
  source: "drive",
  at: AT,
  networks,
  caption: "Продаю чёрный пиджак. Почти не ношенный #новости #скетч",
  captions: {},
  name: `${id}.mp4`,
  key: `autopost/${id}/${id}.mp4`,
  ...extra,
});

/** Run the engine with fake networks: routes — [[address check, answer(url, init)]], the first match answers. */
function run(ctx, routes, { now = NOW, access = {}, failPatchAt = 0 } = {}) {
  let patches = 0;
  const calls = [],
    logs = [];
  let clock = now;
  const fetchImpl = async (url, init = {}) => {
    calls.push([String(url), init]);
    const hit = routes.find(([match]) =>
      typeof match === "string" ? String(url).includes(match) : match(String(url), init),
    );
    if (!hit) throw new Error(`нет ответа для ${url}`);
    return hit[1](String(url), init);
  };
  const deps = {
    read: () => readQueue(ctx.env),
    patch: (id, patch) => {
      if (failPatchAt && ++patches === failPatchAt) throw new Error("KV: сбой записи");
      return patchItem(ctx.env, id, patch);
    },
    settings: () => readSettings(ctx.env),
    fileUrl: (item) => `https://social.example/autopost/file/${item.id}/${item.file_token}`,
    access: {
      google: async () => ({ token: "ya29.yt", scope: `x ${YT_UPLOAD_SCOPE}` }),
      instagram: async () => ({
        user_id: "1784",
        auth: { access_token: "IGT", appsecret_proof: "p" },
        scopes: ["instagram_basic", "instagram_content_publish"],
      }),
      facebook: async () => ({ id: "555", token: "PAGE", auth: { access_token: "PAGE", appsecret_proof: "pp" } }),
      threads: async () => ({ user_id: "2468", token: "THT" }),
      ...access,
    },
    fetchImpl,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: async (out) => {
      logs.push(out);
    },
  };
  return publishDue(ctx.env, deps).then((out) => ({ out, calls, logs }));
}
const YT_OK = [
  ["uploadType=resumable", () => new Response("{}", { headers: { location: "https://upload.example/session-1" } })],
  ["upload.example/session-1", () => Response.json({ id: "YT123" })],
];
const body = (init) => Object.fromEntries(new URLSearchParams(init.body));

test("длина MP4: mvhd версии 0 и 1, moov после mdat; не MP4 и оборванный файл — null", async () => {
  assert.equal(await mp4Duration(reader(mp4(95.5)), mp4(95.5).length), 95.5);
  assert.equal(await mp4Duration(reader(mp4(61, { v1: true })), mp4(61, { v1: true }).length), 61);
  const webm = bytes([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(await mp4Duration(reader(webm), webm.length), null);
  const cut = mp4(30).slice(0, 70);
  assert.equal(await mp4Duration(reader(cut), cut.length), null);
  assert.equal(await mp4Duration(reader(new Uint8Array(0)), 0), null);
});

test("подпись и заголовок: своя подпись сети сильнее общей, предел сети; заголовок YouTube — первая строка, без <>, до 100 знаков", () => {
  const item = { caption: "Общая <b>подпись</b>\nвторая строка", captions: { instagram: "для инсты" }, name: "a.mp4" };
  assert.equal(captionFor(item, "instagram"), "для инсты");
  assert.equal(captionFor(item, "youtube"), item.caption);
  assert.equal(captionFor({ caption: "я".repeat(600) }, "pinterest").length, NETWORK.pinterest.caption_limit);
  assert.equal(youtubeTitle(item), "Общая bподпись/b");
  assert.equal([...youtubeTitle({ caption: "😀".repeat(150) })].length, 100);
  assert.equal(youtubeTitle({ caption: "", name: "" }), "Видео");
});

test("публикация выключена — в сети ничего не уходит: слияние кода само не публикует", async () => {
  const ctx = fakeEnv({ settings: { publish: false }, items: [ready("aa", ["youtube"])] });
  const { out, calls } = await run(ctx, []);
  assert.ok(out.idle && !calls.length);
  assert.equal(ctx.queue()[0].status, "ready");
  assert.equal(withDefaults({}).publish, false, "по умолчанию выключена");
});

test("время не пришло, копия не готова, отменён — не публикуются", async () => {
  const ctx = fakeEnv({
    items: [
      ready("la", ["youtube"], { at: "2026-12-07T16:00:00.000Z" }),
      ready("co", ["youtube"], { status: "copying" }),
      ready("ca", ["youtube"], { status: "cancelled" }),
    ],
  });
  const { calls } = await run(ctx, []);
  assert.equal(calls.length, 0);
  assert.deepEqual(
    ctx.queue().map((x) => x.status),
    ["ready", "copying", "cancelled"],
  );
});

test("YouTube: публично, категория Entertainment, подпись — в описание; пост «вышел» со ссылкой, файл из хранилища удалён", async () => {
  const ctx = fakeEnv({ items: [ready("yt", ["youtube"])] });
  const { out, calls, logs } = await run(ctx, YT_OK);
  const [start, upload] = calls;
  const meta = JSON.parse(start[1].body);
  assert.deepEqual(meta.status, { privacyStatus: "public" });
  assert.equal(meta.snippet.categoryId, "24");
  assert.equal(meta.snippet.description, "Продаю чёрный пиджак. Почти не ношенный #новости #скетч");
  assert.equal(meta.snippet.title, meta.snippet.description, "короткая подпись — она же заголовок");
  assert.equal(start[1].headers.Authorization, "Bearer ya29.yt");
  assert.equal(start[1].headers["X-Upload-Content-Length"], String(mp4(42).length));
  assert.equal(upload[1].method, "PUT");
  assert.deepEqual(new Uint8Array(await new Response(upload[1].body).arrayBuffer()), mp4(42), "видео уходит как есть");
  const [item] = ctx.queue();
  assert.equal(item.status, "published");
  assert.deepEqual(
    [item.posts.youtube.status, item.posts.youtube.url],
    ["published", "https://www.youtube.com/shorts/YT123"],
  );
  assert.deepEqual([item.key, item.file_token, ctx.r2.size], [null, null, 0]);
  assert.deepEqual(out.published, [{ id: "yt", network: "youtube", url: "https://www.youtube.com/shorts/YT123" }]);
  assert.equal(logs.length, 1);
  assert.equal(ctx.kv.has(LOCK_KEY), false, "замок снят");
});

test("YouTube без права загрузки: ошибка сразу и словами, в сеть не ходим, повтора нет", async () => {
  const ctx = fakeEnv({ items: [ready("yt", ["youtube"])] });
  const { calls, out } = await run(ctx, [], {
    access: { google: async () => ({ token: "t", scope: "youtube.readonly" }) },
  });
  assert.equal(calls.length, 0);
  const [item] = ctx.queue();
  assert.equal(item.status, "error");
  assert.match(
    item.error,
    /^YouTube: У входа YouTube нет права загружать видео: войдите через \/login\/youtube\?upload=1/,
  );
  assert.equal(out.ok, false);
});

test("Instagram: обычный Reel в ленту (share_to_feed, без trial_params), файл по адресу воркера; ждём обработку и публикуем", async () => {
  const ctx = fakeEnv({ items: [ready("ig", ["instagram"])] });
  let polls = 0;
  const { calls } = await run(ctx, [
    [(u, i) => u.endsWith("/1784/media") && i.method === "POST", () => Response.json({ id: "CONT1" })],
    ["/CONT1?", () => Response.json({ status_code: ++polls < 3 ? "IN_PROGRESS" : "FINISHED" })],
    ["/1784/media_publish", () => Response.json({ id: "MEDIA9" })],
    ["/MEDIA9?", () => Response.json({ permalink: "https://www.instagram.com/reel/AbC/" })],
  ]);
  const container = body(calls[0][1]);
  assert.equal(container.media_type, "REELS");
  assert.equal(container.share_to_feed, "true");
  assert.ok(!("trial_params" in container), "Trial Reel не шлём");
  assert.match(container.video_url, /^https:\/\/social\.example\/autopost\/file\/ig\/[a-f0-9]{32}$/);
  assert.equal(container.caption, "Продаю чёрный пиджак. Почти не ношенный #новости #скетч");
  assert.equal(body(calls.find(([u]) => u.includes("media_publish"))[1]).creation_id, "CONT1");
  assert.equal(
    calls.filter(([u, i]) => u.endsWith("/1784/media") && i.method === "POST").length,
    1,
    "контейнер создаётся один раз",
  );
  const [item] = ctx.queue();
  assert.deepEqual([item.status, item.posts.instagram.url], ["published", "https://www.instagram.com/reel/AbC/"]);
});

test("Instagram без права публикации — ошибка словами, без запросов", async () => {
  const ctx = fakeEnv({ items: [ready("ig", ["instagram"])] });
  const { calls } = await run(ctx, [], {
    access: { instagram: async () => ({ user_id: "1", auth: {}, scopes: ["instagram_basic"] }) },
  });
  assert.equal(calls.length, 0);
  assert.match(ctx.queue()[0].error, /instagram_content_publish/);
});

test("Facebook: Reel страницы — начало, файл по адресу, публикация с подписью; ссылка на пост после обработки", async () => {
  const ctx = fakeEnv({ items: [ready("fb", ["facebook"])] });
  const { calls } = await run(ctx, [
    [
      (u, i) => u.endsWith("/555/video_reels") && body(i).upload_phase === "start",
      () => Response.json({ video_id: "V77", upload_url: "https://rupload.facebook.com/video-upload/v27.0/V77" }),
    ],
    ["rupload.facebook.com", () => Response.json({ success: true })],
    [
      (u, i) => u.endsWith("/555/video_reels") && body(i).upload_phase === "finish",
      () => Response.json({ success: true }),
    ],
    [
      "/V77?",
      () =>
        Response.json({
          status: { video_status: "ready", publishing_phase: { status: "complete" } },
          permalink_url: "/reel/V77/",
        }),
    ],
  ]);
  assert.equal(calls[1][1].headers.Authorization, "OAuth PAGE");
  assert.match(calls[1][1].headers.file_url, /^https:\/\/social\.example\/autopost\/file\/fb\/[a-f0-9]{32}$/);
  const finish = body(calls[2][1]);
  assert.deepEqual(
    [finish.video_id, finish.video_state, finish.description],
    ["V77", "PUBLISHED", "Продаю чёрный пиджак. Почти не ношенный #новости #скетч"],
  );
  const [item] = ctx.queue();
  assert.equal(item.duration, 42, "длина измерена до публикации");
  assert.deepEqual([item.status, item.posts.facebook.url], ["published", "https://www.facebook.com/reel/V77/"]);
});

test("Facebook: ролик длиннее 90 секунд — понятная ошибка в очереди, не тихий пропуск; остальные сети выходят", async () => {
  assert.equal(NETWORK.facebook.max_seconds, 90);
  const ctx = fakeEnv({ file: mp4(95.4), items: [ready("long", ["youtube", "facebook"])] });
  const { calls, out } = await run(ctx, YT_OK);
  assert.ok(
    calls.every(([u]) => !u.includes("graph.facebook.com")),
    "в Facebook не ходим",
  );
  const [item] = ctx.queue();
  assert.equal(item.status, "error");
  assert.equal(item.error, "Facebook: Ролик длиннее 90 секунд (95 с): Facebook такой не берёт");
  assert.equal(item.posts.youtube.url, "https://www.youtube.com/shorts/YT123", "ссылка вышедшей сети остаётся");
  assert.equal(out.errors.length, 1);
  const short = fakeEnv({ file: mp4(90), items: [ready("ok", ["facebook"])] });
  const edge = await run(short, [
    [
      "video_reels",
      (u, i) =>
        Response.json(
          body(i).upload_phase === "start"
            ? { video_id: "V1", upload_url: "https://rupload.facebook.com/x" }
            : { success: true },
        ),
    ],
    ["rupload", () => Response.json({ success: true })],
    ["/V1?", () => Response.json({ status: { publishing_phase: { status: "complete" } } })],
  ]);
  assert.equal(
    edge.out.published[0].url,
    "https://www.facebook.com/reel/V1",
    "ровно 90 секунд — проходит; адрес по id, если сеть не дала свой",
  );
});

test("Threads: видеопост аккаунта — контейнер VIDEO с файлом по адресу воркера и подписью, ждём обработку, публикуем, ссылка на пост", async () => {
  const ctx = fakeEnv({ items: [ready("th", ["threads"])] });
  let polls = 0;
  const { calls } = await run(ctx, [
    [(u, i) => u.endsWith("/2468/threads") && i.method === "POST", () => Response.json({ id: "TC1" })],
    ["/TC1?", () => Response.json({ status: ++polls < 2 ? "IN_PROGRESS" : "FINISHED" })],
    ["/2468/threads_publish", () => Response.json({ id: "TP9" })],
    ["/TP9?", () => Response.json({ permalink: "https://www.threads.net/@da_eto_tyoma/post/AbC" })],
  ]);
  assert.ok(
    calls.every(([u]) => u.startsWith("https://graph.threads.net/v1.0/")),
    "у Threads свой адрес API",
  );
  const container = body(calls[0][1]);
  assert.deepEqual(
    [container.media_type, container.text, container.access_token],
    ["VIDEO", "Продаю чёрный пиджак. Почти не ношенный #новости #скетч", "THT"],
  );
  assert.match(container.video_url, /^https:\/\/social\.example\/autopost\/file\/th\/[a-f0-9]{32}$/);
  assert.equal(body(calls.find(([u]) => u.includes("threads_publish"))[1]).creation_id, "TC1");
  assert.equal(
    calls.filter(([u, i]) => u.endsWith("/2468/threads") && i.method === "POST").length,
    1,
    "контейнер создаётся один раз",
  );
  const [item] = ctx.queue();
  assert.deepEqual(
    [item.status, item.posts.threads.status, item.posts.threads.url],
    ["published", "published", "https://www.threads.net/@da_eto_tyoma/post/AbC"],
  );
});

test("Threads: не подключён и ролик длиннее 5 минут — ошибка сразу и словами, без запросов; сеть забраковала ролик — её причина", async () => {
  assert.deepEqual(
    [NETWORK.threads.max_seconds, NETWORK.threads.publish_daily, NETWORK.threads.caption_limit],
    [300, 250, 500],
  );
  const off = fakeEnv({ items: [ready("th", ["threads"])] });
  const none = await run(off, [], { access: { threads: async () => null } });
  assert.equal(none.calls.length, 0);
  assert.deepEqual([off.queue()[0].status, off.queue()[0].posts.threads.tries], ["error", 1]);
  assert.equal(off.queue()[0].error, "Threads: Threads не подключён: войдите через /login/threads");
  const long = fakeEnv({ file: mp4(301), items: [ready("th", ["threads"])] });
  assert.equal((await run(long, [])).calls.length, 0);
  assert.equal(long.queue()[0].error, "Threads: Ролик длиннее 300 секунд (301 с): Threads такой не берёт");
  const bad = fakeEnv({ items: [ready("th", ["threads"])] });
  await run(bad, [
    [(u, i) => u.endsWith("/2468/threads") && i.method === "POST", () => Response.json({ id: "TC1" })],
    ["/TC1?", () => Response.json({ status: "ERROR", error_message: "FAILED_DOWNLOADING_VIDEO" })],
  ]);
  const post = bad.queue()[0].posts.threads;
  assert.deepEqual(
    [post.status, post.ref, post.error, post.params],
    ["pending", null, "publish.processing_failed", { network: "Threads", reason: "FAILED_DOWNLOADING_VIDEO" }],
    "забракованный ролик — с начала следующим запуском",
  );
});

test("ошибка сети — повтор следующим запуском: файл на месте, после успеха пост выходит", async () => {
  const ctx = fakeEnv({ items: [ready("yt", ["youtube"])] });
  const first = await run(ctx, [
    ["uploadType=resumable", () => Response.json({ error: { message: "backendError" } }, { status: 503 })],
  ]);
  let [item] = ctx.queue();
  assert.deepEqual([item.status, item.posts.youtube.status, item.posts.youtube.tries], ["publishing", "pending", 1]);
  assert.deepEqual(
    [item.posts.youtube.error, item.posts.youtube.params],
    ["publish.upload_start_failed", { network: "YouTube", message: "backendError" }],
  );
  assert.equal(first.calls.length, 1, "в одном запуске после ошибки заново не бьёмся");
  assert.equal(ctx.r2.size, 1);
  await run(ctx, YT_OK, { now: NOW + 3_600_000 });
  [item] = ctx.queue();
  assert.deepEqual(
    [item.status, item.posts.youtube.status, item.posts.youtube.error],
    ["published", "published", null],
  );
});

test(`после ${MAX_TRIES} неудач — ошибка с названием сети и причиной; 401 — ошибка сразу`, async () => {
  const ctx = fakeEnv({ items: [ready("yt", ["youtube"])] });
  const down = [["uploadType=resumable", () => new Response("upstream down", { status: 502 })]];
  for (let i = 0; i < MAX_TRIES; i++) await run(ctx, down, { now: NOW + i * 3_600_000 });
  const [item] = ctx.queue();
  assert.deepEqual([item.status, item.posts.youtube.tries], ["error", MAX_TRIES]);
  assert.equal(item.error, "YouTube: YouTube, начало загрузки: upstream down");
  const denied = fakeEnv({ items: [ready("yt", ["youtube"])] });
  await run(denied, [
    ["uploadType=resumable", () => Response.json({ error: { message: "Invalid Credentials" } }, { status: 401 })],
  ]);
  assert.deepEqual([denied.queue()[0].status, denied.queue()[0].posts.youtube.tries], ["error", 1]);
});

test("сбой во время ожидания не выкладывает ролик второй раз; «сеть забраковала» — начинаем заново", async () => {
  const ctx = fakeEnv({ items: [ready("fb", ["facebook"])] });
  let polls = 0,
    starts = 0;
  const routes = (verdict) => [
    [
      (u, i) => u.endsWith("/555/video_reels") && body(i).upload_phase === "start",
      () => Response.json({ video_id: `V${++starts}`, upload_url: "https://rupload.facebook.com/x" }),
    ],
    ["rupload", () => Response.json({ success: true })],
    [(u, i) => u.endsWith("/555/video_reels"), () => Response.json({ success: true })],
    [(u) => /\/V\d\?/.test(u), verdict],
  ];
  await run(
    ctx,
    routes(() =>
      ++polls === 1
        ? new Response("gateway", { status: 504 })
        : Response.json({ status: { publishing_phase: { status: "complete" } } }),
    ),
  );
  assert.equal(starts, 1, "одна загрузка: сбой опроса ролик не перезапускает");
  assert.equal(ctx.queue()[0].posts.facebook.url, "https://www.facebook.com/reel/V1");
  const bad = fakeEnv({ items: [ready("fb", ["facebook"])] });
  starts = 0;
  await run(
    bad,
    routes(() =>
      Response.json({
        status: {
          video_status: "error",
          processing_phase: { status: "error", errors: [{ message: "Unsupported codec" }] },
        },
      }),
    ),
  );
  const post = bad.queue()[0].posts.facebook;
  assert.deepEqual([post.status, post.ref, post.tries], ["pending", null, 1]);
  assert.equal(post.error, "publish.processing_failed");
  assert.match(post.params.reason, /Unsupported codec/);
});

test("обработка дольше одного запуска: ролик остаётся «публикуется», следующий запуск доводит без новой загрузки", async () => {
  const ctx = fakeEnv({ items: [ready("ig", ["instagram"])] });
  let done = false,
    containers = 0;
  const routes = [
    [(u, i) => u.endsWith("/1784/media") && i.method === "POST", () => Response.json({ id: `C${++containers}` })],
    ["/C1?", () => Response.json({ status_code: done ? "FINISHED" : "IN_PROGRESS" })],
    ["media_publish", () => Response.json({ id: "M1" })],
    ["/M1?", () => Response.json({ permalink: "https://www.instagram.com/reel/X/" })],
  ];
  await run(ctx, routes);
  assert.deepEqual(
    [ctx.queue()[0].status, ctx.queue()[0].posts.instagram.status, ctx.queue()[0].posts.instagram.ref],
    ["publishing", "processing", "C1"],
  );
  assert.equal(ctx.r2.size, 1, "файл нужен, пока сеть его обрабатывает");
  done = true;
  await run(ctx, routes, { now: NOW + 3_600_000 });
  assert.deepEqual([ctx.queue()[0].status, containers], ["published", 1]);
});

test("Pinterest: регистрация загрузки → файл на выданный адрес → ждём обработку → пин на первой доске, ссылка на пин", async () => {
  const ctx = fakeEnv({ items: [ready("pn", ["pinterest"])] });
  let polls = 0,
    uploaded = null;
  const { calls } = await run(
    ctx,
    [
      [
        (u, i) => u.endsWith("/v5/media") && i.method === "POST",
        () =>
          Response.json({
            media_id: "M1",
            upload_url: "https://s3.example/up",
            upload_parameters: { key: "k1", policy: "p" },
          }),
      ],
      [
        "s3.example/up",
        async (u, i) => {
          uploaded = Buffer.from(await new Response(i.body).arrayBuffer()).toString("latin1");
          return new Response(null, { status: 204 });
        },
      ],
      ["/v5/media/M1", () => Response.json({ status: ++polls < 2 ? "processing" : "succeeded" })],
      ["/v5/boards", () => Response.json({ items: [{ id: "B7" }] })],
      [(u, i) => u.endsWith("/v5/pins") && i.method === "POST", () => Response.json({ id: "P9" })],
    ],
    { access: { pinterest: async () => ({ token: "PINT", scope: "boards:read,pins:read,pins:write" }) } },
  );
  assert.ok(
    calls.every(([u, i]) => u.includes("s3.example") || i.headers?.Authorization === "Bearer PINT"),
    "токен — только в Pinterest, не на адрес загрузки",
  );
  assert.ok(
    uploaded.indexOf('name="key"') < uploaded.indexOf('name="file"') && uploaded.includes('name="policy"'),
    "поля формы — до файла",
  );
  assert.ok(uploaded.includes("ftyp"), "в форме лежит сам ролик");
  const pin = JSON.parse(calls.find(([u, i]) => u.endsWith("/v5/pins") && i.method === "POST")[1].body);
  assert.deepEqual(
    [pin.board_id, pin.media_source.source_type, pin.media_source.media_id, pin.title],
    ["B7", "video_id", "M1", "Продаю чёрный пиджак. Почти не ношенный #новости #скетч"],
  );
  assert.equal(calls.filter(([u]) => u.endsWith("/v5/media")).length, 1, "загрузка регистрируется один раз");
  const [item] = ctx.queue();
  assert.deepEqual(
    [item.status, item.posts.pinterest.status, item.posts.pinterest.url],
    ["published", "published", "https://www.pinterest.com/pin/P9/"],
  );
});

test("Pinterest: нет входа или права на запись — ошибка сразу и словами; сеть забраковала ролик — её причина", async () => {
  const off = fakeEnv({ items: [ready("pn", ["pinterest"])] });
  await run(off, [], { access: { pinterest: async () => null } });
  assert.equal(off.queue()[0].error, "Pinterest: Pinterest не подключён: войдите через /login/pinterest?publish=1");
  const ro = fakeEnv({ items: [ready("pn", ["pinterest"])] });
  const { calls } = await run(ro, [], {
    access: { pinterest: async () => ({ token: "T", scope: "boards:read,pins:read" }) },
  });
  assert.match(ro.queue()[0].error, /нет права создавать пины \(pins:write\)/);
  assert.equal(calls.length, 0, "без права в сеть не ходим");
  const bad = fakeEnv({ items: [ready("pn", ["pinterest"])] });
  await run(
    bad,
    [
      [
        (u, i) => u.endsWith("/v5/media") && i.method === "POST",
        () => Response.json({ media_id: "M1", upload_url: "https://s3.example/up", upload_parameters: {} }),
      ],
      ["s3.example/up", () => new Response(null, { status: 204 })],
      ["/v5/media/M1", () => Response.json({ status: "failed", failure_code: "VIDEO_TOO_SHORT" })],
    ],
    { access: { pinterest: async () => ({ token: "T", scope: "pins:write" }) } },
  );
  const post = bad.queue()[0].posts.pinterest;
  assert.deepEqual(
    [post.error, post.params],
    ["publish.processing_failed", { network: "Pinterest", reason: "VIDEO_TOO_SHORT" }],
  );
  assert.equal(post.ref, null, "забракованный ролик — повтор с начала");
});

test("сети, в которые сервис ещё не умеет, — «пропущено» словами; не умеет ни в одну — ошибка, а не тишина", async () => {
  assert.deepEqual(Object.keys(PUBLISHERS), ["youtube", "instagram", "facebook", "threads", "pinterest"]);
  assert.ok(
    Object.keys(PUBLISHERS).every((n) => PUBLISH_IDS.includes(n)),
    "сети публикации — из справочника сетей",
  );
  const ctx = fakeEnv({ items: [ready("mix", ["youtube", "snapchat", "x"]), ready("none", ["x"])] });
  await run(ctx, YT_OK);
  const [mix, none] = ctx.queue();
  assert.deepEqual([mix.status, mix.posts.snapchat.status, mix.posts.x.status], ["published", "skipped", "skipped"]);
  assert.equal(none.status, "error");
  assert.equal(none.error, "publish.no_network_supported");
  assert.deepEqual(settle({ networks: ["youtube"], posts: {} }), { status: "publishing" });
});

test("два запуска разом: второй видит замок и ничего не трогает", async () => {
  const ctx = fakeEnv({ items: [ready("yt", ["youtube"])] });
  ctx.kv.set(LOCK_KEY, "x");
  const { out, calls } = await run(ctx, YT_OK);
  assert.ok(out.busy && !calls.length);
});

test("файл для сети: только по ключу записи и только пока она публикуется; Range — кусками", async () => {
  const file = mp4(10);
  const ctx = fakeEnv({
    file,
    items: [ready("ff", ["instagram"], { status: "publishing", file_token: "a".repeat(32) })],
  });
  const get = (token, headers = {}, method = "GET") =>
    fileResponse(ctx.env, ctx.queue(), "ff", token, new Request("https://s/x", { headers, method }));
  assert.equal((await get("b".repeat(32))).status, 404);
  const full = await get("a".repeat(32));
  assert.deepEqual(
    [full.status, full.headers.get("content-length"), full.headers.get("content-type")],
    [200, String(file.length), "video/mp4"],
  );
  assert.deepEqual(new Uint8Array(await full.arrayBuffer()), file);
  const part = await get("a".repeat(32), { range: "bytes=4-11" });
  assert.deepEqual(
    [part.status, part.headers.get("content-range"), (await part.arrayBuffer()).byteLength],
    [206, `bytes 4-11/${file.length}`, 8],
  );
  assert.equal((await get("a".repeat(32), { range: `bytes=${file.length}-` })).status, 416);
  assert.equal((await get("a".repeat(32), {}, "HEAD")).body, null);
  const closed = ctx.queue().map((x) => ({ ...x, status: "published" }));
  assert.equal(
    (await fileResponse(ctx.env, closed, "ff", "a".repeat(32), new Request("https://s/x"))).status,
    404,
    "после публикации адрес не работает",
  );
});

test("слоты: вышедший ролик держит свой слот — новый файл в тот же слот не встанет", () => {
  const now = Date.parse("2026-12-03T16:30:00Z"); // Thursday 17:30 Vienna time: the slot is still going
  const fresh = { id: "n1", status: "ready", source: "drive", at: now, file_at: "2026-12-03T16:20:00Z" };
  const alone = planSlots([fresh], DEFAULT_SCHEDULE, now);
  assert.equal(alone[0].at, "2026-12-03T16:00:00.000Z", "слот свободен — встаёт в идущий");
  for (const status of ["published", "publishing"]) {
    const planned = planSlots(
      [{ id: "p1", status, source: "drive", at: AT, file_at: "2026-12-01T10:00:00Z" }, fresh],
      DEFAULT_SCHEDULE,
      now,
    );
    assert.deepEqual(
      planned.map((x) => x.at),
      [AT, "2026-12-07T16:00:00.000Z"],
      `${status}: новый ролик — в понедельник`,
    );
  }
});

test("настройки и очередь воркера: publish включается явно и не сбрасывается; права сетей и ключ файла; идущую публикацию не снять", async () => {
  const base = { folder: "", days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] };
  assert.equal(parseSettings(base).value.publish, false);
  assert.equal(parseSettings({ ...base, publish: true }).value.publish, true);
  assert.equal(parseSettings(base, withDefaults({ publish: true })).value.publish, true, "не передано — как было");
  assert.equal(parseSettings({ ...base, publish: false }, withDefaults({ publish: true })).value.publish, false);
  assert.equal(parseSettings({ ...base, publish: "true" }).value.publish, false, "только настоящее true");
  const ctx = fakeEnv({
    items: [
      ready("go", ["youtube"], { status: "publishing", file_token: "f".repeat(32) }),
      ready("ok", ["youtube"], { status: "published", key: null }),
    ],
  });
  const json = (data, status = 200) => Response.json(data, { status });
  const deps = { publishAccess: async () => ({ youtube: true, instagram: false }) };
  const q = await (
    await handleAutopost(ctx.env, new Request("https://s/autopost/queue.json"), "queue.json", null, json, fetch, deps)
  ).json();
  assert.deepEqual([q.stage, q.publishing, q.publish.enabled], [2, true, true]);
  assert.deepEqual(q.publish, {
    enabled: true,
    networks: ["youtube", "instagram", "facebook", "threads", "pinterest"],
    access: { youtube: true, instagram: false, facebook: null, threads: null, pinterest: null },
  });
  assert.deepEqual([q.counts.publishing, q.counts.published], [1, 1]);
  assert.ok(!JSON.stringify(q).includes("f".repeat(32)), "ключ файла наружу не отдаётся");
  const post = (data) =>
    new Request("https://s/autopost/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  for (const id of ["go", "ok"])
    assert.equal((await handleAutopost(ctx.env, post({ id }), "cancel", null, json)).status, 409, id);
  assert.equal(ctx.r2.size, 2, "файл публикуемого ролика на месте");
});

test("админка: ссылки на посты и ход по сетям — в «Очереди»; права публикации по сетям и галочка включения — в «Подключениях»; всё экранировано", () => {
  const posts = {
    youtube: { status: "published", url: "https://www.youtube.com/shorts/YT123" },
    facebook: { status: "error", error: "Ролик длиннее 90 секунд <b>" },
    x: { status: "skipped", error: "публикация в эту сеть ещё не построена" },
    instagram: { status: "published", url: "javascript:alert(1)" },
  };
  const items = [
    {
      id: "e1",
      status: "error",
      name: "long.mp4",
      at: AT,
      networks: ["youtube", "instagram", "facebook", "x"],
      error: "Facebook: Ролик длиннее 90 секунд",
      posts,
    },
    { id: "p1", status: "published", name: "done.mp4", at: AT, networks: ["youtube", "x"], posts },
    {
      id: "g1",
      status: "publishing",
      name: "going.mp4",
      at: AT,
      networks: ["instagram"],
      posts: { instagram: { status: "processing", ref: "C1" } },
    },
  ];
  const rows = publications({ autopost: { publishing: true, items }, now: NOW });
  assert.deepEqual(
    rows.map((r) => [r.id, r.status]),
    [
      ["video:e1", "error"],
      ["video:g1", "queued"],
      ["video:p1", "published"],
    ],
  );
  assert.deepEqual(rows[0].links, [["youtube", "https://www.youtube.com/shorts/YT123"]], "ссылка — только https");
  assert.equal(rows[2].note, "YouTube — вышел; X — сервис ещё не умеет (публикация в эту сеть ещё не построена)");
  assert.equal(rows[1].note, "публикуется: Instagram — обрабатывается сетью");
  assert.ok(!rows[1].actions && !rows[2].actions, "идущую и вышедшую публикацию снять нельзя");
  assert.deepEqual(
    rows[0].actions,
    [["cancel", "e1"]],
    "часть сетей вышла — «Повторить» нет: ролик ушёл бы туда второй раз",
  );
  const q = {
    storage: true,
    publishing: true,
    picker: { configured: true },
    items,
    schedule: { days: [1, 4], from: "17:00", to: "19:00", tz: "Europe/Vienna" },
    drive: { folder_id: null, networks: [], access: null, last: null },
    publish: {
      enabled: true,
      networks: ["youtube", "instagram", "facebook"],
      access: { youtube: true, instagram: false, facebook: null },
    },
  };
  const conn = {
    rows: [
      { id: "youtube", name: "YouTube", state: "ok", login: true, login_url: "https://social.example/login/youtube" },
      {
        id: "instagram",
        name: "Instagram",
        state: "off",
        login: true,
        login_url: "https://social.example/login/instagram",
      },
      {
        id: "pinterest",
        name: "Pinterest",
        state: "ok",
        login: true,
        login_url: "https://social.example/login/pinterest",
      },
      { id: "telegram", name: "Telegram", state: "ok" },
      { id: "facebook", name: "Facebook", state: "ok" },
      { id: "threads", name: "Threads", state: "planned" },
    ],
  };
  const html = queueView({ q, connections: conn, now: NOW });
  assert.ok(
    html.includes('href="https://www.youtube.com/shorts/YT123" target="_blank" rel="noopener">YouTube') &&
      !html.includes("javascript:"),
  );
  // Queue no longer shows the "publishing to networks" block: the publishing right is the «Публикация» column in the network's row on Connections
  assert.ok(
    !html.includes('id="h-publish"') &&
      !html.includes('id="publish"') &&
      !html.includes('name="publish" value="1"') &&
      !html.includes("Публикация роликов в сети выключена"),
    "на «Очереди» ни блока прав, ни галочки включения",
  );
  const page = connectionsBody({ c: conn, q });
  const cell = (id) => page.split(`<tr id="net-${id}">`)[1].split("</tr>")[0].split("<td>")[2].split("</td>")[0]; // the «Публикация» column (visible on the phone too)
  assert.ok(page.includes("<th>Публикация</th>"));
  assert.equal(cell("youtube"), '<span class="st ok">право есть</span>', "право есть — кнопки входа нет");
  assert.equal(
    cell("instagram"),
    '<span class="st warn">права публикации нет</span><div class="conn-act"><a class="btn ghost" href="https://social.example/login/instagram">Дать право публикации</a></div>',
  );
  assert.equal(
    cell("facebook"),
    '<span class="st off">не проверено</span><div class="conn-act"><a class="btn ghost" href="https://social.example/login/instagram">Дать право публикации</a></div>',
    "Facebook входит общим входом Meta",
  );
  for (const id of ["pinterest", "telegram", "threads"])
    assert.equal(
      cell(id),
      '<span class="muted">сервис не публикует</span>',
      `${id}: сети нет в списке сервиса — кнопки нет`,
    );
  assert.equal(page.split("Дать право публикации</a>").length - 1, 2, "кнопка — только там, где права нет");
  assert.ok(!page.includes("Дать доступ"), "один словарь: «право публикации», а не «доступ»");
  // sign-in is a separate word: «Войти» — never signed in, «Войти заново» — renew the sign-in
  assert.ok(
    page.includes('<a class="btn ghost" href="https://social.example/login/youtube">Войти заново</a>') &&
      page.includes('<a class="btn" href="https://social.example/login/instagram">Войти</a>') &&
      !page.includes(">Подключить</a>"),
  );
  assert.ok(
    page.includes(
      '<p class="muted">Публикация роликов в сети включена: ролик выходит в начале своего слота, проверка — раз в час; не вышло — повтор через час, до трёх попыток. Подпись — как у ролика в очереди, видео — без изменений.',
    ) && page.includes('name="publish" value="1" checked'),
    "включена — сказано; галочка — в настройках подхвата с Диска",
  );
  const off = connectionsBody({
    c: conn,
    q: { ...q, publishing: false, publish: { ...q.publish, enabled: false, access: { youtube: false } } },
  });
  assert.ok(
    off.includes(
      '<p class="muted">Публикация роликов в сети выключена: ролики копятся в очереди; включается галочкой в настройках подхвата ниже. Подпись — как у ролика в очереди, видео — без изменений.',
    ) &&
      off.includes('name="publish" value="1">') &&
      off.includes(
        '<a class="btn ghost" href="https://social.example/login/youtube?upload=1">Дать право публикации</a>',
      ),
    "YouTube — вход с правом загрузки",
  );
  const offQueue = queueView({
    q: { ...q, publishing: false, publish: { ...q.publish, enabled: false, access: { youtube: false } } },
    connections: conn,
    now: NOW,
  });
  assert.ok(
    offQueue.includes("Публикация роликов в сети выключена") &&
      offQueue.includes(
        'Включается галочкой в настройках подхвата с Диска — <a href="/admin/settings/connections/#drive">Подключения</a>; там же видно, у каких сетей есть право публикации.',
      ) &&
      !offQueue.includes('name="publish" value="1"'),
    "«Очередь» говорит, что выключено и где включить",
  );
  const old = connectionsBody({
    c: conn,
    q: { storage: true, publishing: false, picker: { configured: true }, items: [] },
  });
  assert.ok(
    !old.includes("Публикация роликов в сети") &&
      !old.includes("Дать право публикации") &&
      old.split('<span class="muted">очередь не ответила</span>').length - 1 === conn.rows.length,
    "старый воркер без поля publish — прав не знаем: так и сказано в каждой строке",
  );
  const th = connectionsBody({
    c: conn,
    q: {
      ...q,
      publish: {
        enabled: true,
        networks: ["youtube", "threads", "pinterest"],
        access: { youtube: true, threads: false, pinterest: false },
      },
    },
  });
  const thCell = th.split('<tr id="net-threads">')[1].split("</tr>")[0],
    pinCell = th.split('<tr id="net-pinterest">')[1].split("</tr>")[0];
  assert.ok(
    thCell.includes(`<a class="btn ghost" href="${loginUrl("threads")}">Дать право публикации</a>`),
    "у Threads свой вход: кнопка ведёт на него",
  );
  assert.ok(
    pinCell.includes(
      '<a class="btn ghost" href="https://social.example/login/pinterest?publish=1">Дать право публикации</a>',
    ),
    "Pinterest — вход с правом записи",
  );
  assert.ok(!/\son[a-z]+="/.test(page) && !/<script/.test(page), "в теле «Подключений» скриптов и обработчиков нет");
  assert.ok(!/\son[a-z]+="/.test(html), "обработчиков в атрибутах нет");
});

test("сбой записи после первой сети: ролик на YouTube уже записан, второй раз в эту сеть не уходит (ревью #246, п. 1)", async () => {
  const ctx = fakeEnv({ items: [ready("v1", ["youtube", "instagram"])] });
  const igFail = [["/media", () => new Response('{"error":{"message":"x"}}', { status: 500 })]];
  // record 1 — "publishing", record 2 — the YouTube result, record 3 (after Instagram) fails
  await assert.rejects(run(ctx, [...YT_OK, ...igFail], { failPatchAt: 3 }), /сбой записи/);
  assert.equal(ctx.queue()[0].posts.youtube.status, "published", "итог YouTube записан до шага Instagram");
  ctx.kv.delete(LOCK_KEY);
  const { calls } = await run(ctx, [...YT_OK, ...igFail]);
  assert.equal(
    calls.filter(([url]) => url.includes("uploadType=resumable")).length,
    0,
    "второй загрузки на YouTube нет",
  );
});

test("Instagram: контейнер уже «опубликован» (ответ media_publish потерялся) — успех, второй контейнер не создаётся (ревью #246, п. 2)", async () => {
  const ctx = fakeEnv({
    items: [ready("v1", ["instagram"], { posts: { instagram: { status: "processing", ref: "C1", tries: 0 } } })],
  });
  const { out, calls } = await run(ctx, [["C1?", () => Response.json({ status_code: "PUBLISHED" })]]);
  assert.equal(ctx.queue()[0].posts.instagram.status, "published");
  assert.equal(calls.length, 1, "только опрос статуса: ни нового контейнера, ни media_publish");
  assert.equal(out.published.length, 1);
});

test("включение publish: запись, созданная до включения, не публикуется и подписана в очереди; новая после — уходит; повторное включение двигает момент", async () => {
  const base = { folder: "", days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] };
  const T1 = Date.parse("2026-12-11T10:00:00Z"),
    T2 = T1 + 3600e3;
  const on = parseSettings({ ...base, publish: true }, withDefaults(), T1).value;
  assert.equal(on.publish_since, new Date(T1).toISOString());
  assert.equal(
    parseSettings({ ...base }, on, T2).value.publish_since,
    on.publish_since,
    "уже включена — момент прежний",
  );
  const off = parseSettings({ ...base, publish: false }, on, T2).value;
  assert.equal(off.publish_since, null);
  assert.equal(
    parseSettings({ ...base, publish: true }, off, T2).value.publish_since,
    new Date(T2).toISOString(),
    "повторное включение — заново",
  );
  const old = ready("old", ["youtube"], { created_at: "2026-12-10T08:00:00.000Z" });
  const fresh = ready("new", ["youtube"], { created_at: "2026-12-11T10:30:00.000Z" });
  const ctx = fakeEnv({ settings: { publish: true, publish_since: on.publish_since }, items: [old, fresh] });
  const { out, calls } = await run(ctx, [
    [(u) => u.includes("youtube"), () => Response.json({ error: "stop" }, { status: 500 })],
  ]);
  assert.ok(calls.every(([u]) => !u.includes("old")));
  assert.equal(ctx.queue().find((x) => x.id === "old").status, "ready", "старая остаётся ready, в сеть не ушла");
  assert.notEqual(ctx.queue().find((x) => x.id === "new").status, "ready", "новая взята в работу");
  const view = workerQueueView(ctx.env, await readQueue(ctx.env), { settings: await readSettings(ctx.env) });
  const hold = view.items.find((x) => x.id === "old").hold;
  assert.deepEqual(hold, { error: "publish.held_before_publish", params: {} });
  assert.match(spoken(hold).error, /до включения/, "на краю — фраза");
  assert.equal(view.items.find((x) => x.id === "new").hold, undefined);
  assert.equal(out.idle, undefined);
});
