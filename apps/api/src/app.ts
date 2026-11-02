/** Fastify application assembly. */

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { env } from './config.js';
import { db, assertSchema, type Db } from './db/index.js';
import { InputError } from './lib/input.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCatalogRoutes } from './routes/catalog.js';
import { registerReadingRoutes } from './routes/reading.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAssetsRoute } from './routes/assets.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
  }
}

export interface BuildOptions {
  db?: Db;
  logger?: boolean;
}

const BUSY_CODES = new Set(['PGBUSY', '57014', '53300', '57P01', '08006', 'ECONNREFUSED']);

export async function buildApp(options: BuildOptions = {}): Promise<FastifyInstance> {
  const e = env();
  const app = Fastify({
    logger: options.logger === false ? false : { level: e.LOG_LEVEL },
    trustProxy: e.TRUST_PROXY === 'loopback' ? 'loopback' : false,
    bodyLimit: 12 * 1024 * 1024 + 65536,
    requestTimeout: 30_000,
    keepAliveTimeout: 5_000,
  });
  const conn = options.db ?? db();
  app.decorate('db', conn);
  await app.register(cookie);

  /* Cross-origin write protection and read-only mode, mirroring backend/server.js. */
  const cors = new Set(e.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean));
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.length > 8192) throw new InputError('请求地址过长', 414);
    const origin = req.headers.origin;
    if (origin && cors.has(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Credentials', 'true');
      reply.header('Vary', 'Origin');
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    );
    if (e.NODE_ENV === 'production') reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (req.method === 'OPTIONS') {
      if (origin && cors.has(origin)) {
        reply
          .header('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS')
          .header('Access-Control-Allow-Headers', (req.headers['access-control-request-headers'] as string) || 'Content-Type, Accept, X-Filename')
          .header('Access-Control-Max-Age', '600')
          .code(204)
          .send();
        return reply;
      }
      throw new InputError('请求来源无效', 403);
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (e.YINGJI_READ_ONLY === '1') throw new InputError('数据迁移维护中，请稍后重试', 503);
      /* Accept the configured public origin, the browser-facing host (nginx keeps
         it via proxy_set_header Host), and any explicitly allowed CORS origin. */
      const host = req.headers['x-forwarded-host'] ?? req.headers.host;
      const expected = e.PUBLIC_ORIGIN ?? 'http://' + host;
      const sameOrigin = origin && (origin === expected || origin === 'http://' + host || origin === 'https://' + host);
      if (origin && !sameOrigin && !cors.has(origin)) throw new InputError('请求来源无效', 403);
      if (req.headers['sec-fetch-site'] === 'cross-site' && !(origin && cors.has(origin))) throw new InputError('请求来源无效', 403);
    }
    return undefined;
  });

  app.get('/health/live', async () => ({ ok: true }));
  app.get('/health/ready', async (_req, reply) => {
    try {
      await conn.query('SELECT 1');
      return { ok: true };
    } catch {
      reply.code(503);
      return { ok: false };
    }
  });

  /* Playback was removed; answer explicitly instead of a bare 404. */
  app.all('/api/playback', async () => { throw new InputError('本站只提供资料展示，不提供播放', 404); });
  app.all('/api/playback/*', async () => { throw new InputError('本站只提供资料展示，不提供播放', 404); });
  app.all('/api/progress', async () => { throw new InputError('本站只提供资料展示，不提供播放', 404); });

  registerAssetsRoute(app);
  registerAuthRoutes(app);
  registerCatalogRoutes(app);
  registerReadingRoutes(app);
  registerAdminRoutes(app);

  app.setNotFoundHandler(async (req) => {
    if (req.url.startsWith('/api/')) throw new InputError('接口不存在', 404);
    throw new InputError('Not found', 404);
  });

  app.setErrorHandler((error, req, reply) => {
    const err = error as Error & { status?: number; statusCode?: number; code?: string };
    if (BUSY_CODES.has(err.code ?? '') || err.message === 'timeout exceeded when trying to connect') {
      reply.header('Retry-After', '1').code(503);
      return { error: '服务繁忙，请稍后重试' };
    }
    const status = err.status ?? err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    const message = status >= 500
      ? '服务器内部错误'
      : err.message === 'body too large' ? '请求体过大'
        : err.message.startsWith('Unexpected') || err.message.includes('JSON') ? '请求格式错误'
          : err.message;
    reply.code(status >= 400 && status < 600 ? status : 500);
    return { error: message };
  });

  return app;
}

export async function startServer(): Promise<FastifyInstance> {
  const e = env();
  await assertSchema();
  const app = await buildApp();
  await app.listen({ port: e.PORT, host: e.HOST });
  return app;
}
