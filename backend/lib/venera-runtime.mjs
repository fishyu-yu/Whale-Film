/* 精简版 VeneraNext 漫画源运行时。
   只实现映集阅读链路需要的四件事：搜索、详情、目录、章节图片。
   不实现账号、收藏、评论、UI、图片处理；脚本由管理员在后台安装并确认可信。

   运行时直接执行 Venera 的 init.js 与源脚本，并补齐 sendMessage 宿主桥。
   这里使用 node:vm 隔离全局变量，但它不是安全边界；只允许安装可信来源的脚本。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import * as cheerio from 'cheerio';
import { comicGenres, optionDefaults, optionValue } from './comic-categories.mjs';

const INIT_PATH = path.join(import.meta.dirname, 'vendor', 'venera-init.js');
const INIT_CODE = fs.readFileSync(INIT_PATH, 'utf8');
const MAX_SCRIPT = 512 * 1024;
const MAX_BODY = 12 * 1024 * 1024;
/* 运行时缓存按脚本哈希校验，脚本更新会自动重建，因此可以长驻；
   频繁过期会导致每次搜索都重新执行源脚本并发起 init 网络请求，是搜索慢的主因。 */
const SCRIPT_TTL = 60 * 60 * 1000;
const RUNTIME_TTL = 6 * 60 * 60 * 1000;
/* 目录与章节图片的源站结果短期缓存。
   定位是「把同一瞬间的并发请求合并成一次源站访问」，不是长期缓存：
   目录的长期复用交给浏览器本地（localStorage），章节 id 也自带源站章节号，
   服务端因此不必攒大表。TTL 只留 90 秒，条目数上限压到个位数，进程退出即释放。
   loadInfo 本身仍每次实时读取，源脚本拿它当实时通道的用法不受影响。 */
const CHAPTER_TTL = 90 * 1000;
const PAGES_TTL = 90 * 1000;
const CHAPTER_CACHE_MAX = 8;
const PAGES_CACHE_MAX = 30;
const chapterCache = new Map();
const pagesCache = new Map();
const inflight = new Map();
/* 有界 FIFO 清理：条目数上限比时间更重要，超限先丢最早写入的。 */
function cacheSet(map, key, value, max) {
  map.delete(key);
  while (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, { value, at: Date.now() });
}
function cacheHit(map, key, ttl) {
  const hit = map.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > ttl) { map.delete(key); return undefined; }
  return hit.value;
}
/* 并发合并：同一份数据同时在途时只打一次源站，结果按需缓存。 */
function single(key, run) {
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = (async () => { try { return await run(); } finally { inflight.delete(key); } })();
  inflight.set(key, task);
  return task;
}
async function memo(key, map, ttl, max, run) {
  const cached = cacheHit(map, key, ttl);
  if (cached !== undefined) return cached;
  const value = await single(key, run);
  cacheSet(map, key, value, max);
  return value;
}

export class VeneraError extends Error {
  constructor(message, code = 'VENERA_FAILED') { super(message); this.code = code; }
}

const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');

/* ---------- 网络：只允许公网 HTTP(S)，跳转逐跳校验 ---------- */

function isPrivateAddress(address) {
  const value = String(address || '').replace(/^\[|\]$/g, '');
  if (!value) return true;
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = value.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('::ffff:')) return isPrivateAddress(lower.slice(7));
  return false;
}

async function assertPublic(url) {
  const target = new URL(url);
  if (!/^https?:$/.test(target.protocol)) throw new VeneraError('源地址必须是 HTTP(S)', 'VENERA_PROTOCOL');
  let records;
  try { records = await dns.lookup(target.hostname, { all: true }); }
  catch { throw new VeneraError('源地址无法解析', 'VENERA_LOOKUP'); }
  if (!records.length || records.some(record => isPrivateAddress(record.address))) {
    throw new VeneraError('源地址指向内网，已阻止', 'VENERA_PRIVATE');
  }
  return target;
}

const bufferOf = value => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(String(value ?? ''), 'utf8');
};

function makeArrayBufferFactory(context) {
  return vm.runInContext('(bytes) => { const ab = new ArrayBuffer(bytes.length); new Uint8Array(ab).set(bytes); return ab; }', context);
}

/* ---------- HTML 文档 / 元素句柄 ---------- */

