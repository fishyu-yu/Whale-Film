import { Worker } from 'node:worker_threads';

// 每个任务使用独立运行时；线程确认退出后才释放并发槽位。
export function createComicSourceProbePool({ concurrency = 8, timeoutMs = 18000, workerUrl = new URL('./comic-source-probe-worker.mjs', import.meta.url) } = {}) {
  const limit = Math.max(1, Math.min(16, Math.floor(concurrency) || 8));
  const queue = [];
  let active = 0;
  function drain() {
    while (active < limit && queue.length) {
      const { source, resolve, reject } = queue.shift();
      active++;
      let worker;
      try { worker = new Worker(workerUrl, { workerData: source }); }
      catch (error) { active--; reject(error); continue; }
      let settled = false;
      let timer;
      const finish = async (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { await worker.terminate(); }
        catch (terminationError) { error ||= terminationError; }
        active--;
        if (error) reject(error);
        else resolve(value);
        drain();
      };
      worker.once('message', message => {
        if (message?.error) void finish(new Error(message.error));
        else void finish(null, message?.result);
      });
      worker.once('error', error => { void finish(error); });
      worker.once('exit', code => { if (!settled) void finish(new Error(`检测线程提前退出（${code}）`)); });
      timer = setTimeout(() => { void finish(new Error('源检测超时，检测线程已终止')); }, Math.max(1, timeoutMs));
    }
  }
  return {
    concurrency: limit,
    run(source) {
      const snapshot = structuredClone(source);
      return new Promise((resolve, reject) => { queue.push({ source: snapshot, resolve, reject }); drain(); });
    },
  };
}
