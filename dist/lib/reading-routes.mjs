/* 阅读频道接口：统一作品目录、来源条目、章节内容、收藏与进度。
   来源只在需要时请求，列表接口不预取目录和图片。 */
import crypto from 'node:crypto';
import { db, rowToMovie, tableFor } from './db.mjs';
import { currentUser } from './auth.mjs';
import { alignChapter } from './reading-identity.mjs';
import { validateSource, probeSource, searchSource, getSourceChapters, getSourceContent, fetchSourceImage, SourceError } from './reading-providers.mjs';
import { listComicSources, listComicCategories, searchComicSources, browseComicSources, isVirtualWork, getVirtualWork, getVirtualSources, getVirtualState, saveVirtualState, isVirtualEntry, getVirtualChapters, getVirtualPages, getVirtualEntrySource, getComicSource, importComicSource, importComicRepo, deleteComicSource, testComicSource, setComicSourceEnabled, startComicSourceCheck, getComicSourceCheck, applyComicSourceCheck } from './comic-sources.mjs';

const KINDS = new Set(['comic', 'novel']);

/* 章节与图片地址都存在服务进程内：重启后重新打开作品即可拿到新地址。 */
const chapterIndex = new Map();
const imageTickets = new Map();
const TICKET_TTL = 30 * 60 * 1000;

const hash = (value, size = 32) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, size);
const now = () => Date.now();

function ticketFor(sourceId, url, headers) {
  const clean = headers && typeof headers === 'object' ? Object.fromEntries(Object.entries(headers).filter(([, value]) => typeof value === 'string').slice(0, 12)) : null;
  const token = hash(sourceId + '\n' + url + '\n' + (clean ? JSON.stringify(clean) : ''), 48);
  imageTickets.set(token, { sourceId, url, headers: clean, expires: now() + TICKET_TTL });
  /* 有界清理，避免长时间运行后无限增长。 */
  if (imageTickets.size > 4000) {
    const deadline = now();
    for (const [key, value] of imageTickets) if (value.expires < deadline || imageTickets.size > 3000) imageTickets.delete(key);
  }
  return '/api/reading/images/' + token;
}

const chapterIdOf = (entryId, rawId) => {  const id = 'chapter-' + hash(entryId + ':' + rawId, 32);
  chapterIndex.set(id, { entryId, rawId, expires: now() + 6 * 60 * 60 * 1000 });
  if (chapterIndex.size > 6000) {
    const deadline = now();
    for (const [key, value] of chapterIndex) if (value.expires < deadline) chapterIndex.delete(key);
  }
  return id;
};

function encodeCursor(row) {
  return Buffer.from(JSON.stringify([row.ord, row.id]), 'utf8').toString('base64url');
}
function decodeCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    return { ord: Number(parsed[0]), id: String(parsed[1]) };
  } catch { return null; }
}

const workOf = row => {
  const movie = rowToMovie(row);
  return { ...movie, sourceCount: Number(row.source_count || 0), readingState: row.state || null };
};

async function sourceRows(workId) {
  return db.prepare(`SELECT e.*, s.name source_name, s.kind source_kind, s.engine, s.enabled
    FROM reading_entries e JOIN reading_sources s ON s.id = e.source_id
    WHERE e.work_id = ? ORDER BY s.enabled DESC, s.name, e.created_at`).all(workId);
}

const entryView = row => ({
  id: row.id, sourceId: row.source_id, sourceName: row.source_name, engine: row.engine,
  enabled: !!row.enabled, title: row.title, author: row.author, summary: row.summary,
  cover: row.cover ? ticketFor(row.source_id, row.cover) : '',
  externalUrl: row.external_url, updatedAt: Number(row.updated_at),
});

async function stateOf(userId, workId) {
  if (!userId) return null;
  const row = await db.prepare('SELECT * FROM reading_states WHERE user_id=? AND work_id=?').get(userId, workId);
  if (!row) return null;
  return {
    favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id,
    chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index),
    position: Number(row.position), page: Number(row.page),
    revision: Number(row.revision), updatedAt: Number(row.updated_at),
  };
}

async function statesFor(userId, workIds) {
  if (!userId || !workIds.length) return new Map();
  const rows = await db.prepare(`SELECT * FROM reading_states WHERE user_id=? AND work_id = ANY(?)`).all(userId, workIds);
  return new Map(rows.map(row => [row.work_id, {
    favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id,
    chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index),
    position: Number(row.position), page: Number(row.page),
    revision: Number(row.revision), updatedAt: Number(row.updated_at),
  }]));
}

