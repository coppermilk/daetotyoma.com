// Merging videos into sketches (src/lib/cluster.ts) on the feed snapshot: the expected groups are real cases from Tyoma's feeds
// (docs/ANNOUNCE.md, «Как ролики склеиваются в один скетч»). Run: npm test (node --experimental-strip-types --test tests/).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { clusterItems, normText, similar, DEFAULT_MERGE } from "../src/lib/cluster.ts";

const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/sketches.json", import.meta.url), "utf8"));
const platforms = JSON.parse(fs.readFileSync(new URL("../data/platforms.json", import.meta.url), "utf8"));
const overrides = JSON.parse(fs.readFileSync(new URL("../data/merge_overrides.json", import.meta.url), "utf8"));
const result = clusterItems(fixture.items, platforms.merge, overrides);
const groupOf = (id) => result.groups.find((g) => g.ids.includes(id));
const members = (id) => {
  const g = groupOf(id);
  return g ? g.ids.filter((x) => !g.repeats.includes(x)).sort() : null;
};

// link names TikTok · YouTube · Instagram
const EXPECTED = {
  "Роберто в порядке": ["n7su53s", "xcdzzzk", "qq9js2c"],
  "Дедушка / лопата": ["2ghuct7", "upqcgg2", "ju8z82w"],
  тгк: ["csgnk4j", "xjunnq2", "kpre959"],
  "Я так счастлив…": ["ceewhug", "trjjqz3"],
  "Следую/Следуй за мечтой": ["kex7cuv", "wqb8cyz", "cr6tv8h"],
  "Ютуб в шапке / ссылка": ["rgndb4b", "7dtf45t", "w2rkxn7"],
  "Нашел шмеля": ["38rh4xe", "vsmfcfv", "559ehdt"],
  "вдохновил пользователь…": ["7apfn4n", "6p8jdpy", "34dqayp"],
  "Записуйтесь ко мне": ["h4xjy9t", "xwyjz2n", "taqmjcw"],
  "вдохновил a me, Silvia": ["dqv5w42", "svfjszt"],
  "Родители все увидят": ["923bpzn", "g9emrap", "5jupmq2"],
  "Сначала он украл…": ["gzj5bqv", "gs9tb9q", "23a7hzh"],
  "a me, Silvia снимает…": ["zzrngg7", "86ne8wk", "cqej2d5"],
  "Кто следующий?": ["2h2f4hy", "4emhjf8", "uamht7d"],
  "Приглашаю на вечеринку": ["jxxkbq7", "kd9ayqj", "xh6utnt"],
  "Хогвартс creds / вдохновитель": ["eeys6y6", "mbsavxh", "uvb5exv"],
  коллаба: ["67svz9n", "4s3w7xk"],
  "Люди в черном": ["3yy4ymh", "77kgbf4", "2t63efh"],
  "забыли кошелёк": ["kryzj3f", "uh9u3g2"],
  "клубнику/клубничку": ["gm2mptz", "dzs5sx5", "rwa2s3z"],
  "enifmia, 2 часть": ["fa7effd", "uqgrrrj", "mmebz2m"],
  "enifmia, 1 часть": ["audmjcu", "kdgrt7f", "9qg6wgd"],
  "Эдвард не понял": ["r3zsrgu", "2nvjfjg", "cwuyc3m"],
  "Северус / Ничего такого": ["mftub9h", "nyk3gfs", "fcj7y6s"],
  "гендер у зумеров": ["wnsnrk9", "8ufsv6g"],
  кофе: ["5brkd5b", "a75pxre", "abk8vyz"],
};

test("ожидаемые группы склеиваются ровно так", () => {
  for (const [name, ids] of Object.entries(EXPECTED)) {
    assert.deepEqual(members(ids[0]), [...ids].sort(), `${name}: ${JSON.stringify(members(ids[0]))}`);
  }
});

test("повтор в одной сети: второй Instagram «Нашел шмеля» цепляется как повтор, ссылка у раннего", () => {
  const g = groupOf("38rh4xe");
  assert.ok(g.ids.includes("z8n9e46"), "z8n9e46 в группе");
  assert.deepEqual(g.repeats, ["z8n9e46"]);
});

