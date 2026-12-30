// Content → Queue (/admin/content/queue/, functions/_lib/publish.mjs): one model "sketch × network × time × status" for the four
// former "autoposts", a weekly calendar with slots, Vienna time. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  publications,
  countByStatus,
  applyClosed,
  closeKey,
  closeSig,
  weekModel,
  weekHtml,
  listHtml,
  formHtml,
  queueView,
  parseVienna,
  viennaMs,
  nextSlot,
  todayAt,
  publishAt,
  ownCaptions,
  STATUSES,
  STATUS_ORDER,
  SLOTS,
  PUBLISHED_SHOWN,
} from "../functions/_lib/publish.mjs";
import { ACKS_KEY, CLOSE_MS } from "../functions/_lib/acks.mjs";
import { href } from "../functions/_lib/nav.mjs";
import { withAdmin } from "./setup/admin.mjs";
import { refuse } from "../shared/refusal.mjs";
import { spoken } from "../shared/phrases/refusals.mjs";
import { t } from "../shared/phrases/admin.mjs";

const NOW = Date.parse("2026-12-01T18:08:00Z"); // Tuesday, 19:08 Vienna time
const form = (o) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

test("Vienna time: DD.MM.YYYY HH:MM is parsed with winter and summer time; garbage is null", () => {
  assert.equal(parseVienna("03.12.2026 17:00"), "2026-12-03T16:00:00.000Z", "winter: UTC+1");
  assert.equal(parseVienna("3.7.2026, 9:05"), "2026-07-03T07:05:00.000Z", "summer: UTC+2");
  assert.equal(
    new Date(viennaMs(2026, 3, 29, 12)).toISOString(),
    "2026-03-29T10:00:00.000Z",
    "the day of the switch to summer time",
  );
  for (const bad of [
    "",
    "12/02/2026 05:00 PM",
    "31.02.2026 10:00",
    "03.12.2026",
    "03.12.2026 25:00",
    "2026-12-03T17:00",
  ])
    assert.equal(parseVienna(bad), null, bad);
});

test("slots: the nearest is Monday or Thursday 17:00, a running slot too (as with the Drive pickup); «today at 17:00» after 17 is tomorrow", () => {
  assert.deepEqual(SLOTS.days, [1, 4]);
  assert.equal(nextSlot(NOW), "2026-12-03T16:00:00.000Z", "Tuesday evening → Thursday 17:00");
  assert.equal(
    nextSlot(Date.parse("2026-12-03T16:00:00Z")),
    "2026-12-03T16:00:00.000Z",
    "exactly at the slot — it is running",
  );
  assert.equal(
    nextSlot(Date.parse("2026-12-03T18:00:00Z")),
    "2026-12-07T16:00:00.000Z",
    "the slot is over — the next one",
  );
  assert.equal(nextSlot(Date.parse("2026-12-03T10:00:00Z")), "2026-12-03T16:00:00.000Z", "Thursday morning — today");
  assert.deepEqual(todayAt(NOW), {
    iso: "2026-12-02T16:00:00.000Z",
    label: t("publish.tomorrowAt", { time: "17:00" }),
  });
  assert.deepEqual(todayAt(Date.parse("2026-12-01T09:00:00Z")), {
    iso: "2026-12-01T16:00:00.000Z",
    label: t("publish.todayAt", { time: "17:00" }),
  });
  assert.equal(publishAt(form({ when: "slot" }), NOW), "2026-12-03T16:00:00.000Z");
  assert.equal(publishAt(form({ when: "today" }), NOW), "2026-12-02T16:00:00.000Z");
  assert.equal(publishAt(form({ when: "custom", at_text: "10.12.2026 18:30" }), NOW), "2026-12-10T17:30:00.000Z");
  assert.equal(
    publishAt(form({ when: "custom", at_text: "завтра" }), NOW),
    "",
    "not parsed — empty: the worker will answer that a time is needed",
  );
  assert.equal(
    publishAt(form({ at_iso: "2026-12-04T16:00:00.000Z" }), NOW),
    "2026-12-04T16:00:00.000Z",
    "the old form field works as before",
  );
  assert.deepEqual(ownCaptions(form({ caption_x: " коротко ", caption_youtube: "", caption_myspace: "нет такой" })), {
    x: "коротко",
  });
});