export async function handleReadingRoutes(req, res, pathname, { json, readBody }) {
  const done = (status, data, headers) => { json(res, status, data, headers); return true; };
  const url = new URL(req.url, 'http://localhost');
  const user = await currentUser(req);

  /* ---- 源驱动漫画：不读数据库 ---- */
  if (req.method === 'GET' && pathname === '/api/comic/sources') {
    return done(200, { items: await listComicSources({ enabledOnly: true }) });
  }
  if (req.method === 'GET' && pathname === '/api/comic/categories') {
    return done(200, await listComicCategories());
  }
  if (req.method === 'GET' && pathname === '/api/comic/search') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
    if (!q) return done(400, { error: '请输入搜索词' });
    try {
      return done(200, await searchComicSources(q, String(url.searchParams.get('source') || ''), {
        progressive: url.searchParams.get('progressive') === '1',
        genre: String(url.searchParams.get('genre') || '').trim().slice(0, 200),
      }));
    } catch (error) {
      return done(503, { error: error?.message || '搜索暂不可用' });
    }
  }
  if (req.method === 'GET' && pathname === '/api/comic/browse') {
    try {
      return done(200, await browseComicSources(String(url.searchParams.get('source') || ''), {
        cursor: url.searchParams.get('cursor'),
        pageSize: url.searchParams.get('pageSize') ?? 24,
        progressive: url.searchParams.get('progressive') === '1',
        genre: String(url.searchParams.get('genre') || '').trim().slice(0, 200),
      }));
    } catch (error) {
      return done([400, 410, 503].includes(error?.status) ? error.status : 503, {
        error: error?.message || '推荐暂不可用', errors: error?.errors || [],
      });
    }
  }

  /* ---- 目录 ---- */
  if (req.method === 'GET' && pathname === '/api/reading/catalog') {
    const kind = url.searchParams.get('kind') || 'comic';
    if (!KINDS.has(kind)) return done(400, { error: '阅读类型无效' });
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
    const sort = url.searchParams.get('sort') || 'curated';
    const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') || 60), 1), 60);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    const table = tableFor(kind);
    const args = [];
    let where = "m.poster <> ''";
    if (q) { where += ' AND (m.title ILIKE ? OR m.originalTitle ILIKE ? OR EXISTS (SELECT 1 FROM unnest(m.search_grams) gram WHERE gram = ?))'; args.push('%' + q + '%', '%' + q + '%', q.toLowerCase()); }
    if (cursor) { where += ' AND (m.ord, m.id) > (?, ?)'; args.push(cursor.ord, cursor.id); }
    const order = sort === 'newest' ? 'm.year_sort DESC, m.ord, m.id' : 'm.ord, m.id';
    const rows = await db.prepare(`SELECT m.*, (SELECT count(*) FROM reading_entries e WHERE e.work_id = m.id) source_count
      FROM ${table} m WHERE ${where} ORDER BY ${order} LIMIT ?`).all(...args, pageSize + 1);
    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize);
    const states = await statesFor(user?.id, page.map(row => row.id));
    const items = page.map(row => workOf({ ...row, state: states.get(row.id) || null }));
    const sourceCount = Number((await db.prepare('SELECT count(*) c FROM reading_sources WHERE enabled').get()).c);
    return done(200, {
      items, hasMore, nextCursor: hasMore ? encodeCursor(page.at(-1)) : null,
      pageSize, sourceCount, warnings: sourceCount ? [] : ['尚未配置阅读来源，当前只显示本机作品库'],
    });
  }

  /* ---- 我的收藏 / 阅读记录 ---- */
  if (req.method === 'GET' && pathname === '/api/reading/library') {
    if (!user) return done(401, { error: '请先登录' });
    const kind = url.searchParams.get('kind') || 'comic';
    if (!KINDS.has(kind)) return done(400, { error: '阅读类型无效' });
    const favorite = url.searchParams.get('favorite') === 'true';
    const where = favorite ? 'st.favorite' : '(st.favorite OR st.chapter_id IS NOT NULL)';
    const rows = await db.prepare(`SELECT m.*, st.favorite, st.entry_id, st.chapter_id, st.chapter_title, st.chapter_index,
        st.position, st.page, st.revision, st.updated_at state_updated
      FROM reading_states st JOIN ${tableFor(kind)} m ON m.id = st.work_id
      WHERE st.user_id = ? AND ${where} ORDER BY st.updated_at DESC LIMIT 60`).all(user.id);
    const items = rows.map(row => workOf({
      ...row,
      source_count: 0,
      state: {
        favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id,
        chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index),
        position: Number(row.position), page: Number(row.page),
        revision: Number(row.revision), updatedAt: Number(row.state_updated),
      },
    }));
    return done(200, { items });
  }

  /* ---- 作品详情与状态 ---- */
  const workMatch = pathname.match(/^\/api\/reading\/works\/([^/]+)(\/.*)?$/);
  if (workMatch) {
    const workId = decodeURIComponent(workMatch[1]);
    const rest = workMatch[2] || '';

    /* 源驱动的虚拟作品：只在进程内缓存，不读写数据库。 */
    if (isVirtualWork(workId)) {
      const virtual = await getVirtualWork(workId);
      if (!virtual) return done(404, { error: '作品缓存已过期，请重新搜索' });
      if (req.method === 'GET' && rest === '') {
        return done(200, { work: virtual, state: getVirtualState(user?.id, workId) });
      }
      if (req.method === 'GET' && rest === '/sources') {
        return done(200, { items: await getVirtualSources(workId) });
      }
      if (req.method === 'POST' && rest === '/sources/search') {
        return done(200, { items: await getVirtualSources(workId), errors: [] });
      }
      if (req.method === 'PUT' && rest === '/state') {
        if (!user) return done(401, { error: '请先登录' });
        const body = await readBody(req);
        const current = getVirtualState(user.id, workId) || { revision: 0 };
        if (body.expectedRevision === undefined || body.expectedRevision === null) {
          return done(428, { error: '缺少版本号，请刷新后重试', state: current });
        }
        if (Number(body.expectedRevision) !== Number(current.revision || 0)) {
          return done(409, { error: '阅读记录已在别处更新', state: current });
        }
        const patch = {};
        for (const key of ['favorite', 'entryId', 'chapterId', 'chapterTitle', 'chapterIndex', 'position', 'page']) {
          if (body[key] !== undefined) patch[key] = body[key];
        }
        const state = saveVirtualState(user.id, workId, patch);
        return done(200, { state });
      }
      return done(404, { error: '接口不存在' });
    }

    const work = await db.prepare('SELECT * FROM (SELECT * FROM comics UNION ALL SELECT * FROM novels) m WHERE m.id=?').get(workId);
    if (!work) return done(404, { error: '作品不存在' });

    if (req.method === 'GET' && rest === '') {
      const state = await stateOf(user?.id, workId);
      return done(200, { work: workOf(work), state });
    }

    if (req.method === 'PUT' && rest === '/state') {
      if (!user) return done(401, { error: '请先登录' });
      const body = await readBody(req);
      const current = await stateOf(user.id, workId);
      if (body.expectedRevision === undefined || body.expectedRevision === null) {
        return done(428, { error: '缺少版本号，请刷新后重试', state: current });
      }
      if (Number(body.expectedRevision) !== Number(current?.revision || 0)) {
        return done(409, { error: '阅读记录已在别处更新', state: current });
      }
      const patch = {
        favorite: body.favorite !== undefined ? !!body.favorite : !!current?.favorite,
        entryId: body.entryId !== undefined ? String(body.entryId) : current?.entryId || null,
        chapterId: body.chapterId !== undefined ? String(body.chapterId) : current?.chapterId || null,
        chapterTitle: body.chapterTitle !== undefined ? String(body.chapterTitle).slice(0, 200) : current?.chapterTitle || '',
        chapterIndex: body.chapterIndex !== undefined ? Math.max(0, Number(body.chapterIndex) || 0) : current?.chapterIndex || 0,
        position: body.position !== undefined ? Math.min(Math.max(Number(body.position) || 0, 0), 1) : current?.position || 0,
        page: body.page !== undefined ? Math.max(0, Number(body.page) || 0) : current?.page || 0,
      };
      if (patch.entryId) {
        const entry = await db.prepare('SELECT work_id FROM reading_entries WHERE id=?').get(patch.entryId);
        if (!entry || entry.work_id !== workId) return done(400, { error: '来源条目不属于该作品' });
      }
      const revision = Number(current?.revision || 0) + 1;
      await db.prepare(`INSERT INTO reading_states(user_id,work_id,favorite,entry_id,chapter_id,chapter_title,chapter_index,position,page,revision,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id,work_id) DO UPDATE SET favorite=excluded.favorite,entry_id=excluded.entry_id,chapter_id=excluded.chapter_id,
          chapter_title=excluded.chapter_title,chapter_index=excluded.chapter_index,position=excluded.position,page=excluded.page,
          revision=excluded.revision,updated_at=excluded.updated_at`)
        .run(user.id, workId, patch.favorite, patch.entryId, patch.chapterId, patch.chapterTitle, patch.chapterIndex, patch.position, patch.page, revision, now());
      return done(200, { state: await stateOf(user.id, workId) });
    }

    if (req.method === 'GET' && rest === '/sources') {
      const rows = await sourceRows(workId);
      return done(200, { items: rows.filter(row => row.enabled).map(entryView) });
    }

    if (req.method === 'POST' && rest === '/sources/search') {
      const body = await readBody(req);
      const sources = await db.prepare('SELECT * FROM reading_sources WHERE enabled AND kind=?').all(work.channel);
      if (!sources.length) return done(200, { items: [], errors: ['尚未配置可用的阅读来源'] });
      const items = [], errors = [];
      const query = String(body.q || work.title).slice(0, 100);
      for (const source of sources) {
        try {
          const result = await searchSource({ id: source.id, engine: source.engine, config: source.config, kind: source.kind }, query);
          for (const item of result.items) {
            /* 只有作者一致（或来源与作品已建立映射）才允许挂到当前作品，避免同名误并。 */
            const existing = await db.prepare('SELECT * FROM reading_entries WHERE source_id=? AND external_id=?').get(source.id, item.externalId);
            if (existing && existing.work_id !== workId) continue;
            const authorMatches = !work.director || !item.author || item.author === work.director;
            if (!existing && !authorMatches) continue;
            if (!existing) {
              const id = 'entry-' + crypto.randomUUID();
              await db.prepare(`INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id,external_id) DO NOTHING`)
                .run(id, workId, source.id, item.externalId, item.title, item.author, item.summary, item.cover, item.url, now(), now());
            } else {
              await db.prepare('UPDATE reading_entries SET title=?,author=?,summary=?,cover=?,external_url=?,updated_at=? WHERE id=?')
                .run(item.title, item.author, item.summary, item.cover, item.url, now(), existing.id);
            }
          }
        } catch (error) {
          errors.push(source.name + '：' + (error instanceof SourceError ? error.message : '请求失败'));
        }
      }
      const rows = await sourceRows(workId);
      return done(200, { items: rows.filter(row => row.enabled).map(entryView), errors });
    }
    return done(404, { error: '接口不存在' });
  }

  /* ---- 章节 ---- */
  const entryMatch = pathname.match(/^\/api\/reading\/entries\/([^/]+)\/chapters(?:\/([^/]+))?$/);
  if (entryMatch) {
    const entryId = decodeURIComponent(entryMatch[1]);
    const chapterKey = entryMatch[2] ? decodeURIComponent(entryMatch[2]) : null;

    /* 源驱动的虚拟条目：目录与图片按需向源请求，不查数据库。 */
    if (isVirtualEntry(entryId)) {
      const context = await getVirtualEntrySource(entryId);
      if (!context) return done(404, { error: '来源已停用或已过期' });
      const source = { id: context.source.id, engine: 'venera', config: { script: context.source.script }, kind: 'comic' };
      if (!chapterKey) {
        try {
          const chapters = await getVirtualChapters(entryId);
          if (!chapters) return done(404, { error: '来源已停用或已过期' });
          const items = chapters.map(chapter => ({ id: chapterIdOf(entryId, chapter.id), title: chapter.title, number: chapter.number }));
          const state = getVirtualState(user?.id, context.workId);
          const resume = state ? alignChapter(state, items) : { chapterId: null, requiresChoice: false };
          return done(200, { items, resume: { entryId, ...resume } });
        } catch (error) {
          return done(502, { error: error?.message || '读取目录失败' });
        }
      }
      const known = chapterIndex.get(chapterKey);
      if (!known || known.entryId !== entryId) return done(404, { error: '章节已过期，请重新打开目录' });
      try {
        const content = await getVirtualPages(entryId, known.rawId);
        if (!content) return done(404, { error: '章节已过期，请重新打开目录' });
        const pages = (content.pages || []).map(page => ({ url: ticketFor(source.id, page.url, page.headers) }));
        return done(200, { id: chapterKey, content: { ...content, pages }, source: { name: context.source.name, engine: 'venera' } });
      } catch (error) {
        return done(502, { error: error?.message || '读取正文失败' });
      }
    }

    const entry = await db.prepare(`SELECT e.*, s.engine, s.config, s.enabled, s.name source_name
      FROM reading_entries e JOIN reading_sources s ON s.id = e.source_id WHERE e.id=?`).get(entryId);
    if (!entry || !entry.enabled) return done(404, { error: '来源已停用或不存在' });
    const source = { id: entry.source_id, engine: entry.engine, config: entry.config, kind: entry.source_kind };
    const entryRow = { externalId: entry.external_id, title: entry.title, author: entry.author };

    if (!chapterKey) {
      try {
        const chapters = await getSourceChapters(source, entryRow);
        const items = chapters.map(chapter => ({ id: chapterIdOf(entryId, chapter.id), title: chapter.title, number: chapter.number }));
        const state = await stateOf(user?.id, entry.work_id);
        const resume = state ? alignChapter(state, items) : { chapterId: null, requiresChoice: false };
        return done(200, { items, resume: { entryId, ...resume } });
      } catch (error) {
        return done(502, { error: error instanceof SourceError ? error.message : '读取目录失败' });
      }
    }

    const known = chapterIndex.get(chapterKey);
    if (!known || known.entryId !== entryId) return done(404, { error: '章节已过期，请重新打开目录' });
    try {
      const content = await getSourceContent(source, entryRow, { id: known.rawId });
      const pages = (content.pages || []).map(page => ({ url: ticketFor(entry.source_id, page.url) }));
      return done(200, {
        id: chapterKey,
        content: { ...content, pages },
        source: { name: entry.source_name, engine: entry.engine },
      });
    } catch (error) {
      return done(502, { error: error instanceof SourceError ? error.message : '读取正文失败' });
    }
  }

  /* ---- 图片代理 ---- */
  const imageMatch = pathname.match(/^\/api\/reading\/images\/([a-f0-9]{48})$/);
  if (imageMatch) {
    const ticket = imageTickets.get(imageMatch[1]);
    if (!ticket || ticket.expires < now()) return done(404, { error: '图片地址已过期' });
    let source = await db.prepare('SELECT id, engine, config FROM reading_sources WHERE id=?').get(ticket.sourceId);
    if (!source) {
      const local = await getComicSource(ticket.sourceId);
      if (local) source = { id: local.id, engine: 'venera', config: { script: local.script } };
    }
    if (!source) return done(404, { error: '来源不存在' });
    try {
      const { data, mime } = await fetchSourceImage({ id: source.id, engine: source.engine, config: source.config }, ticket.url, ticket.headers);
      res.writeHead(200, { 'Content-Type': mime || 'application/octet-stream', 'Cache-Control': 'private, max-age=600', 'Content-Length': data.length });
      res.end(data);
      return true;
    } catch (error) {
      json(res, 502, { error: error.message || '图片读取失败' });
      return true;
    }
  }

  return false;
}

