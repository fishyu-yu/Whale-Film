import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pgFixture } from './pg-fixture.mjs';
import { createQuarkService } from '../dist/lib/quark-service.mjs';
import { QuarkClient } from '../dist/lib/quark-client.mjs';

let fixture;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yingji-quark-test-'));
const admin = { id: 'quark-admin', tokenVer: 0 }, other = { id: 'quark-other', tokenVer: 0 };
before(async () => {
  fixture = await pgFixture();
  for (const user of [admin, other]) await fixture.db.prepare('INSERT INTO users(id,username,role,salt,hash) VALUES(?,?,\'admin\',\'test\',\'test\')').run(user.id, user.id);
});
after(async () => {
  await fixture?.close();
  assert.ok(dir.startsWith(os.tmpdir() + path.sep + 'yingji-quark-test-'));
  fs.rmSync(dir, { recursive: true, force: true });
});
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
function setup(options = {}) {
  const state = { scanned: false, offline: false, invalid: false, validationFails: false, codes: 0, refreshes: 0, polls: 0, ...options };
  let clock = Date.now();
  const encryptionKey = randomBytes(32).toString('base64');
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    if (state.offline) throw new Error('network failure containing sensitive details');
    if (url.pathname === '/oauth/authorize') return response({ qr_data: 'base64-image', query_token: 'private-query-token' });
    if (url.pathname === '/oauth/code') { state.polls++; return state.scanned ? response({ code: 'private-code' }) : response({ status: -1, errno: 11003, error_info: '用户未确认授权' }, 400); }
    if (url.pathname === '/quarkdrive/token') {
      const grant = JSON.parse(init.body);
      if (grant.code) { state.codes++; if (state.onExchange) await state.onExchange(); }
      else state.refreshes++;
      return response({ code: 200, data: { access_token: 'private-access-token', refresh_token: 'private-refresh-' + (state.codes + state.refreshes) } });
    }
    if (state.invalid) { state.invalid = false; return response({ status: -1, errno: 10001, error_info: 'access token invalid' }); }
    if (url.pathname === '/user') return response(state.validationFails ? { status: 500, errno: 500, error_info: 'failure private-access-token' } : { status: 200, errno: 0 });
    if (url.pathname === '/file') {
      const root = [{ fid: 'movies', filename: '电影', isdir: 1 }, { fid: 'other', filename: '其他目录', isdir: 1 }];
      const videos = Array.from({ length: 51 }, (_, i) => ({ fid: 'f' + i, filename: `视频${i}.mp4`, category: 1, size: 1024, updated_at: clock }));
      const all = url.searchParams.get('parent_fid') === '0' ? root : videos;
      const size = Number(url.searchParams.get('page_size')), page = Number(url.searchParams.get('page_index'));
      return response({ data: { total_count: all.length, files: all.slice(page * size, (page + 1) * size) } });
    }
    throw Error('Unexpected endpoint');
  };
  const config = { db: fixture.db, dataDir: dir, encryptionKey, fetchImpl, tokenApi: 'http://relay.test/quarkdrive', now: () => clock };
  return { state, config, service: createQuarkService(config), advance(ms = 2500) { clock += ms; } };
}
async function connect(env, rootPath = '') {
  const source = await env.service.save({ name: '测试网盘', rootPath });
  const login = await env.service.begin(source.id, admin);
  env.state.scanned = true;
  const result = await env.service.poll(source.id, login.loginId, admin);
  assert.equal(result.source.status, 'CONNECTED');
  return result.source;
}

test('扫码会话绑定管理员并加密存储，完成后不向浏览器返回令牌', async () => {
  const env = setup(), source = await env.service.save({ name: '登录测试', rootPath: '电影' });
  const login = await env.service.begin(source.id, admin);
  assert.deepEqual(Object.keys(login).sort(), ['expiresAt', 'loginId', 'qrData']);
  const session = await fixture.db.prepare('SELECT * FROM quark_login_sessions WHERE id=?').get(login.loginId);
  assert.equal(session.payload.includes('private-query-token'), false);
  await assert.rejects(env.service.poll(source.id, login.loginId, other), e => e.code === 'EXPIRED');
  assert.deepEqual(await env.service.poll(source.id, login.loginId, admin), { state: 'pending' });
  await env.service.poll(source.id, login.loginId, admin);
  assert.equal(env.state.polls, 1, '服务端也应限制轮询频率');
  env.advance(); env.state.scanned = true;
  const result = await env.service.poll(source.id, login.loginId, admin);
  assert.equal(result.source.status, 'CONNECTED');
  assert.equal(JSON.stringify(result).includes('private-'), false);
  const saved = await fixture.db.prepare('SELECT * FROM quark_sources WHERE id=?').get(source.id);
  assert.ok(saved.credentials);
  assert.equal(saved.credentials.includes('private-refresh'), false);
  assert.equal(await fixture.db.prepare('SELECT * FROM quark_login_sessions WHERE id=?').get(login.loginId), undefined);
});

test('重启服务后可解密凭证，刷新令牌轮换后再次加密保存', async () => {
  const env = setup(), source = await connect(env);
  const before = (await fixture.db.prepare('SELECT credentials FROM quark_sources WHERE id=?').get(source.id)).credentials;
  const restarted = createQuarkService(env.config);
  assert.equal((await restarted.validate(source.id)).status, 'CONNECTED');
  assert.equal(env.state.refreshes, 1);
  const after = (await fixture.db.prepare('SELECT credentials FROM quark_sources WHERE id=?').get(source.id)).credentials;
  assert.notEqual(before, after);
  env.state.invalid = true;
  assert.equal((await restarted.validate(source.id)).status, 'CONNECTED');
  assert.equal(env.state.refreshes, 2);
  const wrongKey = createQuarkService({ ...env.config, encryptionKey: randomBytes(32).toString('base64') });
  await assert.rejects(wrongKey.validate(source.id), e => e.code === 'CONFIG');
});

