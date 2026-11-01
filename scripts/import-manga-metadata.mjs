/* 将抓取的元数据入库：现有 100 部漫画/小说富集（仅封面+简介）+ 新条目扩展
   用法：node --env-file=.local-postgres/app.env scripts/import-manga-metadata.mjs [--dry]
   依赖：scripts/out/catalog.json、enrichment.json、covers/（由 fetch-manga-metadata.mjs 产出）
   幂等：按 id 覆盖；新条目数量由 catalog 内容决定。 */
import fs from 'node:fs';
import path from 'node:path';
import { db, writeMovie, rowToMovie } from '../backend/lib/db.mjs';

const root = path.resolve(import.meta.dirname, '..');
/* 确保 rowToMovie 不会把 poster 改写成带基址的 URL（写回需保持相对路径） */
delete process.env.PUBLIC_ASSET_BASE;
const outDir = path.join(root, 'scripts', 'out');
const coverDir = path.join(outDir, 'covers');
const assetsDir = path.join(root, 'dist', 'assets');
const dry = process.argv.includes('--dry');

const catalog = JSON.parse(fs.readFileSync(path.join(outDir, 'catalog.json'), 'utf8'));
const enrich = JSON.parse(fs.readFileSync(path.join(outDir, 'enrichment.json'), 'utf8')).comics;

/* ---------------- 词表（与 import-comics-novels.mjs / 前端筛选面板一致） ---------------- */
const GENRE_TAXONOMY = ['耽美', '恋爱', '校园', '霸总', '都市', '穿越', '古风', '玄幻', '奇幻', '科幻', '灵异', '动作', '悬疑', '冒险', '搞笑', '热血', '恐怖', '系统', '逆袭', '脑洞', '复仇', '真人', '其它'];
const AREA_MAP = { '中国': '大陆', '日本': '日韩', '韩国': '日韩' };
const GENRE_MAP = {
  '冒险': '冒险', '热血': '热血', '悬疑': '悬疑', '推理': '悬疑', '侦探': '悬疑', '罪案': '悬疑', '犯罪': '悬疑',
  '奇幻': '奇幻', '神话': '奇幻', '魔法': '奇幻', '哥特': '奇幻', '幻想': '奇幻',
  '科幻': '科幻', '赛博': '科幻', '硬核': '科幻', '反乌托邦': '科幻', '太空': '科幻',
  '恐怖': '恐怖', '惊悚': '恐怖',
  '搞笑': '搞笑', '喜剧': '搞笑', '日常': '搞笑', '荒诞': '脑洞', '无限流': '脑洞', '游戏': '脑洞',
  '恋爱': '恋爱', '言情': '恋爱', '少女': '恋爱',
  '校园': '校园', '青春': '校园',
  '玄幻': '玄幻', '异能': '玄幻', '超能力': '玄幻', '升级流': '玄幻', '玄学': '玄幻', '灵气复苏': '玄幻', '克苏鲁': '灵异', '灵异': '灵异', '末世': '灵异', '僵尸': '灵异',
  '动作': '动作', '军事': '动作', '战争': '动作', '格斗': '动作',
  '武侠': '古风', '历史': '古风', '宫廷': '古风', '宅斗': '古风', '仙侠': '古风', '乡土': '古风', '史诗': '古风', '权谋': '古风',
  '穿越': '穿越', '重生': '穿越',
  '都市': '都市', '现实': '都市', '娱乐圈': '都市', '商战': '都市', '职场': '都市', '社会': '都市',
  '复仇': '复仇', '逆袭': '逆袭', '系统': '系统',
  '美食': '其它', '运动': '热血', '竞技': '热血', '音乐': '其它', '艺术': '其它', '治愈': '其它', '家庭': '其它', '家族': '都市', '剧情': '其它', '励志': '其它', '文学': '其它', '救赎': '其它', '讽刺': '其它', '现实向': '都市', '长篇': '其它', '女性': '其它',
};
const NOVEL_TAXONOMY = ['玄幻', '仙侠', '武侠', '都市', '历史', '军事', '悬疑', '科幻', '游戏', '灵异', '言情', '古风', '奇幻', '现实', '其它'];
const NOVEL_GENRE_MAP = {
  '科幻': '科幻', '硬核': '科幻', '赛博': '科幻', '反乌托邦': '科幻',
  '玄幻': '玄幻', '异能': '玄幻', '升级流': '玄幻', '灵气复苏': '玄幻',
  '仙侠': '仙侠', '武侠': '武侠',
  '都市': '都市', '娱乐圈': '都市', '商战': '都市', '职场': '都市',
  '历史': '历史', '权谋': '历史', '宫廷': '历史', '政治': '历史', '战争': '军事', '军事': '军事',
  '悬疑': '悬疑', '推理': '悬疑', '侦探': '悬疑', '罪案': '悬疑', '犯罪': '悬疑',
  '游戏': '游戏', '无限流': '游戏',
  '灵异': '灵异', '克苏鲁': '灵异', '末世': '灵异', '惊悚': '灵异', '恐怖': '灵异',
  '言情': '言情', '恋爱': '言情', '女性': '言情',
  '古风': '古风', '宅斗': '古风', '乡土': '古风',
  '奇幻': '奇幻', '神话': '奇幻', '魔法': '奇幻',
  '现实': '现实', '文学': '现实', '家族': '现实', '救赎': '现实', '讽刺': '现实', '寓言': '现实', '励志': '现实', '青春': '现实',
  '美食': '其它', '音乐': '其它', '艺术': '其它', '治愈': '其它', '剧情': '其它', '短篇集': '其它', '体育': '其它',
};
/* AniList 英文题材 → 中文词 */
const AL_COMIC_GENRE = { Action: '动作', Adventure: '冒险', Comedy: '搞笑', Drama: '剧情', Fantasy: '奇幻', Horror: '恐怖', 'Mahou Shoujo': '魔法', Mecha: '科幻', Music: '音乐', Mystery: '悬疑', Psychological: '悬疑', Romance: '恋爱', Ecchi: '恋爱', 'Sci-Fi': '科幻', 'Slice of Life': '日常', Sports: '运动', Supernatural: '灵异', Thriller: '惊悚' };
const AL_NOVEL_GENRE = { Action: '玄幻', Adventure: '奇幻', Comedy: '剧情', Drama: '现实', Fantasy: '奇幻', Horror: '灵异', 'Mahou Shoujo': '奇幻', Mecha: '科幻', Music: '剧情', Mystery: '悬疑', Psychological: '悬疑', Romance: '言情', Ecchi: '言情', 'Sci-Fi': '科幻', 'Slice of Life': '现实', Sports: '剧情', Supernatural: '灵异', Thriller: '悬疑' };
function mapGenres(enGenres, kind) {
  const raw = (enGenres || []).map(g => (kind === 'comic' ? AL_COMIC_GENRE : AL_NOVEL_GENRE)[g]).filter(Boolean);
  const map = kind === 'comic' ? GENRE_MAP : NOVEL_GENRE_MAP;
  const tax = kind === 'comic' ? GENRE_TAXONOMY : NOVEL_TAXONOMY;
  const mapped = raw.map(g => map[g]).filter(Boolean);
  const uniq = [...new Set(mapped)].filter(g => tax.includes(g));
  return uniq.length ? uniq : ['其它'];
}

