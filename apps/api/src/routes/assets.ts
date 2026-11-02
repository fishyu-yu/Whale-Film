/** Serves uploaded artwork at /assets/* from the assets directory (or S3 in production). */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { env } from '../config.js';

export function assetsDir(): string {
  return env().YINGJI_ASSETS_DIR ?? fileURLToPath(new URL('../../../../frontend/assets', import.meta.url));
}

export function registerAssetsRoute(app: FastifyInstance): void {
  app.get('/assets/*', async (req, reply) => {
    if (env().ASSET_STORAGE === 's3' && env().PUBLIC_ASSET_BASE) {
      const key = (req.params as { '*': string })['*'];
      return reply.redirect(env().PUBLIC_ASSET_BASE!.replace(/\/$/, '') + '/assets/' + encodeURIComponent(key), 302);
    }
    const name = (req.params as { '*': string })['*'];
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
      reply.code(404);
      return { error: 'Not found' };
    }
    const file = path.join(assetsDir(), name);
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) throw new Error('not a file');
      const ext = path.extname(file).toLowerCase();
      const type = ext === '.webp' ? 'image/webp'
        : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : ext === '.png' ? 'image/png'
            : ext === '.svg' ? 'image/svg+xml'
              : 'application/octet-stream';
      reply
        .header('Content-Type', type)
        .header('Cache-Control', 'public, max-age=604800')
        .header('Content-Length', String(stat.size));
      return reply.send(fs.createReadStream(file));
    } catch {
      reply.code(404);
      return { error: 'Not found' };
    }
  });
}
