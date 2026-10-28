/* 漫画/小说元数据抓取管线（AniList 主结构 + MangaDex 中文补充）
   用法：node scripts/fetch-manga-metadata.mjs [--probe]
   - 需在设置了 HTTPS_PROXY 的 shell 中运行（curl 走系统代理，当前 127.0.0.1:50826）
   - --probe 只拉每类第 1 页做连通性验证
   - 产物：scripts/out/catalog.json（新条目）、enrichment.json（现有条目富集）、covers/*.jpg
   - MangaDex 查询结果缓存在 out/md-cache.json，重跑不重复请求 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'scripts', 'out');
const coverDir = path.join(outDir, 'covers');
fs.mkdirSync(coverDir, { recursive: true });

const probe = process.argv.includes('--probe');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ---------------- curl 封装（走环境代理） ---------------- */
function curl(args, { timeout = 60000 } = {}) {
  return execFileSync('curl', ['-s', '-m', '40', ...args], { encoding: 'buffer', timeout, maxBuffer: 64 * 1024 * 1024 });
}
function curlJSON(args) {
  for (let i = 0; i < 3; i++) {
    try {
      const buf = curl(args);
      const s = buf.toString('utf8').trim();
      if (!s) throw new Error('empty response');
      return JSON.parse(s);
    } catch (e) {
      if (i === 2) throw e;
      log(`  retry ${i + 1}: ${e.message}`);
      sleep(1500 + i * 2000);
    }
  }
}
function anilistQuery(query, variables) {
  const body = JSON.stringify({ query, variables });
  const j = curlJSON(['https://graphql.anilist.co', '-H', 'Content-Type: application/json', '--data', body]);
  if (j.errors) throw new Error('AniList error: ' + JSON.stringify(j.errors[0]));
  return j.data;
}
function mdGet(url, params) {
  const args = ['-G', url];
  for (const [k, v] of params) args.push('--data-urlencode', `${k}=${v}`);
  return curlJSON(args);
}
function download(url, file) {
  for (let i = 0; i < 3; i++) {
    try {
      curl([url, '-o', file]);
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      if (size < 3000) throw new Error(`bad size ${size}`);
      return true;
    } catch (e) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      if (i === 2) { log(`  cover FAILED ${url}: ${e.message}`); return false; }
      sleep(1000 + i * 2000);
    }
  }
}

/* ---------------- 描述清洗 ---------------- */
function cleanDesc(s) {
  if (!s) return '';
  return s
    .replace(/~!|!~/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\(Source:[^)]*\)/gi, '')
    .replace(/\(Written by[^)]*\)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}
const trimDesc = (s, n) => (s || '').length > n ? s.slice(0, n) : (s || '');

/* ---------------- AniList 分页拉取 ---------------- */
const MEDIA_FIELDS = `
  id
  title{ native romaji english }
  synonyms
  description(asHtml:false)
  genres
  status
  startDate{ year }
  averageScore
  popularity
  countryOfOrigin
  coverImage{ extraLarge }
  staff(perPage:4){ edges{ role node{ name{ full } } } }`;

async function pullCountry(kind, country, pages, perPage, formatArg) {
  const items = [];
  for (let p = 1; p <= pages; p++) {
    const vars = formatArg
      ? { page: p, perPage, country }
      : { page: p, perPage, country };
    const fmt = kind === 'novel' ? 'format_in:[NOVEL]' : 'format_not_in:[NOVEL,ONE_SHOT]';
    const q = `query($page:Int,$perPage:Int,$country:CountryCode){
      Page(page:$page,perPage:$perPage){
        pageInfo{ hasNextPage }
        media(type:MANGA, countryOfOrigin:$country, sort:POPULARITY_DESC, isAdult:false, ${fmt}){ ${MEDIA_FIELDS} }
      }
    }`;
    const d = await anilistQuery(q, vars);
    const media = d.Page.media.filter(m => m.coverImage?.extraLarge && m.title?.romaji);
    items.push(...media);
    log(`AniList ${country} ${kind} page ${p}: +${media.length} (total ${items.length})`);
    if (!d.Page.pageInfo.hasNextPage) break;
    await sleep(700);
  }
  return items;
}

