/* API 路由：认证、观影历史、搜索、货架/轮播读取，以及管理员接口 */
import crypto from 'node:crypto';
import {imagePath,saveImage,downloadPoster} from './images.mjs';
import { handleCatalogRoutes } from './catalog-routes.mjs';
import { handleReadingRoutes, handleReadingAdminRoutes } from './reading-routes.mjs';
import { queryMovies, InputError } from './catalog.mjs';
import { db, writeMovie, rowToMovie, rowToUser, getUserByName, getUserById, insertUser, replaceShelves, allShelves, allHero, replaceHero, tableFor, findMedia } from './db.mjs';
import { currentUser, makeToken, verifyPassword, makePasswordRecord, sessionCookie, clearedCookie, USERNAME_RE, publicUser, allowLogin, rateLimit, registerAttempts } from './auth.mjs';

/* ---------- 请求体与校验小工具 ---------- */

export function json(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function readBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { chunks.length = 0; reject(new InputError('请求体过大', 413)); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { const data=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{};if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('bad json');resolve(data); }
      catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
function readRawBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { chunks.length=0;reject(new InputError('请求体过大',413));return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function toStrArray(v, max = 12) {
  if (Array.isArray(v)) v = v.join(',');
  return String(v || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean).slice(0, max);
}
const likeEscape = s => String(s).replace(/[\\%_]/g, '\\$&');
function assetPath(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  return imagePath(s);
}
function sanitizeMovie(input, existing) {
  const m = existing ? { ...existing } : {};
  const str = (key, max, fallback = '') => {
    const v = input[key];
    if (v === undefined) { if (!(key in m)) m[key] = fallback; return; }
    m[key] = String(v).trim().slice(0, max);
  };
  str('title', 100);
  if (!m.title) return { error: '标题不能为空' };
  str('originalTitle', 150, '');
  str('director', 100, '');
  str('language', 50, '');
  str('summary', 2000, '');
  str('source', 100, '');
  str('sourceUrl', 300, '');
  if (input.year !== undefined || !('year' in m)) {
    const year = Math.trunc(Number(input.year));
    if (!Number.isFinite(year) || year < 1889 || year > 2100) return { error: '年份需在 1889-2100 之间' };
    m.year = year;
  }
  if (input.runtime !== undefined && input.runtime !== '' && input.runtime !== null) {
    const runtime = Math.trunc(Number(input.runtime));
    if (!Number.isFinite(runtime) || runtime < 0 || runtime > 6000) return { error: '片长需为 0-6000 的分钟数（0表示未收录）' };
    m.runtime = runtime;
  } else if (!existing && !('runtime' in m)) {
    m.runtime = 0;
  }
  const channel = input.channel ?? m.channel;
  /* 漫画/小说已不再入库（没有对应表），作品管理只维护影视三类。 */
  if (!['movie', 'tv', 'anime'].includes(channel)) return { error: '频道只能是电影、电视剧或动漫' };
  m.channel = channel;
  m.type = channel === 'tv' ? 'tv' : channel === 'anime' ? 'anime' : 'movie';
  if (input.genres !== undefined || !('genres' in m)) m.genres = toStrArray(input.genres ?? m.genres);
  if (input.countries !== undefined || !('countries' in m)) m.countries = toStrArray(input.countries ?? m.countries);
  for (const key of ['poster', 'backdrop', 'logo']) {
    if (input[key] !== undefined || !(key in m)) m[key] = assetPath(input[key] ?? m[key]);
  }
  if (!m.poster) return { error: '请上传海报图片（无海报的影片不会展示）' };
  if (m.sourceUrl && !/^https:\/\//.test(m.sourceUrl)) m.sourceUrl = '';
  if (input.order !== undefined) {
    const order = Math.trunc(Number(input.order));
    if (Number.isFinite(order)) m.order = Math.max(0, order);
  }
  return { movie: m };
}

/* ---------- 旧版 catalog.json（仅显式启用兼容开关时下发） ---------- */

let catalogVersion=1;
export function serveCatalogJson(req,res){return json(res,410,{error:'片库已升级，请使用分页接口'});}

/* ---------- 联网获取影片资料（Cinemeta，Jellyfin 官方元数据源，无需 API Key）---- */

const CINEMETA = 'https://v3-cinemeta.strem.io';

/* 出网代理支持：本地开发环境常需系统代理才能访问外网；
   有 HTTPS_PROXY/HTTP_PROXY 环境变量时自动走代理，线上沙箱无代理则直连 */
try {
  const { EnvHttpProxyAgent, setGlobalDispatcher } = await import('undici');
  setGlobalDispatcher(new EnvHttpProxyAgent());
} catch {}

async function fetchJson(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'Accept': 'application/json' } });
    if (!r.ok) throw new Error('upstream ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

/* ---------- 路由 ---------- */

export async function handleApi(req, res, pathname) {
  /* 播放功能未启用：明确返回 404，避免前台误以为只是未授权。 */
  if (pathname === '/api/playback' || pathname === '/api/progress' || pathname.startsWith('/api/playback/')) {
    return json(res, 404, { error: '本站只提供资料展示，不提供播放' });
  }
  if (await handleReadingRoutes(req, res, pathname, { json, readBody })) return;
  if (await handleCatalogRoutes(req, res, pathname, { json, readBody })) return;
  const route = req.method + ' ' + pathname;

  if (route === 'POST /api/auth/register') {
    const ip = req.clientIp || req.socket.remoteAddress || 'unknown';
    if (!(await rateLimit(registerAttempts, ip, 10, 60 * 60 * 1000))) return json(res, 429, { error: '注册过于频繁，请一小时后再试' });
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!USERNAME_RE.test(username)) return json(res, 400, { error: '用户名需为 2-24 位中文、字母、数字或下划线' });
    if (password.length < 12 || password.length > 72) return json(res, 400, { error: '密码长度需在 12-72 位之间' });
    if (await getUserByName(username)) return json(res, 409, { error: '该用户名已被注册' });
    const rec = await makePasswordRecord(password);
    const user = { id: crypto.randomUUID(), username, role: 'user', builtin: false, mustChangePassword: false, createdAt: Date.now(), salt: rec.salt, hash: rec.hash };
    try { await insertUser(user); } catch(e) { if(e.code==='23505')return json(res,409,{error:'该用户名已被注册'});throw e; }
    return json(res, 200, { user: publicUser(user), token: makeToken(user.id, 0) }, { 'Set-Cookie': sessionCookie(makeToken(user.id, 0)) });
  }

  if (route === 'POST /api/auth/login') {
    const ip = req.clientIp || req.socket.remoteAddress || 'unknown';
    if (!(await allowLogin(ip))) return json(res, 429, { error: '尝试过于频繁，请 5 分钟后再试' });
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const user = await getUserByName(username);
    const valid=password.length<=72 && await verifyPassword(user||{salt:'0'.repeat(32),hash:'0'.repeat(128)},password);
    if (!user || !valid) return json(res, 401, { error: '用户名或密码错误' });
    return json(res, 200, { user: publicUser(user), token: makeToken(user.id, user.tokenVer) }, { 'Set-Cookie': sessionCookie(makeToken(user.id, user.tokenVer)) });
  }

  if (route === 'POST /api/auth/logout') {
    const user=await currentUser(req);
    if(user)await db.prepare('UPDATE users SET tokenVer=tokenVer+1 WHERE id=?').run(user.id);
    return json(res, 200, { ok: true }, { 'Set-Cookie': clearedCookie });
  }

  if (route === 'GET /api/auth/me') {
    const user = await currentUser(req);
    if (!user) return json(res, 401, { error: '未登录' });
    return json(res, 200, { user: publicUser(user) });
  }

  /* 首页货架配置（公开读取，管理员保存） */
  if (route === 'GET /api/shelves') {
    const shelves = (await allShelves()).filter(s => s.enabled !== false);
    return json(res, 200, { shelves });
  }

  /* 首页轮播配置（公开读取，管理员保存） */
  if (route === 'GET /api/hero') {
    return json(res, 200, { ids: await allHero() });
  }

  if (route === 'POST /api/auth/change-password') {
    const user = await currentUser(req);
    if (!user) return json(res, 401, { error: '未登录' });
    const body = await readBody(req);
    const oldPassword = String(body.oldPassword || '');
    const newPassword = String(body.newPassword || '');
    if (!(await verifyPassword(user, oldPassword))) return json(res, 400, { error: '旧密码不正确' });
    if (newPassword.length < 12 || newPassword.length > 72) return json(res, 400, { error: '新密码长度需在 12-72 位之间' });
    const rec = await makePasswordRecord(newPassword);
    /* tokenVer+1 吊销该用户所有旧会话（含当前会话），随后签发新 token */
    const newVer = user.tokenVer + 1;
    const updated=await db.prepare('UPDATE users SET salt=?,hash=?,mustChangePassword=0,tokenVer=tokenVer+1 WHERE id=? AND tokenVer=? RETURNING tokenVer').get(rec.salt,rec.hash,user.id,user.tokenVer);
    if(!updated)throw new InputError('账号已更新，请重新登录',409);
    return json(res, 200, { ok: true, token: makeToken(user.id, newVer) }, { 'Set-Cookie': sessionCookie(makeToken(user.id, newVer)) });
  }

  if(route==='POST /api/watched/sync')throw new InputError('请刷新页面，使用观影记录增量接口',410);

  /* ---- admin only ---- */
  const admin = await currentUser(req);
  if (!admin || admin.role !== 'admin') return json(res, 403, { error: '需要管理员权限' });
  /* 服务端强制：未修改默认密码前，禁止一切管理操作 */
  if (admin.mustChangePassword) return json(res, 403, { error: '请先修改默认密码，再进行管理操作' });

  if (await handleReadingAdminRoutes(req, res, pathname, { admin, json, readBody })) return;

  if (route === 'GET /api/admin/users') {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const page = Number(sp.get('page') || 1), pageSize = Number(sp.get('pageSize') || 50);
    if (!Number.isSafeInteger(page) || page < 1 || (page-1)*pageSize > 1000000 || !Number.isSafeInteger(pageSize) || pageSize<1 || pageSize>60) throw new InputError('用户分页参数无效');
    const q = String(sp.get('q') || '').trim().slice(0,24);
    const where = q ? "WHERE lower(username) LIKE ? ESCAPE '\\'" : '';
    const args = q ? [likeEscape(q.toLowerCase())+'%'] : [];
    const total = (await db.prepare(`SELECT COUNT(*) c FROM users ${where}`).get(...args)).c;
    const users = (await db.prepare(`SELECT id,username,role,builtin,mustChangePassword,createdAt,tokenVer FROM users ${where} ORDER BY createdAt,id LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize)).map(r=>publicUser(rowToUser(r)));
    return json(res, 200, { users, me: publicUser(admin), total, page, pageSize, pages:Math.max(1,Math.ceil(total/pageSize)) });
  }

  if (route === 'POST /api/admin/users') {
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const role = body.role === 'admin' ? 'admin' : 'user';
    if (!USERNAME_RE.test(username)) return json(res, 400, { error: '用户名需为 2-24 位中文、字母、数字或下划线' });
    if (password.length < 12 || password.length > 72) return json(res, 400, { error: '密码长度需在 12-72 位之间' });
    if (await getUserByName(username)) return json(res, 409, { error: '该用户名已存在' });
    const rec = await makePasswordRecord(password);
    const user = { id: crypto.randomUUID(), username, role, builtin: false, mustChangePassword: false, createdAt: Date.now(), salt: rec.salt, hash: rec.hash };
    try { await insertUser(user); } catch(e) { if(e.code==='23505')return json(res,409,{error:'该用户名已存在'});throw e; }
    return json(res, 200, { user: publicUser(user) });
  }

  if (route === 'POST /api/admin/users/delete') {
    const body = await readBody(req);
    const target = await getUserById(body.id);
    if (!target) return json(res, 404, { error: '用户不存在' });
    if (target.builtin) return json(res, 400, { error: '内置管理员不可删除' });
    if (target.id === admin.id) return json(res, 400, { error: '不能删除自己的账号' });
    await db.prepare('DELETE FROM users WHERE id=?').run(body.id);
    return json(res, 200, { ok: true });
  }

  if (route === 'POST /api/admin/users/reset-password') {
    const body = await readBody(req);
    const newPassword = String(body.newPassword || '');
    if (newPassword.length < 12 || newPassword.length > 72) return json(res, 400, { error: '新密码长度需在 12-72 位之间' });
    const target = await getUserById(body.id);
    if (!target) return json(res, 404, { error: '用户不存在' });
    const rec = await makePasswordRecord(newPassword);
    /* 重置密码同时吊销目标用户的所有旧会话 */
    (await db.prepare('UPDATE users SET salt = ?, hash = ?, mustChangePassword = ?, tokenVer = tokenVer + 1 WHERE id = ?').run(rec.salt, rec.hash, target.id === admin.id ? 0 : 1, body.id));
    return json(res, 200, { ok: true });
  }

  if (route === 'POST /api/admin/users/set-role') {
    const body = await readBody(req);
    const role = body.role === 'admin' ? 'admin' : 'user';
    const target = await getUserById(body.id);
    if (!target) return json(res, 404, { error: '用户不存在' });
    if (target.builtin) return json(res, 400, { error: '内置管理员角色不可更改' });
    if (target.id === admin.id && role !== 'admin') return json(res, 400, { error: '不能降级自己的管理员角色' });
    (await db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, body.id));
    return json(res, 200, { user: publicUser({ ...target, role }) });
  }

  /* ---- 首页货架配置管理 ---- */

  if (route === 'GET /api/admin/shelves') {
    return json(res, 200, { shelves: await allShelves() });
  }

  if (route === 'POST /api/admin/shelves/save') {
    const body = await readBody(req);
    if (!Array.isArray(body.shelves)) return json(res, 400, { error: 'shelves 必须为数组' });
    if (body.shelves.length > 30) return json(res, 400, { error: '货架最多 30 个' });
    const SORTS = ['curated', 'newest', 'rating', 'title'];
    const clean = [];
    for (const s of body.shelves) {
      const name = String(s.name || '').trim().slice(0, 30);
      if (!name) return json(res, 400, { error: '货架名称不能为空' });
      const shelf = {
        id: String(s.id || '').trim().slice(0, 40) || crypto.randomUUID(),
        name,
        channel: ['movie', 'tv', 'anime'].includes(s.channel) ? s.channel : '',
        region: String(s.region || '').trim().slice(0, 30),
        genre: String(s.genre || '').trim().slice(0, 30),
        year: /^\d{4}$/.test(String(s.year)) ? String(s.year) : '',
        sort: SORTS.includes(s.sort) ? s.sort : 'curated',
        limit: Math.min(100, Math.max(1, Math.trunc(Number(s.limit)) || 20)),
        enabled: s.enabled !== false
      };
      clean.push(shelf);
    }
    await replaceShelves(clean);
    return json(res, 200, { ok: true, shelves: clean });
  }

  /* ---- 首页轮播配置管理 ---- */

  if (route === 'POST /api/admin/hero/save') {
    const body = await readBody(req);
    if (!Array.isArray(body.ids)) return json(res, 400, { error: 'ids 必须为数组' });
    if (body.ids.length > 12) return json(res, 400, { error: '轮播最多 12 部' });
    const ids = [];
    for (const raw of body.ids) {
      const id = String(raw || '').trim();
      if (!id) return json(res, 400, { error: '影片 ID 不能为空' });
      if (!(await findMedia(id))) return json(res, 400, { error: `影片不存在: ${id}` });
      if (ids.includes(id)) return json(res, 400, { error: '同一影片不能重复添加' });
      ids.push(id);
    }
    await replaceHero(ids);
    return json(res, 200, { ok: true, ids });
  }

  /* ---- 影片管理 ---- */

  if (route === 'GET /api/admin/movies') {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    if (!sp.has('pageSize')) sp.set('pageSize','50');
    const {items,...paging} = await queryMovies(db,sp,{includeHidden:true,map:rowToMovie});
    return json(res,200,{movies:items,...paging});
  }

  if (route === 'POST /api/admin/movies/save') {
    const body = await readBody(req);
    const saved=await db.transaction(async()=>{
      await db.lock('movie-order');
      const hit=body.movie?.id?await findMedia(body.movie.id):null;
      const existing=hit?.row;
      if(!existing&&body.movie?.id&&!/^[A-Za-z0-9:_-]{1,60}$/.test(String(body.movie.id)))throw new InputError('影片 ID 格式无效');
      const result=sanitizeMovie(body.movie||{},existing?rowToMovie(existing):null);
      if(result.error)throw new InputError(result.error);
      const movie=result.movie;
      movie.id=existing?.id||String(body.movie?.id||'admin:'+crypto.randomUUID());
      const table=tableFor(movie.channel);
      /* 类型变更意味着换表：先清掉原表记录，避免同一作品同时留在两张表里。 */
      if(existing&&existing.channel!==movie.channel){const from=tableFor(existing.channel);if(from)await db.prepare(`DELETE FROM ${from} WHERE id=?`).run(existing.id);}
      movie.order=existing?.ord??movie.order??((await db.prepare(`SELECT max(ord) m FROM ${table}`).get()).m??-1)+1;
      await writeMovie(movie);
      return {movie:rowToMovie(await db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(movie.id)),created:!existing};
    })();
    return json(res,200,saved);
  }

  if (route === 'POST /api/admin/movies/delete') {
    const body = await readBody(req);
    const hit=await findMedia(body.id);
    if(!hit) return json(res, 404, { error: '影片不存在' });
    const info=await db.transaction(async()=>{await db.lock('movie-order');return db.prepare(`DELETE FROM ${hit.table} WHERE id=?`).run(body.id);})();
    if (!info.changes) return json(res, 404, { error: '影片不存在' });
    /* Foreign keys atomically remove hero and watched references. */
    catalogVersion++;
    return json(res, 200, { ok: true });
  }

  if (route === 'POST /api/admin/movies/set-image') {
    const body = await readBody(req);
    const field = ['poster', 'backdrop', 'logo'].includes(body.field) ? body.field : null;
    if (!field) return json(res, 400, { error: '字段无效' });
    const p = assetPath(body.path);
    if (!p) return json(res, 400, { error: '图片路径无效' });
    const hit=await findMedia(body.id);
    if(!hit) return json(res, 404, { error: '影片不存在' });
    const info=await db.transaction(async()=>{await db.lock('movie-order');return db.prepare(`UPDATE ${hit.table} SET ${field}=? WHERE id=?`).run(p,body.id);})();
    if (!info.changes) return json(res, 404, { error: '影片不存在' });
    catalogVersion++;
    return json(res, 200, { ok: true, path: p, field });
  }

  if (route === 'POST /api/admin/movies/move') {
    const body = await readBody(req);
    const hit=await findMedia(body.id);
    if(!hit) throw new InputError('影片不存在',404);
    const table=hit.table;
    await db.transaction(async()=>{
      await db.lock('movie-order');
      let current=await db.prepare(`SELECT id,ord FROM ${table} WHERE id=?`).get(body.id);
      if(!current)throw new InputError('影片不存在',404);
      const previous=body.direction==='up';
      let neighbor=await db.prepare(`SELECT id,ord FROM ${table} WHERE (ord,id) `+(previous?'<':'>')+' (?,?) ORDER BY ord '+(previous?'DESC':'ASC')+',id '+(previous?'DESC':'ASC')+' LIMIT 1').get(current.ord,current.id);
      if(!neighbor)return;
      if(neighbor.ord===current.ord){
        await db.exec(`WITH ranks AS MATERIALIZED (SELECT id,ROW_NUMBER() OVER(ORDER BY ord,id)-1 n FROM ${table}) UPDATE ${table} SET ord=ranks.n FROM ranks WHERE ranks.id=${table}.id`);
        current=await db.prepare(`SELECT id,ord FROM ${table} WHERE id=?`).get(current.id);
        neighbor=await db.prepare(`SELECT id,ord FROM ${table} WHERE id=?`).get(neighbor.id);
      }
      await db.prepare(`UPDATE ${table} SET ord=? WHERE id=?`).run(neighbor.ord,current.id);
      await db.prepare(`UPDATE ${table} SET ord=? WHERE id=?`).run(current.ord,neighbor.id);
    })();
    catalogVersion++;
    return json(res, 200, { ok: true });
  }

  if (route === 'POST /api/admin/upload') {
    const raw = await readRawBody(req);
    if (!raw.length) return json(res, 400, { error: '未收到文件内容' });
    const key=await saveImage(raw);
    return json(res,200,{path:key});
  }

  if (route === 'GET /api/admin/meta/search') {
    const url2 = new URL(req.url, 'http://localhost');
    const q = String(url2.searchParams.get('q') || '').trim().slice(0, 80);
    const type = url2.searchParams.get('type') === 'series' ? 'series' : 'movie';
    if (!q) return json(res, 400, { error: '请输入片名关键词' });
    let data;
    try {
      data = await fetchJson(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(q)}.json`);
    } catch {
      return json(res, 502, { error: '资料源连接失败，请稍后重试' });
    }
    const results = (data?.metas || []).slice(0, 8).map(m => ({
      imdbId: m.id,
      name: String(m.name || '').slice(0, 150),
      year: String(m.releaseInfo || '').match(/\d{4}/)?.[0] || '',
      poster: typeof m.poster === 'string' && m.poster.startsWith('https://') ? m.poster : '',
      genres: Array.isArray(m.genres) ? m.genres.slice(0, 4) : [],
      rating: m.imdbRating ? String(m.imdbRating).slice(0, 4) : ''
    }));
    return json(res, 200, { results });
  }

  if (route === 'POST /api/admin/meta/apply') {
    const body = await readBody(req);
    const type = body.type === 'series' ? 'series' : 'movie';
    const imdbId = String(body.imdbId || '').trim();
    if (!/^(tt)?\d{5,12}$/.test(imdbId)) return json(res, 400, { error: 'IMDb ID 格式无效' });
    const ttId = imdbId.startsWith('tt') ? imdbId : 'tt' + imdbId;
    let meta;
    try {
      const data = await fetchJson(`${CINEMETA}/meta/${type}/${ttId}.json`);
      meta = data?.meta;
    } catch {
      return json(res, 502, { error: '资料源连接失败，请稍后重试' });
    }
    if (!meta) return json(res, 404, { error: '未找到该影片资料' });
    // 下载海报到本地
    let posterPath = '';
    if(typeof meta.poster==='string'){try{posterPath=await downloadPoster(meta.poster);}catch{}}
    const year = String(meta.releaseInfo || '').match(/\d{4}/)?.[0] || '';
    const runtime = String(meta.runtime || '').match(/\d+/)?.[0] || '';
    const director = Array.isArray(meta.director) ? meta.director.slice(0, 3).join('、') : String(meta.director || '').slice(0, 100);
    const movie = {
      id: `imdb:${ttId}`,
      title: String(meta.name || '').slice(0, 100),
      year: year ? Number(year) : undefined,
      channel: type === 'series' ? 'tv' : 'movie',
      genres: Array.isArray(meta.genres) ? meta.genres.slice(0, 8).join('、') : '',
      summary: String(meta.description || '').slice(0, 2000),
      director,
      runtime: runtime ? Number(runtime) : undefined,
      poster: posterPath,
      source: '资料 / Cinemeta',
      sourceUrl: `https://www.imdb.com/title/${ttId}`
    };
    return json(res, 200, { movie });
  }

  return json(res, 404, { error: '接口不存在' });
}
