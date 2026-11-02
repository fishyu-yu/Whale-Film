/** Asset URL helpers and image storage (local or S3). */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { env } from '../config.js';
import { InputError } from './input.js';

const ASSET_KEY = /^assets\/[A-Za-z0-9._-]+$/;

export function imageURL(value: string): string {
  const base = env().PUBLIC_ASSET_BASE?.replace(/\/$/, '');
  return base && ASSET_KEY.test(value) ? base + '/' + value : value;
}

export function imagePath(value: unknown): string {
  const s = String(value ?? '').trim();
  const base = env().PUBLIC_ASSET_BASE?.replace(/\/$/, '');
  const key = base && s.startsWith(base + '/') ? s.slice(base.length + 1) : s;
  return ASSET_KEY.test(key) ? key : '';
}

export function validateImageStorage(): void {
  const e = env();
  if (e.NODE_ENV === 'production' && !['s3', 'local'].includes(e.ASSET_STORAGE)) {
    throw new Error('Production requires ASSET_STORAGE=s3 (object storage) or local (served by this site)');
  }
  if (e.ASSET_STORAGE === 's3') {
    if (!e.S3_BUCKET || !e.PUBLIC_ASSET_BASE?.startsWith('https://')) throw new Error('S3_BUCKET and HTTPS PUBLIC_ASSET_BASE are required');
    if (e.S3_ENDPOINT && !e.S3_ENDPOINT.startsWith('https://')) throw new Error('S3_ENDPOINT must use HTTPS');
  }
}

let s3: S3Client | null = null;

export async function putAsset(key: string, buffer: Buffer, contentType: string): Promise<string> {
  if (!ASSET_KEY.test(key)) throw new Error('Invalid asset key');
  const e = env();
  if (e.ASSET_STORAGE === 's3') {
    s3 ??= new S3Client({
      region: e.S3_REGION,
      ...(e.S3_ENDPOINT ? { endpoint: e.S3_ENDPOINT } : {}),
      forcePathStyle: e.S3_FORCE_PATH_STYLE === '1',
      maxAttempts: 3,
    });
    await s3.send(new PutObjectCommand({ Bucket: e.S3_BUCKET!, Key: key, Body: buffer, ContentType: contentType, CacheControl: 'public, max-age=604800' }));
  } else {
    const dir = e.YINGJI_ASSETS_DIR ?? fileURLToPath(new URL('../../../../frontend/assets', import.meta.url));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, path.basename(key)), buffer);
  }
  return key;
}

export async function saveImage(raw: Buffer): Promise<string> {
  if (!raw.length || raw.length > 12 * 1024 * 1024) throw new InputError('图片应小于12MB', 413);
  let buffer: Buffer;
  try {
    const img = sharp(raw, { limitInputPixels: 40_000_000, animated: false });
    const meta = await img.metadata();
    if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('format');
    buffer = await img.resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
  } catch {
    throw new InputError('仅支持有效的 JPG、PNG、WebP 图片，最大4000万像素');
  }
  const key = 'assets/' + crypto.createHash('sha256').update(buffer).digest('hex') + '.webp';
  return putAsset(key, buffer, 'image/webp');
}

const DEFAULT_POSTER_HOSTS = 'images.metahub.space,live.metahub.space,image.tmdb.org,m.media-amazon.com,images.weserv.nl,img1.doubanio.com,img2.doubanio.com,img3.doubanio.com,img9.doubanio.com';

export async function downloadPoster(url: string): Promise<string> {
  const parsed = new URL(url);
  const allowed = (env().POSTER_SOURCE_HOSTS || DEFAULT_POSTER_HOSTS).split(',').map(s => s.trim());
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password || !allowed.includes(parsed.hostname)) {
    throw new InputError('海报来源不在允许列表');
  }
  const douban = /(^|\.)doubanio\.com$/.test(parsed.hostname);
  const r = await fetch(parsed, {
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
    ...(douban ? { headers: { Referer: 'https://m.douban.com/', 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } } : {}),
  });
  if (!r.ok) throw new Error('poster upstream failed');
  if (Number(r.headers.get('content-length') ?? 0) > 12 * 1024 * 1024) {
    await r.body?.cancel();
    throw new InputError('图片过大', 413);
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw new InputError('图片过大', 413);
    chunks.push(Buffer.from(chunk));
  }
  return saveImage(Buffer.concat(chunks));
}
