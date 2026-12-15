import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { HTML_TYPE, patternRe, parseHeaders } from "./charset.mjs";

// Binary types are for local viewing; text types (with charset) come from the _headers rules, as on Pages
// (scripts/lib/charset.mjs)
const BINARY_TYPES = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
};

/** Rules from dist/_headers (Cloudflare Pages format); no file — no rules. */
const loadHeaderRules = (dist) => {
  const file = path.join(dist, "_headers");
  return fs.existsSync(file) ? parseHeaders(fs.readFileSync(file, "utf8")) : [];
};

/**
 * A simple static server for dist/, serving it as any host would (folder → index.html, 404 → 404.html, headers from
 * _headers by Pages patterns).
 */
export function serveDist(dist) {
  const rules = loadHeaderRules(dist);
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.join(dist, p);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    let status = 200;
    if (!fs.existsSync(file)) {
      file = path.join(dist, "404.html");
      status = 404;
    }
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    const ext = path.extname(file);
    const headers = { "content-type": ext === ".html" ? HTML_TYPE : BINARY_TYPES[ext] || "application/octet-stream" };
    for (const r of rules)
      if (patternRe(r.pattern).test(p)) for (const [name, value] of r.headers) headers[name] = value;
    res.writeHead(status, headers);
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }),
    );
  });
}

// node scripts/lib/server.mjs — start the server and keep it running, prints the address
if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const dist = path.resolve(process.argv[2] || "dist");
  const { base } = await serveDist(dist);
  console.log(base);
}
