import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterShelfGenres, normalizeGenreName, comicGenreMatchKey, planSourceTasks, weekBuildAnchor, nextWeekBuild } from '../backend/lib/comic-shelf-genres.mjs';

test('繁体题材名归一后再聚类，避免同义题材拆成两个货架', () => {
  assert.equal(normalizeGenreName('愛情'), '爱情');
  assert.equal(normalizeGenreName('校園'), '校园');
  assert.equal(normalizeGenreName('後宮'), '后宫');
  const groups = clusterShelfGenres([
    { name: '愛情', sources: ['a'] },
    { name: '爱情', sources: ['b'] },
    { name: '校園', sources: ['a'] },
    { name: '校园', sources: ['b'] },
  ]);
  assert.equal(groups.length, 2);
  const love = groups.find(group => group.genre === '爱情' || group.genre === '愛情');
  assert.deepEqual(new Set(love.aliases), new Set(['爱情', '愛情']));
  assert.equal(love.sourceCount, 2);
});

test('题材显示名取出现源最多的写法，并带上别名供抓取兜底', () => {
  const groups = clusterShelfGenres([
    { name: '愛情', sources: ['a'] },
    { name: '爱情', sources: ['b'] },
    { name: '爱情', sources: ['c'] },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].genre, '爱情');
  assert.deepEqual(groups[0].aliases, ['爱情', '愛情']);
  assert.equal(groups[0].sourceCount, 3);
});

test('地区、状态、排行和编号不作为题材，货架按跨源数量排序', () => {
  const groups = clusterShelfGenres([
    { name: '其他', sources: ['a'] },
    { name: 'TL', sources: ['a', 'b'] },
    { name: '已完结', sources: ['a'] },
    { name: 'C104', sources: ['a'] },
    { name: '冒险', sources: ['a', 'b'] },
    { name: '科幻', sources: ['a', 'b', 'c'] },
    { name: '治愈', sources: ['a'] },
  ]);
  assert.deepEqual(groups.map(group => group.genre), ['科幻', '冒险', '治愈']);
  assert.equal(groups[0].sourceCount, 3);
});

test('同一源重复提供题材只算一次源数，空分类被忽略', () => {
  const groups = clusterShelfGenres([
    { name: '冒险', sources: ['a', 'a', 'b'] },
    { name: '   ', sources: ['a'] },
    { name: '', sources: [] },
    { name: '冒险2' },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups.find(group => group.genre === '冒险').sourceCount, 2);
  assert.equal(groups.find(group => group.genre === '冒险2').sourceCount, 0);
  assert.deepEqual(clusterShelfGenres(null), []);
});

test('抓取计划按源摊开：每个源只抓自己的分类，繁简同义映射到同一个货架', () => {
  const genres = clusterShelfGenres([
    { name: '爱情', sources: ['a', 'b'] },
    { name: '冒险', sources: ['a'] },
  ]);
  const tasks = planSourceTasks(genres, {
    a: [{ name: '爱情' }, { name: '冒险' }],
    b: [{ name: '愛情' }],
    c: [],
    d: [{ name: '其它' }],
  });
  assert.deepEqual(tasks.map(task => task.sourceId), ['a', 'b']);
  /* 源里写作「愛情」，落库仍归到「爱情」这个货架。 */
  assert.deepEqual(tasks[1].picks.map(pick => pick.genre), ['爱情']);
  assert.equal(tasks[1].picks[0].name, '愛情');
  assert.deepEqual(tasks[0].picks.map(pick => [pick.genre, pick.ord]), [['爱情', 0], ['冒险', 1]]);
  assert.deepEqual(planSourceTasks([], { a: [{ name: '爱情' }] }), []);
});

test('货架每周构建：锚点固定在周一 04:00，过了当天再顺延七天', () => {
  /* 2026-10-31 是周六，本周锚点应回到 10-26 周一 04:00。 */
  const saturday = new Date(2026, 9, 31, 15, 30).getTime();
  const anchor = new Date(weekBuildAnchor(saturday));
  assert.equal(anchor.getDay(), 1);
  assert.equal(anchor.getDate(), 26);
  assert.equal(anchor.getHours(), 4);
  assert.equal(nextWeekBuild(saturday), new Date(2026, 10, 2, 4, 0).getTime());

  /* 周一 03:00 还没到当天构建时间，当天 04:00 就该跑；05:00 已过则顺延到下周。 */
  assert.equal(nextWeekBuild(new Date(2026, 10, 2, 3, 0).getTime()), new Date(2026, 10, 2, 4, 0).getTime());
  assert.equal(nextWeekBuild(new Date(2026, 10, 2, 5, 0).getTime()), new Date(2026, 10, 9, 4, 0).getTime());
});

test('浏览匹配归一键：繁简、#前缀与空格变体命中同一题材', () => {
  assert.equal(comicGenreMatchKey('爱情'), '爱情');
  assert.equal(comicGenreMatchKey('愛情'), '爱情');
  assert.equal(comicGenreMatchKey('#爱情'), '爱情');
  assert.equal(comicGenreMatchKey(' #愛情 '), '爱情');
  assert.equal(comicGenreMatchKey('恋爱'), '恋爱');
  /* 纯符号题材没有可用归一键，浏览匹配应视为无匹配。 */
  assert.equal(comicGenreMatchKey('###'), '');
});
