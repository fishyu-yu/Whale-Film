import { Worker } from 'node:worker_threads';
import { fetchLegadoText } from './legado-net.mjs';
import { compileRule, splitRequest } from './legado-declarative.mjs';
import iconv from 'iconv-lite';

export class LegadoSourceError extends Error {
  constructor(message, code = 'SOURCE_INVALID') { super(message); this.code = code; }
}
const fail = message => { throw new LegadoSourceError(message); };
const groups = {
  ruleSearch: ['bookList', 'name', 'bookUrl', 'author', 'intro', 'coverUrl'],
  ruleBookInfo: ['tocUrl'],
  ruleToc: ['chapterList', 'chapterName', 'chapterUrl', 'nextTocUrl'],
  ruleContent: ['content', 'nextContentUrl', 'replaceRegex'],
};
const metadata = new Set(['bookSourceName', 'bookSourceUrl', 'bookSourceType', 'bookSourceGroup', 'bookSourceComment', 'bookUrlPattern', 'enabled', 'enabledExplore', 'lastUpdateTime', 'weight', 'customOrder', 'respondTime', 'searchUrl', 'checkKeyWord', 'exploreUrl', 'ruleExplore', 'concurrentRate', 'warnings', ...Object.keys(groups)]);
const ignored = new Set(['checkKeyWord', 'kind', 'lastChapter', 'wordCount', 'name', 'author', 'intro', 'coverUrl', 'downloadUrls', 'updateTime', 'isVip', 'isVolume', 'imageStyle']);

export function legadoRequest(template, base, query = '') {
  const { url, options } = splitRequest(template);
  for (const key of Object.keys(options)) if (!['method', 'body', 'charset'].includes(key)) fail('不支持的请求选项：' + key);
  const method = String(options.method || 'GET').toUpperCase();
  const charset = String(options.charset || 'utf-8').toLowerCase();
  if (!['GET', 'POST'].includes(method) || !['utf-8', 'utf8', 'gbk', 'gb2312', 'gb18030'].includes(charset)) fail('只支持 GET/POST 搜索及 UTF-8/GBK 编码');
  if (options.body != null && (typeof options.body !== 'string' || method !== 'POST')) fail('请求正文只允许 POST 表单字符串');
  const encode = value => [...iconv.encode(String(value), charset)].map(byte => /[\w.~*-]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : '%' + byte.toString(16).toUpperCase().padStart(2, '0')).join('');
  const replace = value => String(value).replace(/\{\{\s*(key|page)\s*\}\}/g, (_, key) => key === 'key' ? encode(query) : '1');
  const target = checkedUrl(replace(url), base);
  const body = options.body === undefined ? undefined : replace(options.body);
  return { url: target, method, charset: options.charset ? charset : undefined, body };
}

export function validateLegadoRule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('书源必须是单个 JSON 对象');
  if (Buffer.byteLength(JSON.stringify(input)) > 65536) fail('书源超过 64 KiB');
  for (const [key, value] of Object.entries(input)) {
    if (!metadata.has(key) && value !== '' && value !== false && value != null) fail('尚未安全实现的书源能力：' + key);
  }
  if (input.bookSourceType != null && input.bookSourceType !== 0) fail('只支持文字书源');
  const base = checkedUrl(input.bookSourceUrl);
  const searchUrl = String(input.searchUrl || '');
  if (!searchUrl || searchUrl.length > 4096 || /[<>]|@js:|javascript:|\{\{(?!\s*(?:key|page)\s*\}\})/i.test(searchUrl)) fail('只支持声明式 GET/POST 搜索及 {{key}} / {{page}} 模板');
  legadoRequest(searchUrl, base, '测试');
  const clean = { bookSourceName: String(input.bookSourceName || '').trim().slice(0, 60), bookSourceUrl: base, searchUrl };
  if (!clean.bookSourceName) fail('书源名称不能为空');
  for (const [group, fields] of Object.entries(groups)) {
    const value = input[group] || {};
    if (typeof value !== 'object' || Array.isArray(value)) fail('规则分组无效：' + group);
    for (const [key, rule] of Object.entries(value)) if (!fields.includes(key) && !ignored.has(key) && rule !== '' && rule != null && rule !== false) fail('尚未实现的规则字段：' + group + '.' + key);
    clean[group] = {};
    for (const key of fields) {
      if (value[key] == null || value[key] === '') continue;
      try { compileRule(key === 'replaceRegex' ? 'text' + (value[key].startsWith('##') ? value[key] : '##' + value[key]) : value[key]); }
      catch (error) { fail(group + '.' + key + '：' + error.message); }
      clean[group][key] = value[key];
    }
  }
  for (const [group, fields] of Object.entries({ ruleSearch: ['bookList', 'name', 'bookUrl'], ruleToc: ['chapterList', 'chapterName', 'chapterUrl'], ruleContent: ['content'] })) {
    for (const key of fields) if (!clean[group][key]) fail('缺少必要规则：' + group + '.' + key);
  }
  return clean;
}