const SOURCES = {
  autopost: {
    publishing: false,
    items: [
      {
        id: "a1",
        status: "error",
        name: "snape.mp4",
        error: "Файл больше <b>1 ГБ</b>",
        at: "2026-12-03T16:00:00Z",
        networks: ["youtube"],
      },
      {
        id: "a2",
        status: "ready",
        name: "hogwarts.mp4",
        at: "2026-12-03T16:00:00Z",
        networks: ["youtube", "tiktok"],
        caption: "подпись",
        captions: { youtube: "своя" },
      },
      { id: "a3", status: "copying", name: "draco.mp4", at: "2026-12-07T16:00:00Z", networks: ["tiktok"] },
      {
        id: "a4",
        status: "cancelled",
        name: "old.mp4",
        at: "2026-11-01T16:00:00Z",
        updated_at: "2026-11-01T10:00:00Z",
        networks: ["x"],
      },
    ],
  },
  drafts: {
    drafts: [
      {
        id: "d1",
        rev: "abc12345",
        title: "Пиджак",
        text: '<a href="https://x">Новый</a>',
        plain: "Новый <скетч>",
        status: "pending",
        at: "2026-12-01T16:54:37Z",
      },
    ],
    decided: [
      { id: "d2", title: "Согласован", plain: "t", status: "yes", by: "админ", at: "2026-12-01T10:00:00Z" },
      {
        id: "d0",
        title: "Вышел",
        status: "published",
        posts: [1150],
        at: "2026-11-24T10:00:00Z",
        published_at: "2026-11-24T17:00:00Z",
      },
      { id: "dx", title: "Отклонён", status: "no", reason: "длинно", at: "2026-11-30T10:00:00Z" },
      { id: "ds", title: "Застрял", status: "stuck", by: "audience-head", at: "2026-11-29T10:00:00Z" },
    ],
  },
  autocomment: {
    networks: {
      youtube: {
        connected: true,
        enabled: true,
        can_comment: true,
        commented: 1,
        used: { 1: "2026-11-26T21:01:49Z" },
        // the worker gives the reason as a code; call() puts the phrase in as a line (shared/phrases/refusals.mjs)
        preview: spoken({
          action: "skip",
          reason: refuse("socialcomment.already_commented", { at: "2026-11-26T21:01:49.127Z" }),
          video: { url: "https://www.youtube.com/shorts/x" },
        }),
      },
      instagram: { connected: true, enabled: true, can_comment: false, commented: 0, used: {} },
      tiktok: { connected: true, enabled: false, can_comment: true },
    },
  },
  tgedit: {
    feed: { packages: [{ package: "990-fix" }] },
    skipped: [
      {
        package: "475-cleanup",
        at: "2026-11-26T11:46:22Z",
        post: 1086,
        action: "edit",
        status: "skipped",
        reason: "formatting",
      },
      { package: "old", at: "2026-10-01T10:00:00Z", post: 1, action: "edit", status: "skipped", reason: "x" },
    ],
    archive: [
      { package: "475-cleanup", at: "2026-11-26T11:46:22Z", post: 1142, action: "delete", status: "applied" },
      { package: "1175-v3", at: "2026-11-27T12:24:00Z", post: 1175, action: "edit", status: "applied" },
    ],
  },
};

test("one model for four channels: the same statuses, what needs action first; old and withdrawn items stay quiet", () => {
  const rows = publications({ ...SOURCES, now: NOW });
  assert.deepEqual(Object.keys(STATUSES), ["approval", "error", "queued", "draft", "published", "closed"]);
  assert.ok(
    rows.every((r) => STATUSES[r.status] && r.channel && r.title && Array.isArray(r.networks)),
    "every row has a channel, a title, networks and a status from the shared set",
  );
  const by = (s) => rows.filter((r) => r.status === s).map((r) => r.id);
  assert.deepEqual(by("approval"), ["telegram:d1"]);
  assert.deepEqual(
    by("error").sort(),
    ["comment:instagram", "edit:error", "telegram:ds", "video:a1"],
    "an approved post missing from the channel is an error, not a quiet queue",
  );
  assert.equal(
    rows.find((r) => r.id === "telegram:d1").text,
    "Новый <скетч>",
    "the approver sees the text as the reader does, without markup",
  );
  assert.deepEqual(rows.find((r) => r.id === "telegram:d1").actions, [["approve", "d1", "abc12345"]]);
  assert.deepEqual(
    by("queued").sort(),
    ["edit:queued", "telegram:d2", "video:a2", "video:a3"],
    "an approved post waits for publication",
  );
  assert.deepEqual(by("draft"), ["comment:tiktok"]);
  assert.deepEqual(by("published").sort(), ["comment:youtube", "edit:published", "telegram:d0"]);
  assert.equal(
    rows.find((r) => r.id === "comment:youtube").note,
    "комментариев вышло: 1; последний ролик — уже был комментарий (один на ролик)",
    "the reason of the last decision is a phrase, without a time",
  );
  assert.deepEqual(by("closed"), ["telegram:dx"], "withdrawn more than two weeks ago does not get into the list");
  assert.deepEqual(
    rows.map((r) => STATUS_ORDER.indexOf(r.status)).filter((i) => i >= 0),
    [...rows.map((r) => STATUS_ORDER.indexOf(r.status)).filter((i) => i >= 0)].sort((a, b) => a - b),
    "status order",
  );
  assert.equal(
    rows.find((r) => r.id === "video:a1").note,
    "Файл больше 1 ГБ",
    "the error reason without foreign markup",
  );
  assert.match(
    rows.find((r) => r.id === "edit:error").title,
    /пропущено — 1/,
    "channel edits are one row per status; older than two weeks are not counted",
  );
  assert.match(rows.find((r) => r.id === "edit:published").title, /выполнено — 2/);
  assert.ok(
    rows.filter((r) => r.channel === "edit").length === 3 &&
      rows.filter((r) => r.channel === "edit").every((r) => r.page.startsWith("/admin/settings/status/")),
    "channel edits line by line are in State (the former Channel edits page is gone)",
  );
  assert.deepEqual(countByStatus(rows), { approval: 1, error: 4, queued: 4, draft: 1, published: 3 });
  assert.deepEqual(publications({}), [], "the sources did not answer — an empty list, not a crash");
});

