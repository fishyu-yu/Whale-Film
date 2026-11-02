/* Serves the built web app with SPA fallback and /api + /assets proxied to the API. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST = path.resolve('apps/web/dist');
const API = process.env.API_TARGET || 'http://127.0.0.1:4333';
const PORT = Number(process.env.PORT || 5180);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const gzipCache = new Map();

function serveFile(req, res, file) {
  const ext = path.extname(file).toLowerCase();
  const type = TYPES[ext] || 'application/octet-stream';
  const body = fs.readFileSync(file);
  const cache = ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable';
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', cache);
  if (['.html', '.js', '.css', '.svg'].includes(ext) && /gzip/.test(String(req.headers['accept-encoding'] || ''))) {
    let gz = gzipCache.get(file);
    if (!gz) { gz = zlib.gzipSync(body); gzipCache.set(file, gz); }
    res.setHeader('Content-Encoding', 'gzip');
    res.end(gz);
    return;
  }
  res.end(body);
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/health/')) {
    const target = new URL(API);
    const proxy = http.request({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: req.headers.host || target.host, 'x-forwarded-host': req.headers.host || target.host } }, upstream => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on('error', () => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"error":"API 服务暂不可用"}'); });
    req.pipe(proxy);
    return;
  }
  let file = path.join(DIST, url.pathname);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    /* SPA fallback only for extensionless routes; a missing asset must 404. */
    if (path.extname(url.pathname)) { res.writeHead(404); res.end('Not found'); return; }
    file = path.join(DIST, 'index.html');
  }
  if (!fs.existsSync(file)) { res.writeHead(404); res.end('Not found'); return; }
  serveFile(req, res, file);
}).listen(PORT, () => console.log('web dist on http://localhost:' + PORT));
