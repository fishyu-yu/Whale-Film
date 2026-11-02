import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { withApp } from './helpers.js';

let app: FastifyInstance;
let close: () => Promise<void>;

beforeAll(async () => { ({ app, close } = await withApp()); });
afterAll(async () => { await close(); });

const get = async (url: string) => {
  const res = await app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json() };
};

describe('catalog contract (mirrors legacy backend/lib/catalog.mjs)', () => {
  it('returns cards with the legacy field set', async () => {
    const { status, body } = await get('/api/movies?pagination=cursor&pageSize=3');
    expect(status).toBe(200);
    expect(body.items.length).toBeLessThanOrEqual(3);
    if (body.items.length) {
      expect(Object.keys(body.items[0]).sort()).toEqual([
        'channel', 'countries', 'director', 'genres', 'id', 'language', 'order',
        'originalTitle', 'poster', 'rating', 'title', 'type', 'year',
      ].sort());
    }
    expect(typeof body.hasMore).toBe('boolean');
    expect(body.pageSize).toBe(3);
  });

  it('rejects an out-of-range page size', async () => {
    expect((await get('/api/movies?pageSize=61')).status).toBe(400);
  });

  it('rejects an unknown sort', async () => {
    expect((await get('/api/movies?sort=bogus')).status).toBe(400);
  });

  it('filters by channel', async () => {
    const { body } = await get('/api/movies?pagination=cursor&pageSize=5&channel=tv');
    for (const item of body.items) expect(item.channel).toBe('tv');
  });

  it('filters by year-before', async () => {
    const { body } = await get('/api/movies?pagination=cursor&pageSize=5&yearBefore=2000');
    for (const item of body.items) expect(item.year).toBeLessThan(2000);
  });

  it('returns filters with four arrays', async () => {
    const { body } = await get('/api/filters');
    expect(Array.isArray(body.genres)).toBe(true);
    expect(Array.isArray(body.regions)).toBe(true);
    expect(Array.isArray(body.languages)).toBe(true);
    expect(typeof body.total).toBe('number');
  });

  it('returns a home payload with hero and shelves', async () => {
    const { body } = await get('/api/home');
    expect(Array.isArray(body.hero)).toBe(true);
    expect(Array.isArray(body.shelves)).toBe(true);
    expect(body.hasMore).toBe(false);
    expect(body.nextOffset).toBe(0);
  });

  it('404s an unknown movie', async () => {
    expect((await get('/api/movies/nope')).status).toBe(404);
  });
});

describe('auth contract', () => {
  it('requires a session for /api/auth/me', async () => {
    expect((await get('/api/auth/me')).status).toBe(401);
  });

  it('requires admin for admin routes', async () => {
    expect((await get('/api/admin/users')).status).toBe(403);
  });

  it('validates registration input', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'x', password: 'short' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty('error');
  });
});

describe('reading contract', () => {
  it('returns an empty local catalog with source counts', async () => {
    const { body } = await get('/api/reading/catalog?kind=comic');
    expect(body.items).toEqual([]);
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
    expect(typeof body.sourceCount).toBe('number');
    expect(Array.isArray(body.warnings)).toBe(true);
  });

  it('rejects an invalid reading kind', async () => {
    expect((await get('/api/reading/catalog?kind=music')).status).toBe(400);
  });

  it('requires login for the library', async () => {
    expect((await get('/api/reading/library?kind=comic')).status).toBe(401);
  });

  it('lists the 12 fixed novel genres', async () => {
    const { body } = await get('/api/novel/shelves');
    expect(body.shelves.map((s: { genre: string }) => s.genre)).toEqual([
      '玄幻', '仙侠', '武侠', '都市', '历史', '军事', '悬疑', '科幻', '游戏', '灵异', '言情', '穿越',
    ]);
  });

  it('rejects an unknown novel genre', async () => {
    expect((await get('/api/novel/shelves?genre=nope')).status).toBe(400);
  });
});