test("одинаковые «Если бы я учился в Хогвартсе» с разных дат не склеиваются", () => {
  const trios = [
    ["j7bdut8", "p99ebew", "65qgwag"],
    ["2pxuw4a", "ac4xshu", "7atsp5v"],
    ["4f4dghg", "jjf5d3w", "ccdgccz"],
    ["d3j3jjz", "atzqhm5", "s842c8a"],
    ["dbfkkcb", "fawpvxj", "h5nptyr"],
    ["s7626r8", "cdy896p", "mtfekf2"],
    ["dyky99k", "3e6zebh", "4zns97h"],
    ["rpfvhdq", "adz844b", "sabgk2s"],
    ["ztubxw5", "6xswq7b", "9grpxka"],
    ["n3k8ybv", "gkychgm", "99m2gjy"],
  ];
  for (const trio of trios) assert.deepEqual(members(trio[0]), [...trio].sort(), trio.join(" · "));
});

test("1-я и 2-я части «Если бы мы с enifmia…» — разные скетчи", () => {
  assert.notEqual(groupOf("fa7effd"), groupOf("audmjcu"));
});

test("YouTube 7sye7qt (61 с) не клеится к «Дисклеймер…» (74 с): другая нарезка, в отчёт", () => {
  assert.deepEqual(members("kj4ekqg"), ["kd48sxr", "kj4ekqg", "wqryhcs"]);
  assert.deepEqual(members("7sye7qt"), ["7sye7qt"]);
  assert.ok(
    result.report.cuts.some((c) => c.ids.includes("7sye7qt") && c.ids.includes("wqryhcs")),
    JSON.stringify(result.report.cuts),
  );
});

test("в группе каждая сеть один раз, кроме повторов", () => {
  for (const g of result.groups) {
    const nets = g.ids.filter((id) => !g.repeats.includes(id)).map((id) => fixture.items.find((x) => x.id === id).net);
    assert.equal(new Set(nets).size, nets.length, g.ids.join(" · "));
  }
});

test("итог: 182 скетча из 515 роликов", () => {
  assert.equal(result.groups.length, 182, `групп: ${result.groups.length}`);
});

test("ручные правки главнее эвристик", () => {
  const r = clusterItems(fixture.items, platforms.merge, {
    merge: [["7sye7qt", "kj4ekqg"]],
    split: [["n7su53s", "xcdzzzk"]],
  });
  const g = r.groups.find((x) => x.ids.includes("kj4ekqg"));
  assert.ok(g.ids.includes("7sye7qt"), "merge: 7sye7qt в группе дисклеймера");
  assert.ok(g.repeats.includes("7sye7qt"), "merge: как повтор YouTube");
  const rob = r.groups.find((x) => x.ids.includes("n7su53s"));
  assert.ok(!rob.ids.includes("xcdzzzk"), "split: YouTube отделён");
});

test("коды ссылок уникальны по всей базе: слово впереди кода не нужно для различения", () => {
  const codes = fixture.items.map((x) => x.id);
  assert.equal(new Set(codes).size, codes.length);
});

test("нормализация подписи и похожесть", () => {
  assert.equal(normText("тгк: @da_eto_tyoma #смешноеВидео #скетч #комедия"), "тгк");
  assert.equal(normText("https://www.youtube.com/watch?v=VSPdvjasm20 #юмор #люблюкниги"), "");
  assert.equal(
    normText("На это видео меня вдохновил пользователь @user7973031921977 спасибо ему! #комментарии"),
    "на это видео меня вдохновил пользователь спасибо ему",
  );
  assert.equal(
    normText("Если бы мы с @тгк: Записки Азкабана учились в Хогвартсе (2 часть) #ГарриПоттер"),
    "если бы мы с записки азкабана учились в хогвартсе 2 часть",
  );
  assert.equal(
    normText("sveta__smirnova Если бы мы учились в Хогвартсе (коллаба)"),
    "если бы мы учились в хогвартсе коллаба",
  );
  assert.ok(similar(normText("Следую за мечтой"), normText("Следуй за мечтой"), DEFAULT_MERGE));
  assert.ok(similar(normText("Лучше бы дали клубнику"), normText("Лучше бы дали клубничку"), DEFAULT_MERGE));
  assert.ok(
    !similar(normText("Дедушка тоже начинал с плана"), normText("лопату, кстати, так и не нашли"), DEFAULT_MERGE),
  );
});