test("week: from Monday, Monday and Thursday slots, publications by Vienna days; neighbouring weeks as links", () => {
  const rows = publications({ ...SOURCES, now: NOW });
  const w = weekModel(rows, { now: NOW });
  assert.deepEqual([w.monday, w.prev, w.next, w.current], ["2026-11-30", "2026-11-23", "2026-12-07", "2026-11-30"]);
  assert.deepEqual(
    w.days.map((d) => d.label),
    ["пн 30.11", "вт 01.12", "ср 02.12", "чт 03.12", "пт 04.12", "сб 05.12", "вс 06.12"],
  );
  assert.deepEqual(
    w.days.filter((d) => d.slot).map((d) => d.day),
    ["2026-11-30", "2026-12-03"],
  );
  assert.deepEqual(
    w.days.map((d) => d.items.length),
    [0, 2, 0, 2, 0, 0, 0],
    "two userbot posts on Tuesday (the day they came), two videos on Thursday; withdrawn items stay out of the calendar",
  );
  assert.ok(w.days[1].today && w.days[0].past && !w.days[3].past);
  assert.equal(weekModel(rows, { now: NOW, from: "2026-12-09" }).monday, "2026-12-07");
  assert.equal(
    weekModel(rows, { now: NOW, from: "<script>" }).monday,
    "2026-11-30",
    "a foreign week value gives the current week",
  );
  const html = weekHtml(w, href("content.queue"));
  assert.ok(
    html.includes("слот 17:00–19:00") &&
      html.includes('href="/admin/content/queue/?week=2026-12-07#week"') &&
      html.includes(t("publish.slotFree")) === false,
  );
  assert.ok(
    weekHtml(weekModel([], { now: NOW }), "/x/").includes(t("publish.slotFree")),
    "a future slot without publications is called free",
  );
});

test("a planned post waits in the queue at its hour; one edited in Telegram has the release button; a withdrawn one left there is an error", () => {
  const planned = {
    title: "Post",
    by: "audience-head",
    at: "2026-12-01T10:00:00Z",
    publish_at: "2026-12-20T17:00:00Z",
  };
  const rows = publications({
    drafts: {
      drafts: [],
      decided: [
        { ...planned, id: "p1", status: "scheduled" },
        { ...planned, id: "p2", status: "scheduled", edited_in_telegram: "2026-12-02T09:00:00Z" },
        { ...planned, id: "p3", status: "no", reason: "plan changed", left_in_telegram: "2026-12-02T09:00:00Z" },
        { ...planned, id: "p4", status: "no", reason: "plan changed", left_in_telegram: "x", telegram_msg: 816 },
        { ...planned, id: "p5", status: "no", reason: "plan changed" },
      ],
    },
    now: NOW,
  });
  const row = (id) => rows.find((r) => r.id === `telegram:${id}`);
  assert.deepEqual(
    ["p1", "p2", "p3", "p4", "p5"].map((id) => row(id).status),
    ["queued", "queued", "error", "error", "closed"],
  );
  assert.equal(row("p1").at, planned.publish_at, "the row stands at the hour the post goes out");
  assert.equal(row("p1").note, t("publish.approvedBy", { by: "audience-head" }));
  assert.equal(row("p1").actions, undefined);
  assert.deepEqual(row("p2").actions, [["release", "p2"]]);
  assert.equal(row("p3").note, t("publish.leftInTelegram"));
  assert.equal(row("p4").note, t("publish.leftInTelegramMsg", { msg: 816 }));
  const html = listHtml(rows.filter((r) => r.status !== "closed"));
  assert.equal(html.split('action="/admin/publish/release"').length - 1, 1, "one button, on the marked post");
  assert.ok(html.includes('name="id" value="p2"') && html.includes(t("publish.release")));
});