function createHtmlHost() {
  const documents = new Map();
  const nodes = new Map();
  let docKey = 0, nodeKey = 0;

  const putNode = node => {
    const key = ++nodeKey;
    nodes.set(key, node);
    return key;
  };
  const docOf = key => {
    const doc = documents.get(key);
    if (!doc) throw new VeneraError('HTML 文档已释放', 'VENERA_HTML');
    return doc;
  };
  const nodeOf = key => {
    const node = nodes.get(key);
    if (!node) throw new VeneraError('HTML 节点已释放', 'VENERA_HTML');
    return node;
  };
  const wrap = node => cheerio.load(node);

  return {
    handle(message) {
      const { function: fn } = message;
      if (fn === 'parse') {
        const key = Number.isSafeInteger(message.key) ? message.key : ++docKey;
        docKey = Math.max(docKey, key);
        const $ = cheerio.load(String(message.data ?? ''));
        documents.set(key, { $, root: $.root()[0] });
        return key;
      }
      if (fn === 'dispose') { documents.delete(message.key); return true; }
      if (fn === 'querySelector' || fn === 'querySelectorAll' || fn === 'getElementById') {
        const doc = docOf(message.key);
        const root = doc.$(doc.root);
        let found;
        if (fn === 'getElementById') {
          const id = String(message.id ?? '').replace(/"/g, '\\"');
          found = root.find(`[id="${id}"]`);
        } else {
          found = root.find(String(message.query ?? ''));
        }
        const list = found.toArray().filter(node => node.type === 'tag' || node.type === 'script' || node.type === 'style');
        /* getElementById 与 querySelector 一样只返回单个句柄：源脚本会把它直接塞进 HtmlElement，
           返回数组会让后续取值拿到 undefined 句柄并报「HTML 节点已释放」。 */
        if (fn === 'querySelector' || fn === 'getElementById') return list.length ? putNode(list[0]) : null;
        return list.map(putNode);
      }
      if (fn === 'dom_querySelector' || fn === 'dom_querySelectorAll') {
        const doc = documents.get(message.doc);
        if (!doc) throw new VeneraError('HTML 文档已释放', 'VENERA_HTML');
        const node = nodes.get(message.key);
        if (!node) throw new VeneraError('HTML 节点已释放', 'VENERA_HTML');
        const list = doc.$(node).find(String(message.query ?? '')).toArray()
          .filter(child => child.type === 'tag' || child.type === 'script' || child.type === 'style');
        if (fn === 'dom_querySelector') return list.length ? putNode(list[0]) : null;
        return list.map(putNode);
      }
      const node = nodeOf(message.key);
      const $ = wrap(node);
      switch (fn) {
        case 'getText': return $(node).text();
        case 'getInnerHTML': return $(node).html() ?? '';
        case 'getAttributes': return { ...(node.attribs || {}) };
        case 'getClassNames': return String(node.attribs?.class || '').split(/\s+/).filter(Boolean);
        case 'getId': return String(node.attribs?.id || '');
        case 'getLocalName': return String(node.name || '');
        case 'getChildren': return $(node).children().toArray().filter(child => child.type === 'tag').map(putNode);
        case 'getNodes': return $(node).contents().toArray().map(putNode);
        case 'getParent': return node.parent && node.parent.type !== 'root' ? putNode(node.parent) : null;
        case 'getPreviousSibling': { const prev = $(node).prev()[0]; return prev ? putNode(prev) : null; }
        case 'getNextSibling': { const next = $(node).next()[0]; return next ? putNode(next) : null; }
        case 'node_text': return node.type === 'text' ? String(node.data ?? '') : $(node).text();
        case 'node_type': return node.type === 'text' ? 'text' : node.type === 'comment' ? 'comment' : node.type === 'root' ? 'document' : (node.type === 'tag' || node.type === 'script' || node.type === 'style') ? 'element' : 'unknown';
        case 'node_toElement': return node.type === 'tag' || node.type === 'script' || node.type === 'style' ? putNode(node) : null;
        case 'getWidth':
        case 'getHeight':
        case 'fillImageAt':
        case 'fillImageRangeAt':
        case 'emptyImage':
        case 'copyRange':
          throw new VeneraError('服务端暂不支持源内图片处理，请改用图片地址', 'VENERA_IMAGE');
        default:
          throw new VeneraError('未实现的 HTML 接口：' + fn, 'VENERA_HTML');
      }
    },
  };
}

/* ---------- 转换 / 加密 ---------- */

function convertMessage(message, toArrayBuffer) {
  const { type, value, isEncode, isString } = message;
  if (type === 'utf8') return isEncode ? toArrayBuffer(Buffer.from(String(value), 'utf8')) : bufferOf(value).toString('utf8');
  if (type === 'gbk') {
    if (isEncode) return toArrayBuffer(Buffer.from(String(value), 'utf8'));
    try { return new TextDecoder('gbk').decode(bufferOf(value)); } catch { return bufferOf(value).toString('utf8'); }
  }
  if (type === 'base64') return isEncode ? bufferOf(value).toString('base64') : toArrayBuffer(Buffer.from(String(value), 'base64'));
  const name = String(type || '').toLowerCase();
  if (['md5', 'sha1', 'sha256', 'sha512'].includes(name)) {
    return toArrayBuffer(crypto.createHash(name).update(bufferOf(value)).digest());
  }
  if (name === 'hmac') {
    const digest = crypto.createHmac(String(message.hash || 'md5').toLowerCase(), bufferOf(message.key)).update(bufferOf(value)).digest();
    return isString ? digest.toString('hex') : toArrayBuffer(digest);
  }
  if (name === 'rsa') {
    const key = typeof message.key === 'string' ? message.key : bufferOf(message.key).toString('utf8');
    return toArrayBuffer(crypto.privateDecrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, bufferOf(value)));
  }
  const aes = /^aes-(ecb|cbc|cfb|ofb)$/.exec(name);
  if (aes) {
    const key = bufferOf(message.key);
    const algorithm = `aes-${key.length * 8}-${aes[1] === 'cfb' && message.blockSize === 8 ? 'cfb8' : aes[1]}`;
    const iv = message.iv ? bufferOf(message.iv) : (aes[1] === 'ecb' ? null : Buffer.alloc(16));
    const cryptoOptions = { key, iv };
    const cipher = isEncode ? crypto.createCipheriv(algorithm, key, iv) : crypto.createDecipheriv(algorithm, key, iv);
    cipher.setAutoPadding(false);
    const input = bufferOf(value);
    const padded = isEncode && aes[1] !== 'cfb' && aes[1] !== 'ofb'
      ? Buffer.concat([input, Buffer.alloc(16 - (input.length % 16), 16 - (input.length % 16))])
      : input;
    let output = Buffer.concat([cipher.update(padded), cipher.final()]);
    if (!isEncode && aes[1] !== 'cfb' && aes[1] !== 'ofb') {
      const pad = output[output.length - 1];
      if (pad > 0 && pad <= 16) output = output.subarray(0, output.length - pad);
    }
    return toArrayBuffer(output);
  }
  throw new VeneraError('未实现的转换接口：' + type, 'VENERA_CONVERT');
}

