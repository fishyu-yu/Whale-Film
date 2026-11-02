/* 前端静态服务：开发时把 /api、/health、/catalog.json 代理到后端；
   生产由 nginx 直接分流，本进程只提供静态文件。 */
import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';
import { serveStatic } from './static.mjs';

const API_TARGET = (process.env.API_TARGET || '').replace(/\/+$/, '');
const target = API_TARGET ? new URL(API_TARGET) : null;
const PROXY_PREFIXES = ['/api/', '/health/'];
const PROXY_EXACT = new Set(['/catalog.json']);

function shouldProxy(pathname) {
  return PROXY_EXACT.has(pathname) || PROXY_PREFIXES.some(prefix => pathname.startsWith(prefix));
}

function proxy(req, res) {
  if (!target) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'API 服务未配置（设置 API_TARGET）' }));
    return;
  }
  const client = target.protocol === 'https:' ? https : http;
  /* Preserve the browser-facing host so the API's same-origin check works. */
  const headers = { ...req.headers, host: req.headers.host || target.host };
  const remote = req.socket.remoteAddress;
  if (remote) {
    headers['x-real-ip'] = remote;
    headers['x-forwarded-for'] = req.headers['x-forwarded-for'] || remote;
  }
  const upstream = client.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    path: req.url,
    method: req.method,
    headers,
  }, response => {
    res.writeHead(response.statusCode || 502, response.headers);
    response.pipe(res);
  });
  upstream.setTimeout(35000, () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    res.end(JSON.stringify({ error: 'API 服务暂不可用' }));
  });
  req.pipe(upstream);
}

export function createFrontendServer() {
  return http.createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
    catch { res.writeHead(400).end(); return; }
    if (shouldProxy(pathname)) { proxy(req, res); return; }
    serveStatic(req, res, pathname);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 4321;
  const host = process.env.HOST || '0.0.0.0';
  const server = createFrontendServer();
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.listen(port, host, () => {
    const addr = server.address();
    console.log(`Frontend on http://${host}:${addr.port}${target ? ` (API ${API_TARGET})` : ''}`);
  });
  const shutdown = signal => {
    console.log(`[${signal}] shutting down...`);
    server.close(() => process.exit(0));
    setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 10000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
