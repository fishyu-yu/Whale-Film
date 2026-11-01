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
export function createComicCategories({ listSources, loadCategories, now = Date.now, ttl = 30 * 60 * 1000, failureTtl = 60 * 1000 } = {}) {
  /* 按源分开缓存：只看一个源的分类就只等它自己，不必先把全部源抓一遍；
     全部源里挂掉的那几个也不会再拖住首屏。 */
  const store = new Map();
  const pending = new Map();
  let generation = 0;

  function clear() { generation++; store.clear(); pending.clear(); }

  const stampOf = record => record.updatedAt || 0;
  const entryOf = record => {
    const entry = store.get(record.id);
    return entry && entry.stamp === stampOf(record) && entry.expires > now() ? entry : null;
  };

  function load(record) {
    if (pending.has(record.id)) return pending.get(record.id);
    const version = generation;
    const promise = (async () => {
      try {
        const raw = await loadCategories(record);
        if (version !== generation) return;
        const list = Array.isArray(raw) ? raw : [];
        store.set(record.id, { stamp: stampOf(record), expires: now() + ttl, raw: list, items: list.filter(isComicGenreCategory), error: '' });
      } catch {
        if (version !== generation) return;
        store.set(record.id, { stamp: stampOf(record), expires: now() + failureTtl, raw: [], items: [], error: '分类暂不可用' });
      } finally { pending.delete(record.id); }
    })();
    pending.set(record.id, promise);
    return promise;
  }

  /* wait=0 表示必须全部读完（构建货架要完整）；wait>0 是等待上限，超时先用已有结果。 */
  async function collect(records, { wait = 0 } = {}) {
    const stale = records.filter(record => !entryOf(record));
    if (stale.length) {
      const loads = stale.map(load);
      if (wait > 0) {
        let timer;
        await Promise.race([Promise.all(loads), new Promise(resolve => { timer = setTimeout(resolve, wait); timer.unref?.(); })]);
        clearTimeout(timer);
      } else await Promise.all(loads);
    }
    const items = new Map(), bySource = {}, rawBySource = {}, errors = [], ready = [];
    for (const record of records) {
      const entry = entryOf(record);
      /* ready：已经读过分类的源（哪怕读失败）。没读到的源由调用方决定是先按推荐参与还是等。 */
      if (entry) ready.push(record.id);
      bySource[record.id] = entry ? entry.items : [];
      rawBySource[record.id] = entry ? entry.raw : [];
      if (entry?.error) errors.push(`${record.name}：${entry.error}`);
      for (const category of bySource[record.id]) {
        const name = String(category.name || '').trim();
        if (!name) continue;
        if (!items.has(name)) items.set(name, { id: name, name, sources: [] });
        const item = items.get(name);
        if (!item.sources.includes(record.id)) item.sources.push(record.id);
      }
    }
    return { items: [...items.values()], errors, bySource, rawBySource, ready, loading: pending.size };
  }

  const enabled = async () => (await listSources()).filter(source => source.enabled !== false);

  async function get({ wait = 0 } = {}) { return collect(await enabled(), { wait }); }

  /* 只关心指定源的分类（例如浏览某个源的全部作品）。 */
  async function getFor(ids, { wait = 1200 } = {}) {
    const wanted = new Set((Array.isArray(ids) ? ids : []).filter(Boolean));
    const records = (await enabled()).filter(source => !wanted.size || wanted.has(source.id));
    return collect(records, { wait });
  }

  return { get, getFor, clear };
}
