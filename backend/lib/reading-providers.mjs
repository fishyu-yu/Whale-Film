/* 阅读来源适配层：把不同来源统一成"搜索 / 目录 / 章节内容 / 图片"四种能力。
   只接受管理员保存的约定字段，网络请求限定在来源自身地址与官方白名单。 */
import net from 'node:net';
import dns from 'node:dns/promises';
import { validateLegadoRule, legadoAdapter, checkedUrl } from './legado-source.mjs';
import { fetchLegadoText } from './legado-net.mjs';

const ENGINES = new Set(['suwayomi', 'mangadex', 'peppercarrot', 'wikisource', 'sfacg', 'any-reader', 'legado']);
const KINDS = new Set(['comic', 'novel']);
const KIND_OF_ENGINE = { peppercarrot: 'comic', sfacg: 'novel', legado: 'novel' };
const MAX_BYTES = 8 * 1024 * 1024;

class SourceError extends Error {
  constructor(message, code = 'SOURCE_FAILED') { super(message); this.code = code; }
}

/* ---------- 网络：拒绝内网地址、限制体积与超时 ---------- */

export function isPrivateAddress(address) {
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

async function resolvePublic(hostname) {
  let records;
  try { records = await dns.lookup(hostname, { all: true }); }
  catch { throw new SourceError('来源地址无法解析', 'SOURCE_LOOKUP'); }
  if (!records.length || records.some(record => isPrivateAddress(record.address))) {
    throw new SourceError('来源地址指向内网，已阻止', 'SOURCE_PRIVATE');
  }
  return records[0];
}

/* localOrigin 用于本机契约测试与管理员配置的自建服务：只放行该来源自身地址。 */
async function assertAllowed(url, localOrigin) {
  const target = new URL(url);
  if (!/^https?:$/.test(target.protocol)) throw new SourceError('来源地址必须是 HTTP(S)', 'SOURCE_PROTOCOL');
  if (localOrigin && target.origin === new URL(localOrigin).origin) return target;
  const record = await resolvePublic(target.hostname);
  if (isPrivateAddress(record.address)) throw new SourceError('来源地址指向内网，已阻止', 'SOURCE_PRIVATE');
  return target;
}

export async function fetchReadingBytes(url, { localOrigin, maxBytes = MAX_BYTES, timeoutMs = 15000, signal, headers } = {}) {
  const target = await assertAllowed(url, localOrigin);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const requestHeaders = { 'User-Agent': 'YingjiReader/1.0' };
    if (headers && typeof headers === 'object') for (const [key, value] of Object.entries(headers)) if (typeof value === 'string' && !/^(host|content-length|connection)$/i.test(key)) requestHeaders[key] = value;
    const response = await fetch(target, { signal: controller.signal, redirect: 'manual', headers: requestHeaders });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new SourceError('来源返回了无效跳转', 'SOURCE_REDIRECT');
      /* 跳转目标必须重新校验，避免经由重定向访问内网。 */
      const next = new URL(location, target);
      if (localOrigin && next.origin === new URL(localOrigin).origin) return fetchReadingBytes(next.toString(), { localOrigin, maxBytes, timeoutMs, signal, headers });
      await resolvePublic(next.hostname);
      return fetchReadingBytes(next.toString(), { maxBytes, timeoutMs, signal, headers });
    }
    if (!response.ok) throw new SourceError('来源返回 HTTP ' + response.status, 'SOURCE_HTTP');
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > maxBytes) throw new SourceError('来源响应过大', 'SOURCE_TOO_LARGE');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) throw new SourceError('来源响应过大', 'SOURCE_TOO_LARGE');
      chunks.push(chunk);
    }
    return { data: Buffer.concat(chunks), mime: (response.headers.get('content-type') || '').split(';')[0].trim() };
  } catch (error) {
    if (error?.name === 'AbortError') throw new SourceError('来源请求已超时或取消', 'SOURCE_ABORTED');
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function fetchJson(url, options = {}) {
  const { mime, data } = await fetchReadingBytes(url, { ...options, maxBytes: options.maxBytes || 4 * 1024 * 1024 });
  try { return JSON.parse(data.toString('utf8')); }
  catch { throw new SourceError('来源返回的不是 JSON', 'SOURCE_JSON'); }
}

async function fetchText(url, options = {}) {
  const { data } = await fetchReadingBytes(url, options);
  return data.toString('utf8');
}

/* ---------- 配置校验 ---------- */

export function validateSource(input = {}) {
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw new SourceError('来源名称不能为空', 'SOURCE_INVALID');
  const kind = String(input.kind || '');
  if (!KINDS.has(kind)) throw new SourceError('阅读类型无效', 'SOURCE_INVALID');
  const engine = String(input.engine || '');
  if (!ENGINES.has(engine)) throw new SourceError('不支持该来源引擎', 'SOURCE_INVALID');
  const required = KIND_OF_ENGINE[engine];
  if (required && required !== kind) throw new SourceError('来源引擎与阅读类型不匹配', 'SOURCE_INVALID');
  const enabled = input.enabled !== false;
  const config = input.config && typeof input.config === 'object' ? input.config : {};
  const clean = {};

  if (engine === 'suwayomi') {
    const baseUrl = String(config.baseUrl || '').trim();
    if (!baseUrl) throw new SourceError('请填写 Suwayomi 服务地址', 'SOURCE_INVALID');
    let url;
    try { url = new URL(baseUrl); } catch { throw new SourceError('服务地址必须是 HTTP(S)', 'SOURCE_INVALID'); }
    if (!/^https?:$/.test(url.protocol)) throw new SourceError('服务地址必须是 HTTP(S)', 'SOURCE_INVALID');
    /* 自建 Suwayomi 常与本服务同机或以容器内网互访，放行回环与私网；云元数据地址仍然拒绝。 */
    if (isPrivateAddress(url.hostname) && !isLoopback(url.hostname) && /^169\.254\./.test(url.hostname)) {
      throw new SourceError('服务地址指向云元数据地址，已阻止', 'SOURCE_INVALID');
    }
    clean.baseUrl = url.origin + url.pathname.replace(/\/$/, '');
    const sourceIds = (Array.isArray(config.sourceIds) ? config.sourceIds : String(config.sourceIds || '').split(/[\s,]+/))
      .map(value => String(value).trim()).filter(Boolean).slice(0, 40);
    if (sourceIds.length) clean.sourceIds = sourceIds;
    if (config.headers !== undefined) {
      const headers = config.headers && typeof config.headers === 'object' ? config.headers : {};
      for (const key of Object.keys(headers)) if (/^(host|content-length|connection)$/i.test(key)) throw new SourceError('不允许自定义该请求头', 'SOURCE_INVALID');
      const kept = Object.entries(headers).filter(([, value]) => typeof value === 'string').slice(0, 6);
      if (kept.length) clean.headers = Object.fromEntries(kept);
    }
  } else if (engine === 'legado') {
    clean.rule = validateLegadoRule(config.rule);
  } else if (engine === 'any-reader') {
    if (config.trusted !== true) throw new SourceError('请确认信任该来源规则后再保存', 'SOURCE_INVALID');
    const rule = config.rule;
    if (!rule || typeof rule !== 'object') throw new SourceError('规则内容无效', 'SOURCE_INVALID');
    clean.trusted = true;
    clean.rule = rule;
  }
  /* mangadex / peppercarrot / wikisource / sfacg 使用官方固定地址，忽略额外配置。 */

  return { name, kind, engine, enabled, config: clean };
}

/* ---------- Suwayomi（GraphQL） ---------- */

const SUWAYOMI_QUERIES = {
  sources: 'query ReadingSources { sources { nodes { id name displayName lang } } }',
  search: 'query ReadingSearch($input: FetchSourceMangaInput!) { fetchSourceManga(input: $input) { hasNextPage mangas { id title author description thumbnailUrl sourceId url source { displayName lang } } } }',
  chapters: 'query ReadingChapters($input: FetchMangaAndChaptersInput!) { fetchMangaAndChapters(input: $input) { chapters { id name chapterNumber sourceOrder mangaId } } }',
  pages: 'query ReadingPages($input: FetchChapterPagesInput!) { fetchChapterPages(input: $input) { chapter { id mangaId } pages } }',
};

const isLoopback = host => /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(String(host || ''));

async function suwayomi(source, key, input) {
  const base = source.config.baseUrl;
  const body = JSON.stringify({ query: SUWAYOMI_QUERIES[key], variables: { input } });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(base + '/api/graphql', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', ...(source.config.headers || {}) },
      body,
    });
    if (!response.ok) throw new SourceError('来源返回 HTTP ' + response.status, 'SOURCE_HTTP');
    const data = await response.json();
    if (data.errors?.length) throw new SourceError('来源查询失败：' + (data.errors[0].message || '未知错误'), 'SOURCE_UPSTREAM');
    return data.data;
  } catch (error) {
    if (error?.name === 'AbortError') throw new SourceError('来源请求已超时', 'SOURCE_ABORTED');
    if (error instanceof SourceError) throw error;
    throw new SourceError('无法连接来源服务：' + (error?.message || '未知错误'), 'SOURCE_NETWORK');
  } finally { clearTimeout(timer); }
}

