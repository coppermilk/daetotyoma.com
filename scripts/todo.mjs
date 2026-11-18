#!/usr/bin/env node
/**
 * Собирает docs/TODO.md из собранного сайта (dist/): все [скобки] и пустые фото-слоты по страницам.
 *
 *   npm run build && npm run todo
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
if (!fs.existsSync(dist)) {
  console.error('Нет папки dist/ — сначала npm run build');
  process.exit(1);
}

const ROUTES = ['/', '/content/', '/backstage/', '/collabs/', '/premieres/', '/events/', '/links/', '/acting/', '/contact/', '/privacy/', '/terms/'];
const SOURCE = {
  '/': 'src/pages/index.astro',
  '/content/': 'src/pages/content.astro (ролики из TikTok и YouTube сами, ручной список — data/videos.json)',
  '/backstage/': 'src/pages/backstage.astro',
  '/collabs/': 'src/pages/collabs.astro',
  '/premieres/': 'src/pages/premieres.astro',
  '/events/': 'src/pages/events.astro',
  '/links/': 'src/pages/links.astro',
  '/acting/': 'src/pages/acting.astro',
  '/contact/': 'src/pages/contact.astro',
  '/privacy/': 'src/pages/privacy.astro (почта из data/links.json)',
  '/terms/': 'src/pages/terms.astro (почта из data/links.json)',
};

const decode = (s) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
const text = (html) => decode(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');

const pages = [];
for (const route of ROUTES) {
  const file = path.join(dist, route, 'index.html');
  if (!fs.existsSync(file)) continue;
  const html = fs.readFileSync(file, 'utf8');
  const title = decode((html.match(/<title>(.*?)<\/title>/) || [, route])[1]).replace(/^da_eto_tyoma - /, '');
  const body = html.replace(/[\s\S]*<main[^>]*>/, '').replace(/<footer[\s\S]*$/, '');
  const brackets = new Map();
  for (const m of text(body).matchAll(/\[[^\]]+\]/g)) brackets.set(m[0], (brackets.get(m[0]) || 0) + 1);
  const slots = [];
  for (const m of body.matchAll(/<div role="img" aria-label="Место для фото: ([^"]+)"[^>]*>([\s\S]*?)<\/div>/g)) {
    const immich = (m[2].match(/Immich · запрос №(\d+)/) || [])[1];
    slots.push({ label: decode(m[1]), immich: immich ? Number(immich) : null });
  }
  pages.push({ route, title, brackets, slots, source: SOURCE[route] });
}

const totalBrackets = pages.reduce((n, p) => n + [...p.brackets.values()].reduce((a, b) => a + b, 0), 0);
const totalSlots = pages.reduce((n, p) => n + p.slots.length, 0);
const today = new Date().toLocaleDateString('ru-RU');
const linksJson = JSON.parse(fs.readFileSync(path.join(root, 'data', 'links.json'), 'utf8'));
const youtubeNote = linksJson.youtube?.channel_id || linksJson.youtube?.url
  ? ''
  : '- **YouTube** — `data/links.json`, поле `youtube.channel_id` (id канала вида UC…) и `youtube.url`. Пока пусто, блок «Длинные видео» на «Скетчах» скрыт.\n';

let md = `# Что осталось заполнить

Файл собран командой \`npm run todo\` из готового сайта (${today}). После правок на страницах запустите её снова — руками не править.

Всего мест в скобках: ${totalBrackets}. Пустых фото-слотов: ${totalSlots}.

## Коротко

- **Почта для сотрудничества** — \`data/links.json\`, поле \`email\`. Показывается в футере всех страниц, на «Ссылках», «Контактах» и «Актёрстве»; конверт и кнопка на «Контактах» начнут открывать почту сами.
- **Агент и менеджер** — \`data/links.json\`, поля \`agent\` и \`manager\` (имя и почта), страница «Актёрство».
- **Тексты в [скобках]** — список по страницам ниже; где править, указано у каждой страницы.
- **Фото** — положите файл в \`assets/photos/\` и впишите путь в поле \`src\` нужного \`<PhotoSlot>\` (например \`src="assets/photos/snape.jpg"\`). Обложки видео — поле \`cover\` в \`data/videos.json\`. Номер запроса Immich у каждого слота — из таблицы в \`docs/PLAN.md\`.
- **Картинки покрупнее** — обложки сейчас 240×325, портрет 320×320; в полосах на главной (400px) они растянуты. Нужны оригиналы хотя бы 800px по длинной стороне.
- **Превью ссылки (OG)** — сейчас \`public/og.jpg\` собрана из логотипа (\`npm run og\`). Когда будет картинка №14 из плана — заменить файл.
- **Фавикон** — сейчас маска из логотипа (\`public/favicon.svg\`), картинка №16 из плана заменит её.
- **Домен** — \`astro.config.mjs\`, поле \`site\` (сейчас https://daetotyoma.com). Платформа и запуск — \`docs/DEPLOY.md\`.
${youtubeNote}- **Раз в квартал** — цифры в \`data/audience.json\` (главная, «Коллаборации») и просмотры в \`data/videos.json\`.

## Скобки по страницам
`;
for (const p of pages) {
  if (!p.brackets.size) continue;
  md += `\n### ${p.title} (\`${p.route}\`) — ${p.source}\n`;
  for (const [t, n] of p.brackets) md += `- ${t}${n > 1 ? ` × ${n}` : ''}\n`;
}
md += `\n## Пустые фото-слоты\n`;
for (const p of pages) {
  if (!p.slots.length) continue;
  md += `\n### ${p.title} (\`${p.route}\`) — ${p.slots.length}\n`;
  for (const s of p.slots) md += `- ${s.label}${s.immich ? ` — Immich №${s.immich}` : ''}\n`;
}

const out = path.join(root, 'docs', 'TODO.md');
fs.writeFileSync(out, md);
console.log(`Готово: docs/TODO.md — ${totalBrackets} мест в скобках, ${totalSlots} пустых слотов на ${pages.length} страницах`);
