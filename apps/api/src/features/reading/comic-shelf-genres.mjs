/* 漫画题材货架的题材归类：只做纯函数，方便单独测试（不连数据库）。 */

/* 繁体题材名归一，避免「愛情 / 爱情」「校園 / 校园」被拆成两个货架。 */
const TRAD = '愛戀後宮園學戰爭歷術動劇偵醫藥時間異靈劍龍貓殺藝鬥長門風雲電腦緣謎驚廚館鄉鎮萬與為獸惡純韓國華語說讀繪畫輕競勵機懸險癒';
const SIMP = '爱恋后宫园学战争历术动剧侦医药时间异灵剑龙猫杀艺斗长门风云电脑缘谜惊厨馆乡镇万与为兽恶纯韩国华语说读绘画轻竞励机悬险愈';
const TRAD_MAP = new Map([...TRAD].map((char, index) => [char, SIMP[index]]));
/* 地区、状态、排行、编号一类不是题材，单靠源端过滤仍可能漏进来。 */
const NOT_GENRE = /^(?:其他|其它|全部|所有|更多|更多分类|TL|AA|R18|R15|C\d{2,4}|短篇|连载|連載|新作|完结|完結|已完结)$/i;

export const normalizeGenreName = name => [...String(name || '').trim().toLowerCase().replace(/\s+/g, '')]
  .map(char => TRAD_MAP.get(char) || char).join('');

/* 浏览匹配用的归一键：在 normalizeGenreName 之上再去掉开头的 # 等符号，
   让「爱情 / 愛情 / #爱情」在筛选与浏览时命中同一个题材。 */
export const comicGenreMatchKey = name => normalizeGenreName(name).replace(/^[^\p{L}\p{N}]+/u, '');

/* 把各源分类并成题材组：同名或繁简同义的合并，别名保留给抓取时兜底。
   排序按「有多少个源提供这个题材」降序，保证首页货架顺序稳定且跨源通用。 */
export function clusterShelfGenres(items) {
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const name = String(item?.name || '').trim();
    if (!name || NOT_GENRE.test(name)) continue;
    const key = normalizeGenreName(name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { key, names: new Map(), sources: new Set() });
    const group = groups.get(key);
    const known = group.names.get(name) || { name, sources: 0 };
    known.sources += 1;
    group.names.set(name, known);
    for (const id of item.sources || []) group.sources.add(id);
  }
  return [...groups.values()].map(group => {
    const names = [...group.names.values()].sort((a, b) => b.sources - a.sources || a.name.localeCompare(b.name, 'zh-CN'));
    return {
      key: group.key,
      genre: names[0].name,
      name: names[0].name,
      aliases: names.map(item => item.name),
      sourceCount: group.sources.size,
    };
  }).sort((a, b) => b.sourceCount - a.sourceCount || b.aliases.length - a.aliases.length || a.name.localeCompare(b.name, 'zh-CN'));
}

/* 每周构建锚点：本周一 04:00（已经过去的那个也算）。 */
export function weekBuildAnchor(reference, { weekday = 1, hour = 4 } = {}) {
  const date = new Date(reference);
  date.setHours(hour, 0, 0, 0);
  date.setDate(date.getDate() - (date.getDay() - weekday + 7) % 7);
  return date.getTime();
}

/* 下一次构建时间：本周锚点还没到就用它，否则顺延一周。 */
export function nextWeekBuild(reference, options) {
  const anchor = weekBuildAnchor(reference, options);
  return anchor > reference ? anchor : anchor + 7 * 24 * 60 * 60 * 1000;
}

/* 把「源 × 题材」摊平成抓取计划：题材并集只用来定显示名和顺序，
   实际抓取必须用各源自己的分类名（同一个题材在不同源可能写作「爱情 / 愛情」）。 */
export function planSourceTasks(genres, bySource) {
  const index = new Map((Array.isArray(genres) ? genres : []).map((genre, position) => [genre.key, position]));
  const tasks = [];
  for (const [sourceId, list] of Object.entries(bySource || {})) {
    const picked = new Map();
    for (const category of Array.isArray(list) ? list : []) {
      const name = String(category?.name || '').trim();
      if (!name) continue;
      const position = index.get(normalizeGenreName(name));
      /* 同一个源里「爱情」「愛情」会归到同一组，只抓第一个。 */
      if (position === undefined || picked.has(position)) continue;
      picked.set(position, { genre: genres[position].genre, name, ord: position });
    }
    if (picked.size) tasks.push({ sourceId, picks: [...picked.values()] });
  }
  return tasks;
}