function absUrl(base, value) {
  if (!value) return '';
  try { return new URL(value, base).toString(); } catch { return ''; }
}

/* ---------- 对外接口 ---------- */

/* online=false 只校验规则（离线导入工具与单元测试用）；后台「测试」按钮走默认的联网检测。 */
export async function probeSource(source, { online = true } = {}) {
  if (source.engine === 'legado') {
    const rule = validateLegadoRule(source.config.rule);
    if (online === false) return { sources: [{ id: rule.bookSourceUrl, name: rule.bookSourceName, lang: '' }], validationOnly: true };
    /* 只校验规则等于没检测：网络、源站改版、被墙都会显示「通过」。
       这里真跑一次搜索，能拿到条目才算可用，失败时把具体原因带回去。 */
    const started = Date.now();
    let result;
    try {
      result = await searchSource({ ...source, config: { ...source.config, rule } }, '剑');
    } catch (error) {
      const reason = String(error?.message || '搜索失败');
      const transient = /超时|网络|ECONN|ENOTFOUND|ETIMEDOUT|socket|aborted|IPv4|内网/i.test(reason);
      throw new SourceError((transient ? '来源暂时访问不通：' : '来源检测失败：') + reason, transient ? 'SOURCE_UNREACHABLE' : 'SOURCE_PROBE');
    }
    const items = (result?.items || []).filter(item => item && String(item.title || '').trim());
    if (!items.length) throw new SourceError('来源可以访问，但搜索没有返回任何作品，可能已改版或限制了搜索', 'SOURCE_EMPTY');
    return {
      sources: [{ id: rule.bookSourceUrl, name: rule.bookSourceName, lang: '' }],
      validationOnly: false,
      online: true,
      elapsedMs: Date.now() - started,
      searchCount: items.length,
      sampleTitles: items.slice(0, 3).map(item => item.title),
    };
  }
  if (source.engine === 'suwayomi') {
    const data = await suwayomi(source, 'sources', {});
    return { sources: (data.sources?.nodes || []).map(node => ({ id: String(node.id), name: node.displayName || node.name, lang: node.lang || '' })) };
  }
  if (source.engine === 'mangadex') {
    const data = await fetchJson('https://api.mangadex.org/manga?limit=1');
    return { sources: [{ id: 'mangadex', name: 'MangaDex', lang: 'ja' }], total: data.total };
  }
  if (source.engine === 'peppercarrot') return { sources: [{ id: 'peppercarrot', name: '小辣椒与萝卜头', lang: 'zh' }] };
  if (source.engine === 'wikisource') return { sources: [{ id: 'wikisource', name: '维基文库', lang: 'zh' }] };
  if (source.engine === 'sfacg') return { sources: [{ id: 'sfacg', name: 'SF轻小说', lang: 'zh' }] };
  throw new SourceError('该来源需要在服务端安装解析依赖后才能测试', 'SOURCE_UNSUPPORTED');
}

