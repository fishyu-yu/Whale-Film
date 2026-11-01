import test from 'node:test';
import assert from 'node:assert/strict';
import { createVeneraRuntime } from '../backend/lib/venera-runtime.mjs';
import { createComicCategories, comicGenres, isComicGenreCategory } from '../backend/lib/comic-categories.mjs';
import { createComicBrowsePages } from '../backend/lib/comic-browse-pages.mjs';
import fs from 'node:fs/promises';

let sequence = 0;
async function fixture(extra = '') {
  return createVeneraRuntime({ id: `category-test-${++sequence}`, config: { script: `class CategoryFixture extends ComicSource {
    calls = [];
    category = { parts: [
      { type: 'fixed', name: '主题', itemType: 'category', categories: ['冒险', '排行'], categoryParams: ['native-adventure', 'rank'] },
      { type: 'dynamic', name: '动态', loader: async () => [
        { label: '科幻', target: { action: 'category', keyword: 'original-scifi', param: 'sf' } },
        { label: '奇幻', target: { page: 'category', attributes: { category: 'original-fantasy', param: null } } },
        { label: '不是分类', target: { action: 'search', keyword: '忽略' } }
      ] }
    ] };
    categoryComics = {
      optionList: [
        { options: ['recent-最新', 'popular-热门'], default: 'popular', notShowWhen: ['排行'] },
        { options: ['day-日榜', 'week-周榜'], showWhen: ['排行'] }
      ],
      load: async (category, param, options, page) => {
        this.calls.push([category, param, options, page]);
        return { comics: [{ id: String(page), tags: ['冒险'] }], maxPage: 2 };
      }
    };
    search = { load: async (q, options, page) => ({ comics: [
      { id: 'yes', tags: { 类型: ['冒险'], 作者: ['作者甲'] } },
      { id: 'no', tags: ['科幻'] }, { id: 'unknown' }
    ] }) };
    comic = { loadInfo: async () => ({ calls: this.calls }) };
    ${extra}
  }` } });
}

test('静态动态分类保持原始 category/param，应用可见选项默认值', async () => {
  const runtime = await fixture();
  const categories = await runtime.categories();
  assert.deepEqual(categories.map(item => item.name), ['冒险', '排行', '科幻', '奇幻']);
  assert.equal(categories[2].category, 'original-scifi');
  assert.equal(categories[2].param, 'sf');
  await runtime.category(categories[0]);
  await runtime.category(categories[1]);
  assert.deepEqual((await runtime.loadInfo('calls')).calls, [
    ['冒险', 'native-adventure', ['popular'], 1], ['排行', 'rank', ['day'], 1]
  ]);
});

test('题材选项展开可筛选项且不破坏排序默认值', async () => {
  const runtime = await fixture(`categoryComics = {
    optionList: [{ label: '分類', options: ['-全部', '2-劇情', '6-愛情'] }, { options: ['read-人氣', 'buy-销量'] }],
    load: async (category, param, options, page) => { this.calls.push([category, param, options, page]); return { comics: [], maxPage: 1 }; }
  };`);
  const category = (await runtime.categories()).find(item => item.name === '劇情');
  await runtime.category(category);
  assert.deepEqual((await runtime.loadInfo('calls')).calls[0], ['冒险', 'native-adventure', ['2', 'read'], 1]);
});

test('动态 options 加载器只在无静态定义时调用', async () => {
  const runtime = await fixture(`categoryComics = {
    loadOptions: async (category, param) => [{ options: ['a-甲', 'b-乙'], default: 'b' }],
    load: async (category, param, options, page) => { this.calls.push(options); return { comics: [], maxPage: 1 }; }
  };`);
  await runtime.category((await runtime.categories())[0]);
  assert.deepEqual((await runtime.loadInfo('calls')).calls, [['b']]);
});

test('原生分类分页游标绑定分类、源及脚本，末页停止', async () => {
  const runtime = await fixture();
  const categories = await runtime.categories();
  const first = await runtime.category(categories[0]);
  assert.equal(first.hasMore, true);
  const second = await runtime.category(categories[0], { cursor: first.nextCursor });
  assert.equal(second.comics[0].id, '2');
  assert.equal(second.hasMore, false);
  await assert.rejects(runtime.category(categories[1], { cursor: first.nextCursor }), /游标/);
  await assert.rejects((await fixture()).category(categories[0], { cursor: first.nextCursor }), /游标/);
});

