// Проверка кодировки живого сайта после деплоя: npm run charset:live [-- https://адрес]. Адреса — не список руками, а то, что
// сайт отдаёт: карта сайта (sitemap-index.xml и её части, все страницы из них), текстовые файлы public/ и эндпоинты src/pages/*.<ext>.ts
// (без /admin/ — там пароль, тип ставит функция админки). У каждого — тип из scripts/lib/charset.mjs и тело в UTF-8 без кракозябр.
// Сбой — выход 1 и список; кто запускал, пишет version_report (project сайта, event=error, message — первая строка списка).
import fs from 'node:fs';
import path from 'node:path';
import { SITE_URL } from '../shared/site.mjs';
import { BINARY, PAGES_CONFIG, contentTypeOf, decodeUtf8, extOf } from './lib/charset.mjs';

const base = (process.argv[2] || SITE_URL).replace(/\/$/, '');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');

const fromPublic = walk('public').map((f) => rel('public', f)).filter((p) => !PAGES_CONFIG.has(p) && !p.startsWith('admin/') && !BINARY.has(extOf(p)));
const fromEndpoints = walk('src/pages').map((f) => rel('src/pages', f)).filter((p) => /^[^[\]]+\.[a-z]+\.ts$/.test(p) && !p.startsWith('admin/')).map((p) => p.replace(/\.ts$/, ''));

const problems = [];
async function check(urlPath) {
  const url = base + urlPath;
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }).catch((e) => ({ error: e.message }));
  if (res.error || res.status !== 200) return problems.push(`${url}: ${res.error || `ответ ${res.status}`}`), null;
  const ext = extOf(urlPath) || 'html';
  const type = res.headers.get('content-type') || '';
  if (type.toLowerCase() !== contentTypeOf(ext)) problems.push(`${url}: Content-Type «${type}», нужно «${contentTypeOf(ext)}»`);
  const body = decodeUtf8(new Uint8Array(await res.arrayBuffer()));
  if (body.error) problems.push(`${url}: ${body.error}`);
  return body.text ?? null;
}
const locs = (xml) => [...(xml || '').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);

const index = await check('/sitemap-index.xml');
const parts = locs(index);
const pages = (await Promise.all(parts.map(check))).flatMap(locs);
const rest = [...new Set([...fromPublic, ...fromEndpoints].map((p) => '/' + p))];
await Promise.all([...pages, ...rest].map(check));

const total = 1 + parts.length + pages.length + rest.length;
if (problems.length) {
  console.error(`[charset-live] ${base}: ${problems.length} из ${total} адресов с проблемой кодировки:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`[charset-live] ок: ${base} — ${total} адресов (карта сайта, public/, эндпоинты), у всех тип с charset=utf-8 и тело в UTF-8`);