/* ---------- Cookie 罐 ---------- */

function createCookieJar() {
  const store = new Map(); // host -> Map(name -> cookie)
  const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };
  return {
    header(url) {
      const host = hostOf(url);
      const jar = store.get(host);
      if (!jar || !jar.size) return '';
      return [...jar.values()].map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
    },
    store(url, lines) {
      const host = hostOf(url);
      if (!host || !lines?.length) return;
      if (!store.has(host)) store.set(host, new Map());
      const jar = store.get(host);
      for (const line of lines) {
        const [pair] = String(line).split(';');
        const index = pair.indexOf('=');
        if (index < 1) continue;
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        if (/max-age=0/i.test(line)) jar.delete(name); else jar.set(name, { name, value, domain: host, path: '/' });
      }
    },
    list(url) { const jar = store.get(hostOf(url)); return jar ? [...jar.values()] : []; },
    set(url, cookies) {
      const host = hostOf(url);
      if (!host || !Array.isArray(cookies)) return;
      if (!store.has(host)) store.set(host, new Map());
      const jar = store.get(host);
      for (const cookie of cookies) if (cookie?.name) jar.set(cookie.name, { name: String(cookie.name), value: String(cookie.value ?? ''), domain: host, path: '/' });
    },
    delete(url) { store.delete(hostOf(url)); },
  };
}

/* ---------- 运行时 ---------- */

const scriptCache = new Map();
const runtimeCache = new Map();

export async function fetchVeneraScript(scriptUrl) {
  return fetchScript({ config: { scriptUrl } });
}

async function fetchScript(source) {
  const config = source.config || {};
  if (config.script) return String(config.script);
  const url = String(config.scriptUrl || '').trim();
  if (!url) throw new VeneraError('缺少 Venera 源脚本', 'VENERA_SCRIPT');
  const cached = scriptCache.get(url);
  if (cached && Date.now() - cached.at < SCRIPT_TTL) return cached.script;
  let target = await assertPublic(url);
  let response;
  for (let hop = 0; hop < 5; hop++) {
    response = await fetch(target, { signal: AbortSignal.timeout(20000), redirect: 'manual', headers: { 'User-Agent': 'YingjiReader/1.0' } });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      target = await assertPublic(new URL(response.headers.get('location'), target).toString());
      continue;
    }
    break;
  }
  if (!response?.ok) throw new VeneraError('脚本下载失败：HTTP ' + (response?.status || '未知'), 'VENERA_SCRIPT');
  const text = await response.text();
  if (text.length > MAX_SCRIPT) throw new VeneraError('脚本超过 512KB 限制', 'VENERA_SCRIPT');
  scriptCache.set(url, { script: text, at: Date.now() });
  if (scriptCache.size > 40) scriptCache.delete(scriptCache.keys().next().value);
  return text;
}

