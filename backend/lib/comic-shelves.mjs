/* 漫画首页题材货架快照（按「源 × 题材」存储）。
   每周一 04:00 逐源抓取各自分类下的作品写入新批次，写完立即切换为本周内容并删掉旧批次；
   当天 06:00 只做兜底重试（这一轮抓取失败、内容还停在上周时才重跑）。
   前台只读数据库里的当前批次：不选源时跨源混合，选了源直接读该源的货架，一周内刷新内容不变。
   单个「源 × 题材」抓取失败不影响其他内容；切换时上一批有、这一批没抓到的整组沿用旧内容。 */
import { db } from './db.mjs';
import { listComicCategoryGroups, fetchSourceGenreWorks, exportVirtualRecord, browseComicSources } from './comic-sources.mjs';
import { clusterShelfGenres, planSourceTasks, weekBuildAnchor, nextWeekBuild, comicGenreMatchKey } from './comic-shelf-genres.mjs';

/* 分类接口挂掉的源（拷贝漫画、优酷等）没有货架快照：选到它时退回「该源全部作品」实时浏览，
   总比给用户一个空白首页好。 */
const ALL_SHELF = '__all__';

const BUILD_HOUR = 4;
/* 每个「源 × 题材」货架展示 12 部。 */
const ITEMS_PER_SHELF = 12;
/* 同时抓几个源；单个源内部串行，避免把同一个源站打出限流。 */
const SOURCE_CONCURRENCY = 4;
/* 一个源连续失败这么多次就跳过它剩下的题材，别把整轮抓取拖死。 */
const MAX_SOURCE_FAILURES = 2;
/* 单个源一轮最多占用的时间：慢源哪怕能出结果，也不能拖到超过整个窗口。 */
const SOURCE_BUDGET = 12 * 60 * 1000;
/* 单次分类读取超时：MangaDex 这类要 2 秒以上，慢到 12 秒的基本就是挂了。 */
const FETCH_TIMEOUT = 12 * 1000;
/* 04:00 开始，最晚抓到 05:40，给 06:00 的兜底重试留出余量。 */
const BUILD_DEADLINE = 100 * 60 * 1000;
const BOOT_DELAY = 12 * 1000;
const ACTIVE_CACHE_TTL = 60 * 1000;

let activeCache = null;
let building = null;
let publishing = null;
let started = false;
/* 题材索引进程内缓存：数据一周才变一次，却是筛选下拉每次打开都要读一遍的接口。
   60 秒足够新鲜，发布新批次时主动清空。 */
const INDEX_TTL = 60 * 1000;
const indexCache = new Map();
export function clearComicShelfIndexCache() { indexCache.clear(); }

async function activeBatch() {
  if (activeCache && activeCache.expires > Date.now()) return activeCache.batch;
  const row = await db.prepare(`SELECT b.* FROM comic_shelf_state s JOIN comic_shelf_batches b ON b.id=s.active_batch WHERE s.id=1`).get();
  activeCache = { batch: row || null, expires: Date.now() + ACTIVE_CACHE_TTL };
  return activeCache.batch;
}

