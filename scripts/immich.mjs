#!/usr/bin/env node
/**
 * Search for Tyoma's photos in Immich by queries №1–№12 (the list is below in the file; the numbers are the same as
 * immich on the photo slots of the pages) (smart search + the «Люди: Тёма» filter).
 *
 *   node scripts/immich.mjs people              who is in Immich "People" (check the face is named «Тёма»)
 *   node scripts/immich.mjs search              all 12 queries → .immich/NN-…/sheet.jpg (numbered sheet) + index.md
 *   node scripts/immich.mjs search 3 5          only queries №3 and №5
 *   node scripts/immich.mjs pull <id> <name>    download a frame to assets/photos/<name>.jpg (the original if JPEG/PNG, else an Immich preview ~1440px)
 *   node scripts/immich.mjs pull-album [names]  re-download frames from data/photos.json (all or the named ones): cropped by crop and without metadata
 *
 * The address and key come from the IMMICH_URL and IMMICH_KEY variables or from the .immich.env file in the project root
 * (the file is in .gitignore and does not get into the repository):
 *   IMMICH_URL=http://192.168.1.10:2283
 *   IMMICH_KEY=your_key
 * The key is made in Immich: account settings → API Keys → New API Key.
 *
 * Run from a computer that can open Immich. The .immich/ folder is in .gitignore too.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, ".immich");
const PER_BLOCK = 30; // how many frames to put on one sheet
const PAGE = 30; // how many to ask Immich for per request

// ---------- access ----------
function loadEnv() {
  const file = path.join(root, ".immich.env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnv();
const BASE = (process.env.IMMICH_URL || "").replace(/\/+$/, "");
const KEY = process.env.IMMICH_KEY || "";
if (!BASE || !KEY) {
  console.error(
    "Нужны IMMICH_URL и IMMICH_KEY: переменные окружения или файл .immich.env в корне проекта (см. шапку scripts/immich.mjs).",
  );
  process.exit(1);
}

async function api(pathname, { method = "GET", body, raw = false } = {}) {
  const res = await fetch(BASE + pathname, {
    method,
    headers: {
      "x-api-key": KEY,
      Accept: raw ? "*/*" : "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    const err = new Error(`${method} ${pathname} → ${res.status} ${res.statusText} ${text}`);
    err.status = res.status;
    throw err;
  }
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

/** The first of the paths that answers other than 404 (paths differ between Immich versions). */
async function firstOk(paths, opts) {
  let last;
  for (const p of paths) {
    try {
      return await api(p, opts);
    } catch (e) {
      last = e;
      if (e.status !== 404) throw e;
    }
  }
  throw last;
}

// ---------- queries (number = the immich prop of PhotoSlot on the pages) ----------
const QUERIES = [
  {
    n: 1,
    slug: "portrait",
    title: "Круглые портреты: главная и «Ссылки»",
    queries: ["close-up portrait of a young man smiling at the camera"],
    person: true,
    type: "IMAGE",
  },
  {
    n: 2,
    slug: "mask",
    title: "Фото-версия аватара",
    queries: ["man holding a black masquerade mask in front of his face"],
    person: true,
  },
  {
    n: 3,
    slug: "film-set",
    title: "Площадка фильма: хлопушка, камера, монитор",
    queries: ["film set with camera crew and a clapperboard", "actor and director looking at a monitor"],
    person: true,
  },
  {
    n: 4,
    slug: "makeup",
    title: "Грим, костюм, кадры из фильма, шоурил",
    queries: ["makeup artist applying makeup to an actor on set", "cosplayer wearing a boar head mask"],
    person: true,
  },
  {
    n: 5,
    slug: "cinema",
    title: "Показ фильма: зал, афиша, команда",
    queries: ["people in a cinema hall in front of the screen", "movie poster on a cinema wall"],
    takenAfter: "2026-01-01T00:00:00.000Z",
    takenBefore: "2026-02-01T00:00:00.000Z",
    country: "Austria",
  },
  {
    n: 6,
    slug: "characters",
    title: "Образы скетчей: Снейп, Дамблдор, Миранда, Воланд",
    queries: [
      "man in a long black wig and black robe",
      "old wizard with a long white beard",
      "person in a white bob wig and black dress",
      "man in a black suit with a cane",
    ],
    person: true,
  },
  {
    n: 7,
    slug: "studio",
    title: "Домашняя студия: свет, парики",
    queries: ["softbox light and tripod in a small room", "wigs on wig stands"],
  },
  { n: 8, slug: "editing", title: "Монтаж", queries: ["computer screen with a video editing timeline"], type: "IMAGE" },
  {
    n: 9,
    slug: "vienna",
    title: "Вена для истории «из Киева в Вену»",
    queries: ["old European city street with a tram"],
    person: true,
    city: "Wien",
  },
  {
    n: 10,
    slug: "fans",
    title: "Фестивали, подписчики, косплей",
    queries: ["group photo with fans at a convention", "cosplay crowd at a festival"],
    person: true,
  },
  { n: 11, slug: "halloween", title: "Хеллоуин", queries: ["halloween costume with pumpkins and candles"], month: 10 },
  {
    n: 12,
    slug: "candid",
    title: "Живые кадры: «Жизненное», «Пишу»",
    queries: ["man laughing, candid photo", "man writing in a notebook"],
    person: true,
    favorite: true,
  },
];

