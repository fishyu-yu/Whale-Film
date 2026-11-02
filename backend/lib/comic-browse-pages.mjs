import { createHmac, randomBytes } from 'node:crypto';

const fail = (status, message) => Object.assign(new Error(message), { status });

/* 会话固定五分钟；超出容量时整会话失效，不截断作品或跳过上游余量。 */
export function createComicBrowsePages({ listSources, runSource, makeWork, now = Date.now,
  ttl = 5 * 60 * 1000, maxSessions = 12, maxPages = 2000, maxCachedPages = 6, maxBytes = 4 * 1024 * 1024,
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const sessions = new Map();
  const firstPages = new Map();
  const secret = randomBytes(32);
  let generation = 0;
  const signature = (id, page, scope, size) => createHmac('sha256', secret)
    .update(JSON.stringify([id, page, scope, size])).digest('base64url');
  const token = (session, page) => `${session.id}.${page}.${signature(session.id, page, session.scope, session.size)}`;
  function remove(id) {
    sessions.delete(id);
    for (const [key, value] of firstPages) if (value === id) firstPages.delete(key);
  }
  function clear() {
    generation++;
    sessions.clear();
    firstPages.clear();
  }
  function assertLive(session) {
    if (sessions.get(session.id) !== session || session.expires <= now() || session.generation !== generation) {
      remove(session.id);
      throw fail(410, '推荐分页已过期或来源配置已变更，请从首页重新读取');
    }
  }
  async function build(session, index, job) {
    assertLive(session);
    if (index >= maxPages) throw fail(410, '推荐分页已达到会话容量，请重新读取首页');
    const state = structuredClone(session.state);
    const seen = new Set(session.seen);
    const items = [], errors = [];
    const fetched = new Set(), attempts = new Map(), contributed = new Set();
    let failures = 0, successes = 0;
    const completed = new Set(state.sources.flatMap((source, position) => source.done || source.buffer.length ? [position] : []));
    job.snapshot = () => ({ items, errors, hasMore: true, nextCursor: null, pollCursor: token(session, index),
      pageSize: session.size, pending: true, completed: completed.size, total: state.sources.length });
    function checkCapacity() {
      if (session.bytes + Buffer.byteLength(JSON.stringify({ state, seen: [...seen], result: job.snapshot() })) > maxBytes) {
        remove(session.id);
        throw fail(410, '推荐分页缓存已达到容量，请重新读取首页');
      }
    }
    function drainBuffers() {
      let buffered = false;
      for (let step = 0; step < state.sources.length && items.length < session.size; step++) {
        const position = state.turn;
        state.turn = (state.turn + 1) % state.sources.length;
        const source = state.sources[position];
        while (source.buffer.length) {
          buffered = true;
          const { comic, title } = source.buffer.shift();
          const work = makeWork(session.records[position], comic);
          if (!work || seen.has(work.id)) continue;
          seen.add(work.id);contributed.add(position);
          items.push({ ...work, browseTitle: title });
          break;
        }
        if (!source.buffer.length && !source.done && fetched.has(position) && !contributed.has(position)) fetched.delete(position);
      }
      return buffered;
    }
    // 默认契约仍按源轮换；增量页则在每个源完成时稳定追加，不移动已发布的作品。
    while (items.length < session.size && state.sources.length) {
      const buffered = drainBuffers();
      checkCapacity();
      if (items.length) job.notify();
      if (items.length >= session.size) break;
      if (buffered && state.sources.some(source => source.buffer.length)) continue;
      const eligible = state.sources.map((source, position) => ({ source, position }))
        .filter(({ source, position }) => !source.buffer.length && !source.done && !fetched.has(position));
      if (!eligible.length) break;
      await Promise.all(eligible.map(async ({ source, position }) => {
        const bindings = session.genre && Array.isArray(session.records[position].category) ? session.records[position].category.length : 0;
        const attemptLimit = 4 + bindings;
        if ((attempts.get(position) || 0) >= attemptLimit) {
          source.done = true;
          errors.push(`${session.records[position].name}：连续空页或重复分组过多，已暂停该源；请重新读取首页重试`);
          return;
        }
        attempts.set(position, (attempts.get(position) || 0) + 1);
        fetched.add(position);
        try {
          const previous = JSON.stringify(source.cursor);
          const result = await runSource(session.records[position], { cursor: structuredClone(source.cursor), genre: session.genre });
          const next = result?.nextCursor ?? null;
          // 仅验证可序列化性和进度，不解释运行时游标的内部结构。
          const serialized = JSON.stringify(next);
          source.cursor = structuredClone(next);
          source.done = !(result?.hasMore === true && next !== null && serialized !== previous);
          source.buffer = (Array.isArray(result?.comics) ? result.comics : []).map(comic => ({ comic, title: result.title || '推荐' }));
          if (!source.buffer.length && !source.done) fetched.delete(position);
          successes++;
        } catch (error) {
          failures++;
          source.done = true;
          errors.push(`${session.records[position].name}：${error?.message || '读取推荐失败'}；本会话不再重试该源，请重新读取首页重试`);
        }
        assertLive(session);
        completed.add(position);
        if (job.progressive) {
          while (items.length < session.size && state.sources.some(source => source.buffer.length)) drainBuffers();
          checkCapacity();
          if (items.length) job.notify();
        }
      }));
    }
    if (failures && !successes && !items.length) {
      const error = fail(503, '推荐来源暂不可用，请使用相同游标重试（首页保持 cursor=null）');
      error.errors = errors;
      throw error;
    }
    // 空页或重复页不得产生无限的空 items/hasMore 链。
    if (!items.length) {
      for (let i = 0; i < state.sources.length; i++) {
        const source = state.sources[i];
        if (!source.done) {
          source.done = true;
          errors.push(`${session.records[i].name}：上游页没有新作品，已停止继续翻页；请重新读取首页重试`);
        }
      }
    }
    const hasMore = state.sources.some(source => source.buffer.length || !source.done);
    const result = { items, errors, hasMore, nextCursor: hasMore ? token(session, index + 1) : null, pageSize: session.size };
    const bytes = Buffer.byteLength(JSON.stringify({ state, seen: [...seen], result }));
    if (session.bytes + bytes > maxBytes) {
      remove(session.id);
      throw fail(410, '推荐分页缓存已达到容量，请重新读取首页');
    }
    assertLive(session);
    session.state = state;
    session.seen = seen;
    session.bytes += bytes;
    session.nextIndex = index + 1;
    session.pages.set(index, { result, completed: state.sources.length, total: state.sources.length, bytes });
    while (session.pages.size > maxCachedPages) {
      /* Keep the landing page available while this session is alive. */
      const oldIndex = [...session.pages.keys()].find(page => page !== 0);
      if (oldIndex === undefined) break;
      const oldPage = session.pages.get(oldIndex);
      session.pages.delete(oldIndex);
      session.bytes -= oldPage.bytes || 0;
    }
    return structuredClone(result);
  }
  async function browse(sourceId = '', { cursor = null, pageSize = 24, progressive = false, genre = '', fresh = false, genreMap = null } = {}) {
    const scope = genre ? JSON.stringify([sourceId, genre]) : sourceId;
    const rawSize = Number(pageSize);
    if (!Number.isSafeInteger(rawSize) || rawSize < 1) throw fail(400, 'pageSize 必须是正整数');
    const size = Math.min(rawSize, 60);
    if (typeof scope !== 'string' || (cursor !== null && typeof cursor !== 'string')) throw fail(400, '推荐分页参数无效');
    for (const [id, session] of sessions) if (session.expires <= now()) remove(id);
    let session, index = 0;
    if (cursor !== null) {
      const match = /^([a-f0-9]{32})\.(0|[1-9]\d{0,5})\.([\w-]{43})$/.exec(cursor);
      if (!match || signature(match[1], Number(match[2]), scope, size) !== match[3]) throw fail(400, '推荐分页游标无效或来源范围、页大小不匹配');
      session = sessions.get(match[1]);
      index = Number(match[2]);
      if (!session) throw fail(410, '推荐分页已过期，请重新读取首页');
    }
    const records = (await listSources({ genre, sourceId, genreMap })).filter(source => source.enabled !== false)
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    /* 指纹只取标识字段：记录里含整份源脚本，整包序列化每次请求都要白耗几 MB；
       分类缓存是否已就绪不算配置变更，否则首屏刚拿到部分分类就会被判成「来源配置已变更」。 */
    const fingerprint = JSON.stringify(records.map(record => [record.id, record.updatedAt || 0, record.enabled !== false]));
    if (session && session.fingerprint !== fingerprint) {
      remove(session.id);
      throw fail(410, '来源配置已变更，请重新读取首页');
    }
    if (!session) {
      const key = JSON.stringify([scope, size, fingerprint]);
      /* 只有显式要求 fresh（用户点「重新加载」）才丢弃首页缓存；普通刷新继续复用。 */
      if (fresh) { const stale = sessions.get(firstPages.get(key)); if (stale) remove(stale.id); }
      session = sessions.get(firstPages.get(key));
      /* Existing sessions may have evicted page zero; rebuild instead of 410 on the landing URL. */
      if (session && !session.pages.has(0) && !session.pending.has(0) && session.nextIndex > 0) {
        remove(session.id);
        session = null;
      }
      if (!session) {
        while (sessions.size >= maxSessions) remove(sessions.keys().next().value);
        const selected = records.filter(source => !sourceId || source.id === sourceId);
        if (Buffer.byteLength(JSON.stringify(selected)) > maxBytes) throw fail(503, '来源配置超过分页缓存容量');
        session = { id: randomBytes(16).toString('hex'), scope, genre, size, fingerprint, records: structuredClone(selected),
          expires: now() + ttl, generation, pages: new Map(), pending: new Map(), seen: new Set(), bytes: 0, nextIndex: 0,
          state: { turn: 0, sources: selected.map(() => ({ cursor: null, buffer: [], done: false })) } };
        sessions.set(session.id, session);
        firstPages.set(key, session.id);
      }
    }
    assertLive(session);
    const finalSnapshot = page => progressive
      ? { ...page.result, pollCursor: token(session, index), pending: false, completed: page.completed, total: page.total }
      : page.result;
    if (session.pages.has(index)) return structuredClone(finalSnapshot(session.pages.get(index)));
    if (index < session.nextIndex) throw fail(410, '推荐分页已过期，请重新读取首页');
    let job = session.pending.get(index);
    if (!job) {
      if (index !== session.nextIndex) throw fail(400, '推荐分页游标顺序无效');
      job = { progressive, listeners: new Set(), notify() { for (const resolve of this.listeners) resolve(); } };
      session.pending.set(index, job);
      job.promise = build(session, index, job).finally(() => {
        if (session.pending.get(index) === job) session.pending.delete(index);
      });
      // 增量请求返回后后台任务仍可能失败，保留原 promise 供等待方观察并避免未处理拒绝。
      job.promise.catch(() => {});
    }
    if (!progressive) return structuredClone(await job.promise);
    job.progressive = true;
    if (!job.snapshot) await job.promise;
    if (!job.snapshot().items.length) {
      let timer, wake;
      const ready = new Promise(resolve => {
        wake = resolve;
        job.listeners.add(wake);
        timer = setTimer(resolve, 250);
      });
      try { await Promise.race([job.promise, ready]); }
      finally { clearTimer(timer); job.listeners.delete(wake); }
    }
    assertLive(session);
    if (session.pages.has(index)) return structuredClone(finalSnapshot(session.pages.get(index)));
    // 失败的任务不缓存；同一当前页 token 可以重新启动该页，不推进源游标。
    if (!session.pending.has(index)) await job.promise;
    return structuredClone(job.snapshot());
  }
  return { browse, clear };
}