test('分类搜索不接纳缺标签作品且不读取详情', async () => {
  const runtime = await fixture();
  const result = await runtime.search('关键词', { genre: '冒险' });
  assert.deepEqual(result.comics.map(item => item.id), ['yes']);
  assert.equal(result.categoryFiltered, false);
  assert.deepEqual(comicGenres(result.comics[0]), ['冒险']);
  assert.deepEqual((await runtime.loadInfo('calls')).calls, []);
});

test('可用原生搜索题材选项优先且保留默认排序', async () => {
  const runtime = await fixture(`search = {
    optionList: [{ label: '题材', options: ['all-全部', 'adv-冒险'] }, { options: ['new-最新'], default: 'new' }],
    load: async (q, options, page) => { this.calls.push([q, options, page]); return { comics: [{ id: 'native' }] }; }
  };`);
  const result = await runtime.search('词', { genre: '冒险' });
  assert.equal(result.categoryFiltered, true);
  assert.equal(result.comics[0].id, 'native');
  assert.deepEqual((await runtime.loadInfo('calls')).calls, [['词', ['adv', 'new'], 1]]);
});

test('动态分组失败不丢静态分类，CCC 混合标签排除作者', async () => {
  const runtime = await fixture(`key = 'ccc';
    category = { parts: [
      { type: 'dynamic', loader: async () => { throw Error('失败'); } },
      { type: 'fixed', itemType: 'category', categories: ['冒险'], categoryParams: ['native'] }
    ] };
    categoryComics = { optionList: [{ label: '分類', options: ['2-冒险'] }], load: async () => ({ comics: [{ id: 'x', tags: ['作者甲', '冒险'] }], maxPage: 1 }) };
    search = { load: async () => ({ comics: [{ id: 'x', tags: ['作者甲', '冒险'] }] }) };
  `);
  const categories = await runtime.categories();
  assert.equal(categories[0].name, '冒险');
  assert.equal(categories.errors.length, 1);
  assert.deepEqual(comicGenres((await runtime.category(categories[0])).comics[0]), ['冒险']);
  assert.equal((await runtime.search('词', { genre: '作者甲' })).comics.length, 0);
});

test('genres 仅提取题材分组，不混作者状态地区', () => {
  assert.deepEqual(comicGenres({ tags: { author: ['作者'], artists: ['画师'], status: ['连载'], 地区: ['地区'], 类型: ['冒险'], themes: ['科幻'] } }), ['冒险', '科幻']);
});

test('扁平和分组标签逐项拆分逗号，排除明确状态并去重', () => {
  assert.deepEqual(comicGenres({ tags: ['连载中', '科幻'] }), ['科幻']);
  assert.deepEqual(comicGenres({ tags: ['已完结', '冒险,科幻,AA', ['科幻，奇幻', 'completed']] }), ['冒险', '科幻', 'AA', '奇幻']);
  assert.deepEqual(comicGenres({ genres: ['已完成,科幻'], tags: { 标签: ['連載中', '冒险,科幻'], 作者: ['作者'] } }), ['科幻', '冒险']);
});

test('同源同名多个绑定顺序分页，重复绑定不请求且会话作品去重', async () => {
  const runtime = await fixture(`categoryComics = { load: async (category, param, options, page) => {
    this.calls.push([param, page]);
    return { comics: [{ id: 'shared' }, { id: param + page }], maxPage: param === 'a' ? 2 : 1 };
  } };`);
  const bindings = ['a', 'a', 'b'].map(param => ({ name: '冒险', category: '冒险', param, options: [] }));
  const first = await runtime.category(bindings);
  assert.deepEqual((await runtime.loadInfo('calls')).calls, [['a', 1]]);
  await assert.rejects(runtime.category(bindings.slice(0, 1), { cursor: first.nextCursor }), /游标/);
  await assert.rejects(runtime.category(bindings, { cursor: first.nextCursor, genre: '其它' }), /游标/);
  const next = await runtime.category(bindings, { cursor: first.nextCursor });
  assert.equal(next.hasMore, true);
  const last = await runtime.category(bindings, { cursor: next.nextCursor });
  assert.equal(last.hasMore, false);
  assert.deepEqual((await runtime.loadInfo('calls')).calls, [['a', 1], ['a', 2], ['b', 1]]);
  const pages = createComicBrowsePages({
    listSources: async () => [{ id: 'one', category: bindings }],
    runSource: (source, options) => runtime.category(source.category, options),
    makeWork: (source, comic) => comic,
  });
  const ids = [];
  let cursor = null;
  do {
    const result = await pages.browse('', { genre: '冒险', pageSize: 2, cursor });
    ids.push(...result.items.map(item => item.id)); cursor = result.nextCursor;
  } while (cursor);
  assert.deepEqual(ids, ['shared', 'a1', 'a2', 'b1']);
});