/* ---------------- MangaDex 中文查询（带缓存） ---------------- */
const mdCacheFile = path.join(outDir, 'md-cache.json');
const mdCache = fs.existsSync(mdCacheFile) ? JSON.parse(fs.readFileSync(mdCacheFile, 'utf8')) : {};
const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, '');

function mdSearch(query) {
  if (mdCache[query] !== undefined) return mdCache[query];
  let result = null;
  try {
    const j = mdGet('https://api.mangadex.org/manga', [
      ['title', query], ['limit', 5],
      ['contentRating[]', 'safe'], ['contentRating[]', 'suggestive'],
      ['order[relevance]', 'desc'],
    ]);
    const list = j.data || [];
    if (list.length) {
      const cand = list[0];
      const alts = [];
      for (const t of cand.attributes.altTitles) alts.push(...Object.values(t));
      const allTitles = [Object.values(cand.attributes.title)[0], ...alts];
      const matched = allTitles.some(t => norm(t) === norm(query));
      if (matched) {
        const pickZh = obj => obj['zh-cn'] || obj['zh-Hans'] || obj['zh'] || null;
        const zhAlt = cand.attributes.altTitles.find(t => pickZh(t));
        result = {
          id: cand.id,
          zhTitle: zhAlt ? pickZh(zhAlt) : null,
          zhDesc: trimDesc(cleanDesc(pickZh(cand.attributes.description) || ''), 400) || null,
          canonical: Object.values(cand.attributes.title)[0],
          titles: allTitles,
        };
      }
    }
  } catch (e) { log(`  mdSearch "${query}" error: ${e.message}`); }
  mdCache[query] = result;
  return result;
}
function saveMdCache() { fs.writeFileSync(mdCacheFile, JSON.stringify(mdCache, null, 1)); }