export async function searchSource(source, query) {
  const text = String(query || '').trim().slice(0, 100);
  if (!text) return { items: [], hasMore: false };
  if (source.engine === 'suwayomi') {
    const ids = source.config.sourceIds?.length ? source.config.sourceIds : [null];
    const results = await Promise.allSettled(ids.map(id => suwayomi(source, 'search', { source: id, query: text, page: 1, type: 'SEARCH' })));
    const items = [];
    let hasMore = false;
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      const payload = result.value.fetchSourceManga || {};
      hasMore ||= !!payload.hasNextPage;
      for (const row of payload.mangas || []) {
        items.push({
          externalId: String(row.id),
          title: String(row.title || '').trim(),
          author: String(row.author || '').trim(),
          summary: String(row.description || '').trim().slice(0, 4000),
          cover: absUrl(source.config.baseUrl, row.thumbnailUrl),
          url: absUrl(source.config.baseUrl, row.url),
          sourceName: row.source?.displayName || '',
        });
      }
    }
    return { items, hasMore };
  }
  if (source.engine === 'mangadex') return searchMangaDex(text);
  if (source.engine === 'peppercarrot') return searchPepper(text);
  if (source.engine === 'wikisource') return searchWikisource(text);
  if (source.engine === 'sfacg') return searchSfacg(text);
  if (source.engine === 'legado') return legadoAdapter.search(source, text);
  throw new SourceError('该来源暂不支持搜索：需要在服务端启用解析依赖', 'SOURCE_UNSUPPORTED');
}