async function httpRequest(message, jar) {
  let url = String(message.url || '');
  if (!url) throw new VeneraError('缺少请求地址', 'VENERA_HTTP');
  let method = String(message.http_method || 'GET').toUpperCase();
  const headers = {};
  for (const [key, value] of Object.entries(message.headers || {})) if (value !== undefined && value !== null) headers[key] = String(value);
  const cookie = jar.header(url);
  if (cookie && !Object.keys(headers).some(key => key.toLowerCase() === 'cookie')) headers.Cookie = cookie;
  let body;
  const data = message.data;
  if (data !== undefined && data !== null && method !== 'GET' && method !== 'HEAD') {
    if (typeof data === 'string') body = data;
    else if (Buffer.isBuffer(data) || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) body = bufferOf(data);
    else {
      const contentType = Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] || '';
      if (/json/i.test(contentType)) body = JSON.stringify(data);
      else if (/x-www-form-urlencoded/i.test(contentType)) body = new URLSearchParams(data).toString();
      else { body = JSON.stringify(data); if (!contentType) headers['Content-Type'] = 'application/json'; }
    }
  }
  let response;
  for (let hop = 0; hop < 5; hop++) {
    const target = await assertPublic(url);
    response = await fetch(target, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(25000) });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      const next = new URL(response.headers.get('location'), target).toString();
      if (method === 'POST' && [301, 302, 303].includes(response.status)) { method = 'GET'; body = undefined; }
      url = next;
      continue;
    }
    break;
  }
  const setCookies = response.headers.getSetCookie?.() || [];  jar.store(url, setCookies);
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_BODY) throw new VeneraError('源响应过大', 'VENERA_TOO_LARGE');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_BODY) throw new VeneraError('源响应过大', 'VENERA_TOO_LARGE');
  const outHeaders = {};
  response.headers.forEach((value, key) => { outHeaders[key] = value; });
  return {
    status: response.status,
    headers: outHeaders,
    body: message.bytes ? buffer : decodeBody(buffer, outHeaders['content-type'] || ''),
  };
}

function decodeBody(buffer, contentType) {
  const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim().toLowerCase();
  if (charset && !/^utf-?8$/.test(charset)) {
    try { return new TextDecoder(charset).decode(buffer); } catch {}
  }
  return buffer.toString('utf8');
}

function sanitize(value, depth = 0) {
  if (depth > 8) return null;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return Array.from(value, item => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const tag = Object.prototype.toString.call(value);
    if (tag === '[object Map]') {
      const out = {};
      for (const [key, item] of value.entries()) out[String(key)] = sanitize(item, depth + 1);
      return out;
    }
    if (tag === '[object Set]') return [...value].map(item => sanitize(item, depth + 1));
    const out = {};
    for (const key of Object.keys(value)) {
      const item = value[key];
      if (typeof item === 'function') continue;
      out[key] = sanitize(item, depth + 1);
    }
    return out;
  }
  return null;
}

function flattenChapters(chapters) {
  const rows = [];
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    for (const [id, title] of Object.entries(value)) {
      if (typeof title === 'object' && title !== null) walk(title);
      else rows.push({ id: String(id), title: String(title ?? id) });
    }
  };
  walk(chapters);
  return rows;
}

/* 章节图片：逐张过源的 onImageLoad，把地址与请求头整理成可代理的结构。 */
async function loadChapterPages(entry, comicId, raw) {
  const result = await entry.comic.loadEp(String(comicId), raw);
  const images = Array.isArray(result?.images) ? result.images : [];
  const pages = [];
  for (const image of images) {
    let config = null;
    if (entry.comic?.onImageLoad) {
      try { config = await entry.comic.onImageLoad(image, String(comicId), raw); } catch {}
    }
    let url = typeof config === 'string' ? config : config?.url
      || (typeof image === 'string' ? image : (image && typeof image === 'object' ? String(image.url || '') : ''));
    const headers = (config && typeof config === 'object' ? config.headers : null) || (image && typeof image === 'object' ? image.headers : null);
    if (!url) continue;
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//i.test(url)) continue;
    pages.push(headers && typeof headers === 'object' ? { url, headers } : { url });
  }
  return pages;
}