test('前八空绑定仍读取第九有效绑定，不提前终止', async () => {
  const runtime = await fixture(`categoryComics = { load: async (category, param) => {
    this.calls.push(param); return { comics: param === '8' ? [{ id: 'valid' }] : [], maxPage: 1 };
  } };`);
  const bindings = Array.from({ length: 9 }, (_, i) => ({ name: '冒险', category: '冒险', param: String(i), options: [] }));
  const pages = createComicBrowsePages({
    listSources: async () => [{ id: 'one', category: bindings }],
    runSource: (source, options) => runtime.category(source.category, options), makeWork: (source, comic) => comic,
  });
  const result = await pages.browse('', { genre: '冒险' });
  assert.deepEqual(result.items.map(item => item.id), ['valid']);
  assert.deepEqual(result.errors, []);
  assert.equal(result.hasMore, false);
  assert.equal((await runtime.loadInfo('calls')).calls.length, 9);
});

test('全部空绑定正常终止，异常连续空页仍受分类预算限制', async () => {
  const runtime = await fixture(`categoryComics = { load: async (category, param) => {
    this.calls.push(param); return { comics: [], maxPage: 1 };
  } };`);
  const bindings = Array.from({ length: 12 }, (_, i) => ({ name: '冒险', category: '冒险', param: String(i), options: [] }));
  const pages = createComicBrowsePages({
    listSources: async () => [{ id: 'one', category: bindings }],
    runSource: (source, options) => runtime.category(source.category, options), makeWork: (source, comic) => comic,
  });
  const result = await pages.browse('', { genre: '冒险' });
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.errors, []);
  assert.equal(result.nextCursor, null);
  assert.equal(result.hasMore, false);
  assert.equal((await runtime.loadInfo('calls')).calls.length, 12);
  let calls = 0;
  const bounded = createComicBrowsePages({
    listSources: async () => [{ id: 'one', category: bindings }],
    runSource: async () => ({ comics: [], hasMore: true, nextCursor: String(++calls) }),
    makeWork: (source, comic) => comic,
  });
  const stopped = await bounded.browse('', { genre: '冒险' });
  /* 每个源的重试预算是 4 + 该源已绑定的分类数（12）= 16，超过就停下，不再空转。 */
  assert.equal(calls, 16);
  assert.equal(stopped.hasMore, false);
  assert.match(stopped.errors[0], /连续空页/);
  calls = 0;
  await bounded.browse('');
  /* 不带题材时没有绑定分类，预算就是 4。 */
  assert.equal(calls, 4);
});

test('题材判定排除更新、榜单、状态、地区、形式和来源自建合集', () => {
  for (const name of ['星期一', '星期日', '周一', '週六', '排行', '排行榜', '日排行', '周排行', '总排行', '日榜', '全部', '已完结', '连载中', '韩漫', '国漫', '日漫', '欧美', '长条', '四格', '彩色', '高清单行', '画集', 'C100', '热门漫画', '新感覺推薦', '活動']) {
    assert.equal(isComicGenreCategory({ name, dimension: '分类' }), false, name);
  }
  for (const dimension of ['更新', '排行榜', '地区', '状态', 'ALL', '自建合集']) {
    assert.equal(isComicGenreCategory({ name: '科幻', dimension }), false, dimension);
  }
  for (const name of ['科幻', '奇幻架空', '青春成長', '異世界', '机战', '四格恋爱', '冷门独有题材']) {
    assert.equal(isComicGenreCategory({ name, dimension: '主题' }), true, name);
  }
  assert.equal(isComicGenreCategory({ name: '冒险' }), true);
});

