// Автокомментарий канала под новым роликом (#110/#111): ротация банка, один комментарий на ролик, выключено по умолчанию.
// Чистые функции из workers/social/src/autocomment.mjs и банк data/comment-bank.json. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decide, pickQuestion, remember, logEntry, commentText } from "../workers/social/src/autocomment.mjs";

const BANK = JSON.parse(readFileSync(new URL("../data/comment-bank.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-11-25T12:00:00Z");
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const video = (id, hoursAgo = 1) => ({
  id,
  published_at: iso(NOW - hoursAgo * 3600_000),
  url: `https://www.youtube.com/shorts/${id}`,
});
const on = { ...BANK, enabled: { youtube: true, instagram: true } };

test("банк: утверждённые 38 вопросов из #112 без 20 и 33, номера уникальны, публикация включена в обеих сетях (ок Тёмы, #296, #300)", () => {
  const ns = BANK.questions.map((x) => x.n);
  assert.equal(ns.length, 38);
  assert.equal(new Set(ns).size, 38);
  assert.ok(!ns.includes(20) && !ns.includes(33));
  assert.deepEqual(BANK.enabled, { youtube: true, instagram: true });
  assert.equal(BANK.repeat_days, 30);
  assert.match(BANK.frame, /^объясни тёме 🤔 \{q\} — лучшее объяснение закреплю$/);
  assert.equal(
    commentText(BANK, BANK.questions[0]),
    "объясни тёме 🤔 что тут вообще произошло? — лучшее объяснение закреплю",
  );
});

test("выключенный флаг → пробный режим, ничего не публикуется (даже с правом)", () => {
  const off = { ...BANK, enabled: { youtube: false, instagram: false } };
  const d = decide({ network: "youtube", bank: off, video: video("a"), canComment: true, now: NOW });
  assert.equal(d.action, "dry-run");
  assert.deepEqual(d.reason, { error: "socialcomment.disabled", params: { network: "youtube" } });
  assert.equal(d.question.n, 1);
});

test("пустой банк → пропуск, даже если включено и право есть", () => {
  for (const bank of [{ ...on, questions: [] }, { enabled: { youtube: true } }, null]) {
    assert.equal(decide({ network: "youtube", bank, video: video("a"), canComment: true, now: NOW }).action, "skip");
  }
});

test("нет права на комментарий → пробный режим с подсказкой, как дать право", () => {
  const d = decide({ network: "youtube", bank: on, video: video("a"), canComment: false, now: NOW });
  assert.equal(d.action, "dry-run");
  assert.deepEqual(d.reason, {
    error: "socialcomment.no_scope",
    params: { scope: "https://www.googleapis.com/auth/youtube.force-ssl", login: "/login/youtube?comments=1" },
  });
  assert.deepEqual(
    decide({ network: "instagram", bank: on, video: video("a"), canComment: null, now: NOW }).reason.params,
    { scope: "instagram_manage_comments", login: "/login/instagram" },
  );
});

test("включено и право есть → публикация; TikTok и прочие сети — никогда", () => {
  assert.equal(decide({ network: "youtube", bank: on, video: video("a"), canComment: true, now: NOW }).action, "post");
  assert.equal(decide({ network: "tiktok", bank: on, video: video("a"), canComment: true, now: NOW }).action, "skip");
});

test("один комментарий на ролик: после публикации тот же ролик — пропуск", () => {
  const d = decide({ network: "youtube", bank: on, video: video("a"), canComment: true, now: NOW });
  const state = remember({}, "a", d.question, iso(NOW));
  const again = decide({
    network: "youtube",
    bank: on,
    state,
    video: video("a"),
    canComment: true,
    now: NOW + 3600_000,
  });
  assert.equal(again.action, "skip");
  assert.deepEqual(again.reason, { error: "socialcomment.already_commented", params: { at: iso(NOW) } });
  assert.equal(
    decide({ network: "youtube", bank: on, state, video: video("b"), canComment: true, now: NOW }).action,
    "post",
  );
});

test("дата публикации не разобралась — пропуск с причиной, а не публикация (и в пробном превью тоже)", () => {
  for (const published_at of [undefined, null, "", "вчера", "not-a-date"]) {
    const d = decide({ network: "youtube", bank: on, video: { id: "x", published_at }, canComment: true, now: NOW });
    assert.equal(d.action, "skip", `published_at=${published_at}`);
    assert.deepEqual(d.reason, {
      error: "socialcomment.no_published_at",
      params: { published_at: JSON.stringify(published_at ?? null) },
    });
    assert.equal(
      decide({
        network: "youtube",
        bank: on,
        video: { id: "x", published_at },
        canComment: true,
        now: NOW,
        maxAgeHours: Infinity,
      }).action,
      "skip",
    );
  }
});

test("старый ролик не комментируем: включили флаг — под старыми ничего не появится", () => {
  assert.equal(
    decide({ network: "youtube", bank: on, video: video("old", 24 * 10), canComment: true, now: NOW }).action,
    "skip",
  );
  assert.equal(
    decide({
      network: "youtube",
      bank: on,
      video: video("old", 24 * 10),
      canComment: true,
      now: NOW,
      maxAgeHours: Infinity,
    }).action,
    "post",
  );
});

test("ротация: ни один вопрос не повторяется за 30 дней (ролик каждый день 90 дней подряд)", () => {
  let state = {};
  const last = new Map();
  for (let day = 0; day < 90; day++) {
    const now = NOW + day * DAY;
    const d = decide({
      network: "youtube",
      bank: on,
      state,
      video: { id: `v${day}`, published_at: iso(now) },
      canComment: true,
      now,
    });
    assert.equal(d.action, "post", `день ${day}: ${d.reason}`);
    if (last.has(d.question.n))
      assert.ok(
        now - last.get(d.question.n) >= 30 * DAY,
        `вопрос ${d.question.n} повторился через ${(now - last.get(d.question.n)) / DAY} дн.`,
      );
    last.set(d.question.n, now);
    state = remember(state, `v${day}`, d.question, iso(now));
  }
});

test("ротация: банк кончился раньше 30 дней → пропуск; самый давний возвращается первым", () => {
  const small = {
    ...on,
    questions: [
      { n: 1, q: "а?" },
      { n: 2, q: "б?" },
    ],
  };
  const used = { 1: iso(NOW - 31 * DAY), 2: iso(NOW - 40 * DAY) };
  assert.equal(pickQuestion(small, used, NOW).n, 2);
  assert.equal(pickQuestion(small, { 1: iso(NOW - DAY), 2: iso(NOW - 2 * DAY) }, NOW), null);
  assert.equal(
    decide({
      network: "youtube",
      bank: small,
      state: { used: { 1: iso(NOW - DAY), 2: iso(NOW - 2 * DAY) } },
      video: video("a"),
      canComment: true,
      now: NOW,
    }).action,
    "skip",
  );
});

test("ротация раздельная по сетям: память одной сети не тратит вопросы другой", () => {
  const yt = remember({}, "a", { n: 1 }, iso(NOW));
  assert.equal(
    decide({ network: "youtube", bank: on, state: yt, video: video("b"), canComment: true, now: NOW }).question.n,
    2,
  );
  assert.equal(
    decide({ network: "instagram", bank: on, state: {}, video: video("b"), canComment: true, now: NOW }).question.n,
    1,
  );
});

test("убрали вопрос из банка — ротация идёт по номерам, а не по позиции", () => {
  const cut = { ...on, questions: on.questions.filter((x) => x.n !== 1) };
  assert.equal(pickQuestion(cut, {}, NOW).n, 2);
  assert.equal(pickQuestion(cut, { 2: iso(NOW) }, NOW).n, 3);
});

test("журнал: пробный режим и ошибка — понятная строка с роликом, текстом и причиной", () => {
  const d = decide({ network: "youtube", bank: BANK, video: video("a"), canComment: false, now: NOW });
  const e = logEntry({ network: "youtube", video: video("a"), decision: d, at: iso(NOW) });
  assert.equal(e.platform, "autocomment");
  assert.equal(e.ok, true);
  assert.equal(e.items, 0);
  assert.match(
    e.note,
    /youtube · https:\/\/www\.youtube\.com\/shorts\/a · пробный режим · «объясни тёме 🤔 что тут вообще произошло\? — лучшее объяснение закреплю» \(вопрос 1\)/,
  );
  // строку журнала воркер пишет сам: причина в ней — фразой, а не кодом
  assert.match(
    e.note,
    / · нет права https:\/\/www\.googleapis\.com\/auth\/youtube\.force-ssl: вход заново \/login\/youtube\?comments=1$/,
  );
  const bad = logEntry({
    network: "youtube",
    video: video("a"),
    decision: { ...d, action: "post" },
    at: iso(NOW),
    error: "403",
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "403");
  const refused = logEntry({
    network: "youtube",
    video: video("a"),
    decision: { ...d, action: "post" },
    at: iso(NOW),
    error: { error: "socialcomment.network_unsupported", params: { network: "youtube" } },
  });
  assert.deepEqual(
    [refused.ok, refused.error, refused.params],
    [false, "socialcomment.network_unsupported", { network: "youtube" }],
  );
});