test('二维码重取、取消、服务端过期和管理员会话变更均使旧登录失效', async () => {
  const env = setup(), source = await env.service.save({ name: '会话测试' });
  const first = await env.service.begin(source.id, admin), second = await env.service.begin(source.id, admin);
  await assert.rejects(env.service.poll(source.id, first.loginId, admin), e => e.status === 410);
  await assert.rejects(env.service.poll(source.id, second.loginId, { ...admin, tokenVer: 1 }), e => e.status === 410);
  env.advance(300001);
  await assert.rejects(env.service.poll(source.id, second.loginId, admin), e => e.status === 410);
  assert.equal(env.state.polls, 0);
  const third = await env.service.begin(source.id, admin);
  await env.service.cancel(source.id, third.loginId, admin);
  await assert.rejects(env.service.poll(source.id, third.loginId, admin), e => e.status === 410);
});

test('解除绑定会阻止进行中的令牌交换重新写回凭证', async () => {
  const env = setup(), source = await env.service.save({ name: '并发解绑测试' });
  const login = await env.service.begin(source.id, admin);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const exchangeStarted = new Promise(resolve => { entered = resolve; });
  env.state.scanned = true;
  env.state.onExchange = async () => { entered(); await gate; };
  const polling = env.service.poll(source.id, login.loginId, admin);
  await exchangeStarted;
  await env.service.disconnect(source.id); release();
  await assert.rejects(polling, e => e.status === 410);
  const row = await fixture.db.prepare('SELECT * FROM quark_sources WHERE id=?').get(source.id);
  assert.equal(row.credentials, null); assert.equal(row.status, 'DISCONNECTED');
});

test('连接验证失败不误报已连接，上游网络故障不会被当成等待扫码', async () => {
  const env = setup({ scanned: true, validationFails: true }), source = await env.service.save({ name: '异常测试' });
  const login = await env.service.begin(source.id, admin);
  const result = await env.service.poll(source.id, login.loginId, admin);
  assert.equal(result.state, 'done'); assert.equal(result.source.status, 'ERROR');
  assert.equal(result.source.hasCredentials, true);
  assert.equal(JSON.stringify(result).includes('private-access-token'), false);
  env.state.validationFails = false;
  const retry = await env.service.begin(source.id, admin); env.state.offline = true;
  await assert.rejects(env.service.poll(source.id, retry.loginId, admin), e => e.code === 'UPSTREAM');
});

test('目录限定在配置的根目录内，支持分页并拒绝路径穿越', async () => {
  const env = setup(), source = await connect(env, '/电影/');
  const page1 = await env.service.files(source.id), page2 = await env.service.files(source.id, { page: 1 });
  assert.equal(page1.entries.length, 50); assert.equal(page1.hasMore, true);
  assert.equal(page2.entries.length, 1); assert.equal(page2.hasMore, false);
  assert.equal(page2.entries[0].name, '视频50.mp4'); assert.equal(page2.entries[0].isVideo, true);
  await assert.rejects(env.service.files(source.id, { path: '../其他目录' }), e => e.status === 400);
  await assert.rejects(env.service.files(source.id, { page: -1 }), e => e.status === 400);
  const missing = await env.service.save({ id: source.id, name: '目录不存在', rootPath: '不存在' });
  assert.equal(missing.status, 'UNVERIFIED');
  assert.equal((await env.service.validate(source.id)).status, 'ERROR');
});

test('多服务实例通过数据库租约防止并发刷新，来源删除清理登录会话', async () => {
  const env = setup(), source = await env.service.save({ name: '租约测试' });
  const login = await env.service.begin(source.id, admin);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  env.state.scanned = true; env.state.onExchange = async () => { entered(); await gate; };
  const polling = env.service.poll(source.id, login.loginId, admin); await started;
  const second = createQuarkService(env.config);
  await assert.rejects(second.validate(source.id), e => e.code === 'BUSY');
  release(); await polling;
  const pending = await env.service.begin(source.id, admin);
  await env.service.remove(source.id);
  assert.equal(await fixture.db.prepare('SELECT * FROM quark_login_sessions WHERE id=?').get(pending.loginId), undefined);
});

test('本地加密密钥文件重启后复用，公开来源列表不泄露凭证', async () => {
  const env = setup(), config = { ...env.config, encryptionKey: undefined, dataDir: path.join(dir, 'local-key') };
  const service = createQuarkService(config), source = await service.save({ name: '本地密钥' });
  const login = await service.begin(source.id, admin); env.state.scanned = true;
  await service.poll(source.id, login.loginId, admin);
  assert.equal(fs.readFileSync(path.join(config.dataDir, 'quark.key')).length, 32);
  assert.equal((await createQuarkService(config).validate(source.id)).status, 'CONNECTED');
  const { sources } = await service.list();
  assert.equal(sources.some(s => 'credentials' in s || 'refreshToken' in s), false);
});

test('令牌交换拒绝重定向，防止向非配置的目标转发授权信息', async () => {
  const client = new QuarkClient({ deviceId: 'device', fetchImpl: async (url, init) => {
    assert.equal(init.redirect, 'error'); throw Error('redirect');
  } });
  await assert.rejects(client.exchangeCode('code'), e => e.code === 'UPSTREAM');
});