export async function getSourceChapters(source, entry) {
  if (source.engine === 'suwayomi') {
    const data = await suwayomi(source, 'chapters', { id: Number(entry.externalId) });
    const rows = (data.fetchMangaAndChapters?.chapters || []).map(row => ({
      id: String(row.id), title: String(row.name || '').trim() || ('第 ' + (row.chapterNumber ?? '?') + ' 话'),
      number: Number(row.chapterNumber || 0), order: Number(row.sourceOrder ?? 0), mangaId: String(row.mangaId ?? ''),
    }));
    rows.sort((a, b) => a.order - b.order || a.number - b.number);
    return rows;
  }
  if (source.engine === 'mangadex') return mangadexChapters(entry);
  if (source.engine === 'peppercarrot') return pepperChapters(entry);
  if (source.engine === 'wikisource') return wikisourceChapters(entry);
  if (source.engine === 'sfacg') return sfacgChapters(entry);
  if (source.engine === 'legado') return legadoAdapter.chapters(source, entry);
  throw new SourceError('该来源暂不支持读取目录', 'SOURCE_UNSUPPORTED');
}

export async function getSourceContent(source, entry, chapter) {
  if (source.engine === 'suwayomi') {
    const data = await suwayomi(source, 'pages', { chapterId: Number(chapter.id) });
    const payload = data.fetchChapterPages || {};
    if (payload.chapter?.mangaId !== undefined && String(payload.chapter.mangaId) !== String(entry.externalId)) {
      throw new SourceError('该章节不属于此作品', 'SOURCE_MISMATCH');
    }
    const pages = (payload.pages || []).map(url => ({ url: absUrl(source.config.baseUrl, url) })).filter(page => page.url);
    return { type: 'images', pages };
  }
  if (source.engine === 'mangadex') return mangadexContent(entry, chapter);
  if (source.engine === 'peppercarrot') return pepperContent(entry, chapter);
  if (source.engine === 'wikisource') return wikisourceContent(entry, chapter);
  if (source.engine === 'sfacg') return sfacgContent(entry, chapter);
  if (source.engine === 'legado') return legadoAdapter.content(source, entry, chapter);
  throw new SourceError('该来源暂不支持读取正文', 'SOURCE_UNSUPPORTED');
}

