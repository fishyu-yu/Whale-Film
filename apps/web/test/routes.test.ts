import { describe, expect, it } from 'vitest';
import { detailURL, isPagePath, libraryQuery, pageURL, readPageRoute } from '@yingji/shared';

describe('page routes (mirrors frontend/page-router.js)', () => {
  it('accepts every public URL', () => {
    for (const url of ['/', '/movie', '/movie/categories', '/movie/history', '/comic', '/novel/categories', '/admin', '/admin.html']) {
      expect(isPagePath(url), url).toBe(true);
    }
  });

  it('accepts /comic/:id and /novel/:id but keeps reserved segments', () => {
    expect(isPagePath('/comic/vw-abc')).toBe(true);
    expect(isPagePath('/novel/novel-abc')).toBe(true);
    expect(isPagePath('/comic/categories')).toBe(true);
    expect(isPagePath('/movie/xyz')).toBe(false);
  });

  it('maps paths to view state', () => {
    expect(readPageRoute('/movie').state.view).toBe('discover');
    expect(readPageRoute('/comic/history').state).toMatchObject({ media: 'comic', view: 'history' });
    expect(readPageRoute('/novel/categories?genre=%E7%8E%84%E5%B9%BB').state.genre).toBe('玄幻');
    expect(readPageRoute('/movie/search?q=%E6%98%9F&view=categories').state).toMatchObject({ q: '星', view: 'categories' });
  });

  it('extracts detail ids from /detail/ and from the legacy hash', () => {
    expect(readPageRoute('/movie/detail/imdb%3Att0245429').detailId).toBe('imdb:tt0245429');
    expect(readPageRoute('/comic/vw-123').detailId).toBe('vw-123');
    expect(readPageRoute('/movie#?movie=imdb%3Att1').detailId).toBe('imdb:tt1');
  });

  it('round-trips state through pageURL', () => {
    const state = { ...readPageRoute('/movie').state, view: 'categories' as const, channel: 'tv', genre: '科幻', sort: 'newest' as const };
    const url = pageURL(state);
    expect(url).toBe('/movie/categories?channel=tv&genre=%E7%A7%91%E5%B9%BB&sort=newest');
    expect(readPageRoute(url).state).toMatchObject({ channel: 'tv', genre: '科幻', sort: 'newest' });
  });

  it('omits defaults from the URL', () => {
    expect(pageURL(readPageRoute('/movie').state)).toBe('/movie');
    expect(pageURL({ ...readPageRoute('/movie').state, source: 'x' })).toBe('/movie');
  });

  it('builds detail URLs per channel', () => {
    expect(detailURL({ id: 'vw-1', channel: 'comic' }, readPageRoute('/comic').state)).toBe('/comic/detail/vw-1');
    expect(detailURL({ id: 'imdb:tt1', channel: 'movie' }, readPageRoute('/movie').state)).toBe('/movie/detail/imdb%3Att1');
  });

  it('builds the library query like the legacy client', () => {
    const q = libraryQuery({ ...readPageRoute('/movie').state, q: '  星际  ', channel: 'movie', year: '2000' });
    expect(q.get('pagination')).toBe('cursor');
    expect(q.get('pageSize')).toBe('60');
    expect(q.get('q')).toBe('星际');
    expect(q.get('yearBefore')).toBe('2000');
  });
});