export async function createVeneraRuntime(source) {
  const script = await fetchScript(source);
  const key = hash(script);
  const cached = runtimeCache.get(source.id);
  if (cached && cached.key === key && Date.now() - cached.at < RUNTIME_TTL) return cached.runtime;

  const html = createHtmlHost();
  const jar = createCookieJar();
  const data = new Map();
  const settingsValues = source.config?.settings && typeof source.config.settings === 'object' ? { ...source.config.settings } : {};
  const context = vm.createContext({
    APP: { locale: 'zh_CN' },
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    crypto: crypto.webcrypto,
  });
  const toArrayBuffer = makeArrayBufferFactory(context);

  const sendMessage = message => {
    const payload = message || {};
    switch (payload.method) {
      case 'http': return httpRequest(payload, jar);
      case 'html': return html.handle(payload);
      case 'convert': return convertMessage(payload, toArrayBuffer);
      case 'compute': {
        try {
          const fn = vm.runInContext('(' + String(payload.function || '') + ')', context);
          return Promise.resolve(fn(...(payload.args || [])));
        } catch (error) { return Promise.reject(error); }
      }
      case 'random': return payload.type === 'int' ? Math.floor(Math.random() * (payload.max - payload.min + 1)) + payload.min : Math.random() * (payload.max - payload.min) + payload.min;
      case 'uuid': return crypto.randomUUID();
      case 'delay': return new Promise(resolve => setTimeout(resolve, Math.min(Number(payload.time) || 0, 30000)));
      case 'log': return undefined;
      case 'load_data': return data.get(payload.source_id + ':' + payload.data_key) ?? null;
      case 'save_data': data.set(payload.source_id + ':' + payload.data_key, payload.data); return true;
      case 'delete_data': data.delete(payload.source_id + ':' + payload.data_key); return true;
      case 'load_setting': return settingsValues[payload.setting_key] ?? null;
      case 'cookie':
        if (payload.function === 'get') return jar.list(payload.url);
        if (payload.function === 'set') { jar.set(payload.url, payload.cookies); return true; }
        if (payload.function === 'delete') { jar.delete(payload.url); return true; }
        return null;
      case 'UI': return undefined;
      case 'isLogged': return false;
      case 'getPlatform': return 'server';
      case 'getLocale': return 'zh_CN';
      case 'image': throw new VeneraError('服务端暂不支持源内图片处理', 'VENERA_IMAGE');
      default: throw new VeneraError('未实现的运行时接口：' + payload.method, 'VENERA_HOST');
    }
  };

  context.sendMessage = sendMessage;
  vm.runInContext(INIT_CODE, context, { filename: 'venera-init.js' });
  vm.runInContext('globalThis.ComicSource = ComicSource;', context);

  const className = /class\s+([A-Za-z_$][\w$]*)\s+extends\s+ComicSource/.exec(script)?.[1];
  if (!className) throw new VeneraError('脚本没有声明继承 ComicSource 的入口类', 'VENERA_SCRIPT');
  vm.runInContext(script + `\n;globalThis.__veneraEntry = new ${className}();`, context, { filename: 'venera-source.js' });
  const entry = context.__veneraEntry;
  if (!entry) throw new VeneraError('源脚本实例化失败', 'VENERA_SCRIPT');
  if (entry.key) context.ComicSource.sources[entry.key] = entry;
  if (entry.settings && typeof entry.settings === 'object') {
    for (const [key, definition] of Object.entries(entry.settings)) {
      if (settingsValues[key] === undefined && definition && typeof definition === 'object' && Object.prototype.hasOwnProperty.call(definition, 'default')) {
        settingsValues[key] = definition.default;
      }
    }
  }
  if (typeof entry.init === 'function') {
    await Promise.race([Promise.resolve(entry.init()), new Promise((_, reject) => setTimeout(() => reject(new VeneraError('源初始化超时')), 15000))]);
  }

  const normalizeComics = comics => {
    const result = sanitize(comics);
    // CCC 的扁平标签同时包含作者，只保留其题材选项能确认的名称。
    if (entry.key === 'ccc') {
      const themes = new Set((entry.categoryComics?.optionList || []).filter(group => /^(分类|分類|题材|題材)$/.test(group.label || ''))
        .flatMap(group => (group.options || []).map(option => String(option).slice(String(option).indexOf('-') + 1))));
      for (const comic of result) if (Array.isArray(comic.tags)) comic.tags = comic.tags.filter(tag => themes.has(tag));
    }
    return result;
  };
  /* 目录缓存键：同一部作品跨请求复用，不同源互不干扰。 */
  const chapterKey = comicId => source.id + '\nch\n' + comicId;
  const runtime = {
    name: String(entry.name || source.name || ''),
    key: String(entry.key || source.id),
    version: String(entry.version || ''),
    /* 封面/章节图代理用：按源脚本的缩略图或图片钩子拿 Referer/UA 等请求头。 */
    async imageHeaders(url) {
      const value = String(url || '');
      if (!value) return null;
      let config = null;
      try { config = entry.comic?.onThumbnailLoad ? await entry.comic.onThumbnailLoad(value) : null; } catch {}
      if (!config && entry.comic?.onImageLoad) {
        try { config = await entry.comic.onImageLoad(value, '', ''); } catch {}
      }
      const headers = config && typeof config === 'object' ? config.headers : null;
      return headers && typeof headers === 'object'
        ? Object.fromEntries(Object.entries(headers).filter(([, header]) => typeof header === 'string'))
        : null;
    },
    async categories() {
      if (typeof entry.categoryComics?.load !== 'function') return [];
      const items = [];
      const add = async (name, category, param, dimension = '') => {
        if (!name || category === undefined) return;
        const groups = entry.categoryComics.optionList ?? (typeof entry.categoryComics.loadOptions === 'function'
          ? await entry.categoryComics.loadOptions(category, param) : []);
        const options = optionDefaults(groups, category);
        items.push({ name: String(name), category: sanitize(category), param: param === undefined ? undefined : sanitize(param), options: sanitize(options), dimension });
        const visible = (Array.isArray(groups) ? groups : []).filter(group => (!Array.isArray(group.showWhen) || group.showWhen.includes(category))
          && (!Array.isArray(group.notShowWhen) || !group.notShowWhen.includes(category)));
        for (const [index, group] of visible.entries()) {
          if (!/^(分类|分類|题材|題材|类型|類型|genres?|themes?)$/i.test(String(group.label || ''))) continue;
          for (const option of group.options || []) {
            const value = optionValue(option), label = String(option).slice(String(option).indexOf('-') + 1);
            if (!value || /^(全部|所有|all)$/i.test(label)) continue;
            const selected = [...options]; selected[index] = value;
            items.push({ name: label, category: sanitize(category), param: param === undefined ? undefined : sanitize(param), options: sanitize(selected), dimension: String(group.label) });
          }
        }
      };
      const errors = [];
      for (const part of entry.category?.parts || []) {
        try {
          if (part.type === 'dynamic' && typeof part.loader === 'function') {
            for (const item of await part.loader() || []) {
              const target = item?.target;
              if (target?.action === 'category') await add(item.label, target.keyword, target.param, String(part.name || ''));
              else if (target?.page === 'category') await add(item.label, target.attributes?.category, target.attributes?.param, String(part.name || ''));
            }
          } else if (part.itemType === 'category') {
            for (const [index, category] of (part.categories || []).entries()) await add(category, category, part.categoryParams?.[index], String(part.name || ''));
          }
        } catch { errors.push('部分动态分类暂不可用'); }
      }
      items.errors = errors;
      return items;
    },
    async category(category, { cursor = null, genre = Array.isArray(category) ? category[0]?.name : category.name } = {}) {
      if (Array.isArray(category)) {
        const unique = [...new Map(category.map(item => [JSON.stringify([item.category, item.param, item.options]), item])).values()];
        const binding = hash(JSON.stringify(unique));
        let index = 0, inner = null;
        if (cursor !== null) {
          try {
            if (typeof cursor !== 'string' || cursor.length > 16384) throw new Error();
            const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
            if (value.source !== String(source.id) || value.script !== key || value.genre !== genre || value.binding !== binding
              || !Number.isSafeInteger(value.index) || value.index < 0 || value.index >= unique.length
              || !(value.inner === null || typeof value.inner === 'string')) throw new Error();
            index = value.index; inner = value.inner;
          } catch { throw new VeneraError('分类分页游标无效或已过期', 'VENERA_CURSOR'); }
        }
        if (!unique.length) return { title: genre, comics: [], hasMore: false, nextCursor: null };
        // 每次仅读取一个绑定的一页；跨绑定重复作品由浏览会话的 seen 集合过滤。
        const result = await this.category(unique[index], { cursor: inner, genre });
        if (result.hasMore) inner = result.nextCursor;
        else { index++; inner = null; }
        const hasMore = index < unique.length;
        const nextCursor = hasMore ? Buffer.from(JSON.stringify({ source: String(source.id), script: key, genre, binding, index, inner })).toString('base64url') : null;
        return { ...result, hasMore, nextCursor };
      }
      const binding = hash(JSON.stringify(category));
      let page = 1, previous = null;
      if (cursor !== null) {
        try {
          const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
          if (value.source !== String(source.id) || value.script !== key || value.genre !== genre || value.binding !== binding
            || !Number.isSafeInteger(value.page) || value.page < 1) throw new Error();
          page = value.page; previous = value.fingerprint;
        } catch { throw new VeneraError('分类分页游标无效或已过期', 'VENERA_CURSOR'); }
      }
      const result = await entry.categoryComics.load(category.category, category.param, [...category.options], page);
      let comics = normalizeComics(Array.isArray(result?.comics) ? result.comics : []);
      const fingerprint = hash(JSON.stringify(comics.map(comic => String(comic.id ?? comic.url ?? ''))));
      if (previous === fingerprint) comics = [];
      const maxPage = result?.maxPage == null ? NaN : Number(result.maxPage);
      const hasMore = comics.length > 0 && (!Number.isFinite(maxPage) || page < maxPage);
      const nextCursor = hasMore ? Buffer.from(JSON.stringify({ source: String(source.id), script: key, genre, binding, page: page + 1, fingerprint })).toString('base64url') : null;
      return { title: genre, comics, hasMore, nextCursor };
    },
    async search(query, { genre = '' } = {}) {
      if (!entry.search?.load) throw new VeneraError('该源不支持关键词搜索', 'VENERA_SEARCH');
      const groups = entry.search.optionList ?? (typeof entry.search.loadOptions === 'function' ? await entry.search.loadOptions() : []);
      const options = optionDefaults(groups);
      let native = false;
      if (genre) for (const [index, group] of (Array.isArray(groups) ? groups : []).entries()) {
        if (!/^(分类|分類|题材|題材|类型|類型|genres?|themes?)$/i.test(String(group.label || ''))) continue;
        const option = group.options?.find(option => String(option).slice(String(option).indexOf('-') + 1) === genre);
        if (option !== undefined) { options[index] = optionValue(option); native = true; }
      }
      const result = await entry.search.load(String(query || ''), options, 1);
      const comics = normalizeComics(result?.comics || []);
      return { comics: genre && !native ? comics.filter(comic => comicGenres(comic).includes(genre)) : comics,
        maxPage: Number(result?.maxPage || 1), categoryFiltered: native };
    },
    async explore({ cursor = null } = {}) {
      const sections = Array.isArray(entry.explore) ? entry.explore : [];
      const supported = section => typeof section?.load === 'function'
        && ['multiPageComicList', 'multiPartPage', 'mixed', 'singlePageWithMultiPart'].includes(section.type);
      const initialPage = section => section.type === 'multiPageComicList' ? 1 : section.type === 'mixed' ? 0 : null;
      const validMixedPage = page => (typeof page === 'string' && page.length > 0 && page.length <= 2048)
        || (Number.isSafeInteger(page) && page >= 0);
      const invalidCursor = () => new VeneraError('探索分页游标无效或已过期', 'VENERA_CURSOR');
      let position = null;
      if (cursor !== null && cursor !== undefined && cursor !== '') {
        try {
          if (typeof cursor !== 'string' || cursor.length > 8192 || !/^[\w-]+$/.test(cursor)) throw invalidCursor();
          position = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
          if (!position || position.version !== 2 || position.source !== String(source.id) || position.script !== key
            || !Number.isSafeInteger(position.section) || position.section < 0 || position.section >= sections.length
            || !supported(sections[position.section])
            || !(position.fingerprint === null || (typeof position.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(position.fingerprint)))) throw invalidCursor();
          const section = sections[position.section];
          if (section.type === 'multiPageComicList') {
            if (!Number.isSafeInteger(position.page) || position.page < 1) throw invalidCursor();
          } else if (section.type === 'mixed') {
            if (!validMixedPage(position.page)) throw invalidCursor();
          } else if (position.page !== null || position.fingerprint !== null) throw invalidCursor();
        } catch { throw invalidCursor(); }
      }
      const encodeCursor = (section, page, fingerprint = null) => Buffer.from(JSON.stringify({
        version: 2, source: String(source.id), script: key, section, page, fingerprint,
      })).toString('base64url');
      for (let index = position?.section ?? 0; index < sections.length; index++) {
        const section = sections[index];
        try {
          if (!supported(section)) {
            if (position) throw invalidCursor();
            continue;
          }
          let title = String(section.title || '');
          let comics = [];
          let nextPage = null;
          if (section.type === 'multiPageComicList') {
            const page = position?.page ?? 1;
            const result = await section.load(page);
            comics = Array.isArray(result?.comics) ? result.comics : [];
            const maxPage = result?.maxPage == null ? NaN : Number(result.maxPage);
            if (comics.length && (Number.isFinite(maxPage) && maxPage >= 0 ? page < maxPage : true)) nextPage = page + 1;
          } else if (section.type === 'multiPartPage') {
            const result = await section.load();
            for (const part of Array.isArray(result) ? result : []) {
              if (!Array.isArray(part?.comics) || !part.comics.length) continue;
              if (!comics.length) title = String(part.title || section.title || '');
              comics.push(...part.comics);
            }
          } else if (section.type === 'mixed') {
            const page = position?.page ?? 0;
            const result = await section.load(page);
            for (const part of Array.isArray(result?.data) ? result.data : []) {
              const items = Array.isArray(part) ? part : part?.comics;
              if (!Array.isArray(items) || !items.length) continue;
              if (!comics.length) title = String(part.title || section.title || '');
              comics.push(...items);
            }
            const next = result?.next;
            if (comics.length && next !== page && validMixedPage(next)) nextPage = next;
          } else if (section.type === 'singlePageWithMultiPart') {
            const result = await section.load();
            for (const [partTitle, items] of Object.entries(result || {})) {
              if (!Array.isArray(items) || !items.length) continue;
              if (!comics.length) title = String(partTitle);
              comics.push(...items);
            }
          } else continue;
          // 只比较作品身份，避免动态封面、标题等字段掩盖上游重复页。
          const fingerprint = hash(JSON.stringify(comics.map(comic => String(comic?.id ?? comic?.url ?? JSON.stringify(sanitize(comic))))));
          if (position?.fingerprint === fingerprint) {
            comics = [];
            nextPage = null;
          }
          if (comics.length || position) {
            let nextCursor = nextPage === null ? null : encodeCursor(index, nextPage, fingerprint);
            if (nextCursor === null) {
              const nextSection = sections.findIndex((candidate, candidateIndex) => candidateIndex > index && supported(candidate));
              if (nextSection !== -1) nextCursor = encodeCursor(nextSection, initialPage(sections[nextSection]));
            }
            return { title, comics: normalizeComics(comics), hasMore: nextCursor !== null, nextCursor };
          }
        } catch (error) {
          if (position) throw error;
        }
      }
      return { title: '', comics: [], hasMore: false, nextCursor: null };
    },
    /* 详情每次实时读（源脚本可能拿它当实时通道），并发时合并成一次源站请求。 */
    async loadInfo(comicId) {
      if (!entry.comic?.loadInfo) throw new VeneraError('该源不支持作品详情', 'VENERA_INFO');
      return single(source.id + '\ninfo\n' + comicId,
        async () => sanitize(await entry.comic.loadInfo(String(comicId))));
    },
    /* 目录是稳定结果：长篇作品一次要 2~7 秒，重复打开直接吃缓存。 */
    async loadChapters(comicId) {
      const rows = await memo(chapterKey(comicId), chapterCache, CHAPTER_TTL, CHAPTER_CACHE_MAX,
        async () => flattenChapters((await this.loadInfo(comicId))?.chapters));
      return rows.map(row => ({ ...row }));
    },
    /* 详情里本来就带着完整目录：详情页补全资料时顺手存进目录缓存，
       后面取目录不必再为同一份数据打一次源站（长篇能省 2~7 秒）。 */
    primeChapters(comicId, info) {
      const chapters = flattenChapters(info?.chapters);
      if (chapters.length) cacheSet(chapterKey(comicId), chapterCache, chapters, CHAPTER_CACHE_MAX);
      return chapters;
    },
    async loadImages(comicId, chapterId) {
      if (!entry.comic?.loadEp) throw new VeneraError('该源不支持章节读取', 'VENERA_EP');
      const raw = chapterId === '__full__' ? null : String(chapterId);
      const pages = await memo(source.id + '\nep\n' + comicId + '\n' + raw, pagesCache, PAGES_TTL, PAGES_CACHE_MAX,
        () => loadChapterPages(entry, comicId, raw));
      /* 返回副本：调用方会按需改写地址（换代理/加票据），不能污染缓存里的原值。 */
      return pages.map(page => ({ ...page }));
    },
  };

  runtimeCache.set(source.id, { key, runtime, at: Date.now() });
  for (const [id, item] of runtimeCache) if (Date.now() - item.at > RUNTIME_TTL * 2) runtimeCache.delete(id);
  return runtime;
}