test('公开题材并集与内部来源绑定均排除非题材，不按同名错误归源', async () => {
  const categories = createComicCategories({ listSources: async () => [{ id: 'a' }, { id: 'b' }], loadCategories: async source => source.id === 'a' ? [
    { name: '科幻', dimension: '题材' }, { name: '星期一', dimension: '更新' },
    { name: '日排行', dimension: '排行榜' }, { name: '其他', dimension: '类型' },
    { name: '国漫', dimension: '类型' }, { name: '冷门独有题材', dimension: '标签' }
  ] : [{ name: '科幻', dimension: '合集' }, { name: '奇幻', dimension: '分类' }] });
  const result = await categories.get();
  assert.deepEqual(result.items, [
    { id: '科幻', name: '科幻', sources: ['a'] },
    { id: '其他', name: '其他', sources: ['a'] },
    { id: '冷门独有题材', name: '冷门独有题材', sources: ['a'] },
    { id: '奇幻', name: '奇幻', sources: ['b'] }
  ]);
  assert.deepEqual(result.bySource.a.map(item => item.name), ['科幻', '其他', '冷门独有题材']);
  assert.deepEqual(result.bySource.b.map(item => item.name), ['奇幻']);
  assert.deepEqual(comicGenres({ tags: ['星期一', '已完结', '国漫', '日排行', '冒险,科幻'] }), ['冒险', '科幻']);
});

test('运行时导航保留原生能力，但下拉只暴露静态动态真实题材', async () => {
  const runtime = await fixture(`category = { parts: [
    { type: 'fixed', name: '更新', itemType: 'category', categories: ['星期一'] },
    { type: 'fixed', name: '排行榜', itemType: 'category', categories: ['日排行'] },
    { type: 'fixed', name: '主题', itemType: 'category', categories: ['冒险', '全部'] },
    { type: 'dynamic', name: '标签', loader: async () => [{ label: '科幻', target: { action: 'category', keyword: 'native' } }] }
  ] };`);
  const categories = createComicCategories({ listSources: async () => [{ id: 'a' }], loadCategories: () => runtime.categories() });
  assert.deepEqual((await categories.get()).items.map(item => item.name), ['冒险', '科幻']);
});

test('启用源分类并集同名合并，独有保留、失败隔离及缓存失效', async () => {
  let calls = 0;
  let records = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '失败' }, { id: 'off', enabled: false }];
  const categories = createComicCategories({ listSources: async () => records, loadCategories: async source => {
    calls++; if (source.id === 'c') throw Error('秘密错误不可暴露');
    return [{ name: '冒险' }, { name: source.id === 'a' ? '科幻' : '奇幻' }];
  } });
  const result = await categories.get();
  assert.deepEqual(result.items, [{ id: '冒险', name: '冒险', sources: ['a', 'b'] }, { id: '科幻', name: '科幻', sources: ['a'] }, { id: '奇幻', name: '奇幻', sources: ['b'] }]);
  assert.deepEqual(result.errors, ['失败：分类暂不可用']);
  await categories.get(); assert.equal(calls, 3);
  categories.clear(); await categories.get(); assert.equal(calls, 6);
  /* 按源缓存：新增的源才读，已缓存的源不重复抓。 */
  records = [{ id: 'a', name: '甲' }, { id: 'd', name: '丁' }]; await categories.get(); assert.equal(calls, 7);
  assert.deepEqual((await categories.get()).items.find(item => item.name === '冒险').sources, ['a', 'd']);
});

