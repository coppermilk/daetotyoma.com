// Autopost, pickup from Drive: the slot rule, settings, polling the folder and the admin block.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCHEDULE, parseSchedule, upcomingSlots, nextSlotStart, planSlots, zonedMs } from "../shared/slots.mjs";
import {
  captionFromName,
  parseFolder,
  parseSettings,
  withDefaults,
  pickNew,
  expireCopying,
  COPY_TIMEOUT_MS,
  checkDrive,
  driveLine,
  handleAutopost,
  AUTOPOST_KEY,
  SETTINGS_KEY,
  DRIVE_KEY,
  DRIVE_SCOPE,
  DEFAULT_AUTO_NETWORKS,
  MAX_PER_CHECK,
} from "../workers/social/src/autopost.mjs";
import { queueView } from "../functions/_lib/publish.mjs";
import { connectionsBody } from "../functions/_lib/connections.mjs";
import { loginUrl } from "../shared/connections.mjs";
import { COMMANDS } from "../functions/_lib/commands.mjs";
import { withAdmin } from "./setup/admin.mjs";
import { refuse, Refused } from "../shared/refusal.mjs";
import { refusalPhrase, spoken } from "../shared/phrases/refusals.mjs";

const iso = (ms) => new Date(ms).toISOString();
const SUN = Date.parse("2026-11-22T21:00:00Z"); // Sunday 22.11, 22:00 Vienna time — as in Tyoma's example
const FOLDER = "1FolderIdOfVideoLibrary";

test("slots: Mon and Thu 17:00–19:00 Vienna time; a running slot comes first, a finished one does not; the summer offset differs", () => {
  assert.deepEqual(DEFAULT_SCHEDULE, { days: [1, 4], from: "17:00", to: "19:00" });
  assert.deepEqual(
    upcomingSlots(DEFAULT_SCHEDULE, SUN, 3).map((s) => [iso(s.from), iso(s.to)]),
    [
      ["2026-11-23T16:00:00.000Z", "2026-11-23T18:00:00.000Z"],
      ["2026-11-26T16:00:00.000Z", "2026-11-26T18:00:00.000Z"],
      ["2026-11-30T16:00:00.000Z", "2026-11-30T18:00:00.000Z"],
    ],
  );
  assert.equal(
    iso(upcomingSlots(DEFAULT_SCHEDULE, Date.parse("2026-11-23T17:30:00Z"), 1)[0].from),
    "2026-11-23T16:00:00.000Z",
    "Monday 18:30 — the slot is still running",
  );
  assert.equal(
    iso(upcomingSlots(DEFAULT_SCHEDULE, Date.parse("2026-11-23T18:00:00Z"), 1)[0].from),
    "2026-11-26T16:00:00.000Z",
    "exactly 19:00 — the slot is over",
  );
  assert.equal(
    iso(upcomingSlots(DEFAULT_SCHEDULE, Date.parse("2026-07-01T00:00:00Z"), 1)[0].from),
    "2026-07-02T15:00:00.000Z",
    "summer: UTC+2",
  );
  assert.equal(
    iso(zonedMs("Europe/Vienna", 2026, 3, 29, 12)),
    "2026-03-29T10:00:00.000Z",
    "the day of the change to summer time",
  );
});

test("the schedule from the form: days without repeats in order, time HH:MM, the end after the start", () => {
  assert.deepEqual(parseSchedule({ days: ["4", "1", 4], from: "9:05", to: "19:00" }), {
    ok: true,
    value: { days: [1, 4], from: "09:05", to: "19:00" },
  });
  for (const bad of [
    { days: [], from: "17:00", to: "19:00" },
    { days: [7], from: "17:00", to: "19:00" },
    { days: [1], from: "19:00", to: "17:00" },
    { days: [1], from: "17:00", to: "17:00" },
    { days: [1], from: "25:00", to: "26:00" },
    { days: [1], from: "пять", to: "19:00" },
  ]) {
    assert.equal(parseSchedule(bad).ok, false, JSON.stringify(bad));
  }
});

const item = (id, file_at, extra = {}) => ({
  id,
  status: "ready",
  source: "drive",
  at: "2026-01-01T00:00:00.000Z",
  file_at,
  ...extra,
});

test("planSlots: one video per slot, a new file goes to the nearest (Tyoma's example: 21:27 went out on Mon, 20:11 waited for Thu)", () => {
  const queue = [item("jacket", "2026-11-22T19:11:00Z"), item("beauty", "2026-11-22T20:27:00Z")];
  const at = Object.fromEntries(planSlots(queue, DEFAULT_SCHEDULE, SUN).map((x) => [x.id, x.at]));
  assert.deepEqual(at, { beauty: "2026-11-23T16:00:00.000Z", jacket: "2026-11-26T16:00:00.000Z" });
});

