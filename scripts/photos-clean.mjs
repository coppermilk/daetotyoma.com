#!/usr/bin/env node
/**
 * Strips GPS, camera, XMP and IPTC from photos before commit (compressed data untouched, rotation kept): docs/SECURITY.md.
 *
 *   npm run photos:clean              — every JPEG in assets/ and public/
 *   npm run photos:clean -- file.jpg  — only these files
 *
 * What stays uncleaned (PNG/WebP with metadata) is printed as a list; npm test (tests/photos.test.mjs) fails if assets/
 * or public/ holds an image with GPS or camera data.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { imageMeta, hasPrivateMeta, stripJpeg } from "./lib/image-meta.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const IMAGE_RE = /\.(jpe?g|png|webp)$/i;

/** Every image in assets/ and public/ (paths from the repository root). */
export function repoImages(dir = root) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (IMAGE_RE.test(e.name)) out.push(path.relative(dir, p));
    }
  };
  for (const top of ["assets", "public"]) if (fs.existsSync(path.join(dir, top))) walk(path.join(dir, top));
  return out.sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const files = process.argv.slice(2).length ? process.argv.slice(2) : repoImages();
  let cleaned = 0;
  const left = [];
  for (const f of files) {
    const p = path.resolve(root, f);
    const buf = fs.readFileSync(p);
    const meta = imageMeta(buf);
    if (!hasPrivateMeta(meta)) continue;
    const out = stripJpeg(buf);
    if (out) {
      fs.writeFileSync(p, out);
      cleaned++;
      console.log(`очищено: ${path.relative(root, p)}`);
    } else left.push(path.relative(root, p));
  }
  console.log(`Готово: очищено ${cleaned}.`);
  if (left.length) {
    console.error(`Не JPEG, почистить вручную (пересохранить без метаданных):\n  ${left.join("\n  ")}`);
    process.exit(1);
  }
}