/* ---------- 图片代理：只接受来源自己的白名单域名 ---------- */

const IMAGE_HOSTS = {
  mangadex: host => host === 'uploads.mangadex.org',
  peppercarrot: host => host === 'www.peppercarrot.com',
  wikisource: host => host === 'upload.wikimedia.org' || host === 'zh.wikisource.org',
  sfacg: host => host === 'rs.sfacg.com',
  suwayomi: () => true,
  venera: () => true,
};

export async function fetchSourceImage(source, url, headers) {
  if (source.engine === 'legado') {
    const base = source.config.rule.bookSourceUrl;
    const target = checkedUrl(url, base);
    return fetchLegadoText(target, { origin: new URL(base).origin, binary: true, timeoutMs: 20000 });
  }
  const target = new URL(url);
  const allow = IMAGE_HOSTS[source.engine];
  if (!allow) throw new SourceError('该来源不支持图片代理', 'SOURCE_UNSUPPORTED');
  const localOrigin = source.engine === 'suwayomi' ? source.config.baseUrl : null;
  const isLocal = localOrigin && target.origin === new URL(localOrigin).origin;
  if (!isLocal && !allow(target.hostname)) throw new SourceError('图片地址无效', 'SOURCE_INVALID');
  if (!isLocal && source.engine === 'sfacg' && !/^\/web\/novel\/images\/NovelCover\//.test(target.pathname)) {
    throw new SourceError('图片地址无效', 'SOURCE_INVALID');
  }
  return fetchReadingBytes(url, { localOrigin, maxBytes: 12 * 1024 * 1024, ...(source.engine === 'venera' && headers ? { headers } : {}) });
}

/* ---------- MangaDex ---------- */

const MANGADEX = 'https://api.mangadex.org';

async function searchMangaDex(query) {
  const url = new URL(MANGADEX + '/manga');
  url.searchParams.set('title', query);
  url.searchParams.set('limit', '20');
  ['cover_art', 'author'].forEach(value => url.searchParams.append('includes[]', value));
  const data = await fetchJson(url.toString());
  const items = (data.data || []).map(row => {
    const attr = row.attributes || {};
    const author = (row.relationships || []).find(rel => rel.type === 'author')?.attributes?.name || '';
    const cover = (row.relationships || []).find(rel => rel.type === 'cover_art')?.attributes;
    const title = attr.title?.zh || attr.title?.en || Object.values(attr.title || {})[0] || '';
    return {
      externalId: row.id,
      title: String(title),
      author: String(author),
      summary: String(attr.description?.zh || attr.description?.en || ''),
      cover: cover ? mangadexCoverUrl(row.id, cover.fileName) : '',
      url: 'https://mangadex.org/title/' + row.id,
      sourceName: 'MangaDex',
    };
  });
  return { items, hasMore: (data.total || 0) > items.length };
}

const mangadexCoverUrl = (mangaId, fileName) => fileName
  ? `https://uploads.mangadex.org/covers/${mangaId}/${fileName}.256.jpg`
  : '';

async function mangadexFeed(entry) {
  const url = new URL(MANGADEX + '/manga/' + entry.externalId + '/feed');
  url.searchParams.set('limit', '500');
  url.searchParams.set('translatedLanguage[]', 'zh');
  url.searchParams.set('order[volume]', 'asc');
  url.searchParams.set('order[chapter]', 'asc');
  const data = await fetchJson(url.toString());
  return data.data || [];
}