test("list and form: actions by status, text escaped, networks from the directory, an unconnected one cannot be chosen", () => {
  const rows = publications({ ...SOURCES, now: NOW });
  const html = listHtml(
    rows.filter((r) => r.status !== "closed"),
    { connections: { instagram: { login_url: "https://social.test/login/instagram" } } },
  );
  assert.ok(
    html.includes('action="/admin/publish/approve"') &&
      html.includes('name="verdict" value="yes"') &&
      html.includes('name="reason" required'),
    "approval: approve or reject with a reason",
  );
  assert.ok(
    html.includes('action="/admin/autopost/cancel"') &&
      html.includes(`>${t("publish.retry")}</a>`) &&
      html.includes(`>${t("publish.cancel")}</button>`),
    "an error offers «retry» or «withdraw»",
  );
  assert.ok(html.includes(`href="https://social.test/login/instagram">${t("publish.connect")}</a>`));
  assert.ok(
    listHtml(rows.filter((r) => r.id === "comment:instagram")).includes(
      `<a class="btn ghost" href="/admin/settings/connections/">${t("publish.connect")}</a>`,
    ),
    "no sign-in address — «Connect» leads to Connections",
  );
  // an error can be closed: the form carries the row key and the cause fingerprint; other statuses have no such button
  const errs = rows.filter((r) => r.status === "error");
  assert.equal(
    html.split('action="/admin/content/queue/close"').length - 1,
    errs.length,
    "«close» is on every error and only on errors",
  );
  for (const r of errs)
    assert.ok(
      html.includes(
        `<form method="post" action="/admin/content/queue/close"><input type="hidden" name="key" value="${closeKey(r)}"><input type="hidden" name="sig" value="${closeSig(r)}"><button type="submit" class="light" title="${t("publish.closeHint")}">${t("publish.close")}</button></form>`,
      ),
      `close: ${r.id}`,
    );
  assert.ok(
    !listHtml(rows.filter((r) => r.status !== "closed" && r.status !== "error")).includes("/admin/content/queue/close"),
  );
  assert.ok(
    /<a href="\/admin\/settings\/status\/[^"]*">Правки канала: пропущено — 1<\/a>/.test(html),
    "the channel edits row leads to State",
  );
  assert.ok(html.includes("Новый &lt;скетч&gt;") && !html.includes("<скетч>"));
  assert.ok(html.includes(`подпись · ${t("publish.ownFor", { nets: "YouTube" })}`));
  const many = Array.from({ length: PUBLISHED_SHOWN + 3 }, (_, i) => ({
    id: `p${i}`,
    channel: "telegram",
    title: `пост ${i}`,
    networks: ["telegram"],
    at: "2026-11-30T10:00:00Z",
    status: "published",
  }));
  assert.ok(
    listHtml(many).includes(`<summary>${t("publish.moreN", { count: 3 })}</summary>`) &&
      !listHtml(many, { full: true }).includes("<summary>ещё"),
    "published items are collapsed until a status is chosen by the filter",
  );
  const conn = {
    tiktok: { connected: true },
    youtube: { connected: true },
    instagram: { connected: false, login_url: "https://social.test/login/instagram" },
  };
  const f = formHtml({ q: { storage: true, picker: { configured: true, key: "k" } }, conn, now: NOW });
  assert.ok(
    /name="networks" value="tiktok"> /.test(f) &&
      /name="networks" value="instagram" disabled>/.test(f) &&
      /name="networks" value="x" disabled>/.test(f),
    "connected ones are active, the rest grey",
  );
  assert.ok(f.includes(`href="https://social.test/login/instagram">${t("publish.connectLower")}</a>`));
  assert.ok(
    f.includes('name="caption_tiktok"') && f.includes('maxlength="2200"') && !f.includes('name="caption_instagram"'),
    "an own caption only for connected networks, with the network limit",
  );
  assert.ok(
    f.includes('value="slot" checked') &&
      f.includes("чт 03.12.2026, 17:00") &&
      f.includes(t("publish.tomorrowAt", { time: "17:00" })) &&
      f.includes('name="at_text"'),
  );
  assert.ok(/name="trial" value="1" disabled>/.test(f), "a place for the trial mode: off");
  assert.ok(f.includes("data-guard"), "leaving an unsaved form asks first");
});