const moveCover = (src, id) => {
  const dst = path.join(assetsDir, `${id}-cover.jpg`);
  if (!fs.existsSync(src)) return null;
  fs.copyFileSync(src, dst);
  const old = path.join(assetsDir, `${id}-cover.svg`);
  if (fs.existsSync(old)) fs.unlinkSync(old);
  return `assets/${id}-cover.jpg`;
};

/* ---------------- 读取现有记录 ---------------- */
const existingComics = (await db.prepare('SELECT * FROM comics').all()).map(rowToMovie);
const existingNovels = (await db.prepare('SELECT * FROM novels').all()).map(rowToMovie);
console.log(`现有：漫画 ${existingComics.length} 部，小说 ${existingNovels.length} 部`);

const stats = { enriched: 0, keptBlurb: 0, newComics: 0, newNovels: 0, skipped: 0 };
const usedAnilistIds = new Set();

/* ---------------- 1. 现有漫画富集（仅封面+简介） ---------------- */
for (const row of existingComics) {
  const e = enrich[row.id];
  if (!e || (!e.md && !e.anilistId)) continue;
  const poster = moveCover(path.join(coverDir, `existing-${row.id}.jpg`), row.id);
  const alEntry = e.anilistId ? catalog.find(c => c.anilistId === e.anilistId) : null;
  if (alEntry) usedAnilistIds.add(alEntry.anilistId);
  const summary = e.md?.zhDesc || alEntry?.desc || '';
  if (!poster && !summary) { stats.keptBlurb++; continue; }
  stats.enriched++;
  if (dry) { console.log(`[dry] ${row.id} ${row.title} -> cover=${!!poster} summary=${(summary || row.summary).slice(0, 30)}…`); continue; }
  await writeMovie({
    ...row, poster: poster || row.poster, summary: summary || row.summary,
    summarySource: summary ? (e.md?.zhDesc ? 'mangadex' : 'anilist') : row.summarySource,
  }, { table: 'comics' });
}
console.log(`现有漫画富集：${stats.enriched} 部（无数据 ${stats.keptBlurb}）`);

