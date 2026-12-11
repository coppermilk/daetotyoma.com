#!/usr/bin/env node
// Шоурил для «Актёрства»: node scripts/showreel.mjs <файл.mov> [секунда постера]
// Перекодирует в public/video/showreel.mp4 (H.264 до 1280px по ширине, ~1,7 Мбит/с, faststart — Cloudflare Pages не берёт
// файлы больше 25 МБ) и вырезает постер public/video/showreel.jpg. Нужен ffmpeg (в облачной сессии он есть).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [input, at = "5"] = process.argv.slice(2);
if (!input) {
  console.error("Укажите файл: node scripts/showreel.mjs путь/к/шоурилу.mov [секунда постера]");
  process.exit(1);
}
const dir = path.resolve("public/video");
fs.mkdirSync(dir, { recursive: true });
const out = path.join(dir, "showreel.mp4");
const poster = path.join(dir, "showreel.jpg");
const run = (args) => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run([
  "-i",
  input,
  "-vf",
  "scale='min(1280,iw)':-2",
  "-c:v",
  "libx264",
  "-preset",
  "slow",
  "-crf",
  "26",
  "-maxrate",
  "1800k",
  "-bufsize",
  "3600k",
  "-pix_fmt",
  "yuv420p",
  "-profile:v",
  "high",
  "-level",
  "4.0",
  "-movflags",
  "+faststart",
  "-c:a",
  "aac",
  "-b:a",
  "96k",
  "-ac",
  "2",
  out,
]);
run(["-ss", String(at), "-i", input, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", poster]);
const mb = (f) => (fs.statSync(f).size / 1048576).toFixed(1);
console.log(`готово: ${out} (${mb(out)} МБ), постер ${poster} (${mb(poster)} МБ)`);
if (fs.statSync(out).size > 24 * 1048576)
  console.warn("⚠️ файл больше 24 МБ — Cloudflare Pages его не возьмёт, поднимите crf в scripts/showreel.mjs");
