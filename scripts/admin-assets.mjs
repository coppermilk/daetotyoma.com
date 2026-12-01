// Общие файлы оболочки админки (public/admin/assets/admin.css и admin.js): версия по содержимому и проверка контраста токенов.
// 1) Пишет functions/_lib/assets.gen.mjs — короткий хеш каждого файла: страницы подключают /admin/assets/<файл>?v=<хеш>, роутер
//    отдаёт такой адрес с долгим кэшем, а новый деплой меняет адрес сам. Сборщик Pages Functions не читает файлы из public/, поэтому
//    хеш — отдельным модулем (тот же приём, что shared/links.gen.mjs). prebuild пересобирает его при каждой сборке сайта, а
//    tests/admin-assets.test.mjs не даёт закоммитить расхождение (локальная админка и тесты берут закоммиченный файл).
// 2) Проверяет контраст цветов из токенов :root (WCAG 2.2 AA): текст на каждом фоне — не ниже 4,5:1, рамки полей и кнопок — 3:1.
//    Провал роняет сборку: менять цвет токена — значит пройти проверку. Запуск: npm run admin:assets.
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
export const FILES = { css: "public/admin/assets/admin.css", js: "public/admin/assets/admin.js" };
export const TARGET = fileURLToPath(new URL("functions/_lib/assets.gen.mjs", root));
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, root)), "utf8");
export const hashOf = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 10);

export function render(texts = { css: read(FILES.css), js: read(FILES.js) }) {
  return `// ГЕНЕРИРУЕТСЯ: npm run admin:assets (scripts/admin-assets.mjs) из public/admin/assets/ — руками не править.
// Версии общих файлов оболочки админки по содержимому; сверку делает tests/admin-assets.test.mjs.
export const ASSETS_V = ${JSON.stringify({ css: hashOf(texts.css), js: hashOf(texts.js) })};
`;
}

// ---------- контраст ----------
/** Токены :root общего файла стилей: { имя: значение } (только цвета #rrggbb идут в проверку). */
export function tokens(css) {
  const body = css.match(/:root\{([^}]*)\}/)?.[1] || "";
  return Object.fromEntries(body.split(";").map((d) => d.split(":")).filter((p) => p.length >= 2 && p[0].trim().startsWith("--")).map(([k, ...v]) => [k.trim().slice(2), v.join(":").trim()]));
}
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Фоны, на которых стоит текст и элементы управления. */
export const SURFACES = ["bg", "panel", "panel2", "col", "field"];
/** Цвета текста и состояний: норма, приглушённый, акцент, «норма», «горит», предупреждение, справка. */
export const TEXTS = ["text", "mute", "accent", "ok", "bad", "warn", "info"];
/** Пары [что, на чём, порог]: текст 4,5:1; рамки полей и кнопок, значки управления — 3:1; текст главной кнопки — на её заливке
 *  (--accent-f и наведение --accent-f2), сама заливка отличима от каждого фона на 3:1. */
export function pairs() {
  return [
    ...TEXTS.flatMap((t) => SURFACES.map((s) => [t, s, 4.5])),
    ...SURFACES.map((s) => ["ctl", s, 3]),
    ["on-accent", "accent-f", 4.5], ["on-accent", "accent-f2", 4.5],
    ...SURFACES.map((s) => ["accent-f", s, 3]),
  ];
}
/** Нарушения контраста: [{ fg, bg, ratio, need }]; пустой список — всё проходит. */
export function contrastFailures(css) {
  const t = tokens(css), bad = [];
  for (const [fg, bg, need] of pairs()) {
    const a = t[fg], b = t[bg];
    if (!/^#[0-9a-f]{6}$/i.test(a || "") || !/^#[0-9a-f]{6}$/i.test(b || "")) { bad.push({ fg, bg, ratio: 0, need, why: "токен не задан цветом #rrggbb" }); continue; }
    const ratio = contrast(a, b);
    if (ratio < need) bad.push({ fg, bg, ratio: Math.round(ratio * 100) / 100, need });
  }
  return bad;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const css = read(FILES.css);
  const bad = contrastFailures(css);
  if (bad.length) {
    console.error("[admin:assets] контраст токенов ниже порога WCAG 2.2 AA:");
    for (const x of bad) console.error(`  --${x.fg} на --${x.bg}: ${x.why || `${x.ratio}:1 при пороге ${x.need}:1`}`);
    process.exit(1);
  }
  const next = render({ css, js: read(FILES.js) });
  const prev = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, "utf8") : "";
  if (next !== prev) { fs.writeFileSync(TARGET, next); console.log("[admin:assets] functions/_lib/assets.gen.mjs обновлён"); }
  console.log(`[admin:assets] контраст токенов: ${pairs().length} пар проходят; admin.css ${Math.round(Buffer.byteLength(css) / 1024)} КБ`);
}
