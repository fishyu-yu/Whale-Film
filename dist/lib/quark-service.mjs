import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { QuarkClient, QuarkError, newDeviceId, DEFAULT_TOKEN_API } from './quark-client.mjs';

const LOGIN_MS = 5 * 60 * 1000;
export function publicSource(row) {
  return { id: row.id, name: row.name, rootPath: row.root_path, hasCredentials: !!row.credentials,
    status: row.status, message: row.message, checkedAt: row.checked_at, updatedAt: row.updated_at };
}
function cleanPath(value) {
  const text = String(value || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const parts = text.split('/').filter(Boolean);
  if (text.length > 500 || parts.length > 12 || parts.some(s => s === '.' || s === '..' || /[\u0000-\u001f]/.test(s))) {
    throw new QuarkError('目录路径无效，请填写网盘中的文件夹名称', 400, 'INPUT');
  }
  return parts.join('/');
}

// The local key survives restarts independently of the login-session secret.
// Production instances must share an explicit encryption key through deployment secrets.
function createVault(dataDir, providedKey) {
  let key;
  const getKey = () => {
    if (key) return key;
    const raw = providedKey || process.env.CREDENTIALS_ENCRYPTION_KEY;
    if (raw) {
      key = Buffer.from(raw, 'base64');
      if (key.length !== 32) { key = null; throw new QuarkError('凭证加密密钥需为 Base64 编码的 32 字节，请检查服务端配置', 503, 'CONFIG'); }
    } else {
      if (process.env.NODE_ENV === 'production') throw new QuarkError('请先在服务端配置 CREDENTIALS_ENCRYPTION_KEY', 503, 'CONFIG');
      fs.mkdirSync(dataDir, { recursive: true });
      const file = path.join(dataDir, 'quark.key');
      try { key = fs.readFileSync(file); }
      catch (e) {
        if (e.code !== 'ENOENT') throw e;
        const generated = randomBytes(32);
        try { fs.writeFileSync(file, generated, { mode: 0o600, flag: 'wx' }); key = generated; }
        catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; key = fs.readFileSync(file); }
      }
      if (key.length !== 32) { key = null; throw new QuarkError('本地夸克凭证密钥无效，请恢复原密钥', 503, 'CONFIG'); }
    }
    return key;
  };
  return {
    ready: () => { getKey(); },
    seal(value) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', getKey(), iv);
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    open(value) {
      try {
        const bytes = Buffer.from(value, 'base64'), cipher = createDecipheriv('aes-256-gcm', getKey(), bytes.subarray(0, 12));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
      } catch (e) {
        if (e instanceof QuarkError) throw e;
        throw new QuarkError('无法解密夸克凭证，请检查原加密密钥或重新扫码', 503, 'CONFIG');
      }
    },
  };
}