test("page: channels in one list, a status filter, a source that did not answer is named; writes go through forms", async () => {
  const html = queueView({
    q: SOURCES.autopost,
    drafts: SOURCES.drafts,
    autocomment: SOURCES.autocomment,
    tgedit: SOURCES.tgedit,
    connections: { rows: [] },
    errors: ["автокомментарий: не успел ответить"],
    now: NOW,
  });
  for (const word of [
    t("publish.channelVideo"),
    t("publish.channelTelegram"),
    t("publish.channelComment"),
    t("publish.channelEdit"),
  ])
    assert.ok(html.includes(word), word);
  assert.ok(html.includes("автокомментарий: не успел ответить") && html.includes(t("publish.retry")));
  assert.ok(html.includes("?status=error") && html.includes(t("publish.publishingOff")));
  assert.ok(
    html.includes('href="/admin/content/queue/?status=error"') &&
      html.includes('href="/admin/content/queue/?status=approval"') &&
      !html.includes("/admin/publish/queue/"),
    "filters are on the new page address",
  );
  // five sections: the page is Queue of the Content section; Drive pickup and publishing rights moved to Connections, channel posts —
  // to Video, channel edits — to the State log
  assert.ok(
    html.includes(
      `<a href="/admin/content/plan/" data-i="content" class="cur" aria-current="page">${t("nav.content")}</a>`,
    ) && html.includes(`<a href="/admin/content/queue/" class="cur" aria-current="page">${t("nav.content.queue")}</a>`),
    "the menu highlights the Content section and the Queue page",
  );
  assert.ok(
    html.includes(
      'Включается галочкой в настройках подхвата с Диска — <a href="/admin/settings/connections/#drive">Подключения</a>; там же видно, у каких сетей есть право публикации.',
    ),
  );
  assert.ok(
    html.includes(
      t("publish.footerHtml", {
        connections: "/admin/settings/connections/#drive",
        posts: "/admin/content/video/posts/",
        log: "/admin/settings/status/?log=edits#log",
      }),
    ),
  );
  assert.ok(
    !html.includes('aria-label="Подхват с Диска"') &&
      !html.includes('id="h-drive"') &&
      !html.includes('action="/admin/autopost/settings"') &&
      !html.includes("Публикация в сети</h2>"),
    "the Drive pickup and Publishing to networks blocks are no longer on Queue",
  );
  for (const old of ["/admin/publish/telegram/", "/admin/publish/channel-edits/", "/admin/system/connections/"])
    assert.ok(!html.includes(old), `no old address in the markup: ${old}`);
  const only = queueView({ q: SOURCES.autopost, drafts: SOURCES.drafts, status: "approval", now: NOW });
  assert.ok(only.includes("Пиджак") && !only.includes("hogwarts.mp4</b>"), "the filter leaves one status");
  await withAdmin(async ({ hit, calls }) => {
    const page = await hit("/admin/content/queue/?week=2026-12-07");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /apis\.google\.com/);
    const moved = await hit("/admin/publish/queue/?week=2026-12-07");
    assert.deepEqual(
      [moved.status, moved.headers.get("location")],
      [302, "/admin/content/queue/?week=2026-12-07"],
      "the old address redirects with the same query",
    );
    const older = await hit("/admin/autopost/?status=error");
    assert.deepEqual(
      [older.status, older.headers.get("location")],
      [302, "/admin/content/queue/?status=error"],
      "and so does the address from before the six sections",
    );
    const approve = await hit("/admin/publish/approve", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "id=d1&rev=abc12345&verdict=yes",
    });
    assert.equal(approve.status, 303);
    assert.ok(approve.headers.get("location").startsWith("/admin/content/queue/?msg="));
    const release = await hit("/admin/publish/release", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "id=d2",
    });
    assert.equal(release.status, 303);
    assert.ok(release.headers.get("location").startsWith("/admin/content/queue/"));
    assert.ok(
      calls.some((c) => {
        const body = JSON.parse(c.body || "{}");
        return (
          c.path === "/api/tg-posts" && body.release_tg_edit === true && body.id === "d2" && body.actor_id === "admin"
        );
      }),
      "the release went to the worker with the post_release command, signed by the owner",
    );
    assert.ok(
      calls.some(
        (c) => c.method === "POST" && c.path === "/api/tg-posts" && JSON.parse(c.body || "{}").rev === "abc12345",
      ),
      "the decision and rev went to the worker with the post_approve command",
    );
    const add = await hit("/admin/autopost", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "file_id=1AbCdEfGhIjKlMnOp&access_token=t&networks=youtube&when=slot&caption_youtube=x",
    });
    assert.equal(add.status, 303, "queueing stays on the old form address, without a redirect to another path");
    assert.ok(calls.some((c) => c.method === "POST" && c.path === "/autopost/add"));
  });
});

