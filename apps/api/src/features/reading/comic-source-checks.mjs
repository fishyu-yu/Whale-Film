import crypto from 'node:crypto';
import { createVeneraRuntime } from './venera-runtime.mjs';

const defaultRuntime = source => createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });

const clone = value => structuredClone(value);
const publicSource = source => ({ id: source.id, name: source.name, key: source.key, version: source.version, enabled: source.enabled !== false });
const errorText = error => String(error?.message || error || '未知错误').slice(0, 500);
const signature = sources => crypto.createHash('sha256').update(JSON.stringify(sources)).digest('hex');
const failure = (status, message) => Object.assign(new Error(message), { status, statusCode: status });

async function timed(run, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

// 只请求推荐首页和一次关键词搜索，不跟随分页、目录或图片链接。
export async function probeComicSource(source, { createRuntime = defaultRuntime, timeoutMs = 15000, now = Date.now } = {}) {
  const started = now();
  const warning = '仅检测推荐/搜索列表，不保证章节及图片可用';
  let runtime;
  try {
    runtime = await timed(() => createRuntime(source), timeoutMs, '源初始化超时');
  } catch (error) {
    return { ...publicSource(source), ok: false, reason: errorText(error), elapsedMs: Math.max(0, now() - started), warning };
  }
  const lane = async (method, label) => {
    try {
      const result = await timed(() => method(), timeoutMs, `${label}超时`);
      const count = (Array.isArray(result?.comics) ? result.comics : []).filter(comic => comic && String(comic.id ?? '').trim() && String(comic.title ?? '').trim()).length;
      return { ok: count > 0, count, reason: count ? `${label}返回有效作品` : `${label}未返回有效作品` };
    } catch (error) { return { ok: false, count: 0, reason: `${label}：${errorText(error)}` }; }
  };
  const [explore, search] = await Promise.all([
    lane(() => runtime.explore(), '推荐'),
    lane(() => runtime.search('少年'), '搜索'),
  ]);
  const ok = explore.ok || search.ok;
  return {
    ...publicSource(source),
    name: runtime.name || source.name, key: runtime.key || source.key, version: runtime.version || source.version,
    ok, reason: `${explore.reason}；${search.reason}`, elapsedMs: Math.max(0, now() - started),
    explore, search, partial: ok && !(explore.ok && search.ok), warning,
  };
}

export function findComicSourceDuplicates(sources, results = []) {
  const parent = sources.map((_, index) => index);
  const root = index => parent[index] === index ? index : (parent[index] = root(parent[index]));
  const connect = (left, right) => { parent[root(right)] = root(left); };
  const keys = new Map(), scripts = new Map();
  sources.forEach((source, index) => {
    const key = String(source.key || '').replace(/\s+/g, '').toLowerCase();
    const script = String(source.script || '').replace(/\r\n/g, '\n').trim();
    for (const [map, value] of [[keys, key], [scripts, script]]) {
      if (!value) continue;
      if (map.has(value)) connect(index, map.get(value));
      else map.set(value, index);
    }
  });
  const groups = new Map();
  sources.forEach((source, index) => {
    const key = root(index);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ source, index });
  });
  const checks = new Map(results.map(result => [result.id, result]));
  const updated = source => {
    const value = typeof source.updatedAt === 'number' ? source.updatedAt : Date.parse(source.updatedAt);
    return Number.isFinite(value) ? value : 0;
  };
  return [...groups.values()].filter(group => group.length > 1).map(group => {
    group.sort((a, b) => Number(checks.get(b.source.id)?.ok === true) - Number(checks.get(a.source.id)?.ok === true)
      || Number(b.source.enabled !== false) - Number(a.source.enabled !== false)
      || updated(b.source) - updated(a.source) || a.index - b.index);
    return { keep: publicSource(group[0].source), remove: group.slice(1).map(item => publicSource(item.source)), reason: '相同非空 key（忽略大小写及空白）或完全相同脚本（规范换行及首尾空白），合并重叠分组' };
  });
}

