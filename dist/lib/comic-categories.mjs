const genreKeys = /^(genres?|tags?|themes?|类型|類型|题材|題材|标签|標籤|分类|分類)$/i;
const valuesOf = value => Array.isArray(value) ? value.flatMap(valuesOf) : typeof value === 'string' ? value.split(/[,，、|]/) : [];
const statusTag = /^(连载(?:中)?|連載(?:中)?|已?完结|已?完結|已?完成|更新中|暂停|暫停|停更|休刊|已取消|ongoing|completed|complete|finished|hiatus|cancelled|canceled)$/i;
const genreDimension = /^(genres?|themes?|tags?|分类|分類|题材|題材|类型|類型|主题|主題|标签|標籤)$/i;
const nonGenreName = /^(?:全部|所有|不限|all|(?:日|周|週|月|总|總)?排行(?:榜)?|(?:日|周|週|月|总|總)榜|(?:星期|周|週)[一二三四五六日天]|monday|tuesday|wednesday|thursday|friday|saturday|sunday|(?:最近|最新)?更新|热门漫画|熱門漫畫|热门|熱門|人气|人氣|最新|推荐|推薦|新感覺推薦|新感觉推荐|活动|活動|国漫|國漫|日漫|韩漫|韓漫|欧美|歐美|日本|韩国|韓國|中国|中國|地区|地區|长条|長條|四格|彩色|黑白|高清单行|高清單行|画集|畫集|C\d{2,4})$/i;
// A source's category navigation may also contain schedules, rankings or collections.
// Only explicit topic groups (or ungrouped legacy topic records) enter the genre union.
export function isComicGenreCategory(category) {
  const name = String(category?.name || '').trim();
  const dimension = String(category?.dimension || '').trim();
  return !!name && (!dimension || genreDimension.test(dimension)) && !nonGenreName.test(name) && !statusTag.test(name);
}
export function comicGenres(comic) {
  const values = [...valuesOf(comic?.genres), ...valuesOf(comic?.genre)];
  const tags = comic?.tags;
  if (Array.isArray(tags) || typeof tags === 'string') values.push(...valuesOf(tags));
  else if (tags && typeof tags === 'object') for (const [key, value] of Object.entries(tags)) if (genreKeys.test(key)) values.push(...valuesOf(value));
  return [...new Set(values.filter(value => typeof value === 'string').map(value => value.trim()).filter(value => value && !statusTag.test(value) && !nonGenreName.test(value)))];
}
export const optionValue = option => String(option ?? '').split('-')[0];
export function optionDefaults(groups, category) {
  return (Array.isArray(groups) ? groups : []).filter(group => (!Array.isArray(group.showWhen) || group.showWhen.includes(category))
    && (!Array.isArray(group.notShowWhen) || !group.notShowWhen.includes(category)))
    .map(group => group.default ?? optionValue(group.options?.[0]));
}
export function createComicCategories({ listSources, loadCategories, now = Date.now, ttl = 5 * 60 * 1000 } = {}) {
  let cached = null, pending = null, generation = 0;
  function clear() { generation++; cached = null; pending = null; }
  async function get() {
    const records = (await listSources()).filter(source => source.enabled !== false);
    const fingerprint = JSON.stringify(records);
    if (cached?.fingerprint === fingerprint && cached.expires > now()) return structuredClone(cached.result);
    if (pending?.fingerprint === fingerprint) return structuredClone(await pending.promise);
    const version = generation;
    const promise = (async () => {
      const items = new Map(), bySource = {}, errors = [];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(4, records.length) }, async () => {
        while (next < records.length) {
          const source = records[next++];
          try {
            const result = await loadCategories(source);
            bySource[source.id] = result.filter(isComicGenreCategory);
            if (result.errors?.length) errors.push(`${source.name}：部分动态分类暂不可用`);
          }
          catch { bySource[source.id] = []; errors.push(`${source.name}：分类暂不可用`); }
        }
      }));
      for (const source of records) for (const category of bySource[source.id]) {
        const name = String(category.name || '').trim();
        if (!name) continue;
        if (!items.has(name)) items.set(name, { id: name, name, sources: [] });
        const item = items.get(name);
        if (!item.sources.includes(source.id)) item.sources.push(source.id);
      }
      const result = { items: [...items.values()], errors, bySource };
      if (version === generation) cached = { fingerprint, expires: now() + ttl, result };
      return result;
    })();
    pending = { fingerprint, promise };
    try { return structuredClone(await promise); }
    finally { if (pending?.promise === promise) pending = null; }
  }
  return { get, clear };
}
