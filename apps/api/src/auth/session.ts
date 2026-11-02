/** Passwords (scrypt), HMAC session tokens, cookies and login/register rate limiting. */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PathLike } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config.js';
import { db } from '../db/index.js';

const scryptAsync = promisify(crypto.scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>;

export const SESSION_TTL = 7 * 24 * 3600 * 1000;
export const COOKIE_NAME = 'yingji_session';
export const USERNAME_RE = /^[a-zA-Z0-9_一-龥]{2,24}$/;

let cachedSecret: string | null = null;
function secret(): string {
  if (cachedSecret) return cachedSecret;
  const fromEnv = env().SESSION_SECRET;
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('SESSION_SECRET must have at least 32 characters');
    cachedSecret = fromEnv;
    return cachedSecret;
  }
  // Development fallback: persist a random secret under the data dir.
  const dir = env().YINGJI_DATA_DIR ?? fileURLToPath(new URL('../../../../../backend/data', import.meta.url));
  const file = dir + '/secret.key';
  try {
    const existing = (fs.readFileSync(file as PathLike, 'utf8') as string).trim();
    if (existing.length >= 32) { cachedSecret = existing; return cachedSecret; }
  } catch { /* create below */ }
  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, generated, { mode: 0o600, flag: 'wx' });
    cachedSecret = generated;
  } catch {
    cachedSecret = generated;
  }
  return cachedSecret;
}

export function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

export async function makePasswordRecord(password: string): Promise<{ salt: string; hash: string }> {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, 64)).toString('hex');
  return { salt, hash };
}

export async function verifyPassword(user: { salt: string; hash: string }, password: string): Promise<boolean> {
  try {
    const a = Buffer.from((await scryptAsync(password, user.salt, 64)).toString('hex'), 'hex');
    const b = Buffer.from(user.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

const b64u = (s: string) => Buffer.from(s).toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url').toString();

function sign(value: string): string {
  return crypto.createHmac('sha256', secret()).update(value).digest('base64url');
}

export interface TokenPayload { id: string; ver: number; exp: number }

export function makeToken(userId: string, tokenVer = 0): string {
  const payload = b64u(JSON.stringify({ id: userId, ver: tokenVer, exp: Date.now() + SESSION_TTL }));
  return `${payload}.${sign(payload)}`;
}

export function parseToken(token: string | null | undefined): TokenPayload | null {
  if (typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expect = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(unb64u(payload)) as Partial<TokenPayload>;
    if (typeof data.id !== 'string' || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    if (typeof data.ver !== 'number') data.ver = 0;
    return data as TokenPayload;
  } catch { return null; }
}

function cookieFlags(): string {
  const sameSite = env().COOKIE_SAMESITE === 'none' ? 'None' : env().COOKIE_SAMESITE === 'strict' ? 'Strict' : 'Lax';
  const secure = env().NODE_ENV === 'production' || sameSite === 'None';
  return `Path=/; HttpOnly; SameSite=${sameSite}${secure ? '; Secure' : ''}`;
}

export function sessionCookie(token: string): string {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; ${cookieFlags()}; Max-Age=${SESSION_TTL / 1000}`;
}

export const clearedCookie = `${COOKIE_NAME}=; ${cookieFlags()}; Max-Age=0`;

export interface UserRow {
  id: string;
  username: string;
  role: 'user' | 'admin';
  builtin: number;
  mustChangePassword: number;
  createdAt: number;
  salt: string;
  hash: string;
  tokenVer: number;
}

export interface PublicUser {
  id: string;
  username: string;
  role: 'user' | 'admin';
  builtin: boolean;
  mustChangePassword: boolean;
  createdAt: number;
}

export function publicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    builtin: !!u.builtin,
    mustChangePassword: !!u.mustChangePassword,
    createdAt: u.createdAt,
  };
}

export async function getUserById(id: string): Promise<UserRow | null> {
  const { rows } = await db().query<UserRow>('SELECT * FROM users WHERE id=$1', [id]);
  return rows[0] ?? null;
}

export async function getUserByName(name: string): Promise<UserRow | null> {
  const { rows } = await db().query<UserRow>('SELECT * FROM users WHERE lower(username)=lower($1)', [name]);
  return rows[0] ?? null;
}

export async function insertUser(u: Omit<UserRow, 'tokenVer'> & { tokenVer?: number }): Promise<void> {
  await db().query(
    'INSERT INTO users(id,username,role,builtin,mustchangepassword,createdat,salt,hash,tokenver) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [u.id, u.username, u.role, u.builtin ? 1 : 0, u.mustChangePassword ? 1 : 0, u.createdAt, u.salt, u.hash, u.tokenVer ?? 0],
  );
}

function tokenFromRequest(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  const raw = req.cookies?.[COOKIE_NAME];
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
}

export async function currentUser(req: FastifyRequest): Promise<UserRow | null> {
  const token = tokenFromRequest(req);
  if (!token) return null;
  const payload = parseToken(token);
  if (!payload) return null;
  const user = await getUserById(payload.id);
  if (!user || payload.ver !== user.tokenVer) return null;
  return user;
}

export function setSession(reply: FastifyReply, userId: string, tokenVer: number): void {
  reply.header('Set-Cookie', sessionCookie(makeToken(userId, tokenVer)));
}

/** 20 attempts / 5 min per IP for login. */
export async function rateLimit(namespace: string, ip: string, max: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const key = namespace + ':' + crypto.createHash('sha256').update(ip).digest('hex');
  const { rows } = await db().query<{ amount: number }>(
    `INSERT INTO rate_limits(key,started_at,amount) VALUES($1,$2,1)
     ON CONFLICT(key) DO UPDATE SET
       started_at=CASE WHEN rate_limits.started_at<=$3 THEN excluded.started_at ELSE rate_limits.started_at END,
       amount=CASE WHEN rate_limits.started_at<=$3 THEN 1 ELSE LEAST(rate_limits.amount+1,100000) END
     RETURNING amount`,
    [key, now, now - windowMs],
  );
  return (rows[0]?.amount ?? 1) <= max;
}

export const allowLogin = (ip: string) => rateLimit('login', ip, 20, 5 * 60 * 1000);
export const allowRegister = (ip: string) => rateLimit('register', ip, 10, 60 * 60 * 1000);

/** Bootstraps the built-in admin exactly once (same behaviour as backend/server.js). */
export async function bootstrapAdmin(): Promise<void> {
  const { rows } = await db().query<{ c: number }>('SELECT count(*)::int AS c FROM users WHERE builtin=1');
  if (rows[0]?.c) return;
  const password = env().BOOTSTRAP_ADMIN_PASSWORD;
  if (!password || password.length < 12 || password.length > 72) {
    throw new Error('First startup requires BOOTSTRAP_ADMIN_PASSWORD (12..72 characters)');
  }
  const rec = await makePasswordRecord(password);
  const client = await db().pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['bootstrap-admin']);
    const { rows: existing } = await client.query<{ c: number }>('SELECT count(*)::int AS c FROM users WHERE builtin=1');
    if (!existing[0]?.c) {
      await client.query(
        'INSERT INTO users(id,username,role,builtin,mustchangepassword,createdat,salt,hash,tokenver) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [crypto.randomUUID(), env().BOOTSTRAP_ADMIN_USERNAME, 'admin', 1, 1, Date.now(), rec.salt, rec.hash, 0],
      );
      console.log('[bootstrap] created built-in admin; password change required');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
