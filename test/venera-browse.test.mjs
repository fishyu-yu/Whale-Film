import test from 'node:test';
import assert from 'node:assert/strict';
import { createVeneraRuntime } from '../backend/lib/venera-runtime.mjs';

let sequence = 0;
async function fixture(explore, fields = '') {
  const source = {
    id: `venera-browse-test-${++sequence}`,
    config: { script: `class BrowseFixture extends ComicSource {
      calls = [];
      ${fields}
      explore = ${explore};
      comic = { loadInfo: async () => ({ calls: this.calls }) };
    }` },
  };
  const runtime = await createVeneraRuntime(source);
  return { runtime, source, calls: async () => JSON.parse(JSON.stringify((await runtime.loadInfo('calls')).calls)) };
}
const ids = result => Array.from(result.comics, comic => comic.id);
const decode = cursor => JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const terminal = result => {
  assert.equal(result.hasMore, false);
  assert.equal(result.nextCursor, null);
};

test('multiPage 每次只请求当前页，已知末页不预取', async () => {
  const { runtime, calls } = await fixture(`[{ title: '分页', type: 'multiPageComicList', load: async page => {
    this.calls.push(page); return { comics: [{ id: String(page) }], maxPage: 3 };
  }}]`);
  let result = await runtime.explore();
  assert.deepEqual(ids(result), ['1']);
  assert.deepEqual(await calls(), [1]);
  assert.deepEqual(Object.keys(result).sort(), ['comics', 'hasMore', 'nextCursor', 'title']);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['2']);
  assert.deepEqual(await calls(), [1, 2]);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['3']);
  terminal(result);
  assert.deepEqual(await calls(), [1, 2, 3]);
});

test('分页末页推进到后续 section，但不在同次请求下一 section', async () => {
  const { runtime, calls } = await fixture(`[
    { type: 'multiPageComicList', load: async page => {
      this.calls.push(['first', page]); return { comics: [{ id: 'first' }], maxPage: 1 };
    }},
    { type: 'unsupported', load: async () => { throw Error('不能调用'); } },
    { type: 'multiPartPage', load: async () => {
      this.calls.push(['parts']); return [{ title: '甲', comics: [{ id: 'a' }] }, { title: '乙', comics: [{ id: 'b' }] }];
    }},
    { type: 'singlePageWithMultiPart', load: async () => {
      this.calls.push(['single']); return { '丙': [{ id: 'c' }], '丁': [{ id: 'd' }] };
    }},
    { type: 'multiPageComicList', load: async page => {
      this.calls.push(['last', page]); return { comics: [{ id: 'last' }], maxPage: 1 };
    }}
  ]`);
  let result = await runtime.explore();
  assert.equal(result.hasMore, true);
  assert.deepEqual(await calls(), [['first', 1]]);
  assert.equal(decode(result.nextCursor).page, null);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['a', 'b']);
  assert.equal(result.title, '甲');
  assert.deepEqual(await calls(), [['first', 1], ['parts']]);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['c', 'd']);
  assert.equal(result.title, '丙');
  assert.deepEqual(await calls(), [['first', 1], ['parts'], ['single']]);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['last']);
  terminal(result);
  assert.deepEqual(await calls(), [['first', 1], ['parts'], ['single'], ['last', 1]]);
});

test('首屏跳过空及失败 section，无可用数据时返回终页契约', async () => {
  const { runtime, calls } = await fixture(`[
    { type: 'multiPageComicList', load: async page => { this.calls.push('失败'); throw Error('失败'); } },
    { type: 'multiPartPage', load: async () => { this.calls.push('空'); return []; } },
    { type: 'singlePageWithMultiPart', load: async () => { this.calls.push('成功'); return { '推荐': [{ id: 'ok' }] }; } }
  ]`);
  assert.deepEqual(ids(await runtime.explore()), ['ok']);
  assert.deepEqual(await calls(), ['失败', '空', '成功']);
  const empty = await fixture('[]');
  assert.deepEqual(await empty.runtime.explore(), { title: '', comics: [], hasMore: false, nextCursor: null });
});

test('未知 maxPage 包括 null，继续直到空页；空页只生成后续 section 游标', async () => {
  const { runtime, calls } = await fixture(`[
    { type: 'multiPageComicList', load: async page => {
      this.calls.push(page); return { comics: page < 3 ? [{ id: String(page) }] : [], maxPage: null };
    }},
    { type: 'multiPartPage', load: async () => { this.calls.push('后续'); return [{ comics: [{ id: 'tail' }] }]; } }
  ]`);
  let result = await runtime.explore();
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['2']);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), []);
  assert.equal(result.hasMore, true);
  assert.deepEqual(await calls(), [1, 2, 3]);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['tail']);
  terminal(result);
  const missing = await fixture(`[{ type: 'multiPageComicList', load: async page => ({ comics: page === 1 ? [{ id: 'a' }] : [] }) }]`);
  const first = await missing.runtime.explore();
  assert.equal(first.hasMore, true);
  terminal(await missing.runtime.explore({ cursor: first.nextCursor }));
});