// ---------- people ----------
async function listPeople() {
  const data = await api("/api/people?withHidden=false");
  return (data.people ?? data).filter((p) => p.name);
}

async function findTyoma(people) {
  const exact = people.find((p) => p.name.trim().toLowerCase() === "тёма");
  return exact ?? people.find((p) => /тёма|тема|tyoma|artem|артём|артем/i.test(p.name));
}

// ---------- search ----------
const takenAt = (a) => a.exifInfo?.dateTimeOriginal ?? a.localDateTime ?? a.fileCreatedAt ?? "";

async function smart(query, q, personId, { favorite }) {
  const body = {
    query,
    page: 1,
    size: PAGE,
    ...(q.person && personId ? { personIds: [personId] } : {}),
    ...(q.type ? { type: q.type } : {}),
    ...(q.takenAfter ? { takenAfter: q.takenAfter } : {}),
    ...(q.takenBefore ? { takenBefore: q.takenBefore } : {}),
    ...(q.country ? { country: q.country } : {}),
    ...(q.city ? { city: q.city } : {}),
    ...(favorite ? { isFavorite: true } : {}),
  };
  const res = await api("/api/search/smart", { method: "POST", body });
  return res.assets?.items ?? res.items ?? [];
}

async function thumbnail(id) {
  return firstOk(
    [`/api/assets/${id}/thumbnail?size=thumbnail`, `/api/assets/${id}/thumbnail`, `/api/asset/thumbnail/${id}`],
    { raw: true },
  );
}

async function searchBlock(q, personId) {
  const seen = new Map();
  for (const query of q.queries) {
    let items = await smart(query, q, personId, { favorite: q.favorite });
    if (q.favorite && items.length < 5) items = items.concat(await smart(query, q, personId, { favorite: false }));
    for (const a of items) {
      if (q.month) {
        const d = new Date(takenAt(a));
        if (!isNaN(d) && d.getMonth() + 1 !== q.month) continue;
      }
      if (!seen.has(a.id)) seen.set(a.id, { ...a, query });
    }
  }
  return [...seen.values()].slice(0, PER_BLOCK);
}

