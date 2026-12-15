// Players are native only (docs/DECISIONS.md): Player.astro serves the network's original iframe with a ready src and
// loading="lazy" — without our own cover and play button on top.
// The dist check runs after the build.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(p, "utf8");
const HOSTS =
  /^https:\/\/(www\.(tiktok\.com\/player\/v1|youtube-nocookie\.com\/embed|instagram\.com\/(reels?|p|tv))\/|assets\.pinterest\.com\/ext\/embed\.html\?id=\d+$)/;

test("Player.astro is the network's native iframe, without a poster, a play button or the click-to-play script", () => {
  const player = read("src/components/Player.astro")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  assert.match(player, /<iframe src=\{frameSrc\}[^>]*loading="lazy"/);
  assert.ok(!/class="play"|data-src=/.test(player), "nothing of ours over the player");
  assert.ok(!fs.existsSync("public/player.js"), "the click-to-play script is deleted");
  assert.ok(!/player\.js/.test(read("src/layouts/BaseLayout.astro")));
  assert.ok(!/class="play"/.test(read("src/components/PinCard.astro")), "and the pin card has no play button");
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
const pages = fs.existsSync(dist) ? walk(dist) : []; // every site page except the admin

test(
  'built pages: iframes = number of players, all native and lazy, no class="play" (only after npm run build)',
  { skip: pages.length ? false : "no dist — run npm run build first" },
  () => {
    const count = {};
    for (const f of pages) {
      const html = read(f);
      const rel = path.relative(dist, f);
      assert.ok(!/class="play"/.test(html), `${rel}: a play button over the player`);
      const frames = html.match(/<iframe\b[^>]*>/g) || [];
      const players = (html.match(/<div[^>]*class="player\b/g) || []).length;
      assert.equal(frames.length, players, `${rel}: ${frames.length} iframes, ${players} players`);
      for (const fr of frames) {
        const src = (fr.match(/\ssrc="([^"]+)"/) || [])[1] || "";
        assert.match(src, HOSTS, `${rel}: an iframe not from a network or without src: ${src}`);
        assert.match(fr, /\sloading="lazy"/, `${rel}: an iframe without loading="lazy"`);
      }
      count[rel] = frames.length;
    }
    // Events use our own video files (VideoFile), there are no iframe players there
    for (const p of ["content/index.html", "collabs/index.html"]) {
      assert.ok(count[p] > 0, `${p}: no player at all`);
    }
  },
);

// Pinterest videos: the official pin widget only as an iframe — one new domain in frame-src in the CSP,
// script-src not widened (no pinit.js), scrolling="no" — no scrollbars.
test("Player.astro draws the Pinterest pin widget; in the CSP assets.pinterest.com is only in frame-src, exactly once", () => {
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
  assert.equal((csp.match(/pinterest/g) || []).length, 1, "Pinterest appears once in the CSP, only frame-src");
  assert.ok(
    !/pinit\.js/.test(read("src/pages/content.astro")) && !dirs["script-src"].some((h) => /pinterest/.test(h)),
    "no pinit.js",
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
  "on the built Content page a pin video is a Pinterest widget (only after npm run build)",
  {
    skip: !fs.existsSync(path.join(dist, "content/index.html"))
      ? "no dist"
      : distStale
        ? "build without feeds (stale)"
        : false,
  },
  () => {
    const html = read(path.join(dist, "content/index.html"));
    const pins =
      html.match(/<iframe\b[^>]*src="https:\/\/assets\.pinterest\.com\/ext\/embed\.html\?id=\d+"[^>]*>/g) || [];
    // the pin is attached to a sketch from the top (top.ts) — then it is a link under the sketch's player, not a second video of the same sketch
    const hosted = /<figcaption><a href="[^"]*pinterest[^"]*"/.test(html);
    assert.ok(pins.length >= 1 || hosted, "neither a Pinterest pin widget nor a pin link under a sketch");
    for (const fr of pins) assert.match(fr, /scrolling="no"/);
  },
);

// A pin in the Content grid is the same rectangle as the neighbouring players: a 9:16 frame of width width, like all, and the widget
// of native size PIN_W × PIN_H is scaled down to the frame height; the literal in atan2 must match PIN_H.
test("Player.astro: the pin frame is 9:16 of the same width, the widget is scaled to the frame height by PIN_H", () => {
  const player = read("src/components/Player.astro");
  const pinH = (player.match(/const PIN_H = (\d+);/) || [])[1];
  assert.ok(pinH, "PIN_H is declared");
  assert.match(player, new RegExp(`scale\\(tan\\(atan2\\(100cqh, ${pinH}px\\)\\)\\)`), "scale = frame height / PIN_H");
  assert.match(player, /\.player\.pinterest \{ container-type: size;/);
  // only the Instagram card has its own frame size (a test for it below), the pin and the other players do not
  const withoutInstagram = player
    .split("\n")
    .filter((l) => !/\.player\.instagram/.test(l))
    .join("\n");
  assert.ok(!/aspect-ratio: auto|height: var\(--h\)/.test(withoutInstagram), "the pin has no frame size of its own");
  assert.match(
    player,
    /style=\{`--w: \$\{width\}px; --ratio: \$\{ratio\}/,
    "frame width and ratio are shared by all players",
  );
  assert.match(
    read("src/pages/content.astro"),
    /<Player src=\{pinEmbedUrl\(s\.id\)\}[^>]*width=\{367\}/,
    "the pin has the same width 367 as the neighbouring players",
  );
});

// The Instagram card is taller than a 9:16 frame (54px header + 4:5 frame + ≈150px footer): in a 9:16 frame it got its own
// scrollbar. The frame grows to the content, neighbours in the Sketches row stretch to the same height.
test("Player.astro: Instagram's frame height follows its content, its row neighbours stretch", () => {
  const player = read("src/components/Player.astro");
  assert.match(player, /instagram: !!ig/, "the instagram class is set by the embed address");
  assert.match(
    player,
    /\.player\.instagram \{[^}]*container-type: inline-size;[^}]*aspect-ratio: auto;/,
    "the Instagram frame has no 9:16 ratio",
  );
  assert.match(
    player,
    /\.player\.instagram iframe \{[^}]*position: static;[^}]*height: calc\(100cqw \* 1\.25 \+ \d+px\)/,
    "the iframe height is 1.25 of the width plus the card header and footer",
  );
  assert.match(
    read("src/pages/content.astro"),
    /\.shorts > :global\(\.player\) \{ align-self: stretch; \}/,
    "the row aligns to the tallest player",
  );
});