export function checkedUrl(value, base) {
  let url;
  try { url = new URL(String(value), base); } catch { fail('书源 URL 无效'); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !['', '80', '443'].includes(url.port)) fail('只支持无凭据的标准 HTTP(S) 地址');
  if (base && url.origin !== new URL(base).origin) fail('书源请求必须保持同源');
  url.hash = '';
  return url.toString();
}

let activeWorkers = 0;
const waitingWorkers = [];
function acquireWorker() {
  if (activeWorkers < 2) { activeWorkers++; return Promise.resolve(); }
  if (waitingWorkers.length >= 16) return Promise.reject(new LegadoSourceError('书源解析繁忙', 'SOURCE_BUSY'));
  return new Promise((resolve, reject) => {
    const pending = { resolve: () => { clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => {
      const index = waitingWorkers.indexOf(pending);
      if (index >= 0) waitingWorkers.splice(index, 1);
      reject(new LegadoSourceError('等待书源解析超时', 'SOURCE_BUSY'));
    }, 5000);
    waitingWorkers.push(pending);
  });
}
function releaseWorker() {
  const pending = waitingWorkers.shift();
  if (pending) pending.resolve();
  else activeWorkers--;
}
/* 解析超时：首页要一次解析几十个源页面，2 秒在小机器或大页面上会被判超时，
   表现成「搜索失败/货架空」。5 秒仍能兜住死循环规则，但给正常页面留出余量。 */
export async function parseLegadoPage(payload, { timeoutMs = 5000 } = {}) {
  if (Buffer.byteLength(payload.text || '') > 2 * 1024 * 1024) throw new LegadoSourceError('页面过大');
  await acquireWorker();
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./legado-worker.mjs', import.meta.url), {
        workerData: payload, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
      });
    } catch (error) { releaseWorker(); reject(error); return; }
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      error ? reject(error) : resolve(result);
    };
    // 直到线程真正退出才释放槽位，避免超时任务积压。
    worker.once('exit', code => { releaseWorker(); if (!settled) finish(new LegadoSourceError('解析线程退出：' + code, 'SOURCE_PARSE')); });
    worker.once('error', error => finish(new LegadoSourceError(error.message, 'SOURCE_PARSE')));
    worker.once('message', message => finish(message.error ? new LegadoSourceError(message.error, 'SOURCE_PARSE') : null, message.result));
    const timer = setTimeout(() => finish(new LegadoSourceError('规则解析超时', 'SOURCE_TIMEOUT')), timeoutMs);
  });
}