test("planSlots: a slot with a manually queued video is taken; closed and manual entries do not move", () => {
  const manual = { id: "m", status: "ready", at: "2026-11-23T16:30:00.000Z" };
  const cancelled = item("c", "2026-11-22T22:00:00Z", { status: "cancelled" });
  const failed = item("e", "2026-11-22T22:00:00Z", { status: "error" });
  const out = planSlots(
    [manual, cancelled, failed, item("a", "2026-11-22T10:00:00Z"), item("b", "2026-11-22T11:00:00Z")],
    DEFAULT_SCHEDULE,
    SUN,
  );
  assert.deepEqual(
    out.map((x) => [x.id, x.at]),
    [
      ["m", manual.at],
      ["c", cancelled.at],
      ["e", failed.at],
      ["a", "2026-11-30T16:00:00.000Z"],
      ["b", "2026-11-26T16:00:00.000Z"],
    ],
  );
  assert.deepEqual(
    planSlots([manual], DEFAULT_SCHEDULE, SUN),
    [manual],
    "without videos from Drive the queue does not change",
  );
});

test("planSlots: another schedule — other slots", () => {
  const out = planSlots([item("a", "2026-11-22T10:00:00Z")], { days: [3], from: "10:00", to: "11:00" }, SUN);
  assert.equal(out[0].at, "2026-11-25T09:00:00.000Z", "Wednesday 10:00 Vienna time");
});

test("the caption is the file name as is, with hashtags; only the video extension is removed", () => {
  assert.equal(
    captionFromName("Продаю чёрный пиджак. Почти не ношенный #новости #скетч #комедия.mp4"),
    "Продаю чёрный пиджак. Почти не ношенный #новости #скетч #комедия",
  );
  assert.equal(captionFromName("Ролик v1.2 #тег.MOV"), "Ролик v1.2 #тег");
  assert.equal(
    captionFromName("Без расширения. Совсем"),
    "Без расширения. Совсем",
    "a dot in the title is not an extension",
  );
});

test("settings: a folder as a link or an id; a new folder is a new starting point, the same one keeps it; TikTok is off by default", () => {
  assert.deepEqual(parseFolder(`https://drive.google.com/drive/folders/${FOLDER}?usp=sharing`), {
    ok: true,
    id: FOLDER,
  });
  assert.deepEqual(parseFolder(`https://drive.google.com/drive/u/0/folders/${FOLDER}`), { ok: true, id: FOLDER });
  assert.deepEqual(parseFolder(FOLDER), { ok: true, id: FOLDER });
  assert.deepEqual(parseFolder("  "), { ok: true, id: null });
  assert.equal(parseFolder("x' or name contains '").ok, false, "only the id gets into the Drive query");
  const def = withDefaults();
  assert.deepEqual([def.folder_id, def.days, def.from, def.to], [null, [1, 4], "17:00", "19:00"]);
  assert.ok(!DEFAULT_AUTO_NETWORKS.includes("tiktok") && def.networks.length === 7);
  const input = { folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["x", "youtube"] };
  const first = parseSettings(input, def, SUN);
  assert.deepEqual(first.value, {
    folder_id: FOLDER,
    since: iso(SUN),
    days: [1, 4],
    from: "17:00",
    to: "19:00",
    networks: ["youtube", "x"],
    publish: false,
    publish_since: null,
    updated_at: iso(SUN),
  });
  assert.equal(
    parseSettings({ ...input, to: "20:00" }, first.value, SUN + 5000).value.since,
    iso(SUN),
    "changing the slot does not move the starting point",
  );
  assert.equal(
    parseSettings({ ...input, folder: "1AnotherFolderId0000" }, first.value, SUN + 5000).value.since,
    iso(SUN + 5000),
  );
  assert.equal(parseSettings({ ...input, folder: "" }, first.value, SUN).value.since, null);
  for (const bad of [{ networks: [] }, { networks: ["myspace"] }, { days: [] }, { folder: "не ссылка" }])
    assert.equal(parseSettings({ ...input, ...bad }, def, SUN).ok, false, JSON.stringify(bad));
});

test("pickNew: only files not in the queue and not in the poll memory; newest first, no more than the limit", () => {
  const files = Array.from({ length: 8 }, (_, i) => ({
    id: `file-id-00000${i}`,
    createdTime: `2026-11-2${i}T10:00:00Z`,
  }));
  const got = pickNew(files, [{ drive_id: "file-id-000007" }], ["file-id-000006"]);
  assert.deepEqual(
    got.map((f) => f.id),
    ["file-id-000005", "file-id-000004", "file-id-000003", "file-id-000002", "file-id-000001"],
  );
  assert.equal(got.length, MAX_PER_CHECK);
});