test("closing an error: the row key and the cause fingerprint; a closed one leaves the error counter and comes back when the cause changes", () => {
  const rows = publications({ ...SOURCES, now: NOW });
  const a1 = rows.find((r) => r.id === "video:a1"),
    ds = rows.find((r) => r.id === "telegram:ds"),
    ig = rows.find((r) => r.id === "comment:instagram");
  // the key is "queue:<row id>" (fits the marks store), the fingerprint is the row's time, and without a time — the cause text
  assert.deepEqual(
    [closeKey(a1), closeKey(ds), closeKey(ig)],
    ["queue:video:a1", "queue:telegram:ds", "queue:comment:instagram"],
  );
  assert.deepEqual(
    [closeSig(a1), closeSig(ds), closeSig(ig)],
    ["2026-12-03T16:00:00Z", "2026-11-29T10:00:00Z", "у входа нет права на комментарии: войдите в сеть заново"],
  );
  assert.equal(
    closeKey({ id: "video:<x> y/1" }),
    "queue:video:_x__y_1",
    "foreign characters in an id become underscores",
  );
  assert.equal(
    closeKey({ id: `video:${"я".repeat(200)}` }).length,
    "queue:".length + 110,
    "the key is not longer than the limit",
  );
  assert.deepEqual(
    [closeSig({}), closeSig({ note: "причина" }), closeSig({ at: "2026-12-01T00:00:00Z", note: "причина" })],
    ["", "причина", "2026-12-01T00:00:00Z"],
  );
  assert.ok(
    rows.every((r) => /^queue:[\w.:-]{1,120}$/.test(closeKey(r))),
    "the marks store accepts every row key",
  );

  const before = countByStatus(rows);
  assert.deepEqual(before, { approval: 1, error: 4, queued: 4, draft: 1, published: 3 });
  assert.deepEqual(applyClosed(rows, {}, NOW), rows, "no marks — the same rows");
  // a video (by time) and the autocomment (by cause text) are closed: both errors left the counter
  const acks = {
    [closeKey(a1)]: { closed: NOW - 3_600_000, sig: closeSig(a1) },
    [closeKey(ig)]: { closed: NOW - 3_600_000, sig: closeSig(ig) },
  };
  const closed = applyClosed(rows, acks, NOW);
  assert.deepEqual(
    countByStatus(closed),
    { ...before, error: 2 },
    "closed errors are not counted; other statuses untouched",
  );
  assert.deepEqual(
    closed.filter((r) => r.closed_error).map((r) => [r.id, r.status]),
    [
      ["video:a1", "closed"],
      ["comment:instagram", "closed"],
    ],
  );
  assert.deepEqual(
    closed.filter((r) => !r.closed_error),
    rows.filter((r) => r !== a1 && r !== ig),
    "the other rows are as they were",
  );
  assert.equal(
    closed.length,
    rows.length,
    "rows do not vanish: a closed one stays in the list with the «withdrawn» status",
  );
  assert.ok(
    rows.find((r) => r.id === "video:a1").status === "error" && !("closed_error" in a1),
    "the source rows do not change",
  );
  // the cause changed — the error comes back by itself: the video failed again at another time, the autocomment has another text
  const again = publications({
    ...SOURCES,
    autopost: {
      ...SOURCES.autopost,
      items: SOURCES.autopost.items.map((x) => (x.id === "a1" ? { ...x, at: "2026-12-07T16:00:00Z" } : x)),
    },
    autocomment: { networks: { ...SOURCES.autocomment.networks, instagram: { connected: false } } },
    now: NOW,
  });
  assert.deepEqual(countByStatus(applyClosed(again, acks, NOW)), before, "a new cause — both errors are counted again");
  assert.ok(applyClosed(again, acks, NOW).every((r) => !r.closed_error));
  // an "acknowledged" mark (a number) on a queue error holds until its expiry; a forgotten "closed" does not hide the error longer than CLOSE_MS
  assert.equal(countByStatus(applyClosed(rows, { [closeKey(a1)]: NOW + 1 }, NOW)).error, 3);
  assert.equal(countByStatus(applyClosed(rows, { [closeKey(a1)]: NOW - 1 }, NOW)).error, 4);
  assert.equal(
    countByStatus(applyClosed(rows, { [closeKey(a1)]: { closed: NOW - CLOSE_MS + 1, sig: closeSig(a1) } }, NOW)).error,
    3,
  );
  assert.equal(
    countByStatus(applyClosed(rows, { [closeKey(a1)]: { closed: NOW - CLOSE_MS, sig: closeSig(a1) } }, NOW)).error,
    4,
    "the close period is over",
  );
  // only an error is closed: a mark with the key of a row of another status changes nothing
  const a2 = rows.find((r) => r.id === "video:a2");
  assert.deepEqual(applyClosed(rows, { [closeKey(a2)]: { closed: NOW, sig: closeSig(a2) } }, NOW), rows);
});