/* ---------------- 2. 新漫画条目 ---------------- */
let seq = existingComics.length, ord = Math.max(0, ...existingComics.map(r => r.order ?? 0)) + 1;
const existingTitles = new Set(existingComics.map(r => r.title));
for (const e of catalog.filter(c => c.kind === 'comic')) {
  if (usedAnilistIds.has(e.anilistId)) continue;
  const zhTitle = e.md?.zhTitle || e.zhSyn || e.native || e.romaji;
  if (existingTitles.has(zhTitle) || existingTitles.has(e.md?.zhTitle || '')) { stats.skipped++; continue; }
  const id = `comic-${String(++seq).padStart(3, '0')}`;
  const poster = moveCover(path.join(coverDir, `anilist-${e.anilistId}.jpg`), id);
  if (!poster) { stats.skipped++; seq--; continue; }
  existingTitles.add(zhTitle);
  stats.newComics++;
  if (dry) { if (stats.newComics <= 5) console.log(`[dry] ${id} ${zhTitle} (${e.romaji}) ${e.country} ${e.year}`); continue; }
  await writeMovie({
    id, order: ord++, title: zhTitle, originalTitle: e.romaji || e.native, year: e.year,
    channel: 'comic', type: 'comic',
    genres: mapGenres(e.genres, 'comic'), countries: [AREA_MAP[e.country] || '其它'], language: e.language,
    director: e.author, runtime: 0,
    summary: e.md?.zhDesc || e.desc || '',
    source: 'anilist', sourceUrl: `https://anilist.co/manga/${e.anilistId}`,
    poster, backdrop: '', logo: '',
    rating: e.score || 7.0, origin: e.country,
    summarySource: e.md?.zhDesc ? 'mangadex' : 'anilist',
  }, { table: 'comics' });
}
console.log(`新漫画：${stats.newComics} 部（跳过 ${stats.skipped}）`);

/* ---------------- 3. 新小说条目（轻小说为主） ---------------- */
const novelTitles = new Set(existingNovels.map(r => r.title));
let nseq = existingNovels.length, nord = Math.max(0, ...existingNovels.map(r => r.order ?? 0)) + 1;
let nskipped = 0;
for (const e of catalog.filter(c => c.kind === 'novel')) {
  const zhTitle = e.zhSyn || e.native || e.romaji;
  if (novelTitles.has(zhTitle)) { nskipped++; continue; }
  const id = `novel-${String(++nseq).padStart(3, '0')}`;
  const poster = moveCover(path.join(coverDir, `anilist-${e.anilistId}.jpg`), id);
  if (!poster) { nskipped++; nseq--; continue; }
  novelTitles.add(zhTitle);
  stats.newNovels++;
  if (dry) { if (stats.newNovels <= 5) console.log(`[dry] ${id} ${zhTitle} (${e.romaji}) ${e.year}`); continue; }
  await writeMovie({
    id, order: nord++, title: zhTitle, originalTitle: e.romaji || e.native, year: e.year,
    channel: 'novel', type: 'novel',
    genres: mapGenres(e.genres, 'novel'), countries: [AREA_MAP[e.country] || '其它'], language: e.language,
    director: e.author, runtime: 0,
    summary: e.desc || '',
    source: 'anilist', sourceUrl: `https://anilist.co/manga/${e.anilistId}`,
    poster, backdrop: '', logo: '',
    rating: e.score || 7.0, origin: e.country,
    summarySource: 'anilist',
  }, { table: 'novels' });
}
console.log(`新小说：${stats.newNovels} 部（跳过 ${nskipped}）`);

if (!dry) {
  await db.prepare("SELECT publish_catalog_change('{\"kind\":\"all\"}')").get();
  await db.close();
  console.log('完成。');
} else {
  await db.close();
  console.log('[dry] 未写入。');
}
