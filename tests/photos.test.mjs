// Photos in the repository have no GPS, camera data, XMP or IPTC (docs/SECURITY.md): the repository can be opened without revealing
// where a photo was taken. Clean: npm run photos:clean. The parser module is scripts/lib/image-meta.mjs. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { imageMeta, hasPrivateMeta, stripJpeg } from "../scripts/lib/image-meta.mjs";
import { repoImages } from "../scripts/photos-clean.mjs";

/** A tiny JPEG: SOI, APP0, APP1 Exif (rotation, Make, a pointer to a GPS IFD with one entry), XMP, COM, a DQT stub, SOS, EOI. */
function fixture(orientation = 6) {
  const seg = (marker, body) => {
    const h = Buffer.from([0xff, marker, 0, 0]);
    h.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([h, body]);
  };
  const t = Buffer.alloc(8 + 2 + 3 * 12 + 4 + 2 + 12 + 4 + 8);
  t.write("MM", 0, "latin1");
  t.writeUInt16BE(42, 2);
  t.writeUInt32BE(8, 4);
  t.writeUInt16BE(3, 8);
  let e = 10;
  const entry = (tag, type, count, value) => {
    t.writeUInt16BE(tag, e);
    t.writeUInt16BE(type, e + 2);
    t.writeUInt32BE(count, e + 4);
    t.writeUInt32BE(value, e + 8);
    e += 12;
  };
  entry(0x010f, 2, 4, 0x41424300); // Make "ABC"
  entry(0x0112, 3, 1, orientation << 16);
  const gps = 10 + 3 * 12 + 4;
  entry(0x8825, 4, 1, gps);
  t.writeUInt32BE(0, e);
  t.writeUInt16BE(1, gps);
  t.writeUInt16BE(0x0002, gps + 2);
  t.writeUInt16BE(5, gps + 4);
  t.writeUInt32BE(3, gps + 6);
  t.writeUInt32BE(gps + 18, gps + 10);
  const scan = Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), t])),
    seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>", "latin1")),
    seg(0xfe, Buffer.from("comment", "latin1")),
    seg(0xdb, Buffer.alloc(65)),
    scan,
  ]);
}

test("imageMeta: находит GPS, камеру, XMP и комментарий в JPEG", () => {
  const m = imageMeta(fixture());
  assert.equal(m.format, "jpeg");
  assert.equal(m.gps, true);
  assert.deepEqual(m.camera, ["Make"]);
  assert.equal(m.xmp, true);
  assert.equal(m.comment, true);
  assert.equal(m.orientation, 6);
  assert.equal(hasPrivateMeta(m), true);
});

test("stripJpeg: убирает метаданные, оставляет поворот и сжатые данные как есть", () => {
  const src = fixture(6);
  const out = stripJpeg(src);
  const m = imageMeta(out);
  assert.equal(hasPrivateMeta(m), false);
  assert.equal(m.orientation, 6, "поворот 6 сохранён — иначе фото на сайте развернётся");
  const tail = (b) => b.subarray(b.indexOf(Buffer.from([0xff, 0xdb])));
  assert.deepEqual(tail(out), tail(src), "DQT и скан байт в байт");
  assert.equal(imageMeta(stripJpeg(fixture(1))).orientation, null, "поворот 1 (как есть) не нужен");
});

test("в assets/ и public/ нет картинок с GPS, данными камеры, XMP и IPTC (npm run photos:clean)", () => {
  const bad = repoImages()
    .map((f) => [f, imageMeta(fs.readFileSync(f))])
    .filter(([, m]) => hasPrivateMeta(m))
    .map(
      ([f, m]) =>
        `${f}: ${[m.gps && "GPS", ...m.camera, m.xmp && "XMP", m.iptc && "IPTC", m.comment && "COM"].filter(Boolean).join(", ")}`,
    );
  assert.deepEqual(bad, []);
});

test("data/photos.json: у каждого кадра альбома есть файл в assets/photos/, id Immich и обрезка в долях кадра", () => {
  const { photos } = JSON.parse(fs.readFileSync("data/photos.json", "utf8"));
  assert.ok(photos.length > 0);
  for (const p of photos) {
    assert.ok(fs.existsSync(`assets/photos/${p.file}.jpg`), `нет файла assets/photos/${p.file}.jpg`);
    assert.match(p.id, /^[0-9a-f-]{36}$/, `${p.file}: id кадра — UUID Immich`);
    if (p.crop) {
      assert.equal(p.crop.length, 4, `${p.file}: crop — [x, y, ширина, высота]`);
      const [x, y, w, h] = p.crop;
      assert.ok(
        [x, y, w, h].every((n) => n >= 0 && n <= 1) && w > 0 && h > 0 && x + w <= 1.0001 && y + h <= 1.0001,
        `${p.file}: crop в долях кадра`,
      );
    }
  }
  assert.equal(new Set(photos.map((p) => p.file)).size, photos.length, "имена файлов не повторяются");
});

test("страницы: ни серых слотов без кадра, ни [скобок], ни шаблонов кейсов (решение Тёмы 23.11.2026)", () => {
  const pages = ["index", "content", "backstage", "collabs", "premieres", "events", "links", "acting", "contact"];
  for (const name of pages) {
    const src = fs.readFileSync(`src/pages/${name}.astro`, "utf8");
    const markup = src
      .slice(src.indexOf("\n---", 3))
      .replace(/<style>[\s\S]*$/, "")
      .replace(/\{[^{}]*\}/g, "");
    for (const tag of markup.matchAll(/<PhotoSlot\b[^>]*>/g))
      assert.match(tag[0], /\bsrc=/, `${name}.astro: слот без кадра — ${tag[0].slice(0, 80)}`);
    assert.doesNotMatch(
      markup.replace(/<[^>]+>/g, " "),
      /\[[А-Яа-яЁё][^\]]*\]/,
      `${name}.astro: текст в [скобках] на странице`,
    );
  }
  const cases = JSON.parse(fs.readFileSync("data/cases.json", "utf8")).cases;
  for (const c of cases)
    assert.ok(
      c.partner && c.project && c.text && c.fact && !/\[/.test(c.partner + c.project + c.text),
      "кейс без шаблонов в скобках",
    );
});
