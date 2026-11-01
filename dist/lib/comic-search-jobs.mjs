/* 搜索任务与结果缓存独立于源运行时自身的缓存。 */
export function createComicSearchJobs({
  runSource,
  now = Date.now,
  ttl = 5 * 60 * 1000,
  failureTtl = 10 * 1000,
  maxEntries = 128,
  initialWaitMs = 250,
  onSettled = null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const jobs = new Map();
  const snapshot = job => ({
    items: job.items.slice(0, 60),
    errors: [...job.errors],
    pending: job.completed < job.total,
    completed: job.completed,
    total: job.total,
  });

  function prune() {
    for (const [key, job] of jobs) {
      if (job.completed === job.total && job.expires <= now()) jobs.delete(key);
    }
  }

  async function search(key, sources, { progressive = false } = {}) {
    prune();
    let job = jobs.get(key);
    let created = false;
    if (!job) {
      if (jobs.size >= maxEntries) {
        for (const [oldKey, oldJob] of jobs) {
          if (oldJob.completed === oldJob.total) { jobs.delete(oldKey); break; }
        }
        if (jobs.size >= maxEntries) throw new Error('搜索任务繁忙，请稍后重试');
      }
      created = true;
      let first;
      job = { items: [], errors: [], total: sources.length, completed: 0, succeeded: 0, expires: Infinity };
      job.first = new Promise(resolve => { first = resolve; });
      jobs.set(key, job);
      job.done = Promise.all(sources.map(async source => {
        try {
          const items = await runSource(source);
          job.succeeded++;
          job.items.push(...items.slice(0, Math.max(0, 60 - job.items.length)));
        } catch (error) {
          job.errors.push(source.name + '：' + (error?.message || '搜索失败'));
        } finally {
          job.completed++;
          first();
        }
      })).then(() => {
        job.expires = now() + (job.succeeded || !job.total ? ttl : failureTtl);
        first();
        /* 全部源结束后回调一次，供上层把结果落库；失败不影响搜索结果本身。 */
        if (onSettled) {
          try { onSettled(snapshot(job), key); }
          catch (error) { console.error('[comic-search] onSettled failed:', error?.message || error); }
        }
      });
    } else {
      // 按最近访问顺序淘汰已完成条目，运行中的任务始终复用。
      jobs.delete(key);
      jobs.set(key, job);
    }
    if (!progressive) await job.done;
    else if (created && job.completed < job.total) {
      let timer;
      try {
        await Promise.race([job.first, new Promise(resolve => { timer = setTimer(resolve, initialWaitMs); })]);
      } finally { clearTimer(timer); }
    }
    return snapshot(job);
  }

  return { search, clear: () => jobs.clear(), get size() { prune(); return jobs.size; } };
}