/* ---------------- 现有片单提取（来自 import-comics-novels.mjs） ---------------- */
function extractExisting(marker) {
  const src = fs.readFileSync(path.join(root, 'scripts', 'import-comics-novels.mjs'), 'utf8');
  const seg = src.split(marker)[1]?.split('\n];')[0] || '';
  return [...seg.matchAll(/^\s*\['([^']+)',/gm)].map(m => m[1]);
}
const existingComics = extractExisting('const COMICS = [');
const existingNovels = extractExisting('const NOVELS = [');
log(`现有片单：漫画 ${existingComics.length} 部，小说 ${existingNovels.length} 部`);

/* ---------------- 主流程 ---------------- */
const cfg = probe
  ? { JP: 1, KR: 1, CN: 1, NOVEL: 1, novelPP: 10 }
  : { JP: 5, KR: 2, CN: 2, NOVEL: 3, novelPP: 40 };

const jp = await pullCountry('comic', 'JP', cfg.JP, 50);
await sleep(700);
const kr = await pullCountry('comic', 'KR', cfg.KR, 50);
await sleep(700);
const cn = await pullCountry('comic', 'CN', cfg.CN, 50);
await sleep(700);
const novels = await pullCountry('novel', 'JP', cfg.NOVEL, cfg.novelPP);

const COUNTRY = { JP: ['日本', '日语'], KR: ['韩国', '韩语'], CN: ['中国', '中文'] };
function toEntry(m, kind) {
  const author = m.staff.edges.find(e => /Story|Art/i.test(e.role))?.node.name.full
    || m.staff.edges[0]?.node.name.full || '';
  const [country, language] = COUNTRY[m.countryOfOrigin] || COUNTRY.JP;
  const zhSyn = (m.synonyms || []).find(s => /[\u4e00-\u9fff]/.test(s) && !/[\u3040-\u30ff\uac00-\ud7af]/.test(s)) || null;
  return {
    kind, anilistId: m.id,
    native: m.title.native || m.title.romaji,
    romaji: m.title.romaji, english: m.title.english || '',
    zhSyn,
    desc: trimDesc(cleanDesc(m.description), 600),
    genres: m.genres, year: m.startDate?.year || null,
    author, status: m.status,
    score: m.averageScore ? Math.round(m.averageScore) / 10 : null,
    popularity: m.popularity, country, language,
    cover: m.coverImage.extraLarge,
    md: null,
  };
}
const catalog = [...jp, ...kr, ...cn].map(m => toEntry(m, 'comic'));
catalog.push(...novels.map(m => toEntry(m, 'novel')));
const seen = new Set();
const deduped = catalog.filter(e => {
  const k = norm(e.romaji) + '|' + norm(e.native);
  if (seen.has(k) || !e.year) return false;
  seen.add(k);
  return true;
});
log(`AniList 目录去重后：${deduped.filter(e => e.kind === 'comic').length} 漫画 / ${deduped.filter(e => e.kind === 'novel').length} 小说`);

/* MangaDex 中文补充（漫画新条目） */
let done = 0;
const comics = deduped.filter(e => e.kind === 'comic');
for (const e of comics) {
  e.md = mdSearch(e.romaji || e.native);
  if (++done % 50 === 0) { saveMdCache(); log(`MangaDex 进度 ${done}/${comics.length}`); }
  await sleep(260);
}
saveMdCache();
log(`MangaDex 中文命中：标题 ${comics.filter(e => e.md?.zhTitle).length} / 简介 ${comics.filter(e => e.md?.zhDesc).length}`);

/* 现有 100 部漫画的富集映射 */
const enrichment = {};
let eIdx = 0;
for (const title of existingComics) {
  const md = mdSearch(title);
  let anilistId = null;
  if (md) {
    const hit = comics.find(e => e.md && norm(e.md.canonical) === norm(md.canonical)
      || e.md && e.md.titles.some(t => md.titles.includes(t)));
    if (hit) anilistId = hit.anilistId;
  }
  enrichment[title] = { md, anilistId };
  if (++eIdx % 25 === 0) { saveMdCache(); log(`富集进度 ${eIdx}/${existingComics.length}`); }
  await sleep(260);
}
saveMdCache();
log(`现有漫画富集映射：MangaDex 命中 ${Object.values(enrichment).filter(v => v.md).length}，AniList 桥接 ${Object.values(enrichment).filter(v => v.anilistId).length}`);

/* 封面下载（新条目 → covers/anilist-{id}.jpg） */
const coverJobs = deduped.map(e => [e.cover, `anilist-${e.anilistId}.jpg`]);
/* 现有条目：优先 AniList 封面（若桥接成功），否则 MangaDex */
for (const [title, v] of Object.entries(enrichment)) {
  if (!v.anilistId && !v.md) continue;
  const existingId = 'comic-' + String(existingComics.indexOf(title) + 1).padStart(3, '0');
  if (v.anilistId) coverJobs.push([deduped.find(e => e.anilistId === v.anilistId).cover, `existing-${existingId}.jpg`]);
  else {
    const j = mdGet('https://api.mangadex.org/manga/' + v.md.id, [['includes[]', 'cover_art']]);
    const f = j.data.relationships.find(r => r.type === 'cover_art')?.attributes?.fileName;
    if (f) coverJobs.push([`https://uploads.mangadex.org/covers/${v.md.id}/${f}.512.jpg`, `existing-${existingId}.jpg`]);
  }
}
let ok = 0, fail = 0;
for (const [url, name] of coverJobs) {
  const file = path.join(coverDir, name);
  if (fs.existsSync(file) && fs.statSync(file).size > 3000) { ok++; continue; }
  if (await download(url, file)) ok++; else fail++;
  await sleep(150);
}
log(`封面下载：成功 ${ok}，失败 ${fail}`);

fs.writeFileSync(path.join(outDir, 'catalog.json'), JSON.stringify(deduped, null, 1));
fs.writeFileSync(path.join(outDir, 'enrichment.json'), JSON.stringify({
  comics: Object.fromEntries(Object.entries(enrichment).map(([t, v]) => [
    'comic-' + String(existingComics.indexOf(t) + 1).padStart(3, '0'), v])),
}, null, 1));
log(`完成。目录 ${deduped.length} 条已写入 scripts/out/catalog.json`);