async function sheet(dir, assets) {
  const cell = 240,
    cols = 5,
    gap = 6,
    label = 26;
  const rows = Math.ceil(assets.length / cols);
  const width = cols * cell + (cols + 1) * gap;
  const height = rows * (cell + label) + (rows + 1) * gap;
  const layers = [];
  const thumbs = path.join(dir, "thumbs");
  fs.mkdirSync(thumbs, { recursive: true });
  for (let i = 0; i < assets.length; i++) {
    const a = assets[i];
    let img;
    try {
      img = await sharp(await thumbnail(a.id))
        .resize(cell, cell, { fit: "cover" })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch (e) {
      console.warn(`  миниатюра ${a.id} не скачалась: ${e.message}`);
      img = await sharp({ create: { width: cell, height: cell, channels: 3, background: "#EAE2D5" } })
        .jpeg()
        .toBuffer();
    }
    fs.writeFileSync(path.join(thumbs, `${i + 1}.jpg`), img);
    const x = gap + (i % cols) * (cell + gap);
    const y = gap + Math.floor(i / cols) * (cell + label + gap);
    const text = `#${i + 1}  ${(takenAt(a) || "").slice(0, 10)}${a.type === "VIDEO" ? "  видео" : ""}`;
    const svg = Buffer.from(
      `<svg width="${cell}" height="${label}"><rect width="100%" height="100%" fill="#1C1517"/><text x="8" y="18" font-family="sans-serif" font-size="15" font-weight="700" fill="#F6F1E9">${text}</text></svg>`,
    );
    layers.push({ input: img, left: x, top: y }, { input: svg, left: x, top: y + cell });
  }
  const out = path.join(dir, "sheet.jpg");
  await sharp({ create: { width, height: Math.max(height, 1), channels: 3, background: "#F6F1E9" } })
    .composite(layers)
    .jpeg({ quality: 85 })
    .toFile(out);
  return out;
}

async function cmdSearch(nums) {
  const people = await listPeople();
  const tyoma = await findTyoma(people);
  if (!tyoma) {
    console.error(
      "В Immich нет человека с именем «Тёма». Назовите его лицо в разделе «Люди» и запустите снова. Сейчас названы: " +
        (people.map((p) => p.name).join(", ") || "никто"),
    );
    process.exit(1);
  }
  console.log(`Человек: ${tyoma.name} (${tyoma.id})`);
  fs.mkdirSync(OUT, { recursive: true });
  const blocks = QUERIES.filter((q) => !nums.length || nums.includes(q.n));
  const summary = [];
  for (const q of blocks) {
    const dir = path.join(OUT, `${String(q.n).padStart(2, "0")}-${q.slug}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    let assets = [];
    try {
      assets = await searchBlock(q, tyoma.id);
    } catch (e) {
      console.error(`№${q.n} ${q.slug}: ошибка поиска — ${e.message}`);
      continue;
    }
    if (!assets.length) {
      console.log(`№${q.n} ${q.slug}: ничего не нашлось`);
      fs.writeFileSync(path.join(dir, "index.md"), `# №${q.n} ${q.title}\n\nНичего не нашлось.\n`);
      continue;
    }
    const out = await sheet(dir, assets);
    const lines = assets.map(
      (a, i) =>
        `${i + 1}. \`${a.id}\` — ${(takenAt(a) || "").slice(0, 10)} — ${a.originalFileName ?? ""}${a.type === "VIDEO" ? " — видео" : ""} — запрос: ${a.query}`,
    );
    fs.writeFileSync(
      path.join(dir, "index.md"),
      `# №${q.n} ${q.title}\n\nЗапросы: ${q.queries.join(" · ")}\n\n${lines.join("\n")}\n`,
    );
    fs.writeFileSync(
      path.join(dir, "index.json"),
      JSON.stringify(
        assets.map((a, i) => ({
          n: i + 1,
          id: a.id,
          takenAt: takenAt(a),
          file: a.originalFileName,
          type: a.type,
          query: a.query,
        })),
        null,
        1,
      ),
    );
    console.log(`№${q.n} ${q.slug}: ${assets.length} кадров → ${path.relative(root, out)}`);
    summary.push(`- №${q.n} ${q.title}: ${assets.length} → ${path.relative(root, dir)}/sheet.jpg`);
  }
  fs.writeFileSync(
    path.join(OUT, "README.md"),
    `# Кандидаты из Immich\n\nНа листах номера кадров; id для pull — в index.md каждой папки.\n\n${summary.join("\n")}\n`,
  );
}

async function cmdPull(id, name) {
  if (!id || !name) {
    console.error("Использование: node scripts/immich.mjs pull <id> <имя-файла-без-расширения>");
    process.exit(1);
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    console.error("id кадра должен быть UUID из Immich");
    process.exit(1);
  }
  name = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!name) {
    console.error("Имя файла: латиница, цифры, дефис");
    process.exit(1);
  }
  const info = await firstOk([`/api/assets/${id}`, `/api/asset/${id}`]);
  const mime = info.originalMimeType ?? "";
  const dir = path.join(root, "assets", "photos");
  fs.mkdirSync(dir, { recursive: true });
  let buf, ext;
  if (/image\/(jpeg|png)/.test(mime)) {
    buf = await firstOk([`/api/assets/${id}/original`, `/api/asset/file/${id}`], { raw: true });
    ext = mime.includes("png") ? "png" : "jpg";
  } else {
    const preview = await firstOk(
      [`/api/assets/${id}/thumbnail?size=preview`, `/api/asset/thumbnail/${id}?format=JPEG`],
      { raw: true },
    );
    buf = await sharp(preview).jpeg({ quality: 90 }).toBuffer();
    ext = "jpg";
  }
  const file = path.join(dir, `${name}.${ext}`);
  fs.writeFileSync(file, buf);
  const meta = await sharp(file).metadata();
  console.log(`Сохранено: ${path.relative(root, file)} (${meta.width}×${meta.height}, ${info.originalFileName ?? ""})`);
  console.log(`В слоте укажите: src="assets/photos/${name}.${ext}"`);
}

