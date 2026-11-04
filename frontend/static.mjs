/* 静态文件服务：路径防穿越、敏感目录封禁、MIME、协商缓存与 gzip 缓存 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { isPagePath } from './page-router.js';

/* frontend 目录即站点根 */
const root = import.meta.dirname;

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const gzipCache = new Map(); // path+mtime -> gzipped Buffer，片库变大后节省传输

export function serveStatic(req, res, pathname) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  /* 站点不嵌入任何外链 frame，frame-src 只放行同源；跨域 API 部署需同步放行 connect-src。 */
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' http: https: data:; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  /* 先检查原始路径，页面回退不能绕过敏感文件封禁。 */
  if (pathname.startsWith('/data/') || /\.(key|db|bak)\/?$/i.test(pathname)) { res.writeHead(403).end(); return; }
  const isPageRequest = (req.method === 'GET' || req.method === 'HEAD') && isPagePath(pathname);
  const name = isPageRequest ? '/index.html' : pathname;
  const allowed = /^\/(?:[A-Za-z0-9_-]+\.(?:html|css|js|ico|svg)|assets\/[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp|svg|woff2|ico)|fonts\/[A-Za-z0-9._-]+\.woff2)$/i.test(name);
  const vendor=/^\/vendor\/(?:abyss\/[A-Za-z0-9._-]+\.(?:css|js|woff2)|hls\.light\.min\.js)$/.test(name);
  if((!allowed&&!vendor&&name!=='/vendor/abyss/LICENSE')||name==='/server.js'){res.writeHead(404).end();return;}
  const file = path.resolve(root, '.' + name);
  if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found'); return; }
    const ext = path.extname(file).toLowerCase();
    // html/json/js/css 必须实时（js/css 用 no-cache 协商，改动立即生效）；
    // 图片等大文件允许浏览器长缓存，几千人访问时显著降低带宽
    const cacheControl = (ext === '.html' || ext === '.json') ? 'no-store'
      : ['.jpg', '.jpeg', '.png', '.webp', '.svg', '.ico', '.woff2'].includes(ext) ? 'public, max-age=604800'
      : 'no-cache';
    const canGzip = ['.html', '.json', '.js', '.css', '.svg'].includes(ext) && (req.headers['accept-encoding'] || '').includes('gzip');
    /* 协商缓存：js/css 用 no-cache 保证改名立即生效，但带上 ETag 后浏览器命中
       只回 304，不再重下整个文件（1C1G 小机器上省的是带宽而不是磁盘）。 */
    const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';
    const lastModified = stat.mtime.toUTCString();
    const validators = { 'ETag': etag, 'Last-Modified': lastModified, 'Cache-Control': cacheControl };
    const inm = req.headers['if-none-match'];
    const ims = req.headers['if-modified-since'];
    const notModified = inm ? inm.split(',').map(tag => tag.trim()).includes(etag)
      : (ims ? Date.parse(ims) >= Math.floor(stat.mtimeMs / 1000) * 1000 : false);
    if (notModified) { res.writeHead(304, validators).end(); return; }
    if (!canGzip) {
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', ...validators });
      if (req.method === 'HEAD') { res.end(); return; }
      /* 监听错误：文件被删/权限变化/客户端中断时不至于让未捕获异常击穿进程 */
      const stream = fs.createReadStream(file);
      stream.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }
    const key = file + ':' + stat.mtimeMs;
    let gz = gzipCache.get(key);
    if (!gz) {
      gz = zlib.gzipSync(fs.readFileSync(file));
      gzipCache.set(key, gz);
      if (gzipCache.size > 30) { const first = gzipCache.keys().next().value; gzipCache.delete(first); }
    }
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', ...validators, 'Content-Encoding': 'gzip' });
    res.end(req.method === 'HEAD' ? undefined : gz);
  });
}