test("page: closed errors are a separate «Closed errors: N» list with «reopen»; close and reopen are forms", async () => {
  const rows = publications({ ...SOURCES, now: NOW });
  const a1 = rows.find((r) => r.id === "video:a1"),
    ds = rows.find((r) => r.id === "telegram:ds");
  const acks = {
    [closeKey(a1)]: { closed: NOW - 3_600_000, sig: closeSig(a1) },
    [closeKey(ds)]: { closed: NOW - 3_600_000, sig: closeSig(ds) },
  };
  const opts = {
    q: SOURCES.autopost,
    drafts: SOURCES.drafts,
    autocomment: SOURCES.autocomment,
    tgedit: SOURCES.tgedit,
    connections: { rows: [] },
    now: NOW,
  };
  const open = queueView(opts),
    html = queueView({ ...opts, acks });
  assert.ok(
    open.includes(`<h3 class="pb-g">${t("publish.groupError")} <span class="muted">4</span></h3>`) &&
      !open.includes("Закрытые ошибки") &&
      !open.includes("/admin/content/queue/reopen"),
    "without marks — four errors, no closed list",
  );
  assert.equal(open.split('action="/admin/content/queue/close"').length - 1, 4);
  assert.ok(
    html.includes(`<h3 class="pb-g">${t("publish.groupError")} <span class="muted">2</span></h3>`) &&
      html.includes(`<summary>${t("publish.closedErrors", { count: 2 })}</summary>`),
    "closed ones left the counter for their own list",
  );
  assert.equal(html.split('action="/admin/content/queue/close"').length - 1, 2, "«close» only on the remaining errors");
  for (const r of [a1, ds])
    assert.ok(
      html.includes(
        `<form method="post" action="/admin/content/queue/reopen"><input type="hidden" name="key" value="${closeKey(r)}"><button type="submit" class="light">${t("publish.reopen")}</button></form>`,
      ),
      `reopen: ${r.id}`,
    );
  assert.equal(html.split('action="/admin/content/queue/reopen"').length - 1, 2);
  assert.ok(
    html.includes(
      '<li class="pb-row s-closed"><div class="pb-main"><div class="pb-title"><b>snape.mp4</b></div><div class="pb-note muted">Файл больше 1 ГБ</div></div>',
    ),
    "a closed one shows the title and the cause",
  );
  assert.ok(
    html.indexOf(`<summary>${t("publish.closedErrors", { count: 2 })}</summary>`) > html.indexOf('id="list"') &&
      html.indexOf(`<summary>${t("publish.closedErrors", { count: 2 })}</summary>`) < html.indexOf('id="new"'),
    "the closed list is under the publications, before the form",
  );
  const errorsOnly = queueView({ ...opts, acks, status: "error" });
  assert.ok(
    errorsOnly.includes(`<h3 class="pb-g">${t("publish.groupError")} <span class="muted">2</span></h3>`) &&
      !errorsOnly.includes("<b>snape.mp4</b></div>\n"),
    "the Errors filter does not show a closed one as a list row",
  );
  await withAdmin(async ({ hit, kv }) => {
    const post = (path, body, headers = {}) =>
      hit(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body });
    const t0 = Date.now();
    const close = await post(
      "/admin/content/queue/close",
      `key=${encodeURIComponent(closeKey(a1))}&sig=${encodeURIComponent(closeSig(a1))}`,
    );
    assert.equal(close.status, 303);
    assert.ok(decodeURIComponent(close.headers.get("location")).includes(t("today.ackClosed")));
    const mark = JSON.parse(kv.get(ACKS_KEY))["queue:video:a1"];
    assert.ok(
      mark.sig === "2026-12-03T16:00:00Z" && mark.closed >= t0 && mark.closed <= Date.now(),
      "the mark is in the same store as the Today alerts",
    );
    assert.equal(
      countByStatus(applyClosed(rows, JSON.parse(kv.get(ACKS_KEY)))).error,
      3,
      "the written mark hides exactly this error",
    );
    const reopen = await post("/admin/content/queue/reopen", `key=${encodeURIComponent(closeKey(a1))}`);
    assert.equal(reopen.status, 303);
    assert.ok(decodeURIComponent(reopen.headers.get("location")).includes(t("today.ackReopened")));
    assert.deepEqual(JSON.parse(kv.get(ACKS_KEY)), {});
    assert.ok(
      decodeURIComponent(
        (await post("/admin/content/queue/close", "key=%3Cscript%3E&sig=x")).headers.get("location"),
      ).includes(t("today.ackNoRow")),
    );
    assert.equal(
      (
        await post("/admin/content/queue/close", `key=${encodeURIComponent(closeKey(a1))}&sig=x`, {
          "sec-fetch-site": "cross-site",
        })
      ).status,
      403,
      "a foreign form is not accepted",
    );
    assert.deepEqual(JSON.parse(kv.get(ACKS_KEY)), {});
  });
});