export function createComicSourceChecks({ listSources, runSource, saveSources, now = Date.now, concurrency = 8, timeoutMs = 18000, managedTimeout = false, ttlMs = 30 * 60 * 1000, maxJobs = 8 } = {}) {
  const jobs = new Map();
  const workerCount = Math.max(1, Math.min(16, Math.floor(concurrency) || 8));
  const capacity = Math.max(1, Math.floor(maxJobs) || 1);
  let starting = null;
  let applyQueue = Promise.resolve();
  const prune = () => {
    for (const [id, job] of jobs) if (!job.report.pending && now() - job.finishedAt >= ttlMs) jobs.delete(id);
  };
  const snapshot = job => clone(job.report);
  const getJob = id => {
    prune();
    const job = jobs.get(id);
    if (!job) throw failure(404, '检测任务不存在或已过期，请重新检测');
    return job;
  };
  async function execute(job) {
    let cursor = 0;
    const results = new Array(job.sources.length);
    const worker = async () => {
      while (cursor < job.sources.length) {
        const index = cursor++;
        const source = job.sources[index];
        const started = now();
        let result;
        try {
          const value = await (managedTimeout ? runSource(clone(source)) : timed(() => runSource(clone(source)), timeoutMs, '源检测超时'));
          result = { ...publicSource(source), ok: value?.ok === true, reason: String(value?.reason || (value?.ok === true ? '列表可用' : '未检测到有效作品')), elapsedMs: Math.max(0, now() - started) };
          for (const key of ['name', 'key', 'version', 'warning']) {
            if (typeof value?.[key] === 'string') result[key] = value[key];
          }
          if (typeof value?.partial === 'boolean') result.partial = value.partial;
          for (const key of ['explore', 'search']) {
            const lane = value?.[key];
            if (lane && typeof lane === 'object') result[key] = { ok: lane.ok === true, count: Number.isFinite(lane.count) ? Math.max(0, lane.count) : 0, reason: String(lane.reason || '') };
          }
        } catch (error) {
          result = { ...publicSource(source), ok: false, reason: errorText(error), elapsedMs: Math.max(0, now() - started) };
        }
        results[index] = result;
        job.report.completed++;
        job.report.results = results.filter(Boolean);
        job.report.unavailable = job.report.results.filter(item => !item.ok);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(workerCount, job.sources.length) }, worker));
      job.report.duplicates = findComicSourceDuplicates(job.sources, job.report.results);
    } catch (error) {
      job.report.error = errorText(error);
    } finally {
      job.report.pending = false;
      job.finishedAt = now();
    }
  }
  async function start() {
    prune();
    const active = [...jobs.values()].find(job => job.report.pending);
    if (active) return snapshot(active);
    if (starting) return starting;
    starting = (async () => {
      const sources = clone(await listSources());
      prune();
      while (jobs.size >= capacity) {
        const oldest = [...jobs.values()].find(job => !job.report.pending);
        if (!oldest) throw failure(409, '已有检测任务正在进行');
        jobs.delete(oldest.report.id);
      }
      const id = crypto.randomUUID();
      const job = { sources, expected: signature(sources), finishedAt: null, report: { id, pending: true, completed: 0, total: sources.length, concurrency: Math.min(workerCount, sources.length), results: [], unavailable: [], duplicates: [], applied: { disabled: false, deduplicated: false } } };
      jobs.set(id, job);
      // execute 内部捕获失败；最终兜底确保后台任务永不产生未处理拒绝。
      void execute(job).catch(error => { job.report.error = errorText(error); job.report.pending = false; job.finishedAt = now(); });
      return snapshot(job);
    })();
    try { return await starting; } finally { starting = null; }
  }
  function get(id) { return snapshot(getJob(id)); }
  function apply(id, action, ids) {
    // 排队前复制调用者参数，避免等待期间被外部篡改。
    const selected = Array.isArray(ids) ? [...ids] : ids;
    const operation = applyQueue.then(async () => {
      if (!['disable-unavailable', 'remove-duplicates', 'enable-available', 'enable-selected', 'disable-selected'].includes(action)) throw failure(400, '未知确认操作');
      const job = getJob(id);
      if (job.report.pending || job.report.completed !== job.report.total || job.report.error) throw failure(409, '请等待全部检测完成后确认');
      const selecting = action.endsWith('-selected');
      if (selecting && (!Array.isArray(selected) || !selected.length || selected.some(value => typeof value !== 'string' || !value.trim()) || new Set(selected).size !== selected.length)) throw failure(400, '请选择非空且不重复的来源 ID 数组');
      if (selecting && selected.some(value => !job.sources.some(source => source.id === value))) throw failure(400, '所选来源不属于该检测报告');
      const sources = clone(await listSources());
      if (signature(sources) !== job.expected) throw failure(409, '源配置已变化，请重新检测后确认');
      if (selecting && selected.some(value => !sources.some(source => source.id === value))) throw failure(409, '所选来源已删除，请重新检测');
      const flag = action === 'disable-unavailable' ? 'disabled' : action === 'remove-duplicates' ? 'deduplicated' : null;
      const enabled = [], disabled = [], removed = [];
      if (flag && job.report.applied[flag]) return { items: sources.map(publicSource), enabled, disabled, removed, changed: [], report: snapshot(job) };
      let next;
      if (action === 'remove-duplicates') {
        const duplicateIds = new Set(job.report.duplicates.flatMap(group => group.remove.map(source => source.id)));
        next = sources.filter(source => {
          if (!duplicateIds.has(source.id)) return true;
          removed.push(source.id);
          return false;
        });
      } else {
        const target = action.startsWith('enable-');
        const targets = new Set(selecting ? selected : job.report.results.filter(result => action === 'enable-available' ? result.ok : !result.ok).map(result => result.id));
        next = sources.map(source => {
          if (!targets.has(source.id) || (source.enabled !== false) === target) return source;
          (target ? enabled : disabled).push(source.id);
          return { ...source, enabled: target, updatedAt: now() };
        });
      }
      const changed = [...enabled, ...disabled, ...removed];
      if (changed.length) await saveSources(clone(next), { expected: job.expected });
      job.expected = signature(next);
      if (flag) job.report.applied[flag] = true;
      const current = new Map(next.map(source => [source.id, source]));
      const sync = source => ({ ...source, enabled: (current.get(source.id) || source).enabled !== false, ...(!current.has(source.id) ? { removed: true } : {}) });
      job.report.results = job.report.results.map(sync);
      job.report.unavailable = job.report.results.filter(result => !result.ok);
      job.report.applied.disabled = !job.report.unavailable.some(result => !result.removed && result.enabled);
      job.report.duplicates = job.report.duplicates.map(group => ({ ...group, keep: sync(group.keep), remove: group.remove.map(sync) }));
      return { items: next.map(publicSource), enabled, disabled, removed, changed, report: snapshot(job) };
    });
    applyQueue = operation.catch(() => {});
    return operation;
  }
  return { start, get, apply };
}