/* 不选源：返回所有源共有的题材并集；选了源：只返回该源确实抓到作品的题材。 */
export async function readComicShelfIndex({ source = '' } = {}) {
  const cacheKey = String(source || '');
  const hit = indexCache.get(cacheKey);
  if (hit && Date.now() - hit.at < INDEX_TTL) return hit.value;
  const batch = await activeBatch();
  if (!batch) return { batch: 0, refreshedAt: 0, stale: true, shelves: [] };
  const rows = source
    ? await db.prepare(`SELECT genre,name,item_count AS count FROM comic_shelves
        WHERE batch_id=? AND source_id=? AND item_count>0 ORDER BY ord,genre`).all(batch.id, source)
    : await db.prepare(`SELECT genre,name,count FROM (
        SELECT genre, MIN(name) AS name, MIN(ord) AS ord, MAX(item_count) AS count
        FROM comic_shelves WHERE batch_id=? GROUP BY genre
      ) merged ORDER BY ord,name`).all(batch.id);
  const refreshedAt = Number(batch.published_at || batch.finished_at || batch.started_at || 0);
  /* 这个源一个货架都没有：多半是它的分类接口挂了，退回该源的实时推荐。 */
  if (source && !rows.length) {
    const value = { batch: Number(batch.id), refreshedAt, stale: false, fallback: true, shelves: [{ genre: ALL_SHELF, name: '全部作品', count: 0 }] };
    indexCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }
  const value = {
    batch: Number(batch.id),
    refreshedAt,
    stale: false,
    shelves: rows.map(row => ({ genre: row.genre, name: row.name, count: Number(row.count) })),
  };
  indexCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

/* 筛选浏览用：某题材在各源入库时使用的源内分类名（每周快照里已归并繁简等变体）。
   精确名找不到时按归一键兜底一次，覆盖改名的旧链接。 */
export async function readComicShelfGenreMap(genre) {
  const name = String(genre || '').trim();
  const empty = { genre: name, sources: {} };
  if (!name) return empty;
  const batch = await activeBatch();
  if (!batch) return empty;
  let rows = await db.prepare('SELECT source_id,name FROM comic_shelves WHERE batch_id=? AND genre=?').all(batch.id, name);
  if (!rows.length) {
    const wanted = comicGenreMatchKey(name);
    if (!wanted) return empty;
    rows = (await db.prepare('SELECT genre,source_id,name FROM comic_shelves WHERE batch_id=?').all(batch.id))
      .filter(row => comicGenreMatchKey(row.genre) === wanted);
  }
  const sources = {};
  for (const row of rows) {
    if (!row.source_id || !row.name) continue;
    (sources[row.source_id] ??= []).push(row.name);
  }
  return { genre: name, sources };
}

export async function readComicShelfItems(genre, { source = '' } = {}) {
  const batch = await activeBatch();
  if (!batch) return null;
  const name = String(genre || '');
  /* 没有快照的源：实时向该源取一页，失败就让前端重试，不要返回空货架。 */
  if (source && name === ALL_SHELF) {
    try {
      const data = await browseComicSources(source, { pageSize: 24, progressive: false });
      const live = (data.items || []).slice(0, ITEMS_PER_SHELF);
      if (!live.length) throw new Error('empty');
      return { genre: ALL_SHELF, name: '全部作品', count: live.length, refreshedAt: 0, source, live: true, items: live };
    } catch {
      throw Object.assign(new Error('该源暂时不可用：分类与推荐都没有返回内容，换一个源或稍后重试'), { status: 503 });
    }
  }
  /* 选了源读该源自己的货架；不选源时按 ord 交错取各源作品，近义题材（繁简）也不会重复。 */
  const rows = source
    ? await db.prepare(`SELECT snapshot FROM comic_shelf_items
        WHERE batch_id=? AND source_id=? AND genre=? ORDER BY ord LIMIT 36`).all(batch.id, source, name)
    : await db.prepare(`SELECT snapshot FROM comic_shelf_items
        WHERE batch_id=? AND genre=? ORDER BY ord,source_id LIMIT 120`).all(batch.id, name);
  const items = [], seen = new Set();
  for (const row of rows) {
    const work = row.snapshot?.work;
    if (!work?.id || seen.has(work.id)) continue;
    seen.add(work.id);
    items.push(work);
    if (items.length >= ITEMS_PER_SHELF) break;
  }
  if (!items.length) return null;
  const meta = await db.prepare('SELECT MIN(name) AS name, MAX(item_count) AS count FROM comic_shelves WHERE batch_id=? AND genre=?').get(batch.id, name);
  return {
    genre: name,
    name: meta?.name || name,
    count: Math.max(Number(meta?.count || 0), items.length),
    refreshedAt: Number(batch.published_at || 0),
    source: source || '',
    items,
  };
}

/* 首页随机推荐抽样：直接从本周货架快照随机取一批，一次请求毫秒级返回，
   不再打源站。快照里没有该源内容（分类挂掉的源）时返回 null，由前端回退实时浏览。 */
export async function readComicShelfRandom({ source = '', limit = 60 } = {}) {
  const batch = await activeBatch();
  if (!batch) return null;
  const size = Math.min(Math.max(Number(limit) || 60, 1), 120);
  const rows = source
    ? await db.prepare('SELECT snapshot FROM comic_shelf_items WHERE batch_id=? AND source_id=? ORDER BY random() LIMIT ?').all(batch.id, source, size)
    : await db.prepare('SELECT snapshot FROM comic_shelf_items WHERE batch_id=? ORDER BY random() LIMIT ?').all(batch.id, size);
  const items = [], seen = new Set();
  for (const row of rows) {
    const work = row.snapshot?.work;
    if (!work?.id || seen.has(work.id)) continue;
    seen.add(work.id);
    items.push(work);
  }
  return items.length >= 6 ? items : null;
}

/* 进程重启后，货架作品仍可打开详情与章节：按 work_id 从已发布快照里恢复。 */
export async function restoreComicShelfWork(workId) {
  const row = await db.prepare('SELECT snapshot FROM comic_shelf_items WHERE work_id=? ORDER BY batch_id DESC LIMIT 1').get(String(workId || ''));
  return row?.snapshot || null;
}

/* 源被停用或删除后，把它的作品立刻从当前批次移除；空掉的题材一并删掉，
   不必等下一次每周构建。 */
export async function removeComicShelfSources(ids) {
  const targets = (Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id);
  if (!targets.length) return 0;
  let removed = 0;
  await db.transaction(async () => {
    await db.lock('comic-shelves');
    const result = await db.prepare('DELETE FROM comic_shelf_items WHERE source_id = ANY(?)').run(targets);
    removed = Number(result.changes || 0);
    await db.prepare(`UPDATE comic_shelves shelf SET item_count=(
        SELECT count(*) FROM comic_shelf_items item
        WHERE item.batch_id=shelf.batch_id AND item.source_id=shelf.source_id AND item.genre=shelf.genre
      )`).run();
    await db.prepare('DELETE FROM comic_shelves WHERE item_count=0').run();
    await refreshBatchTotals();
  })();
  activeCache = null;
  clearComicShelfIndexCache();
  return removed;
}

/* 批次上的货架数按题材计（同一题材在多个源各有一行，仍算一个货架）。 */
async function refreshBatchTotals() {
  await db.prepare(`UPDATE comic_shelf_batches batch SET
      shelf_count=(SELECT count(DISTINCT genre) FROM comic_shelves shelf WHERE shelf.batch_id=batch.id),
      item_count=(SELECT coalesce(sum(item_count),0) FROM comic_shelves shelf WHERE shelf.batch_id=batch.id)`).run();
}

async function batchTotals(batchId) {
  const row = await db.prepare(`SELECT count(DISTINCT genre) c, coalesce(sum(item_count),0) n
    FROM comic_shelves WHERE batch_id=?`).get(batchId);
  return { shelves: Number(row.c), items: Number(row.n) };
}

async function saveShelf(batchId, sourceId, genre, records) {
  await db.transaction(async () => {
    await db.lock('comic-shelves:' + batchId);
    await db.prepare(`INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(batch_id,source_id,genre) DO UPDATE SET name=excluded.name,ord=excluded.ord,item_count=excluded.item_count,refreshed_at=excluded.refreshed_at`)
      .run(batchId, sourceId, genre.genre, genre.name, genre.ord, records.length, Date.now());
    for (const [index, record] of records.entries()) {
      await db.prepare(`INSERT INTO comic_shelf_items(batch_id,source_id,genre,ord,work_id,snapshot) VALUES(?,?,?,?,?,?::jsonb)
        ON CONFLICT(batch_id,source_id,genre,work_id) DO UPDATE SET ord=excluded.ord,snapshot=excluded.snapshot`)
        .run(batchId, sourceId, genre.genre, index, record.workId, JSON.stringify(record));
    }
  })();
}

export function buildComicShelfSnapshot({ reason = 'manual', limit = 0 } = {}) {
  if (building) return building;
  building = runBuild(reason, limit).finally(() => { building = null; });
  return building;
}

async function runBuild(reason, limit) {
  const startedAt = Date.now();
  const created = await db.prepare(`INSERT INTO comic_shelf_batches(reason,status,started_at) VALUES(?,'building',?) RETURNING id`).get(reason, startedAt);
  const batchId = Number(created.id);
  const errors = [];
  try {
    const groups = await listComicCategoryGroups();
    errors.push(...(groups.errors || []));
    let genres = clusterShelfGenres(groups.items);
    if (limit > 0) genres = genres.slice(0, limit);
    if (!genres.length) throw new Error('漫画源没有返回可用的题材分类');
    const tasks = planSourceTasks(genres, groups.bySource);
    if (!tasks.length) throw new Error('没有可抓取的源内分类');
    const deadline = startedAt + BUILD_DEADLINE;
    let next = 0;
    const worker = async () => {
      while (true) {
        const index = next++;
        if (index >= tasks.length) return;
        const task = tasks[index];
        let failures = 0;
        const sourceDeadline = Math.min(deadline, Date.now() + SOURCE_BUDGET);
        for (const pick of task.picks) {
          if (Date.now() > deadline) { if (errors.length < 40) errors.push('抓取时间已到，剩余内容留待下一次刷新'); return; }
          if (Date.now() > sourceDeadline) { if (errors.length < 40) errors.push(`${task.sourceId}：本轮用时已到，跳过剩余题材`); break; }
          if (failures >= MAX_SOURCE_FAILURES) { if (errors.length < 40) errors.push(`${task.sourceId}：连续失败，跳过剩余题材`); break; }
          try {
            const works = await fetchSourceGenreWorks(task.sourceId, pick.name, { limit: ITEMS_PER_SHELF, timeout: FETCH_TIMEOUT });
            const records = works.map(work => exportVirtualRecord(work.id)).filter(Boolean);
            if (!records.length) continue;
            await saveShelf(batchId, task.sourceId, pick, records);
            failures = 0;
          } catch (error) {
            failures++;
            if (errors.length < 40) errors.push(`${pick.genre}：${error?.message || '读取失败'}`);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SOURCE_CONCURRENCY, tasks.length) }, worker));
    const totals = await batchTotals(batchId);
    if (!totals.shelves) throw new Error('所有题材都没有抓到内容');
    const message = errors.slice(0, 8).join('；').slice(0, 1000);
    await db.prepare(`UPDATE comic_shelf_batches SET status='ready',finished_at=?,shelf_count=?,item_count=?,message=? WHERE id=?`)
      .run(Date.now(), totals.shelves, totals.items, message, batchId);
    /* 入库即生效：抓完立刻切到今天的内容，并把上一批整批删掉。 */
    const published = await publishComicShelfSnapshot({ batch: batchId });
    return { ok: true, batch: batchId, shelves: totals.shelves, items: totals.items, tasks: tasks.length, errors, published: !!published.ok, publishError: published.ok ? '' : published.error };
  } catch (error) {
    const message = `${error?.message || error}`.slice(0, 1000);
    await db.prepare(`UPDATE comic_shelf_batches SET status='failed',finished_at=?,message=? WHERE id=?`).run(Date.now(), message, batchId).catch(() => {});
    return { ok: false, batch: batchId, error: message, errors };
  }
}

export function publishComicShelfSnapshot({ batch = null } = {}) {
  if (publishing) return publishing;
  publishing = runPublish(batch).finally(() => { publishing = null; });
  return publishing;
}

async function runPublish(batchId = null) {
  const target = batchId
    ? await db.prepare('SELECT * FROM comic_shelf_batches WHERE id=?').get(Number(batchId))
    : await db.prepare("SELECT * FROM comic_shelf_batches WHERE status='ready' ORDER BY id DESC LIMIT 1").get();
  if (!target) return { ok: false, error: '没有可发布的货架批次' };
  if (target.status !== 'ready' && target.status !== 'active') return { ok: false, error: '该批次尚未抓取完成' };
  const state = await db.prepare('SELECT active_batch FROM comic_shelf_state WHERE id=1').get();
  const previous = Number(state?.active_batch || 0);
  if (previous === Number(target.id)) return { ok: true, batch: Number(target.id), published: false };
  const before = await batchTotals(target.id);
  if (!before.shelves) return { ok: false, error: '该批次没有可用题材' };
  await db.transaction(async () => {
    await db.lock('comic-shelves');
    if (previous) {
      /* 这一轮没抓到（或该源失败）的整组沿用旧内容，按「源 + 题材」对齐。 */
      await db.prepare(`INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at)
        SELECT ?, source_id,genre,name,ord,item_count,refreshed_at FROM comic_shelves old
        WHERE old.batch_id=? AND NOT EXISTS (
          SELECT 1 FROM comic_shelves cur WHERE cur.batch_id=? AND cur.source_id=old.source_id AND cur.genre=old.genre)`)
        .run(target.id, previous, target.id);
      await db.prepare(`INSERT INTO comic_shelf_items(batch_id,source_id,genre,ord,work_id,snapshot)
        SELECT ?, source_id,genre,ord,work_id,snapshot FROM comic_shelf_items old
        WHERE old.batch_id=? AND NOT EXISTS (
          SELECT 1 FROM comic_shelf_items cur WHERE cur.batch_id=? AND cur.source_id=old.source_id AND cur.genre=old.genre)`)
        .run(target.id, previous, target.id);
      await db.prepare("UPDATE comic_shelf_batches SET status='superseded' WHERE id=?").run(previous);
    }
    /* 沿用旧题材后重新统计，批次上的数量必须和实际行数一致。 */
    const merged = await batchTotals(target.id);
    /* 沿用行的 ord 可能和新抓取的重叠，统一按题材重排一次，保证货架顺序稳定。 */
    await db.prepare(`WITH ranked AS (
        SELECT genre, ROW_NUMBER() OVER (ORDER BY ord, genre) - 1 AS position
        FROM (SELECT genre, MIN(ord) AS ord FROM comic_shelves WHERE batch_id=? GROUP BY genre) distinct_genre
      ) UPDATE comic_shelves shelf SET ord=ranked.position FROM ranked
      WHERE shelf.batch_id=? AND shelf.genre=ranked.genre`).run(target.id, target.id);
    await db.prepare("UPDATE comic_shelf_batches SET status='active',published_at=?,shelf_count=?,item_count=? WHERE id=?")
      .run(Date.now(), merged.shelves, merged.items, target.id);
    await db.prepare(`INSERT INTO comic_shelf_state(id,active_batch,updated_at) VALUES(1,?,?)
      ON CONFLICT(id) DO UPDATE SET active_batch=excluded.active_batch,updated_at=excluded.updated_at`).run(target.id, Date.now());
  })();
  activeCache = null;
  clearComicShelfIndexCache();
  /* 只保留当前发布的批次，旧内容连同作品快照一起删除。 */
  await db.prepare('DELETE FROM comic_shelf_batches WHERE id<>?').run(target.id).catch(() => {});
  const finalTotals = await batchTotals(target.id);
  return { ok: true, batch: Number(target.id), shelves: finalTotals.shelves, items: finalTotals.items, published: true };
}

export async function comicShelfStatus() {
  const active = await db.prepare(`SELECT s.active_batch,b.status,b.published_at,b.shelf_count,b.item_count,b.finished_at
    FROM comic_shelf_state s LEFT JOIN comic_shelf_batches b ON b.id=s.active_batch WHERE s.id=1`).get();
  const latest = await db.prepare(`SELECT id,status,reason,started_at,finished_at,published_at,shelf_count,item_count,message
    FROM comic_shelf_batches ORDER BY id DESC LIMIT 1`).get();
  return {
    active: active?.active_batch ? {
      batch: Number(active.active_batch), status: active.status, publishedAt: Number(active.published_at || 0),
      shelves: Number(active.shelf_count || 0), items: Number(active.item_count || 0), finishedAt: Number(active.finished_at || 0),
    } : null,
    latest: latest ? {
      batch: Number(latest.id), status: latest.status, reason: latest.reason,
      startedAt: Number(latest.started_at || 0), finishedAt: Number(latest.finished_at || 0),
      publishedAt: Number(latest.published_at || 0), shelves: Number(latest.shelf_count || 0),
      items: Number(latest.item_count || 0), message: latest.message || '',
    } : null,
    building: !!building,
    publishing: !!publishing,
  };
}

/* 每周一次的锚点：默认周一 04:00 构建，06:00 兜底重试。 */
const WEEKDAY = 1;
const RETRY_OFFSET = 2 * 60 * 60 * 1000;

const WEEK_OPTIONS = { weekday: WEEKDAY, hour: BUILD_HOUR };
const atWeekBuild = (reference = Date.now()) => weekBuildAnchor(reference, WEEK_OPTIONS);
const nextWeekly = () => nextWeekBuild(Date.now(), WEEK_OPTIONS);

/* 本轮的构建时间点（本周一 04:00）之后是否已经换过内容。 */
async function refreshedThisWeek() {
  const active = await activeBatch();
  return !!active && Number(active.published_at || 0) >= atWeekBuild();
}

async function bootstrap() {
  try {
    const active = await activeBatch();
    if (!active) { await buildComicShelfSnapshot({ reason: 'bootstrap' }); return; }
    /* 本周的构建时间已过、但内容还是上周的：补抓一次（抓完即发布）。 */
    if (Date.now() >= atWeekBuild() && !(await refreshedThisWeek())) await buildComicShelfSnapshot({ reason: 'boot' });
  } catch (error) {
    console.error('[comic-shelves] 启动检查失败:', error?.message || error);
  }
}

export function startComicShelfScheduler() {
  if (started || process.env.YINGJI_READ_ONLY === '1') return;
  started = true;
  /* 每周固定时间：按时差排一次，触发后重新排下一周。 */
  const scheduleWeekly = (offset, action) => {
    const delay = Math.max(1000, Math.min(nextWeekly() + offset - Date.now(), 2147483647));
    const timer = setTimeout(async () => {
      try { await action(); } catch (error) { console.error('[comic-shelves] 定时任务失败:', error?.message || error); }
      scheduleWeekly(offset, action);
    }, delay);
    timer.unref?.();
  };
  /* 周一 04:00 逐源抓取全部题材入库，入库完成即切换、删除旧批次。 */
  scheduleWeekly(0, () => buildComicShelfSnapshot({ reason: 'weekly' }));
  /* 周一 06:00 兜底：这一轮没抓成、内容还停在上周时再补一次。 */
  scheduleWeekly(RETRY_OFFSET, async () => {
    if (await refreshedThisWeek()) return;
    await buildComicShelfSnapshot({ reason: 'weekly-retry' });
  });
  const boot = setTimeout(bootstrap, BOOT_DELAY);
  boot.unref?.();
  console.log(`[comic-shelves] 每周一 0${BUILD_HOUR}:00 按源抓取全部题材入库并切换，0${BUILD_HOUR + RETRY_OFFSET / 3600000}:00 兜底重试`);
}
