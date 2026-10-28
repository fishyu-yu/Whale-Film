/* 从 iTunes 公开搜索接口导入专辑元数据，填充音乐频道。
   用法：node --env-file=.local-postgres/app.env scripts/import-music.mjs
   幂等：按 collectionId 覆盖写入。 */
import { writeMovie } from '../dist/lib/db.mjs';

const GROUPS = [
  { language: '华语', country: '华语', terms: ['五月天', '邓紫棋', '陈奕迅', '林俊杰', '李荣浩', '薛之谦', '王菲', '毛不易', '周深', '张学友'] },
  { language: '英语', country: '欧美', terms: ['Taylor Swift', 'Ed Sheeran', 'Adele', 'Coldplay', 'Billie Eilish', 'The Weeknd', 'Dua Lipa', 'Bruno Mars', 'Radiohead', 'Daft Punk'] },
  { language: '日语', country: '日本', terms: ['YOASOBI', '米津玄師', '宇多田ヒカル', 'King Gnu', 'Official髭男dism'] },
  { language: '韩语', country: '韩国', terms: ['BTS', 'BLACKPINK', 'IU', 'NewJeans', 'SEVENTEEN'] },
  { language: '', country: '欧美', terms: ['jazz classics', 'classical piano', 'rock anthems', 'electronic ambient'] },
];

const GENRE = {
  Pop: '流行', Rock: '摇滚', Alternative: '另类', 'Hip-Hop/Rap': '说唱', 'R&B/Soul': 'R&B', Jazz: '爵士',
  Classical: '古典', Electronic: '电子', Folk: '民谣', Metal: '金属', Blues: '蓝调', Country: '乡村',
  Soundtrack: '原声', Dance: '舞曲', 'Singer/Songwriter': '唱作', Anime: '动漫', World: '世界音乐',
  Vocal: '人声', 'Easy Listening': '轻音乐', 'New Age': '新世纪', Reggae: '雷鬼', Latin: '拉丁',
  /* iTunes 实际返回的地区性子流派，统一归到中文曲风，保证与前台筛选词一致 */
  Mandopop: '流行', Cantopop: '流行', 'Chinese Rock': '摇滚', 'Chinese Pop': '流行', 'Tai-Pop': '流行',
  'J-Pop': '流行', 'K-Pop': '流行', 'Anime': '动漫', 'Video Game': '游戏', 'TV Soundtrack': '原声',
  'Indie Rock': '摇滚', 'Indie Pop': '流行', 'Hard Rock': '摇滚', 'Pop Rock': '流行', 'Rock/Pop': '流行',
  'Alternative Rock': '另类', 'Electronica': '电子', House: '电子', Techno: '电子', Ambient: '电子',
  'Dance Pop': '舞曲', 'Teen Pop': '流行', 'Adult Contemporary': '流行', 'Contemporary R&B': 'R&B',
  'Hip-Hop': '说唱', Rap: '说唱', 'R&B': 'R&B', Soul: 'R&B', 'Folk Rock': '民谣', Instrumental: '轻音乐',
  Piano: '古典', Opera: '古典', Choral: '古典', Symphony: '古典', 'Hardcore': '摇滚', 'Punk': '摇滚',
  'Indie': '另类', 'Trip-Hop': '电子', 'Drum & Bass': '电子', 'Dubstep': '电子', 'Trance': '电子',
};

const fetchJson = async url => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
};

const seen = new Set();
let written = 0, order = 0;
for (const group of GROUPS) {
  for (const term of group.terms) {
    const url = 'https://itunes.apple.com/search?' + new URLSearchParams({
      term, entity: 'album', limit: '25', country: 'us', media: 'music',
    });
    let data;
    try { data = await fetchJson(url); }
    catch (error) { console.warn('[跳过]', term, error.message); continue; }
    const rows = data.results || [];
    if (!rows.length) { console.log('[空]', term); continue; }
    let added = 0;
    for (const row of rows) {
      const externalId = String(row.collectionId || '');
      if (!externalId || seen.has(externalId)) continue;
      const poster = String(row.artworkUrl100 || '').replace('100x100bb', '600x600bb');
      if (!poster) continue;
      seen.add(externalId);
      const year = Number(String(row.releaseDate || '').slice(0, 4)) || undefined;
      const genre = GENRE[row.primaryGenreName] || row.primaryGenreName || '其它';
      const movie = {
        id: 'music:' + externalId,
        order: order,
        title: String(row.collectionName || '').slice(0, 120),
        originalTitle: String(row.collectionName || '').slice(0, 120),
        year,
        channel: 'music',
        type: 'music',
        genres: [genre],
        countries: [group.country],
        language: group.language,
        director: String(row.artistName || '').slice(0, 80),
        runtime: 0,
        summary: [row.trackCount ? row.trackCount + ' 首曲目' : '', String(row.copyright || '').replace(/^℗\s*/, '')].filter(Boolean).join(' · ').slice(0, 300),
        source: '资料 / iTunes',
        sourceUrl: String(row.collectionViewUrl || ''),
        poster,
        album: String(row.collectionName || ''),
        artist: String(row.artistName || ''),
        trackCount: Number(row.trackCount || 0),
        rating: 0,
      };
      try { await writeMovie(movie); written++; order++; added++; }
      catch (error) { console.warn('[失败]', movie.title, error.message); }
    }
    console.log('[导入]', term, added, '张专辑');
  }
}
console.log('完成：写入', written, '张专辑');