test('mixed 从 0 开始，合并数组与对象分组并透传字符串及数字 next', async () => {
  const { runtime, calls } = await fixture(`[
    { type: 'mixed', load: async page => {
      this.calls.push(page);
      return { data: [[{ id: String(page) }], { title: '分组', comics: [{ id: 'extra-' + page }] }, { title: '空' }],
        next: page === 0 ? 'opaque-token' : page === 'opaque-token' ? 7 : null };
    }},
    { type: 'multiPartPage', load: async () => { this.calls.push('tail'); return [{ comics: [{ id: 'tail' }] }]; } }
  ]`);
  let result = await runtime.explore();
  assert.deepEqual(ids(result), ['0', 'extra-0']);
  assert.deepEqual(await calls(), [0]);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['opaque-token', 'extra-opaque-token']);
  assert.deepEqual(await calls(), [0, 'opaque-token']);
  result = await runtime.explore({ cursor: result.nextCursor });
  assert.deepEqual(ids(result), ['7', 'extra-7']);
  assert.equal(result.hasMore, true);
  assert.deepEqual(await calls(), [0, 'opaque-token', 7]);
  terminal(await runtime.explore({ cursor: result.nextCursor }));
});

test('fingerprint 阻止忽略 page 的重复列表并推进后续 section', async () => {
  const { runtime, calls } = await fixture(`[
    { type: 'multiPageComicList', load: async page => {
      this.calls.push(page); return { comics: [{ id: 'same', title: '动态标题' + page, cover: String(page) }] };
    }},
    { type: 'multiPartPage', load: async () => { this.calls.push('tail'); return [{ comics: [{ id: 'tail' }] }]; } }
  ]`);
  const first = await runtime.explore();
  assert.match(decode(first.nextCursor).fingerprint, /^[a-f0-9]{64}$/);
  const repeated = await runtime.explore({ cursor: first.nextCursor });
  assert.deepEqual(ids(repeated), []);
  assert.equal(repeated.hasMore, true);
  assert.deepEqual(await calls(), [1, 2]);
  terminal(await runtime.explore({ cursor: repeated.nextCursor }));
  const mixed = await fixture(`[{ type: 'mixed', load: async page => ({ data: [[{ id: 'same' }]], next: page + 1 }) }]`);
  const m = await mixed.runtime.explore();
  terminal(await mixed.runtime.explore({ cursor: m.nextCursor }));
  const sameToken = await fixture(`[{ type: 'mixed', load: async () => ({ data: [[{ id: 'a' }]], next: 0 }) }]`);
  terminal(await sameToken.runtime.explore());
});

test('非法、跨源、过期和畸形游标在请求上游前被拒绝', async () => {
  const { runtime, source, calls } = await fixture(`[{ type: 'multiPageComicList', load: async page => {
    this.calls.push(page); return { comics: [{ id: String(page) }] };
  }}]`);
  const first = await runtime.explore();
  const base = decode(first.nextCursor);
  const cursors = ['invalid', {}, 42, 'x'.repeat(8193), encode(null), ...[
    { version: 1 }, { source: 'other' }, { script: 'changed' }, { section: -1 }, { section: 99 },
    { page: 0 }, { page: 1.5 }, { page: '2' }, { fingerprint: 'bad' }, { fingerprint: undefined },
  ].map(change => encode({ ...base, ...change }))];
  for (const cursor of cursors) await assert.rejects(runtime.explore({ cursor }), { code: 'VENERA_CURSOR' });
  assert.deepEqual(await calls(), [1]);
  const other = await fixture('[]');
  await assert.rejects(other.runtime.explore({ cursor: first.nextCursor }), { code: 'VENERA_CURSOR' });
  const updated = await createVeneraRuntime({ ...source, config: { script: source.config.script + '\n// 修改脚本使旧游标失效' } });
  await assert.rejects(updated.explore({ cursor: first.nextCursor }), { code: 'VENERA_CURSOR' });
});

test('续页失败必须抛出，相同 cursor 重试相同页且不跳过 section', async () => {
  const { runtime, calls } = await fixture(`[
    { type: 'multiPageComicList', load: async page => {
      this.calls.push(page);
      if (page === 2 && !this.failed) { this.failed = true; throw Error('暂时失败'); }
      return { comics: [{ id: String(page) }], maxPage: 2 };
    }},
    { type: 'multiPartPage', load: async () => {
      this.calls.push('finite');
      if (!this.finiteFailed) { this.finiteFailed = true; throw Error('分组失败'); }
      return [{ comics: [{ id: 'tail' }] }];
    }}
  ]`);
  const first = await runtime.explore();
  await assert.rejects(runtime.explore({ cursor: first.nextCursor }), /暂时失败/);
  assert.deepEqual(await calls(), [1, 2]);
  const second = await runtime.explore({ cursor: first.nextCursor });
  assert.deepEqual(ids(second), ['2']);
  assert.deepEqual(await calls(), [1, 2, 2]);
  await assert.rejects(runtime.explore({ cursor: second.nextCursor }), /分组失败/);
  terminal(await runtime.explore({ cursor: second.nextCursor }));
  assert.deepEqual(await calls(), [1, 2, 2, 'finite', 'finite']);
});
