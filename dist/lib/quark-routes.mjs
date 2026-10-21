import { QuarkError } from './quark-client.mjs';
import { rateLimit } from './auth.mjs';
import { db, dataDir } from './db.mjs';
import { createQuarkService } from './quark-service.mjs';

const service = createQuarkService({ db, dataDir });

// Called only after the existing admin / mandatory-password-change guard.
export async function handleQuarkRoutes(req, res, pathname, { admin, json, readBody }) {
  if (!pathname.startsWith('/api/admin/quark/')) return false;
  try {
    const route = req.method + ' ' + pathname;
    if (route === 'GET /api/admin/quark/sources') { json(res, 200, await service.list()); return true; }
    if (route === 'POST /api/admin/quark/sources/save') {
      json(res, 200, { source: await service.save(await readBody(req)) }); return true;
    }
    const match = pathname.match(/^\/api\/admin\/quark\/sources\/([a-f0-9-]{36})\/(login|poll|cancel|validate|disconnect|delete|files)$/);
    if (!match) { json(res, 404, { error: '夸克接口不存在' }); return true; }
    const [, id, action] = match;
    if (action === 'files' && req.method === 'GET') {
      const params = new URL(req.url, 'http://localhost').searchParams;
      json(res, 200, await service.files(id, { path: params.get('path') || '', page: Number(params.get('page') || 0) }));
      return true;
    }
    if (req.method !== 'POST' || action === 'files') { json(res, 405, { error: '请求方法不支持' }); return true; }
    const body = await readBody(req);
    if (action === 'login') {
      if (!(await rateLimit('quark-qr', admin.id, 20, 5 * 60 * 1000))) throw new QuarkError('获取二维码过于频繁，请稍后再试', 429, 'INPUT');
      json(res, 200, await service.begin(id, admin));
    } else if (action === 'poll') {
      json(res, 200, await service.poll(id, String(body.loginId || ''), admin));
    } else if (action === 'cancel') {
      await service.cancel(id, String(body.loginId || ''), admin); json(res, 200, { ok: true });
    } else if (action === 'validate') {
      json(res, 200, { source: await service.validate(id) });
    } else if (action === 'disconnect') {
      json(res, 200, { source: await service.disconnect(id) });
    } else if (action === 'delete') {
      await service.remove(id); json(res, 200, { ok: true });
    }
  } catch (e) {
    if (!(e instanceof QuarkError)) throw e;
    json(res, e.status, { error: e.message, code: e.code });
  }
  return true;
}
