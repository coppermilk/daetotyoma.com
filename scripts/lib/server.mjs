import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.xml': 'application/xml', '.txt': 'text/plain', '.json': 'application/json',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

/** Правила из dist/_headers (формат Cloudflare Pages): путь, под ним заголовки с отступом; «*» в конце пути — любой хвост. */
function loadHeaderRules(dist) {
  const file = path.join(dist, '_headers');
  if (!fs.existsSync(file)) return [];
  const rules = [];
  let current = null;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trimEnd();
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) { current = { pattern: line.trim(), headers: {} }; rules.push(current); }
    else if (current) { const m = line.trim().match(/^([^:]+):\s*(.*)$/); if (m) current.headers[m[1].toLowerCase()] = m[2]; }
  }
  return rules;
}
const matches = (pattern, p) => pattern.endsWith('*') ? p.startsWith(pattern.slice(0, -1)) : pattern === p;

/** Простой статический сервер для dist/: как отдаст любой хостинг (папка → index.html, 404 → 404.html, заголовки из _headers). */
export function serveDist(dist) {
  const rules = loadHeaderRules(dist);
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.join(dist, p);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    let status = 200;
    if (!fs.existsSync(file)) { file = path.join(dist, '404.html'); status = 404; }
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    const extra = {};
    for (const r of rules) if (matches(r.pattern, p)) Object.assign(extra, r.headers);
    res.writeHead(status, { 'content-type': types[path.extname(file)] || 'application/octet-stream', ...extra });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

// node scripts/lib/server.mjs — поднять сервер и держать, печатает адрес
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const dist = path.resolve(process.argv[2] || 'dist');
  const { base } = await serveDist(dist);
  console.log(base);
}