test('生产接线 synthetic 源联合筛选、详情题材与 enriched 数据不会被列表覆写', async () => {
  const records = [{ id: 'synthetic-a', name: '合成源', enabled: true, script: `class IntegrationFixture extends ComicSource {
    category = { parts: [{ type: 'fixed', itemType: 'category', categories: ['冒险', '冒险'], categoryParams: ['native', 'other-binding'] }] };
    categoryComics = { load: async (category, param, options, page) => ({ comics: [{ id: param === 'native' ? 'same' : 'binding-two', title: '列表名', tags: ['连载中', '冒险,科幻'] }], maxPage: 1 }) };
    search = { load: async () => ({ comics: [{ id: 'same', title: '列表名', tags: ['冒险'] }, { id: 'other', title: '其它', tags: ['科幻'] }, { id: 'unknown' }] }) };
    comic = { loadInfo: async () => ({ title: '详情名', description: '详情摘要', tags: { 类型: ['已完结,奇幻'], 作者: ['作者'] } }) };
  }` }];
  let code = await fs.readFile(new URL('../backend/lib/comic-sources.mjs', import.meta.url), 'utf8');
  code = code.replaceAll('import.meta.dirname', JSON.stringify(new URL('../backend/lib/', import.meta.url).pathname.replace(/^\/(\w:)/, '$1').replace(/\/$/, '')));
  code = code.replace(/from '(\.\/[^']+)'/g, (_, name) => `from '${new URL('../backend/lib/' + name.slice(2), import.meta.url).href}'`);
  code = code.replace(/async function readFile\(\) \{[\s\S]*?\n\}/, `async function readFile() { cache ??= ${JSON.stringify(records)}; return cache; }`);
  const api = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  assert.deepEqual((await api.listComicCategories()).items, [{ id: '冒险', name: '冒险', sources: ['synthetic-a'] }]);
  const search = await api.searchComicSources('词', '', { genre: '冒险' });
  assert.equal(search.items.length, 1);
  assert.equal((await api.searchComicSources('词', '', { genre: '科幻' })).items.length, 1);
  assert.equal((await api.searchComicSources('词', '', { genre: '无标签' })).items.length, 0);
  assert.equal((await api.searchComicSources('词', '不存在', { genre: '冒险' })).items.length, 0);
  const detail = await api.getVirtualWork(search.items[0].id);
  assert.deepEqual(detail.genres, ['冒险', '奇幻']);
  assert.equal(detail.title, '详情名');
  const browse = await api.browseComicSources('', { genre: '冒险' });
  assert.equal(browse.items[0].title, '详情名');
  assert.equal(browse.items[0].summary, '详情摘要');
  assert.deepEqual(browse.items[0].genres, ['冒险', '奇幻', '科幻']);
  assert.equal(browse.hasMore, true);
  const nextBinding = await api.browseComicSources('', { genre: '冒险', cursor: browse.nextCursor });
  assert.equal(nextBinding.items.length, 1);
  assert.notEqual(nextBinding.items[0].id, browse.items[0].id);
  assert.deepEqual(nextBinding.items[0].genres, ['冒险', '科幻']);
  assert.equal(nextBinding.hasMore, false);
  assert.equal((await api.browseComicSources('', { genre: '不存在' })).items.length, 0);
});

test('外层渐进分页分类隔离且不回退推荐', async () => {
  const calls = [];
  const pages = createComicBrowsePages({
    listSources: async ({ genre }) => genre === '冒险' ? [{ id: 'a', name: '甲' }] : [],
    runSource: async (source, options) => { calls.push([source.id, options.genre]); return { comics: [{ id: '1' }, { id: '2' }], hasMore: false }; },
    makeWork: (source, comic) => comic,
  });
  let first = await pages.browse('a', { genre: '冒险', pageSize: 1, progressive: true });
  if (first.pending) first = await pages.browse('a', { genre: '冒险', pageSize: 1, cursor: first.pollCursor });
  assert.equal(first.items[0].id, '1');
  await assert.rejects(pages.browse('a', { genre: '科幻', pageSize: 1, cursor: first.nextCursor }), /游标/);
  const second = await pages.browse('a', { genre: '冒险', pageSize: 1, cursor: first.nextCursor });
  assert.equal(second.items[0].id, '2');
  assert.deepEqual(calls, [['a', '冒险']]);
  assert.deepEqual((await pages.browse('', { genre: '不存在' })).items, []);
});

test('按源读取分类：只加载目标源，不触发全站分类抓取', async () => {
  const calls = [];
  const records = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }];
  const categories = createComicCategories({
    listSources: async () => records,
    loadCategories: async source => { calls.push(source.id); return [{ name: '冒险' }]; },
  });
  /* 只看一个源就只抓它：原来无论点谁都会先把全部源抓一遍，首屏被拖到好几秒。 */
  const one = await categories.getFor(['b'], { wait: 0 });
  assert.deepEqual(calls, ['b']);
  assert.deepEqual(one.bySource.b.map(category => category.name), ['冒险']);
  /* 没请求的源不会出现在结果里，也不会被顺手抓一遍。 */
  assert.equal(one.bySource.a, undefined);
  assert.deepEqual(one.ready, ['b']);
  /* 再读全部：只补没缓存的源。 */
  const all = await categories.getFor(null, { wait: 0 });
  assert.deepEqual(calls.sort(), ['a', 'b', 'c']);
  assert.deepEqual(all.items, [{ id: '冒险', name: '冒险', sources: ['a', 'b', 'c'] }]);
  assert.deepEqual(all.ready.sort(), ['a', 'b', 'c']);
});