async function mangadexChapters(entry) {
  const rows = await mangadexFeed(entry);
  const seen = new Set();
  const chapters = [];
  for (const row of rows) {
    const attr = row.attributes || {};
    if (attr.pages === 0 || seen.has(row.id)) continue;
    seen.add(row.id);
    const label = [attr.volume ? '第 ' + attr.volume + ' 卷' : '', attr.chapter ? '第 ' + attr.chapter + ' 话' : '', attr.title || ''].filter(Boolean).join(' ');
    chapters.push({ id: row.id, title: label || '未命名章节', number: Number(attr.chapter || 0), order: chapters.length });
  }
  return chapters;
}

async function mangadexContent(entry, chapter) {
  const data = await fetchJson(`${MANGADEX}/at-home/server/${chapter.id}`);
  const base = data.baseUrl, hash = data.chapter?.hash;
  if (!hash) throw new SourceError('该章节图片尚不可用', 'SOURCE_EMPTY');
  const pages = (data.chapter.data || []).map(file => ({ url: `${base}/data/${hash}/${file}` }));
  return { type: 'images', pages };
}

/* ---------- Pepper&Carrot（官方固定地址） ---------- */

const PEPPER = 'https://www.peppercarrot.com';
const PEPPER_KEYWORDS = ['小辣椒', '萝卜头', '胡椒', 'carrot', 'pepper', 'david revoy'];

async function pepperIndex() {
  const html = await fetchText(PEPPER + '/cn/webcomics/peppercarrot.html');
  const episodes = [...html.matchAll(/href="\/cn\/webcomic\/(ep[0-9]{2}_[A-Za-z0-9-]+)\.html"[^>]*>([^<]*)</g)]
    .map(match => ({ name: match[1], title: match[2].trim() }));
  return episodes;
}

async function searchPepper(query) {
  const text = String(query || '').toLowerCase();
  if (!PEPPER_KEYWORDS.some(key => text.includes(key))) return { items: [], hasMore: false };
  const episodes = await pepperIndex();
  return {
    items: [{
      externalId: 'peppercarrot',
      title: '小辣椒与萝卜头',
      author: 'David Revoy',
      summary: 'David Revoy 创作的自由授权网络漫画，中文章节由社区翻译。',
      cover: PEPPER + '/data/opengraph_img/webcomics--peppercarrot__html.jpg',
      url: PEPPER + '/cn/webcomics/peppercarrot.html',
      sourceName: 'Pepper&Carrot',
      detail: { chapterCount: episodes.length },
    }],
    hasMore: false,
  };
}

async function pepperChapters(entry) {
  if (entry.externalId !== 'peppercarrot') throw new SourceError('该条目不属于此来源', 'SOURCE_MISMATCH');
  const episodes = await pepperIndex();
  return episodes.map((episode, index) => ({
    id: episode.name, title: episode.title || episode.name, number: index + 1, order: index,
  }));
}

async function pepperContent(entry, chapter) {
  if (entry.externalId !== 'peppercarrot') throw new SourceError('该条目不属于此来源', 'SOURCE_MISMATCH');
  const episodes = await pepperIndex();
  if (!episodes.some(episode => episode.name === chapter.id)) throw new SourceError('来源没有这一章', 'SOURCE_MISSING');
  const html = await fetchText(`${PEPPER}/cn/webcomic/${chapter.id}.html`);
  const prefix = `${PEPPER}/0_sources/${chapter.id}/low-res/cn_Pepper-and-Carrot_by-David-Revoy_`;
  const pages = [...html.matchAll(/<img[^>]+(?:data-)?src="([^"]+)"/g)]
    .map(match => match[1])
    .filter(url => url.startsWith(prefix))
    .map(url => ({ url }));
  return { type: 'images', pages, attribution: 'David Revoy · CC BY 4.0', licenseUrl: 'https://www.peppercarrot.com/en/license' };
}

/* ---------- 维基文库 ---------- */

const WIKISOURCE = 'https://zh.wikisource.org/w/api.php';