/* 管理端：阅读来源的增删改查。调用前已完成管理员校验。 */
export async function handleReadingAdminRoutes(req, res, pathname, { json, readBody }) {
  const done = (status, data, headers) => { json(res, status, data, headers); return true; };

  /* 源驱动漫画：配置存本地 JSON，不写数据库。 */
  if (pathname === '/api/admin/comic/sources' && req.method === 'GET') {
    return done(200, { items: await listComicSources() });
  }
  if (pathname === '/api/admin/comic/sources' && req.method === 'POST') {
    const body = await readBody(req);
    const input = body.source || {};
    if (input.trusted !== true) return done(400, { error: '请确认该脚本来自可信来源' });
    try {
      const source = await importComicSource({ name: input.name, script: input.script, scriptUrl: input.scriptUrl, enabled: input.enabled !== false });
      return done(200, { source });
    } catch (error) {
      return done(400, { error: error.message || '导入失败' });
    }
  }
  if (pathname === '/api/admin/comic/repo' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.trusted !== true) return done(400, { error: '请确认该仓库来源可信' });
    const url = String(body.url || '').trim();
    if (!url) return done(400, { error: '请填写仓库 index.json 地址' });
    try {
      const result = await importComicRepo(url);
      return done(200, result);
    } catch (error) {
      return done(400, { error: error.message || '仓库导入失败' });
    }
  }
  if (pathname === '/api/admin/comic/sources/check' && req.method === 'POST') {
    try { return done(200, await startComicSourceCheck()); }
    catch (error) { return done([400, 404, 409, 410].includes(error?.status) ? error.status : 503, { error: error?.message || '无法启动漫画源检测' }); }
  }
  const comicCheck = pathname.match(/^\/api\/admin\/comic\/sources\/check\/([^/]+)(\/apply)?$/);
  if (comicCheck && ((req.method === 'GET' && !comicCheck[2]) || (req.method === 'POST' && comicCheck[2]))) {
    try {
      const id = decodeURIComponent(comicCheck[1]);
      if (!comicCheck[2]) return done(200, await getComicSourceCheck(id));
      const body = await readBody(req);
      return done(200, await applyComicSourceCheck(id, body.action));
    } catch (error) {
      return done([400, 404, 409, 410].includes(error?.status) ? error.status : 503, { error: error?.message || '漫画源检测操作失败' });
    }
  }
  const comicTest = pathname.match(/^\/api\/admin\/comic\/sources\/([^/]+)\/test$/);
  if (comicTest && req.method === 'POST') {
    try {
      return done(200, { ok: true, ...(await testComicSource(decodeURIComponent(comicTest[1]))) });
    } catch (error) {
      return done(502, { ok: false, error: error.message || '连接失败' });
    }
  }
  const comicOne = pathname.match(/^\/api\/admin\/comic\/sources\/([^/]+)$/);
  if (comicOne && req.method === 'DELETE') {
    await deleteComicSource(decodeURIComponent(comicOne[1]));
    return done(200, { ok: true });
  }
  const comicToggle = pathname.match(/^\/api\/admin\/comic\/sources\/([^/]+)\/enabled$/);
  if (comicToggle && req.method === 'POST') {
    const body = await readBody(req);
    const source = await setComicSourceEnabled(decodeURIComponent(comicToggle[1]), body.enabled !== false);
    return source ? done(200, { source }) : done(404, { error: '来源不存在' });
  }

  if (pathname === '/api/admin/reading/sources' && req.method === 'GET') {
    const rows = await db.prepare('SELECT * FROM reading_sources ORDER BY kind, created_at').all();
    return done(200, {
      items: rows.map(row => ({
        id: row.id, name: row.name, kind: row.kind, engine: row.engine,
        enabled: !!row.enabled, config: row.config, updatedAt: Number(row.updated_at),
      })),
    });
  }

  if (pathname === '/api/admin/reading/sources' && req.method === 'POST') {
    const body = await readBody(req);
    let clean;
    try { clean = validateSource(body.source || {}); }
    catch (error) { return done(400, { error: error.message }); }
    const id = String(body.source?.id || '').trim() || 'source-' + crypto.randomUUID();
    await db.prepare(`INSERT INTO reading_sources(id,name,kind,engine,enabled,config,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,engine=excluded.engine,
      enabled=excluded.enabled,config=excluded.config,updated_at=excluded.updated_at`)
      .run(id, clean.name, clean.kind, clean.engine, clean.enabled, JSON.stringify(clean.config), now(), now());
    const row = await db.prepare('SELECT * FROM reading_sources WHERE id=?').get(id);
    return done(200, { source: { id: row.id, name: row.name, kind: row.kind, engine: row.engine, enabled: !!row.enabled, config: row.config } });
  }

  const one = pathname.match(/^\/api\/admin\/reading\/sources\/([^/]+)$/);
  if (one && req.method === 'DELETE') {
    const id = decodeURIComponent(one[1]);
    await db.transaction(async () => {
      await db.prepare('DELETE FROM reading_entries WHERE source_id=?').run(id);
      await db.prepare('DELETE FROM reading_sources WHERE id=?').run(id);
    });
    return done(200, { ok: true });
  }

  if (one && req.method === 'POST' && pathname.endsWith('/test')) {
    const id = pathname.match(/^\/api\/admin\/reading\/sources\/([^/]+)\/test$/)?.[1];
    if (!id) return done(404, { error: '接口不存在' });
    const row = await db.prepare('SELECT * FROM reading_sources WHERE id=?').get(decodeURIComponent(id));
    if (!row) return done(404, { error: '来源不存在' });
    try {
      const result = await probeSource({ id: row.id, engine: row.engine, kind: row.kind, config: row.config });
      return done(200, { ok: true, ...result });
    } catch (error) {
      return done(502, { ok: false, error: error.message || '连接失败' });
    }
  }

  return false;
}
