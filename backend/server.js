/* 映集 API 服务入口：装配存储 / 认证 / API；静态文件由 frontend/ 提供 */
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import {validateImageStorage} from './lib/images.mjs';
import { db, dataDir, insertUser } from './lib/db.mjs';
import { makePasswordRecord } from './lib/auth.mjs';
import { handleApi, serveCatalogJson, json } from './lib/api.mjs';
import { startComicShelfScheduler } from './lib/comic-shelves.mjs';
import { warmNovelShelves } from './lib/reading-routes.mjs';
validateImageStorage();

/* 可选跨域部署：CORS_ORIGINS 为逗号分隔的前端来源列表；同源部署留空。 */
const corsOrigins = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const isCorsOrigin = origin => !!origin && corsOrigins.includes(origin);

/* ---------- 内置管理员（仅首次创建） ---------- */
{
  await db.transaction(async()=>{
    await db.lock('bootstrap-admin');
    const has=(await db.prepare('SELECT count(*) c FROM users WHERE builtin=1').get()).c;
    if(!has){
      const password=process.env.BOOTSTRAP_ADMIN_PASSWORD;
      if(!password||password.length<12||password.length>72)throw new Error('First startup requires BOOTSTRAP_ADMIN_PASSWORD (12..72 characters)');
      const rec=await makePasswordRecord(password);
      await insertUser({id:crypto.randomUUID(),username:process.env.BOOTSTRAP_ADMIN_USERNAME||'admin',role:'admin',builtin:true,mustChangePassword:true,createdAt:Date.now(),...rec});
      console.log('[postgres] created built-in admin; password change required');
    }
  })();
}

const server = http.createServer((req, res) => {
  const peer=req.socket.remoteAddress;
  req.clientIp=peer;
  if(process.env.TRUST_PROXY==='loopback'&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)&&net.isIP(req.headers['x-real-ip']||''))req.clientIp=req.headers['x-real-ip'];
  const origin=req.headers.origin;
  if(isCorsOrigin(origin)){
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Access-Control-Allow-Credentials','true');
    res.setHeader('Vary','Origin');
  }
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  /* 站点不嵌入任何外链 frame，frame-src 只放行同源。 */
  res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' http: https: data:; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`);
  if(req.url.length>8192){json(res,414,{error:'请求地址过长'});return;}
  if(process.env.NODE_ENV==='production')res.setHeader('Strict-Transport-Security','max-age=31536000');
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400).end(); return; }
  if(req.method==='OPTIONS'){
    if(isCorsOrigin(origin)){
      res.writeHead(204,{
        'Access-Control-Allow-Methods':'GET, HEAD, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers':req.headers['access-control-request-headers']||'Content-Type, Accept, X-Filename',
        'Access-Control-Max-Age':'600'
      });
      res.end();
    } else json(res,403,{error:'请求来源无效'});
    return;
  }
  if(pathname==='/health/live'){json(res,200,{ok:true});return;}
  if(pathname==='/health/ready'){db.query('SELECT 1').then(()=>json(res,200,{ok:true})).catch(()=>json(res,503,{ok:false}));return;}
  if(!['GET','HEAD'].includes(req.method)){
    if(process.env.YINGJI_READ_ONLY==='1'){json(res,503,{error:'数据迁移维护中，请稍后重试'});return;}
    // Reject browser requests from other origins, including cookie-based requests.
    const expected=process.env.PUBLIC_ORIGIN;
    if(origin && origin!==(expected||'http://'+req.headers.host) && !isCorsOrigin(origin)){json(res,403,{error:'请求来源无效'});return;}
    if(req.headers['sec-fetch-site']==='cross-site' && !isCorsOrigin(origin)){json(res,403,{error:'请求来源无效'});return;}
  }
  /* 简洁访问日志：跳过海报等高频静态资源，避免刷屏 */
  if (!pathname.startsWith('/assets/')) {
    const started = Date.now();
    res.on('finish', () => console.log(`[access] ${new Date().toLocaleString('zh-CN', { hour12: false })} ${req.socket.remoteAddress} ${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`));
  }
  if (pathname === '/catalog.json') {
    if (process.env.YINGJI_LEGACY_CATALOG === '1') serveCatalogJson(req,res);
    else json(res,410,{error:'片库接口已升级，请刷新页面使用分页接口'});
    return;
  }
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname).catch(err => {
      if(['PGBUSY','57014','53300','57P01','08006','ECONNREFUSED'].includes(err.code)||err.message==='timeout exceeded when trying to connect'){if(!res.headersSent)json(res,503,{error:'服务繁忙，请稍后重试'},{'Retry-After':'1'});return;}
      const inputStatus = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : null;
      const known = inputStatus || err && (err.message === 'too large' || err.message === 'bad json');
      if (!known) console.error(`[error] ${req.method} ${pathname}:`,err.code||err.name);
      const msg = inputStatus ? err.message : err && err.message === 'too large' ? '请求体过大' : err && err.message === 'bad json' ? '请求格式错误' : '服务器内部错误';
      if (!res.headersSent) json(res, inputStatus || (known ? 400 : 500), { error: msg });
    });
    return;
  }
  json(res,404,{error:'Not found'});
});

if(process.env.NODE_ENV==='production'&&(!process.env.PUBLIC_ORIGIN||!process.env.PUBLIC_ORIGIN.startsWith('https://')))throw new Error('Production requires HTTPS PUBLIC_ORIGIN');
server.requestTimeout=30000;
server.headersTimeout=10000;
server.keepAliveTimeout=5000;
server.maxRequestsPerSocket=1000;
const cleanup=setInterval(()=>db.prepare('DELETE FROM rate_limits WHERE started_at<?').run(Date.now()-2*3600000).catch(e=>console.error('[rate-limit cleanup]',e.code||e.name)),3600000);cleanup.unref();
const portEnv = Number(process.env.PORT);
const port = Number.isFinite(portEnv) ? portEnv : 4322;
server.listen(port, process.env.HOST||'0.0.0.0', () => {
  const addr = server.address();
  console.log(`Listening on http://0.0.0.0:${addr.port} (data dir: ${dataDir})`);
});

/* 漫画首页题材货架：每周一 04:00 抓取全部题材入库并即时切换，06:00 兜底重试。 */
startComicShelfScheduler();

/* 小说题材货架：源站一次搜索要 5–20 秒，启动 15 秒后在后台把前几个题材预抓进快照，
   用户随后打开首页就是读库（毫秒级）。已有新鲜快照时这里几乎不产生请求。 */
setTimeout(() => { void warmNovelShelves().catch(() => {}); }, 15000).unref?.();

/* 优雅停机：停止接受新连接，等存量请求收尾后关闭数据库，避免 WAL 写入被硬切 */
function shutdown(signal) {
  console.log(`[${signal}] shutting down...`);
  server.close(async()=>{try{await db.close();}finally{process.exit(0);}});
  setTimeout(()=>{server.closeAllConnections();process.exit(1);},15000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
/* 兜底：任何未捕获异常只记日志并退出（交由进程守护重启），不在半死状态继续服务 */
process.on('uncaughtException', err => { console.error('[fatal] uncaughtException:', err); process.exit(1); });
process.on('unhandledRejection', err => { console.error('[fatal] unhandledRejection:', err); });