export function createQuarkService({ db, dataDir, fetchImpl = fetch, tokenApi, encryptionKey, now = Date.now }) {
  const vault = createVault(dataDir, encryptionKey), clients = new Map();
  const clientOptions = { fetchImpl, tokenApi };
  const source = async id => {
    const row = await db.prepare('SELECT * FROM quark_sources WHERE id=?').get(id);
    if (!row) throw new QuarkError('夸克来源不存在', 404, 'INPUT');
    return row;
  };
  async function withLease(id, fn) {
    const leaseId = randomUUID();
    const row = await db.prepare('UPDATE quark_sources SET busy_token=?,busy_until=? WHERE id=? AND busy_until<=? RETURNING *').get(leaseId, now() + 45000, id, now());
    if (!row) { await source(id); throw new QuarkError('该网盘正在处理请求，请稍后重试', 409, 'BUSY'); }
    try { return await fn(row, AbortSignal.timeout(25000), leaseId); }
    finally { await db.prepare('UPDATE quark_sources SET busy_token=\'\',busy_until=0 WHERE id=? AND busy_token=?').run(id, leaseId); }
  }
  function attachClient(row, client) {
    const entry = { signature: row.credentials, client };
    client.onRefreshToken = async refreshToken => {
      const credentials = vault.seal({ deviceId: client.deviceId, refreshToken });
      const changed = await db.prepare('UPDATE quark_sources SET credentials=?,updated_at=? WHERE id=? AND credentials=?').run(credentials, now(), row.id, entry.signature);
      if (!changed.changes) throw new QuarkError('网盘授权已更新，请重试', 409, 'CHANGED');
      entry.signature = credentials;
    };
    clients.delete(row.id);
    clients.set(row.id, entry);
    if (clients.size > 20) clients.delete(clients.keys().next().value);
    return entry;
  }
  function getClient(row) {
    if (!row.credentials) throw new QuarkError('请先扫码登录夸克网盘', 401, 'AUTH');
    const cached = clients.get(row.id);
    return cached?.signature === row.credentials ? cached : attachClient(row, new QuarkClient({ ...clientOptions, ...vault.open(row.credentials) }));
  }
  async function connectionStatus(row, entry, leaseId, error) {
    const status = error ? error.code === 'AUTH' ? 'EXPIRED' : 'ERROR' : 'CONNECTED';
    const updated = await db.prepare('UPDATE quark_sources SET status=?,message=?,checked_at=? WHERE id=? AND credentials=? AND busy_token=? RETURNING *').get(
      status, error ? error.message : '夸克网盘已连接', now(), row.id, entry.signature, leaseId);
    if (!updated) throw new QuarkError('网盘授权已更改，请刷新页面', 409, 'CHANGED');
    return publicSource(updated);
  }
  async function resolveFolder(client, folderPath, signal) {
    let fid = '0';
    for (const segment of folderPath.split('/').filter(Boolean)) {
      let found;
      for (let page = 0; page < 1000; page++) {
        const result = await client.list(fid, page, 100, signal);
        found = result.entries.find(e => e.isDir && e.name === segment);
        if (found || !result.hasMore) break;
      }
      if (!found) throw new QuarkError(`找不到文件夹：${segment}`, 404, 'FOLDER');
      fid = found.fid;
    }
    return fid;
  }
  async function verify(row, entry, signal, leaseId) {
    try {
      await entry.client.userInfo(signal);
      await resolveFolder(entry.client, row.root_path, signal);
      return await connectionStatus(row, entry, leaseId);
    } catch (e) {
      if (!(e instanceof QuarkError) || ['CHANGED', 'CONFIG'].includes(e.code)) throw e;
      return connectionStatus(row, entry, leaseId, e);
    }
  }
  return {
    async list() {
      const rows = await db.prepare('SELECT * FROM quark_sources ORDER BY created_at,id').all();
      let relay;
      try { const url = new URL(tokenApi || process.env.QUARK_TOKEN_API || DEFAULT_TOKEN_API); relay = { host: url.host, secure: url.protocol === 'https:' }; }
      catch { relay = { host: '配置无效', secure: false }; }
      return { sources: rows.map(publicSource), relay };
    },
    async save(input) {
      const name = String(input.name || '').trim(), rootPath = cleanPath(input.rootPath);
      if (!name || name.length > 60) throw new QuarkError('来源名称需为 1–60 个字符', 400, 'INPUT');
      return db.transaction(async () => {
        await db.lock('quark-sources');
        if (input.id) {
          const previous = await db.prepare('SELECT * FROM quark_sources WHERE id=? FOR UPDATE').get(input.id);
          if (!previous) throw new QuarkError('夸克来源不存在', 404, 'INPUT');
          if (previous.busy_until > now()) throw new QuarkError('网盘正在处理请求，请稍后保存', 409, 'BUSY');
          await db.prepare('UPDATE quark_sources SET name=?,root_path=?,status=?,message=?,updated_at=? WHERE id=?').run(name, rootPath,
            rootPath === previous.root_path ? previous.status : previous.credentials ? 'UNVERIFIED' : 'DISCONNECTED',
            rootPath === previous.root_path ? previous.message : '', now(), previous.id);
          await db.prepare('DELETE FROM quark_login_sessions WHERE source_id=?').run(previous.id);
          return publicSource(await source(previous.id));
        }
        if ((await db.prepare('SELECT count(*) c FROM quark_sources').get()).c >= 20) throw new QuarkError('最多保存 20 个夸克来源', 400, 'INPUT');
        const id = randomUUID();
        await db.prepare('INSERT INTO quark_sources(id,name,root_path,created_at,updated_at) VALUES(?,?,?,?,?)').run(id, name, rootPath, now(), now());
        return publicSource(await source(id));
      })();
    },
    async begin(id, admin) {
      vault.ready();
      return withLease(id, async (row, signal, leaseId) => {
        const deviceId = newDeviceId(), client = new QuarkClient({ ...clientOptions, deviceId });
        const { qrData, queryToken } = await client.beginLogin(signal);
        const loginId = randomUUID(), expiresAt = now() + LOGIN_MS;
        await db.transaction(async () => {
          await db.prepare('DELETE FROM quark_login_sessions WHERE expires_at<=? OR source_id=?').run(now(), id);
          const inserted = await db.prepare(`INSERT INTO quark_login_sessions(id,source_id,admin_id,admin_version,payload,expires_at)
            SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM quark_sources WHERE id=? AND busy_token=?)`).run(
            loginId, id, admin.id, admin.tokenVer, vault.seal({ deviceId, queryToken }), expiresAt, id, leaseId);
          if (!inserted.changes) throw new QuarkError('登录已取消，请重新获取二维码', 409, 'CHANGED');
        })();
        return { loginId, qrData, expiresAt };
      });
    },
    async poll(id, loginId, admin) {
      return withLease(id, async (row, signal, leaseId) => {
        const session = await db.prepare('SELECT * FROM quark_login_sessions WHERE id=? AND source_id=? AND admin_id=? AND admin_version=?').get(loginId, id, admin.id, admin.tokenVer);
        if (!session || session.expires_at <= now()) {
          if (session) await db.prepare('DELETE FROM quark_login_sessions WHERE id=?').run(loginId);
          throw new QuarkError('二维码已过期或已取消，请重新获取', 410, 'EXPIRED');
        }
        if (session.last_polled > now() - 2000) return { state: 'pending' };
        await db.prepare('UPDATE quark_login_sessions SET last_polled=? WHERE id=?').run(now(), loginId);
        const { deviceId, queryToken } = vault.open(session.payload);
        const client = new QuarkClient({ ...clientOptions, deviceId });
        const code = await client.pollLogin(queryToken, signal);
        if (!code) return { state: 'pending' };
        const { refreshToken } = await client.exchangeCode(code, signal);
        const credentials = vault.seal({ deviceId, refreshToken });
        const saved = await db.transaction(async () => {
          const updated = await db.prepare(`UPDATE quark_sources SET credentials=?,status='UNVERIFIED',message='',updated_at=?
            WHERE id=? AND busy_token=? AND EXISTS(SELECT 1 FROM quark_login_sessions WHERE id=? AND expires_at>?) RETURNING *`).get(credentials, now(), id, leaseId, loginId, now());
          if (!updated) throw new QuarkError('二维码已过期或已取消，请重新扫码', 410, 'EXPIRED');
          await db.prepare('DELETE FROM quark_login_sessions WHERE id=?').run(loginId);
          return updated;
        })();
        const entry = attachClient(saved, client);
        const verified = await verify(saved, entry, signal, leaseId);
        return { state: 'done', source: verified };
      });
    },
    async cancel(id, loginId, admin) {
      await db.prepare('DELETE FROM quark_login_sessions WHERE id=? AND source_id=? AND admin_id=?').run(loginId, id, admin.id);
    },
    async disconnect(id) {
      return db.transaction(async () => {
        const updated = await db.prepare(`UPDATE quark_sources SET credentials=NULL,status='DISCONNECTED',message='',checked_at=NULL,
          updated_at=?,busy_token='',busy_until=0 WHERE id=? RETURNING *`).get(now(), id);
        if (!updated) throw new QuarkError('夸克来源不存在', 404, 'INPUT');
        await db.prepare('DELETE FROM quark_login_sessions WHERE source_id=?').run(id);
        clients.delete(id);
        return publicSource(updated);
      })();
    },
    async remove(id) {
      const result = await db.prepare('DELETE FROM quark_sources WHERE id=?').run(id);
      if (!result.changes) throw new QuarkError('夸克来源不存在', 404, 'INPUT');
      clients.delete(id);
    },
    async validate(id) {
      return withLease(id, async (row, signal, leaseId) => verify(row, getClient(row), signal, leaseId));
    },
    async files(id, { path: relativePath = '', page = 0 } = {}) {
      relativePath = cleanPath(relativePath);
      if (!Number.isSafeInteger(page) || page < 0 || page > 10000) throw new QuarkError('目录分页参数无效', 400, 'INPUT');
      return withLease(id, async (row, signal, leaseId) => {
        const entry = getClient(row);
        try {
          const fid = await resolveFolder(entry.client, [row.root_path, relativePath].filter(Boolean).join('/'), signal);
          const result = await entry.client.list(fid, page, 50, signal);
          const state = await connectionStatus(row, entry, leaseId);
          return { ...result, path: relativePath, page, source: state };
        } catch (e) {
          if (e instanceof QuarkError && ['AUTH', 'UPSTREAM'].includes(e.code)) await connectionStatus(row, entry, leaseId, e);
          throw e;
        }
      });
    },
  };
}
