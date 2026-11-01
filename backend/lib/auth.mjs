/* 认证层：密码哈希、HMAC 会话 token、Cookie、登录/注册限流 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { db, dataDir, getUserById } from './db.mjs';

const scryptAsync = promisify(crypto.scrypt);

const secretFile = path.join(dataDir, 'secret.key');
const getSecret = () => {
  if(process.env.SESSION_SECRET){if(process.env.SESSION_SECRET.length<32)throw new Error('SESSION_SECRET must have at least 32 characters');return process.env.SESSION_SECRET;}
  if(process.env.NODE_ENV==='production')throw new Error('Production requires a shared SESSION_SECRET');
  try { const existing=fs.readFileSync(secretFile,'utf8').trim();if(existing.length<32)throw new Error('Invalid session secret file');return existing; } catch(e){if(e.code!=='ENOENT')throw e;}
  const secret = crypto.randomBytes(32).toString('hex');
  try{fs.writeFileSync(secretFile,secret,{mode:0o600,flag:'wx'});return secret;}
  catch(e){if(e.code!=='EEXIST')throw e;return fs.readFileSync(secretFile,'utf8').trim();}
};
const SECRET = getSecret();

/* ---------- passwords ---------- */

export function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
export async function makePasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scryptAsync(password, salt, 64)).toString('hex');
  return { salt, hash };
}
export async function verifyPassword(user, password) {
  try {
    const a = Buffer.from((await scryptAsync(password, user.salt, 64)).toString('hex'), 'hex');
    const b = Buffer.from(user.hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

/* ---------- sessions (HMAC-signed token) ---------- */

export const SESSION_TTL = 7 * 24 * 3600 * 1000;
const b64u = s => Buffer.from(s).toString('base64url');
const unb64u = s => Buffer.from(s, 'base64url').toString();
function sign(value) {
  return crypto.createHmac('sha256', SECRET).update(value).digest('base64url');
}
export function makeToken(userId, tokenVer = 0) {
  const payload = b64u(JSON.stringify({ id: userId, ver: tokenVer, exp: Date.now() + SESSION_TTL }));
  return `${payload}.${sign(payload)}`;
}
export function parseToken(token) {
  if (typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot < 0) return null;
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  const expect = sign(payload);
  const a = Buffer.from(sig), b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(unb64u(payload));
    if (typeof data.id !== 'string' || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    if (typeof data.ver !== 'number') data.ver = 0;
    return data;
  } catch { return null; }
}
export function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {try{return decodeURIComponent(part.slice(eq + 1).trim());}catch{return null;}}
  }
  return null;
}
const sameSiteRaw = String(process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
const sameSite = sameSiteRaw === 'none' ? 'None' : sameSiteRaw === 'strict' ? 'Strict' : 'Lax';
const cookieSecure = process.env.NODE_ENV === 'production' || sameSite === 'None';
const cookieFlags = `Path=/; HttpOnly; SameSite=${sameSite}${cookieSecure ? '; Secure' : ''}`;
export function sessionCookie(token) {
  return `yingji_session=${encodeURIComponent(token)}; ${cookieFlags}; Max-Age=${SESSION_TTL / 1000}`;
}
export const clearedCookie = `yingji_session=; ${cookieFlags}; Max-Age=0`;

export async function currentUser(req) {
  let token = null;
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  if (!token) token = readCookie(req, 'yingji_session');
  if (!token) return null;
  const payload = parseToken(token);
  if (!payload) return null;
  const user = await getUserById(payload.id);
  /* tokenVer 不匹配说明密码已更改/被重置，旧会话立即失效 */
  if (!user || payload.ver !== user.tokenVer) return null;
  return user;
}

/* ---------- 限流（登录 20 次/5 分钟·IP，注册 10 次/小时·IP） ---------- */

export const registerAttempts = 'register';
export async function rateLimit(namespace, ip, max, windowMs) {
  const now=Date.now(),key=namespace+':'+crypto.createHash('sha256').update(ip).digest('hex');
  const r=await db.prepare(`INSERT INTO rate_limits(key,started_at,amount) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET started_at=CASE WHEN rate_limits.started_at<=? THEN excluded.started_at ELSE rate_limits.started_at END,
    amount=CASE WHEN rate_limits.started_at<=? THEN 1 ELSE LEAST(rate_limits.amount+1,100000) END RETURNING amount`).get(key,now,now-windowMs,now-windowMs);
  return r.amount<=max;
}
export function allowLogin(ip) { return rateLimit('login', ip, 20, 5 * 60 * 1000); }

/* ---------- 其他 ---------- */

export const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5]{2,24}$/;
export function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, builtin: !!u.builtin, mustChangePassword: !!u.mustChangePassword, createdAt: u.createdAt };
}
