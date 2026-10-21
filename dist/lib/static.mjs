/* 静态文件服务：路径防穿越、敏感目录封禁、MIME、协商缓存与 gzip 缓存 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/* dist 为站点根（lib 的上一级） */
const root = path.resolve(import.meta.dirname, '..');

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
  const name = pathname === '/' ? '/index.html' : pathname;
  /* 禁止通过静态服务读取数据目录与敏感文件（secret.key / 数据库 / 备份） */
  if (name.startsWith('/data/') || /\.(key|db|bak)$/i.test(name)) { res.writeHead(403).end(); return; }
  const allowed = /^\/(?:[A-Za-z0-9_-]+\.(?:html|css|js|ico|svg)|assets\/[A-Za-z0-9._-]+\.(?:jpg|jpeg|png|webp|svg|woff2|ico)|fonts\/[A-Za-z0-9._-]+\.woff2)$/i.test(name);
  const vendor=/^\/vendor\/abyss\/[A-Za-z0-9._-]+\.(?:css|js|woff2)$/.test(name);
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
    if (!canGzip) {
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cacheControl });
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
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cacheControl, 'Content-Encoding': 'gzip' });
    res.end(gz);
  });
}