test("close and reopen an error: after the write the page opens with the message (?msg= in the query) and at the list (#list after the query)", async () => {
  // the server reads the message from the request: the anchor must come after it, otherwise "?msg=…" goes into the anchor — no message and #list is not found
  await withAdmin(async ({ hit }) => {
    const post = (path, body) =>
      hit(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    for (const [path, body, said] of [
      ["/admin/content/queue/close", "key=queue%3Avideo%3Aa1&sig=x", t("today.ackClosed")],
      ["/admin/content/queue/reopen", "key=queue%3Avideo%3Aa1", t("today.ackReopened")],
      ["/admin/content/queue/close", "key=%3Cscript%3E&sig=x", t("today.ackNoRow")],
    ]) {
      const res = await post(path, body),
        to = new URL(res.headers.get("location"), "https://daetotyoma.com");
      assert.equal(res.status, 303);
      assert.deepEqual(
        [to.pathname, to.searchParams.get("msg"), to.hash],
        ["/admin/content/queue/", said, "#list"],
        `${path}: ${res.headers.get("location")}`,
      );
    }
  });
});

test("published outputs (№626): links to Telegram and networks only from command answers; no address — a grey label", () => {
  const rows = publications({
    now: NOW,
    autopost: {
      items: [
        {
          id: "v1",
          status: "published",
          name: "a.mp4",
          at: "2026-12-01T10:00:00Z",
          networks: ["youtube", "tiktok", "instagram"],
          posts: {
            youtube: { status: "published", url: "https://youtu.be/abc" },
            tiktok: { status: "published", url: "https://www.tiktok.com/@x/video/1" },
            instagram: { status: "error", url: "https://evil.example/not-published" },
          },
        },
        { id: "v2", status: "published", name: "b.mp4", at: "2026-12-01T11:00:00Z", networks: ["youtube"], posts: {} },
      ],
    },
    drafts: {
      drafts: [],
      decided: [
        {
          id: "t1",
          title: "Пост",
          status: "published",
          posts: [1182, "x", -1],
          links: { tiktok: "https://go.test/t1", youtube: "http://insecure", myspace: "https://x.test" },
          at: "2026-12-01T09:00:00Z",
          published_at: "2026-12-01T09:30:00Z",
        },
        {
          id: "t2",
          title: "Без номера",
          status: "published",
          posts: [],
          links: {},
          at: "2026-12-01T08:00:00Z",
          published_at: "2026-12-01T08:30:00Z",
        },
      ],
    },
  });
  const links = (id) => rows.find((r) => r.id === id).links;
  assert.deepEqual(
    links("video:v1"),
    [
      ["youtube", "https://youtu.be/abc"],
      ["tiktok", "https://www.tiktok.com/@x/video/1"],
    ],
    "only networks where the post is out",
  );
  assert.deepEqual(links("video:v2"), []);
  assert.deepEqual(
    links("telegram:t1"),
    [
      ["telegram", "https://t.me/da_eto_tyoma/1182"],
      ["tiktok", "https://go.test/t1"],
    ],
    "the channel post address comes from the id; foreign networks and http are not taken",
  );
  assert.deepEqual(links("telegram:t2"), []);
  const html = listHtml(rows);
  assert.equal(html.split('class="pb-link"').length - 1, 4, "four link buttons to the outputs");
  assert.equal(
    html.split(t("publish.noLink")).length - 1,
    2,
    "without a known address — a grey label, no address is made up",
  );
  assert.ok(
    html.includes('href="https://t.me/da_eto_tyoma/1182" target="_blank" rel="noopener">Telegram '),
    "Telegram is a real link",
  );
  const week = weekHtml(weekModel(rows, { now: NOW }), "/x/");
  assert.ok(week.includes('href="https://youtu.be/abc"'), "the calendar shows the outputs too");
});