/**
 * Album frames already on the pages (data/photos.json): download again in the best quality, crop by crop (fractions of
 * the frame after rotation) and write without metadata over assets/photos/<file>.jpg.
 */
async function cmdPullAlbum(only) {
  const list = JSON.parse(fs.readFileSync(path.join(root, "data", "photos.json"), "utf8")).photos;
  const todo = only.length ? list.filter((p) => only.includes(p.file)) : list;
  if (!todo.length) {
    console.error("В data/photos.json нет таких кадров: " + only.join(", "));
    process.exit(1);
  }
  const dir = path.join(root, "assets", "photos");
  for (const p of todo) {
    const info = await firstOk([`/api/assets/${p.id}`, `/api/asset/${p.id}`]);
    const raw = /image\/(jpeg|png)/.test(info.originalMimeType ?? "")
      ? await firstOk([`/api/assets/${p.id}/original`, `/api/asset/file/${p.id}`], { raw: true })
      : await firstOk([`/api/assets/${p.id}/thumbnail?size=preview`, `/api/asset/thumbnail/${p.id}?format=JPEG`], {
          raw: true,
        });
    // Rotate by EXIF first: crop is given in fractions of the already rotated frame
    const upright = await sharp(raw).rotate().toBuffer({ resolveWithObject: true });
    const { width: W, height: H } = upright.info;
    let img = sharp(upright.data);
    if (p.crop) {
      const [x, y, w, h] = p.crop;
      const left = Math.round(x * W),
        top = Math.round(y * H);
      img = img.extract({
        left,
        top,
        width: Math.min(W - left, Math.round(w * W)),
        height: Math.min(H - top, Math.round(h * H)),
      });
    }
    const out = await img
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88, mozjpeg: true })
      .toFile(path.join(dir, `${p.file}.jpg`));
    console.log(`Сохранено: assets/photos/${p.file}.jpg (${out.width}×${out.height}, ${info.originalFileName ?? ""})`);
  }
}

async function cmdPeople() {
  const people = await listPeople();
  if (!people.length) {
    console.log("В Immich пока никто не назван: откройте раздел «Люди» и дайте имя лицу Тёмы.");
    return;
  }
  for (const p of people) console.log(`${p.name} — ${p.id}`);
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === "search") await cmdSearch(args.map(Number).filter(Boolean));
  else if (cmd === "pull") await cmdPull(args[0], args[1]);
  else if (cmd === "pull-album") await cmdPullAlbum(args);
  else if (cmd === "people") await cmdPeople();
  else {
    console.log("Команды: people | search [номера] | pull <id> <имя> | pull-album [имена]");
    process.exit(1);
  }
} catch (e) {
  console.error("Ошибка:", e.message);
  if (/ECONNREFUSED|ENOTFOUND|fetch failed/.test(e.message))
    console.error("Immich не отвечает по адресу " + BASE + ". Запускайте с компьютера, где он открывается.");
  process.exit(1);
}
