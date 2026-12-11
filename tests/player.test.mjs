// Плееры только нативные (решение Тёмы #537 по №116: «Никаких кнопок на плееры, плееры только нативные»; docs/DECISIONS.md):
// Player.astro отдаёт оригинальный iframe сети с готовым src и loading="lazy" — без нашей обложки и кнопки play поверх.
// Проверка dist — после сборки.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(p, "utf8");
const HOSTS =
  /^https:\/\/(www\.(tiktok\.com\/player\/v1|youtube-nocookie\.com\/embed|instagram\.com\/(reels?|p|tv))\/|assets\.pinterest\.com\/ext\/embed\.html\?id=\d+$)/;

test("Player.astro — нативный iframe сети, без обложки, кнопки play и скрипта «плеер по нажатию»", () => {
  const player = read("src/components/Player.astro")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  assert.match(player, /<iframe src=\{frameSrc\}[^>]*loading="lazy"/);
  assert.ok(!/class="play"|data-src=/.test(player), "поверх плеера ничего нашего");
  assert.ok(!fs.existsSync("public/player.js"), "скрипт «плеер по нажатию» удалён");
  assert.ok(!/player\.js/.test(read("src/layouts/BaseLayout.astro")));
  assert.ok(!/class="play"/.test(read("src/components/PinCard.astro")), "и на карточке пина нет кнопки play");
});

const dist = path.resolve("dist");
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? e.name === "admin"
          ? []
          : walk(path.join(d, e.name))
        : e.name.endsWith(".html")
          ? [path.join(d, e.name)]
          : [],
    );
const pages = fs.existsSync(dist) ? walk(dist) : []; // все страницы сайта, кроме админки

