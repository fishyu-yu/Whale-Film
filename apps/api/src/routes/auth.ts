/** Auth routes: register / login / logout / me / change-password. */

import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { InputError } from '../lib/input.js';
import {
  USERNAME_RE, allowLogin, allowRegister, clearedCookie, currentUser, getUserByName,
  insertUser, makePasswordRecord, makeToken, publicUser, sessionCookie, verifyPassword,
} from '../auth/session.js';

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post('/api/auth/register', async (req, reply) => {
    const ip = req.ip;
    if (!(await allowRegister(ip))) throw new InputError('注册过于频繁，请一小时后再试', 429);
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const username = String(body.username ?? '').trim();
    const password = String(body.password ?? '');
    if (!USERNAME_RE.test(username)) throw new InputError('用户名需为 2-24 位中文、字母、数字或下划线');
    if (password.length < 12 || password.length > 72) throw new InputError('密码长度需在 12-72 位之间');
    if (await getUserByName(username)) throw new InputError('该用户名已被注册', 409);
    const rec = await makePasswordRecord(password);
    const user = {
      id: crypto.randomUUID(), username, role: 'user' as const, builtin: 0, mustChangePassword: 0,
      createdAt: Date.now(), salt: rec.salt, hash: rec.hash, tokenVer: 0,
    };
    try { await insertUser(user); } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new InputError('该用户名已被注册', 409);
      throw e;
    }
    const token = makeToken(user.id, 0);
    reply.header('Set-Cookie', sessionCookie(token));
    return { user: publicUser(user), token };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!(await allowLogin(req.ip))) throw new InputError('尝试过于频繁，请 5 分钟后再试', 429);
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const username = String(body.username ?? '').trim();
    const password = String(body.password ?? '');
    const user = await getUserByName(username);
    const valid = password.length <= 72 && await verifyPassword(user ?? { salt: '0'.repeat(32), hash: '0'.repeat(128) }, password);
    if (!user || !valid) throw new InputError('用户名或密码错误', 401);
    const token = makeToken(user.id, user.tokenVer);
    reply.header('Set-Cookie', sessionCookie(token));
    return { user: publicUser(user), token };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const user = await currentUser(req);
    if (user) await app.db.query('UPDATE users SET tokenver=tokenver+1 WHERE id=$1', [user.id]);
    reply.header('Set-Cookie', clearedCookie);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    return { user: publicUser(user) };
  });

  app.post('/api/auth/change-password', async (req, reply) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    const body = (req.body ?? {}) as { oldPassword?: unknown; newPassword?: unknown };
    const oldPassword = String(body.oldPassword ?? '');
    const newPassword = String(body.newPassword ?? '');
    if (!(await verifyPassword(user, oldPassword))) throw new InputError('旧密码不正确');
    if (newPassword.length < 12 || newPassword.length > 72) throw new InputError('新密码长度需在 12-72 位之间');
    const rec = await makePasswordRecord(newPassword);
    const newVer = user.tokenVer + 1;
    const updated = await app.db.query<{ tokenver: number }>(
      'UPDATE users SET salt=$1,hash=$2,mustchangepassword=0,tokenver=tokenver+1 WHERE id=$3 AND tokenver=$4 RETURNING tokenver',
      [rec.salt, rec.hash, user.id, user.tokenVer],
    );
    if (!updated.rowCount) throw new InputError('账号已更新，请重新登录', 409);
    const token = makeToken(user.id, newVer);
    reply.header('Set-Cookie', sessionCookie(token));
    return { ok: true, token };
  });
}

declare module 'fastify' {
  interface FastifyInstance {
    db: import('../db/index.js').Db;
  }
}