function fakeEnv() {
  const kv = new Map(),
    r2 = new Map();
  return {
    kv,
    r2,
    env: {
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
const post = (body) =>
  new Request("https://social.daetotyoma.com/autopost/x", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const google = async () => ({ token: "ya29.drive", scope: `openid ${DRIVE_SCOPE}` });
const FILES = [
  {
    id: "file-jacket-0001",
    name: "Продаю чёрный пиджак #скетч.mp4",
    mimeType: "video/mp4",
    size: "5",
    createdTime: "2026-11-22T19:11:00.000Z",
  },
  {
    id: "file-beauty-0002",
    name: "Ни одна красавица не пострадала #комедия.mp4",
    mimeType: "video/mp4",
    size: "5",
    createdTime: "2026-11-22T20:27:00.000Z",
  },
];
/** Drive: the folder list and files by id; calls — every request. */
function fakeDrive(files, calls = []) {
  return async (url, init) => {
    calls.push([url, init.headers.Authorization]);
    const u = new URL(url),
      id = u.pathname.split("/files/")[1];
    if (!id) return Response.json({ files });
    const f = files.find((x) => x.id === id);
    return u.searchParams.get("alt") === "media" ? new Response("VIDEO") : Response.json(f);
  };
}

test("checkDrive: new files of the folder queue themselves for Mon and Thu with the caption = the file name; a repeated check adds nothing", async () => {
  const { env, kv, r2 } = fakeEnv();
  const idle = await checkDrive(env, { google, now: SUN, fetchImpl: fakeDrive(FILES) });
  assert.ok(idle.idle && !idle.ok && !kv.has(DRIVE_KEY), "no folder set — no check and no record");
  const saved = await handleAutopost(
    env,
    post({ folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube", "instagram"] }),
    "settings",
    null,
    json,
  );
  assert.equal(saved.status, 200);
  assert.equal(JSON.parse(kv.get(SETTINGS_KEY)).folder_id, FOLDER);
  const calls = [];
  const last = await checkDrive(env, { google, reason: "hourly", now: SUN, fetchImpl: fakeDrive(FILES, calls) });
  assert.deepEqual([last.ok, last.found, last.reason], [true, 2, "hourly"]);
  assert.deepEqual(last.added, ["Ни одна красавица не пострадала #комедия.mp4", "Продаю чёрный пиджак #скетч.mp4"]);
  const q = new URL(calls[0][0]).searchParams.get("q");
  assert.ok(
    q.includes(`'${FOLDER}' in parents`) &&
      q.includes("mimeType contains 'video/'") &&
      q.includes("trashed = false") &&
      q.includes("createdTime >"),
    q,
  );
  assert.ok(calls.every(([, auth]) => auth === "Bearer ya29.drive"));
  const queue = JSON.parse(kv.get(AUTOPOST_KEY));
  const by = Object.fromEntries(queue.map((x) => [x.drive_id, x]));
  assert.deepEqual(
    [by["file-beauty-0002"].at, by["file-jacket-0001"].at],
    ["2026-11-23T16:00:00.000Z", "2026-11-26T16:00:00.000Z"],
  );
  assert.equal(by["file-jacket-0001"].caption, "Продаю чёрный пиджак #скетч");
  assert.deepEqual(
    [by["file-jacket-0001"].status, by["file-jacket-0001"].source, by["file-jacket-0001"].networks],
    ["ready", "drive", ["youtube", "instagram"]],
  );
  assert.equal(r2.size, 2);
  assert.equal([...r2.values()][0].body, "VIDEO", "the file is copied as is");
  assert.ok(
    !kv.get(AUTOPOST_KEY).includes("ya29") && !kv.get(DRIVE_KEY).includes("ya29"),
    "the Google token is written nowhere",
  );
  const again = await checkDrive(env, { google, now: SUN + 3_600_000, fetchImpl: fakeDrive(FILES) });
  assert.deepEqual([again.ok, again.found, again.added], [true, 0, []]);
  assert.equal(JSON.parse(kv.get(AUTOPOST_KEY)).length, 2);
});

test("checkDrive: a cancelled video does not come a second time, and the next one takes its slot", async () => {
  const { env, kv } = fakeEnv();
  await handleAutopost(
    env,
    post({ folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] }),
    "settings",
    null,
    json,
  );
  await checkDrive(env, { google, now: SUN, fetchImpl: fakeDrive(FILES) });
  const beauty = JSON.parse(kv.get(AUTOPOST_KEY)).find((x) => x.drive_id === "file-beauty-0002");
  const realNow = Date.now;
  Date.now = () => SUN; // cancelling recounts slots from "now"
  try {
    assert.equal((await handleAutopost(env, post({ id: beauty.id }), "cancel", null, json)).status, 200);
  } finally {
    Date.now = realNow;
  }
  const after = JSON.parse(kv.get(AUTOPOST_KEY));
  assert.equal(after.find((x) => x.drive_id === "file-jacket-0001").at, "2026-11-23T16:00:00.000Z");
  const again = await checkDrive(env, { google, now: SUN, fetchImpl: fakeDrive(FILES) });
  assert.equal(again.found, 0);
});

test("checkDrive: failures are visible in words — no Google sign-in, no Drive right, Google refused, the file was not copied", async () => {
  const { env, kv } = fakeEnv();
  await handleAutopost(
    env,
    post({ folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] }),
    "settings",
    null,
    json,
  );
  const run = (opts) => checkDrive(env, { now: SUN, fetchImpl: fakeDrive(FILES), ...opts });
  const refusal = ({ error, params }) => ({ error, params });
  assert.equal((await run({ google: async () => null })).error, "autopost.google_not_connected");
  assert.equal(
    (await run({ google: async () => ({ token: "t", scope: "youtube.readonly" }) })).error,
    "autopost.drive_scope_missing",
  );
  assert.match(
    (
      await run({
        google: async () => {
          throw new Error("Доступ к YouTube отозван");
        },
      })
    ).error,
    /отозван/,
  );
  assert.deepEqual(
    refusal(
      await run({
        google: async () => {
          throw new Refused("social.youtube_access_revoked");
        },
      }),
    ),
    refuse("social.youtube_access_revoked"),
    "a sign-in refusal as a code is written as is",
  );
  assert.deepEqual(
    refusal(await run({ google, fetchImpl: async () => new Response("", { status: 403 }) })),
    refuse("autopost.drive_answered", { status: 403 }),
    "an empty body — the code as is",
  );
  assert.equal(JSON.parse(kv.get(DRIVE_KEY)).last.ok, false);
  assert.equal(kv.has(AUTOPOST_KEY), false, "on a failure the queue is untouched");
  assert.equal(
    (await checkDrive({ ...env, AUTOPOST: undefined }, { google, now: SUN, fetchImpl: fakeDrive(FILES) })).error,
    "autopost.storage_missing",
  );
  const broken = async (url, init) =>
    url.includes("alt=media") ? new Response("", { status: 500 }) : fakeDrive(FILES)(url, init);
  const last = await run({ google, fetchImpl: broken });
  assert.equal(last.ok, false);
  assert.match(last.error, /Скачать с Диска не вышло: 500/, "the worker writes the per-file summary in words");
  assert.deepEqual(
    last.failed.map(refusal),
    last.failed.map(() => refuse("autopost.download_failed", { status: 500 })),
    "the same reasons as codes",
  );
  assert.ok(
    JSON.parse(kv.get(AUTOPOST_KEY)).every((x) => x.status === "error"),
    "a video with an error is visible in the queue",
  );
});

test("worker: /autopost/check and queue.json — the check result, the schedule and Drive access; bad settings — 400", async () => {
  const { env } = fakeEnv();
  const logged = [];
  const deps = {
    google,
    scope: async () => DRIVE_SCOPE,
    log: async (last) => {
      logged.push(last);
    },
  };
  assert.equal(
    (await handleAutopost(env, post({}), "check", null, json, fakeDrive(FILES), deps)).status,
    409,
    "no folder set",
  );
  assert.equal(
    (
      await handleAutopost(
        env,
        post({ folder: FOLDER, days: [], from: "17:00", to: "19:00", networks: ["youtube"] }),
        "settings",
        null,
        json,
      )
    ).status,
    400,
  );
  await handleAutopost(
    env,
    post({ folder: FOLDER, days: [2], from: "10:00", to: "12:00", networks: ["youtube"] }),
    "settings",
    null,
    json,
  );
  const res = await handleAutopost(env, post({}), "check", null, json, fakeDrive([]), deps);
  const out = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual([out.check.ok, out.check.found, out.check.reason], [true, 0, "manual"]);
  assert.equal(logged.length, 1, "a manual check goes to the log through log");
  const q = await (
    await handleAutopost(env, new Request("https://s/autopost/queue.json"), "queue.json", null, json, fetch, deps)
  ).json();
  assert.deepEqual(q.schedule, { days: [2], from: "10:00", to: "12:00", tz: "Europe/Vienna" });
  assert.deepEqual([q.drive.folder_id, q.drive.access, q.drive.last.ok], [FOLDER, true, true]);
  const noScope = await (
    await handleAutopost(env, new Request("https://s/autopost/queue.json"), "queue.json", null, json, fetch, {
      scope: async () => "youtube.readonly",
    })
  ).json();
  assert.equal(noScope.drive.access, false);
});

test("admin: the «Drive pickup» block in «Connections» — state, «Check now», settings; the week and the form of «Queue» take the queue schedule", async () => {
  const NOW = Date.parse("2026-12-01T12:00:00Z");
  const base = {
    storage: true,
    publishing: false,
    picker: { configured: true },
    items: [],
    schedule: { days: [2, 5], from: "10:00", to: "12:30", tz: "Europe/Vienna" },
  };
  const conn = {
    rows: [
      {
        id: "youtube",
        name: "YouTube",
        state: "ok",
        connected: true,
        login: true,
        login_url: "https://social.example/login/youtube",
      },
    ],
  };
  const view = (drive, c = conn) => connectionsBody({ c, q: { ...base, drive } });
  const section = (html) =>
    html.split('<section class="card pb-new" aria-label="Подхват с Диска">')[1].split("</section>")[0];
  const html = view({
    folder_id: FOLDER,
    since: "2026-12-01T00:00:00Z",
    networks: ["youtube", "x"],
    access: true,
    last: { at: "2026-12-01T11:00:00Z", ok: true, found: 1, added: ["<b>новый</b>.mp4"] },
  });
  // the block lives in Connections: the title once, in the block's row; the card inside has no heading, only a screen-reader label
  assert.ok(
    html.includes(
      '<details class="blk" id="drive"><summary><h2>Подхват с Диска</h2></summary><div class="blk-b"><section class="card pb-new" aria-label="Подхват с Диска">',
    ),
    "folder set, check succeeded — the block is collapsed",
  );
  assert.deepEqual(
    [
      html.split("Подхват с Диска</h").length - 1,
      html.split('aria-label="Подхват с Диска"').length - 1,
      html.includes('id="h-drive"'),
      /<h[23][^>]*>/.test(section(html)),
    ],
    [1, 1, false, false],
    "the block heading is not repeated inside the card",
  );
  assert.ok(
    section(html).includes('action="/admin/autopost/check"') &&
      section(html).includes('action="/admin/autopost/settings"'),
  );
  assert.ok(
    html.includes("&lt;b&gt;новый&lt;/b&gt;.mp4") && !html.includes("<b>новый</b>"),
    "the file name is escaped",
  );
  assert.ok(
    html.includes(`name="folder" value="${FOLDER}"`) &&
      html.includes('name="days" value="2" checked') &&
      html.includes('name="days" value="1">') &&
      html.includes('name="from" value="10:00"') &&
      html.includes('name="to" value="12:30"'),
  );
  assert.ok(
    /name="networks" value="x" checked/.test(section(html)) &&
      /name="networks" value="youtube" checked/.test(section(html)) &&
      /name="networks" value="tiktok">/.test(section(html)),
  );
  // the week and the "schedule a publication" form stayed on Queue and use the same schedule; the block itself is gone from there
  const queue = queueView({
    q: {
      ...base,
      drive: {
        folder_id: FOLDER,
        since: "2026-12-01T00:00:00Z",
        networks: ["youtube", "x"],
        access: true,
        last: { at: "2026-12-01T11:00:00Z", ok: true, found: 1, added: [] },
      },
    },
    connections: conn,
    now: NOW,
  });
  assert.ok(
    queue.includes("слот 10:00–12:30") && queue.includes("вт, пт, 10:00–12:30") && !queue.includes("17:00–18:00"),
    "the week follows the queue schedule",
  );
  assert.ok(
    queue.includes('name="slot_iso" value="2026-12-04T09:00:00.000Z"'),
    "the form's nearest slot is Friday 10:00 Vienna time",
  );
  assert.ok(
    !queue.includes('aria-label="Подхват с Диска"') &&
      !queue.includes('id="h-drive"') &&
      !queue.includes('action="/admin/autopost/check"') &&
      !queue.includes('action="/admin/autopost/settings"') &&
      !queue.includes('name="folder"'),
    "«Queue» has no pickup block",
  );
  assert.ok(
    queue.includes(
      'Подхват роликов с Диска и права публикации в сети — в <a href="/admin/settings/connections/#drive">Подключениях</a>',
    ),
    "«Queue» says where it is now",
  );
  const noAccess = view({ folder_id: FOLDER, networks: [], access: false, last: null });
  assert.ok(
    noAccess.includes("Нет доступа к Диску") &&
      noAccess.includes('href="https://social.example/login/youtube?drive=1"'),
  );
  assert.ok(
    noAccess.includes("Войти в Google для Диска") && noAccess.includes("Просмотр файлов на Google Диске"),
    "access=false: a button and a hint about the checkbox",
  );
  const f403 = view({
    folder_id: FOLDER,
    networks: [],
    access: true,
    last: spoken({ at: "2026-12-01T11:00:00Z", ok: false, added: [], ...refuse("autopost.drive_read_denied") }),
  });
  assert.ok(
    f403.includes("Последняя проверка Диска не удалась") &&
      f403.includes('href="https://social.example/login/youtube?drive=1"') &&
      f403.includes("Войти в Google для Диска"),
    "no right: a red alert with a sign-in button",
  );
  assert.ok(f403.includes('<details class="blk" id="drive" open>'), "the check failed — the block is open");
  const apiOff = view({
    folder_id: FOLDER,
    networks: [],
    access: true,
    last: spoken({ at: "2026-12-01T11:00:00Z", ok: false, added: [], ...refuse("autopost.drive_api_disabled") }),
  });
  assert.ok(
    apiOff.includes("Последняя проверка Диска не удалась") &&
      apiOff.includes("Drive API выключен") &&
      !apiOff.includes("Войти в Google для Диска"),
    "API disabled: signing in again will not help — no big sign-in button",
  );
  const noConn = view({ folder_id: FOLDER, networks: [], access: false, last: null }, null);
  assert.ok(
    noConn.includes("/login/youtube?drive=1&") === false &&
      noConn.includes(`href="${loginUrl("youtube")}?drive=1"`) &&
      /^https:\/\/[^/]+\/admin\/settings\/connections\/login\/youtube$/.test(loginUrl("youtube")),
    "without an answer from «Connections» the sign-in address is the single admin sign-in address (shared/connections.mjs)",
  );
  assert.ok(
    noConn.includes("Состояние сетей не получено") && noConn.includes('aria-label="Подхват с Диска"'),
    "the networks did not answer — the pickup block is still there",
  );
  const okHtml = view({
    folder_id: FOLDER,
    networks: [],
    access: true,
    last: { at: "2026-12-01T11:00:00Z", ok: true, found: 0, added: [] },
  });
  assert.ok(
    !section(okHtml).includes("Войти заново") && !okHtml.includes("Войти в Google для Диска"),
    "access granted — no sign-in button in the block: it is in the «Google Drive» row of the networks table",
  );
  // the Drive right is in the networks table, the «Google Drive» row: state, sign-in button, last folder check and its error
  const withDrive = { rows: [...conn.rows, { id: "gdrive", name: "Google Диск", state: "planned" }] };
  const driveCells = (drive, c = withDrive) => view(drive, c).split('<tr id="net-gdrive">')[1].split("</tr>")[0];
  const rowOk = driveCells({
    folder_id: FOLDER,
    networks: [],
    access: true,
    last: { at: "2026-12-01T11:00:00Z", ok: true, found: 0, added: [] },
  });
  assert.ok(
    rowOk.includes('<span class="st ok">право есть</span>') &&
      rowOk.includes('<a class="btn ghost" href="https://social.example/login/youtube?drive=1">Войти заново</a>') &&
      rowOk.includes("01.12.2026, 12:00") &&
      rowOk.includes('<a href="#drive">папка задана</a>') &&
      !rowOk.includes("не подключено") &&
      !rowOk.includes("сервис не публикует"),
    "the right is granted: the Drive row is live, sign-in is «sign in again»",
  );
  const rowNo = driveCells({ folder_id: null, networks: [], access: false, last: null });
  assert.ok(
    rowNo.includes('<span class="st warn">нет права на Диск</span>') &&
      rowNo.includes(
        '<a class="btn" href="https://social.example/login/youtube?drive=1">Войти в Google для Диска</a>',
      ) &&
      rowNo.includes("папка не задана") &&
      rowNo.includes("ещё не проверялся"),
    "no right: the main sign-in button is in the network row",
  );
  const rowErr = driveCells({
    folder_id: FOLDER,
    networks: [],
    access: true,
    last: spoken({ at: "2026-12-01T11:00:00Z", ok: false, added: [], ...refuse("autopost.drive_read_denied") }),
  });
  assert.ok(
    rowErr.includes("нет права на Диск") &&
      rowErr.includes("Войти в Google для Диска") &&
      rowErr.includes('class="m-hide wrap down">У входа нет права читать Диск'),
    "the check hit the right — the same in the row, with the reason",
  );
  assert.ok(
    driveCells({ folder_id: FOLDER, networks: [], access: null, last: null }).includes(
      '<span class="st off">не проверено</span>',
    ),
    "the right is not checked — and it says so",
  );
  assert.ok(
    connectionsBody({ c: withDrive, q: null })
      .split('<tr id="net-gdrive">')[1]
      .split("</tr>")[0]
      .includes("не подключено"),
    "the queue did not answer — the row is like the others, without an invented state",
  );
  const off = view({ folder_id: null, networks: [], access: null, last: null }, null);
  assert.ok(off.includes("Папка Диска не задана") && off.includes(" disabled>Проверить сейчас"));
  assert.ok(off.includes('<details class="blk" id="drive" open>'), "no folder set — the block is open");
  const failed = view(
    {
      folder_id: FOLDER,
      networks: [],
      access: true,
      last: spoken({
        at: "2026-12-01T11:00:00Z",
        ok: false,
        added: [],
        ...refuse("autopost.drive_answered", { status: 500 }),
      }),
    },
    null,
  );
  assert.ok(failed.includes("Последняя проверка Диска не удалась") && failed.includes("Google Диск ответил 500"));
  const noQueue = connectionsBody({ c: conn, q: null });
  assert.ok(
    !noQueue.includes('id="drive"') &&
      !noQueue.includes('aria-label="Подхват с Диска"') &&
      !noQueue.includes('action="/admin/autopost/settings"'),
    "the queue did not answer — no block",
  );
  assert.ok(
    !connectionsBody({ c: conn, q: base }).includes('aria-label="Подхват с Диска"'),
    "an old worker without the drive field — no card",
  );
  assert.ok(!/<script>(?!<)/.test(html) && !/\son[a-z]+="/.test(html), "scripts only as external files");
  // page and forms: "check now" and settings return to Connections, to the block (#drive after the request)
  await withAdmin(async ({ hit, calls }) => {
    const page = await hit("/admin/settings/connections/");
    assert.equal(page.status, 200);
    const text = await page.text();
    assert.ok(
      text.includes('<a href="/admin/settings/connections/" class="cur" aria-current="page">Подключения</a>') &&
        text.includes('<script src="/admin/autopost.js" defer></script>'),
    );
    for (const old of ["/admin/system/connections/", "/admin/feeds/connections"]) {
      const r = await hit(old);
      assert.deepEqual([r.status, r.headers.get("location")], [302, "/admin/settings/connections/"], old);
    }
    for (const [path, body, api] of [
      ["/admin/autopost/check", "", "/autopost/check"],
      ["/admin/autopost/settings", "folder=x&days=2&from=10%3A00&to=12%3A30&networks=youtube", "/autopost/settings"],
    ]) {
      const res = await hit(path, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        }),
        to = new URL(res.headers.get("location"), "https://daetotyoma.com");
      assert.deepEqual(
        [res.status, to.pathname, to.searchParams.has("msg"), to.hash],
        [303, "/admin/settings/connections/", true, "#drive"],
        path,
      );
      assert.ok(
        calls.some((c) => c.method === "POST" && c.path === api),
        `${path} → social worker ${api}`,
      );
    }
  });
});

test("registry: checking Drive and the settings — Tyoma only (scope admin)", async () => {
  const by = Object.fromEntries(COMMANDS.map((c) => [c.name, c]));
  for (const name of ["autopost_check", "autopost_settings"]) {
    assert.equal(by[name].scope, "admin");
    assert.equal((await by[name].run({ role: { kind: "worker" } }, {})).ok, false);
  }
  const calls = [];
  const callSocial = async (path, init) => {
    calls.push([path, JSON.parse(init.body)]);
    return {
      ok: true,
      data: { check: { added: [] }, schedule: { days: [1], from: "17:00", to: "19:00" }, drive: { folder_id: null } },
    };
  };
  const owner = { role: { kind: "owner" }, callSocial };
  assert.ok((await by.autopost_check.run(owner)).ok);
  assert.ok(
    (
      await by.autopost_settings.run(owner, {
        folder: "x",
        days: [1],
        from: "17:00",
        to: "19:00",
        networks: ["x"],
        extra: 1,
      })
    ).ok,
  );
  assert.deepEqual(calls, [
    ["/autopost/check", {}],
    ["/autopost/settings", { folder: "x", days: [1], from: "17:00", to: "19:00", networks: ["x"] }],
  ]);
});

test("nextSlotStart: a running slot is the nearest (the same rule for the Drive pickup and the form); a finished slot — the next one", () => {
  const inSlot = Date.parse("2026-11-23T17:30:00Z");
  assert.equal(nextSlotStart(DEFAULT_SCHEDULE, inSlot), "2026-11-23T16:00:00.000Z");
  assert.equal(
    planSlots(
      [{ id: "a", status: "ready", source: "drive", file_at: "2026-11-23T17:00:00Z", at: "x" }],
      DEFAULT_SCHEDULE,
      inSlot,
    )[0].at,
    nextSlotStart(DEFAULT_SCHEDULE, inSlot),
    "the pickup takes the same slot",
  );
  assert.equal(nextSlotStart(DEFAULT_SCHEDULE, Date.parse("2026-11-23T18:00:00Z")), "2026-11-26T16:00:00.000Z");
});

test("expireCopying: «copying» past the deadline becomes «error» in words, marked for another pickup; fresh and ready ones are left alone", () => {
  const now = SUN,
    old = iso(now - COPY_TIMEOUT_MS - 1000),
    fresh = iso(now - COPY_TIMEOUT_MS + 1000);
  const mk = (id, status, updated_at) => ({
    id,
    status,
    drive_id: `drive-file-${id}00`,
    updated_at,
    created_at: updated_at,
    error: null,
  });
  const { items, expired } = expireCopying(
    [mk("a", "copying", old), mk("b", "copying", fresh), mk("c", "ready", old)],
    now,
  );
  assert.deepEqual(
    expired.map((x) => x.id),
    ["a"],
  );
  assert.deepEqual(
    items.map((x) => x.status),
    ["error", "copying", "ready"],
  );
  assert.deepEqual(
    [items[0].error, items[0].params],
    ["autopost.copy_timed_out", { minutes: 15 }],
    "the reason as a code, the deadline as a parameter",
  );
  assert.match(spoken(items[0]).error, /15 минут.*подхватится/);
  assert.equal(items[0].stale, true);
  assert.equal(
    pickNew([{ id: "drive-file-a00", createdTime: old }], items, []).length,
    1,
    "the file of a failed copy is new again",
  );
  assert.equal(
    pickNew([{ id: "drive-file-b00", createdTime: old }], items, []).length,
    0,
    "a running copy holds the file",
  );
});

test("checkDrive: a broken copy becomes an error, the slot is freed, the file is picked up by the same check", async () => {
  const { env, kv } = fakeEnv();
  await handleAutopost(
    env,
    post({ folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] }),
    "settings",
    null,
    json,
  );
  await checkDrive(env, { google, now: SUN, fetchImpl: fakeDrive(FILES) });
  const queue = JSON.parse(kv.get(AUTOPOST_KEY)),
    stuck = queue.find((x) => x.drive_id === "file-jacket-0001");
  Object.assign(stuck, { status: "copying", key: null, updated_at: iso(SUN - COPY_TIMEOUT_MS - 1000) });
  kv.set(AUTOPOST_KEY, JSON.stringify(queue));
  const last = await checkDrive(env, { google, now: SUN, fetchImpl: fakeDrive(FILES) });
  assert.deepEqual([last.ok, last.found], [true, 1]);
  const after = JSON.parse(kv.get(AUTOPOST_KEY));
  const old = after.find((x) => x.id === stuck.id),
    again = after.find((x) => x.drive_id === stuck.drive_id && x.id !== stuck.id);
  assert.deepEqual([old.status, old.stale], ["error", true]);
  assert.equal(again.status, "ready");
  assert.equal(after.filter((x) => x.status === "ready").length, 2);
});

/** A Drive error response: the body as Google sends it. */
const driveFails = (status, error) => async () => Response.json({ error }, { status });

test("the Drive refusal reason in words (№479): API disabled, no right, 401, folder not shared, the rest by the Google answer body", async () => {
  const { env } = fakeEnv();
  await handleAutopost(
    env,
    post({ folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] }),
    "settings",
    null,
    json,
  );
  const err = async (status, error) => {
    const out = await checkDrive(env, { google, now: SUN, fetchImpl: driveFails(status, error) });
    return { error: out.error, params: out.params };
  };
  const phrase = (r) => refusalPhrase(r.error, r.params);
  const off = await err(403, {
    code: 403,
    message: "Google Drive API has not been used in project 123 before or it is disabled.",
    errors: [{ reason: "accessNotConfigured" }],
    status: "PERMISSION_DENIED",
  });
  assert.deepEqual(off, refuse("autopost.drive_api_disabled"));
  assert.match(phrase(off), /Drive API выключен в проекте Google Cloud/);
  assert.doesNotMatch(phrase(off), /войдите/i, "signing in will not help here");
  assert.deepEqual(
    await err(403, {
      code: 403,
      message: "x",
      details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED" }],
    }),
    refuse("autopost.drive_api_disabled"),
    "SERVICE_DISABLED in details",
  );
  const scope = await err(403, {
    code: 403,
    message: "Insufficient Permission",
    errors: [{ reason: "insufficientPermissions" }],
  });
  assert.deepEqual(scope, refuse("autopost.drive_read_denied"));
  assert.match(phrase(scope), /нет права читать Диск: войдите в Google заново/);
  assert.deepEqual(
    await err(403, {
      code: 403,
      message: "Request had insufficient authentication scopes.",
      details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
    }),
    refuse("autopost.drive_read_denied"),
  );
  const token = await err(401, { code: 401, message: "Invalid Credentials", errors: [{ reason: "authError" }] });
  assert.deepEqual(token, refuse("autopost.google_token_rejected"));
  assert.match(phrase(token), /не принял токен.*войдите в Google заново/);
  const folder = await err(404, { code: 404, message: "File not found: abc.", errors: [{ reason: "notFound" }] });
  assert.deepEqual(folder, refuse("autopost.folder_not_shared"));
  assert.match(phrase(folder), /Папка не открыта аккаунту Google, которым вошёл воркер/);
  assert.doesNotMatch(phrase(folder), /войдите/i);
  assert.deepEqual(
    await err(403, {
      code: 403,
      message: "The user does not have sufficient permissions for this file.",
      errors: [{ reason: "insufficientFilePermissions" }],
    }),
    refuse("autopost.folder_not_shared"),
  );
  const other = await err(403, {
    code: 403,
    message: "User rate limit exceeded. Bearer ya29.SECRET-token_1",
    errors: [{ reason: "userRateLimitExceeded" }],
  });
  assert.equal(other.error, "autopost.drive_answered_reason_message");
  assert.deepEqual([other.params.status, other.params.reason], [403, "userRateLimitExceeded"]);
  assert.match(phrase(other), /^Google Диск ответил 403 \(userRateLimitExceeded\): User rate limit exceeded\./);
  assert.doesNotMatch(JSON.stringify(other), /SECRET|ya29/, "the token does not get into the text");
  const long = await err(500, { code: 500, message: "x".repeat(500) });
  assert.equal(long.error, "autopost.drive_answered_message");
  assert.equal(long.params.message.length, 200, "the Google message is up to 200 characters");
  assert.deepEqual(
    await (async () => {
      const out = await checkDrive(env, {
        google,
        now: SUN,
        fetchImpl: async () => new Response("<html>", { status: 502 }),
      });
      return { error: out.error, params: out.params };
    })(),
    refuse("autopost.drive_answered", { status: 502 }),
    "not JSON — only the code",
  );
});

test("the refusal reason when copying a file (metadata): API disabled, no right, file not shared", async () => {
  const meta = (status, error) => async (url, init) =>
    new URL(url).pathname.split("/files/")[1] ? Response.json({ error }, { status }) : Response.json({ files: FILES });
  const copy = async (status, error) => {
    // a fresh queue for each case: files of the previous check are already "seen"
    const { env } = fakeEnv();
    await handleAutopost(
      env,
      post({ folder: FOLDER, days: [1, 4], from: "17:00", to: "19:00", networks: ["youtube"] }),
      "settings",
      null,
      json,
    );
    return (await checkDrive(env, { google, now: SUN, fetchImpl: meta(status, error) })).error;
  };
  assert.match(
    await copy(403, { errors: [{ reason: "accessNotConfigured" }], message: "disabled" }),
    /Drive API выключен в проекте Google Cloud/,
  );
  assert.match(
    await copy(403, { errors: [{ reason: "insufficientPermissions" }], message: "x" }),
    /нет права читать Диск: войдите в Google заново/,
  );
  assert.match(
    await copy(403, { errors: [{ reason: "insufficientFilePermissions" }], message: "x" }),
    /Файл не открыт аккаунту Google/,
  );
});

test("the ?drive=1 sign-in result: «Drive right» — yes or no by the scope in the Google answer", () => {
  assert.match(driveLine(`https://www.googleapis.com/auth/youtube.readonly ${DRIVE_SCOPE}`), /^Право на Диск: есть\.$/);
  assert.match(
    driveLine("https://www.googleapis.com/auth/youtube.readonly"),
    /^Право на Диск: нет \(галочку не поставили\)/,
  );
  assert.match(driveLine(undefined), /^Право на Диск: нет/);
});