test(
  'в собранных страницах: iframe = число плееров, все нативные и ленивые, class="play" нет (только после npm run build)',
  { skip: pages.length ? false : "нет dist — сначала npm run build" },
  () => {
    const count = {};
    for (const f of pages) {
      const html = read(f);
      const rel = path.relative(dist, f);
      assert.ok(!/class="play"/.test(html), `${rel}: кнопка play поверх плеера`);
      const frames = html.match(/<iframe\b[^>]*>/g) || [];
      const players = (html.match(/<div[^>]*class="player\b/g) || []).length;
      assert.equal(frames.length, players, `${rel}: iframe ${frames.length}, плееров ${players}`);
      for (const fr of frames) {
        const src = (fr.match(/\ssrc="([^"]+)"/) || [])[1] || "";
        assert.match(src, HOSTS, `${rel}: iframe не сети или без src: ${src}`);
        assert.match(fr, /\sloading="lazy"/, `${rel}: iframe без loading="lazy"`);
      }
      count[rel] = frames.length;
    }
    // «События» — свои видеофайлы (VideoFile, решение Тёмы 06.12), iframe-плееров там нет
    for (const p of ["content/index.html", "collabs/index.html"]) {
      assert.ok(count[p] > 0, `${p}: нет ни одного плеера`);
    }
  },
);

// Видео Pinterest (решение Тёмы 26.11, №157): официальный виджет пина только iframe'ом — в CSP один новый домен в frame-src,
// script-src не расширен (без pinit.js), scrolling="no" — без полос прокрутки.
test("Player.astro рисует виджет пина Pinterest; в CSP assets.pinterest.com только в frame-src, ровно один раз", () => {
  const player = read("src/components/Player.astro");
  assert.match(player, /assets\\\.pinterest\\\.com\\\/ext\\\/embed\\\.html/);
  assert.match(player, /scrolling=\{pin \? 'no'/);
  assert.match(
    read("src/lib/feeds.ts"),
    /pinEmbedUrl = \(id: string\) => `https:\/\/assets\.pinterest\.com\/ext\/embed\.html\?id=/,
  );
  const csp = (read("public/_headers").match(/Content-Security-Policy: (.+)/) || [])[1] || "";
  const dirs = Object.fromEntries(
    csp
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .map(([k, ...v]) => [k, v]),
  );
  assert.deepEqual(dirs["frame-src"], [
    "https://www.tiktok.com",
    "https://www.youtube-nocookie.com",
    "https://www.instagram.com",
    "https://assets.pinterest.com",
  ]);
  assert.equal((csp.match(/pinterest/g) || []).length, 1, "Pinterest в CSP — один раз, только frame-src");
  assert.ok(
    !/pinit\.js/.test(read("src/pages/content.astro")) && !dirs["script-src"].some((h) => /pinterest/.test(h)),
    "без pinit.js",
  );
});

// A build without feeds (BUILD_OFFLINE=1 or the workers were unreachable) has no pins at all: the page is checked only on a full build.
const distStale = (() => {
  try {
    return JSON.parse(read(path.join(dist, "truth.json"))).stale === true;
  } catch {
    return false;
  }
})();
test(
  "на собранном «Контенте» пин-видео — виджет Pinterest (только после npm run build)",
  {
    skip: !fs.existsSync(path.join(dist, "content/index.html"))
      ? "нет dist"
      : distStale
        ? "сборка без фидов (stale)"
        : false,
  },
  () => {
    const html = read(path.join(dist, "content/index.html"));
    const pins =
      html.match(/<iframe\b[^>]*src="https:\/\/assets\.pinterest\.com\/ext\/embed\.html\?id=\d+"[^>]*>/g) || [];
    // пин подклеен к скетчу из топа (top.ts) — тогда он ссылкой под плеером скетча, а не вторым видео того же скетча
    const hosted = /<figcaption><a href="[^"]*pinterest[^"]*"/.test(html);
    assert.ok(pins.length >= 1 || hosted, "нет ни виджета пина Pinterest, ни ссылки на пин под скетчем");
    for (const fr of pins) assert.match(fr, /scrolling="no"/);
  },
);

// Пин в сетке «Контента» — тот же прямоугольник, что соседние плееры (№244): кадр 9:16 шириной width, как у всех, а виджет
// родного размера PIN_W × PIN_H уменьшен до высоты кадра; литерал в atan2 обязан совпадать с PIN_H.
test("Player.astro: кадр пина 9:16 той же ширины, виджет уменьшен по высоте кадра на PIN_H", () => {
  const player = read("src/components/Player.astro");
  const pinH = (player.match(/const PIN_H = (\d+);/) || [])[1];
  assert.ok(pinH, "PIN_H объявлен");
  assert.match(player, new RegExp(`scale\\(tan\\(atan2\\(100cqh, ${pinH}px\\)\\)\\)`), "scale = высота кадра / PIN_H");
  assert.match(player, /\.player\.pinterest \{ container-type: size;/);
  // свой размер кадра — только у карточки Instagram (ниже тест на неё), у пина и остальных плееров его нет
  const withoutInstagram = player
    .split("\n")
    .filter((l) => !/\.player\.instagram/.test(l))
    .join("\n");
  assert.ok(!/aspect-ratio: auto|height: var\(--h\)/.test(withoutInstagram), "у пина нет своего размера кадра");
  assert.match(
    player,
    /style=\{`--w: \$\{width\}px; --ratio: \$\{ratio\}/,
    "ширина и пропорция кадра — общие для всех плееров",
  );
  assert.match(
    read("src/pages/content.astro"),
    /<Player src=\{pinEmbedUrl\(s\.id\)\}[^>]*width=\{367\}/,
    "пин той же ширины 367, что соседние плееры",
  );
});

// Карточка Instagram выше кадра 9:16 (шапка 54px + кадр 4:5 + подвал ≈150px): в кадре 9:16 у неё появлялась своя полоса прокрутки
// (аудит №580, №603). Кадр растёт под содержимое, соседи в ряду «Скетчей» растягиваются до той же высоты.
test("Player.astro: у Instagram высота кадра по содержимому, у соседей в ряду — растяжение", () => {
  const player = read("src/components/Player.astro");
  assert.match(player, /instagram: !!ig/, "класс instagram ставится по адресу встраивания");
  assert.match(
    player,
    /\.player\.instagram \{[^}]*container-type: inline-size;[^}]*aspect-ratio: auto;/,
    "кадр Instagram без пропорции 9:16",
  );
  assert.match(
    player,
    /\.player\.instagram iframe \{[^}]*position: static;[^}]*height: calc\(100cqw \* 1\.25 \+ \d+px\)/,
    "высота iframe — 1,25 ширины плюс шапка и подвал карточки",
  );
  assert.match(
    read("src/pages/content.astro"),
    /\.shorts > :global\(\.player\) \{ align-self: stretch; \}/,
    "ряд выравнивается по самому высокому плееру",
  );
});