export function createLegadoAdapter({ fetchText = fetchLegadoText } = {}) {
  /* 源站经常要 8–20 秒才吐页面，默认 10 秒会把「慢」误判成「没有内容」：
     搜索结果直接为空、目录只回来一半。按阶段给足时间，前端请求仍是 30 秒上限。 */
  const STAGE_TIMEOUT = { search: 25000, info: 15000, toc: 25000, content: 20000 };
  const load = async (rule, request, stage, bookUrl) => {
    const target = checkedUrl(typeof request === 'string' ? request : request.url, rule.bookSourceUrl);
    const page = await fetchText(target, { ...(typeof request === 'object' ? request : {}), origin: new URL(rule.bookSourceUrl).origin, timeoutMs: STAGE_TIMEOUT[stage] || 20000 });
    if (/challenge_required|<title>\s*(?:Just a moment|Attention Required)|<script[^>]+src=["']\/_guard\//i.test(page.text)) throw new LegadoSourceError('源站要求人机验证，当前无法直接访问', 'SOURCE_CHALLENGE');
    return parseLegadoPage({ text: page.text, url: page.url, rule, stage, bookUrl });
  };
  const optionalImage = (value, base) => {
    if (!value) return '';
    try { return checkedUrl(value, base); } catch { return ''; }
  };
  return {
    async search(source, query) {
      const rule = validateLegadoRule(source.config.rule);
      const request = legadoRequest(rule.searchUrl, rule.bookSourceUrl, String(query).trim().slice(0, 100));
      const rows = await load(rule, request, 'search');
      const items = rows.map(row => ({ ...row, externalId: checkedUrl(row.url, rule.bookSourceUrl), url: checkedUrl(row.url, rule.bookSourceUrl), cover: optionalImage(row.cover, rule.bookSourceUrl), sourceName: rule.bookSourceName }));
      return { items, hasMore: false };
    },
    async chapters(source, entry) {
      const rule = validateLegadoRule(source.config.rule);
      const bookUrl = checkedUrl(entry.externalId, rule.bookSourceUrl);
      let url = bookUrl;
      if (rule.ruleBookInfo.tocUrl) {
        const toc = await load(rule, url, 'info', bookUrl);
        if (!toc) fail('作品没有目录地址');
        url = checkedUrl(toc, rule.bookSourceUrl);
      }
      const seen = new Set(), chapters = new Map();
      for (let page = 0; url && !seen.has(url); page++) {
        if (page >= 30) fail('目录超过 30 页，请缩小来源目录范围');
        seen.add(url);
        const result = await load(rule, url, 'toc', bookUrl);
        for (const row of result.items) {
          const id = checkedUrl(row.url, rule.bookSourceUrl);
          if (!chapters.has(id)) chapters.set(id, { id, title: row.title, number: chapters.size + 1, order: chapters.size });
          if (chapters.size > 20000) fail('目录超过 20000 章');
        }
        url = result.next ? checkedUrl(result.next, rule.bookSourceUrl) : '';
      }
      if (!chapters.size) fail('源站未返回可读目录，可能已改版或限制访问');
      return [...chapters.values()];
    },
    async content(source, entry, chapter) {
      const rule = validateLegadoRule(source.config.rule);
      const bookUrl = checkedUrl(entry.externalId, rule.bookSourceUrl);
      const paragraphs = [], seen = new Set();
      let url = checkedUrl(chapter.id, rule.bookSourceUrl);
      for (let page = 0; url && !seen.has(url); page++) {
        if (page >= 10) fail('章节正文超过 10 页');
        seen.add(url);
        const result = await load(rule, url, 'content', bookUrl);
        paragraphs.push(...result.paragraphs);
        if (paragraphs.join('\n').length > 500000) fail('章节正文过大');
        url = result.next ? checkedUrl(result.next, rule.bookSourceUrl) : '';
      }
      if (!paragraphs.length) fail('源站未返回正文，可能已改版或限制访问');
      return { type: 'text', paragraphs };
    },
  };
}
export const legadoAdapter = createLegadoAdapter();
export function importLegadoSource(json) {
  let input = json;
  if (typeof json === 'string') {
    if (Buffer.byteLength(json) > 65536) fail('书源超过 64 KiB');
    try { input = JSON.parse(json); } catch { fail('书源不是有效 JSON'); }
  }
  const rule = validateLegadoRule(input);
  return { name: rule.bookSourceName, kind: 'novel', engine: 'legado', enabled: input.enabled !== false, config: { rule } };
}