async function wikisourceSearch(query) {
  const url = new URL(WIKISOURCE);
  url.searchParams.set('action', 'query');
  url.searchParams.set('list', 'search');
  url.searchParams.set('srsearch', query);
  url.searchParams.set('srlimit', '10');
  url.searchParams.set('format', 'json');
  const data = await fetchJson(url.toString());
  return (data.query?.search || []).map(row => row.title);
}

async function wikisourceWork(title) {
  const url = new URL(WIKISOURCE);
  url.searchParams.set('action', 'parse');
  url.searchParams.set('page', title);
  url.searchParams.set('prop', 'text');
  url.searchParams.set('format', 'json');
  const data = await fetchJson(url.toString());
  const html = data.parse?.text?.['*'] || '';
  return { title: data.parse?.title || title, html };
}

function wikisourceSections(html, base) {
  const chapters = [];
  const seen = new Set();
  const pattern = new RegExp(`<a[^>]+title="(${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/[^"]+)"[^>]*>([^<]+)</a>`, 'g');
  for (const match of html.matchAll(pattern)) {
    const id = match[1], label = match[2].trim();
    if (seen.has(id) || /^(目录|目錄|上一|下一)/.test(label)) continue;
    seen.add(id);
    chapters.push({ id, title: label, number: chapters.length, order: chapters.length });
  }
  return chapters;
}

function stripHtml(html) {
  return html
    .replace(/<sup[^>]*class="reference"[^>]*>[\s\S]*?<\/sup>/g, '')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<\/p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .split('\n').map(line => line.trim()).filter(Boolean);
}

async function searchWikisource(query) {
  const titles = await wikisourceSearch(query);
  const items = [];
  for (const title of titles.slice(0, 10)) {
    items.push({
      externalId: title, title, author: '', summary: '',
      cover: '', url: 'https://zh.wikisource.org/wiki/' + encodeURIComponent(title.replaceAll(' ', '_')),
      sourceName: '维基文库',
    });
  }
  return { items, hasMore: false };
}

async function wikisourceChapters(entry) {
  const work = await wikisourceWork(entry.externalId);
  return wikisourceSections(work.html, work.title);
}

async function wikisourceContent(entry, chapter) {
  const work = await wikisourceWork(chapter.id);
  return { type: 'text', paragraphs: stripHtml(work.html) };
}

/* ---------- SF轻小说 ---------- */

const SFACG = 'https://book.sfacg.com';

async function searchSfacg(query) {
  const url = `https://search.sfacg.com/?q=${encodeURIComponent(query)}`;
  const html = await fetchText(url);
  const items = [];
  const pattern = /<a[^>]+href="(https?:\/\/book\.sfacg\.com\/Novel\/(\d+)\/)"[^>]*>([^<]{1,60})<\/a>/g;
  for (const match of html.matchAll(pattern)) {
    if (items.some(item => item.externalId === match[2])) continue;
    items.push({
      externalId: match[2], title: match[3].trim(), author: '', summary: '',
      cover: '', url: match[1], sourceName: 'SF轻小说',
    });
    if (items.length >= 20) break;
  }
  return { items, hasMore: false };
}

async function sfacgChapters(entry) {
  const html = await fetchText(`${SFACG}/Novel/${entry.externalId}/`);
  const chapters = [];
  const pattern = /<a[^>]+href="(\/Novel\/\d+\/Cate\/\d+\/)"[^>]*>([^<]{1,80})<\/a>/g;
  const seen = new Set();
  for (const match of html.matchAll(pattern)) {
    const path = match[1];
    if (seen.has(path)) continue;
    seen.add(path);
    chapters.push({ id: path, title: match[2].trim(), number: chapters.length, order: chapters.length });
  }
  return chapters;
}

async function sfacgContent(entry, chapter) {
  const html = await fetchText(SFACG + chapter.id);
  const paragraphs = stripHtml(html).filter(line => line.length > 0);
  return { type: 'text', paragraphs };
}

export { SourceError };
