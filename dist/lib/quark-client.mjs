import { createHash, randomBytes } from 'node:crypto';

// Adapted from the user-supplied Whale-Film archive. This uses the unofficial
// Quark TV protocol and a token relay; it is not an official OAuth integration.
const API = 'https://open-api-drive.quark.cn';
const CLIENT_ID = 'd3194e61504e493eb6222857bccfed94';
const SIGN_KEY = 'kw2dvtd7p4t3pjl2d9ed9yc8yej8kw2d';
const APP_VER = '1.8.2.2';
const DEVICE = {
  device_brand: 'Xiaomi', platform: 'tv', device_name: 'M2004J7AC',
  device_model: 'M2004J7AC', build_device: 'M2004J7AC', build_product: 'M2004J7AC',
  device_gpu: 'Adreno (TM) 550', activity_rect: '{}',
};
export const DEFAULT_TOKEN_API = 'http://api.extscreen.com/quarkdrive';
export class QuarkError extends Error {
  constructor(message, status = 502, code = 'UPSTREAM') {
    super(message); this.status = status; this.code = code;
  }
}
export const newDeviceId = () => randomBytes(16).toString('hex');
const hash = (alg, value) => createHash(alg).update(value).digest('hex');
const isAuthError = b => (b.status === -1 && [10001, 11001].includes(b.errno)) || /access[ _-]?token.{0,24}(?:invalid|expir|失效|过期)|(?:invalid|expired).{0,16}access[ _-]?token/i.test(b.error_info || '');
const hasError = b => (b.status ?? 0) >= 400 || (b.errno ?? 0) !== 0 || b.status === -1;

export class QuarkClient {
  constructor({ deviceId, refreshToken = '', onRefreshToken, fetchImpl = fetch, tokenApi = process.env.QUARK_TOKEN_API || DEFAULT_TOKEN_API }) {
    this.deviceId = deviceId;
    this.refreshToken = refreshToken;
    this.accessToken = '';
    this.onRefreshToken = onRefreshToken;
    this.fetch = fetchImpl;
    const url = new URL(tokenApi);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new QuarkError('夸克授权服务地址配置无效', 503, 'CONFIG');
    }
    this.tokenApi = url.href.replace(/\/+$/, '');
  }

  async request(url, options, signal, { polling = false } = {}) {
    let res;
    try {
      res = await this.fetch(url, {
        ...options, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
    } catch {
      throw new QuarkError('无法连接夸克授权服务，请稍后重试');
    }
    // The live TV endpoint returns HTTP 400 / errno 11003 until confirmation.
    if (!res.ok && !(polling && res.status === 400)) throw new QuarkError(`夸克服务暂时不可用（HTTP ${res.status}）`);
    try {
      const body = await res.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Invalid envelope');
      return body;
    }
    catch { throw new QuarkError('夸克服务返回了无效数据'); }
  }

  async call(path, params, signal, { retried = false, polling = false } = {}) {
    const ts = String(Date.now());
    const url = new URL(API + path);
    for (const [k, v] of Object.entries({
      req_id: hash('md5', this.deviceId + ts), access_token: this.accessToken,
      app_ver: APP_VER, device_id: this.deviceId, channel: 'GENERAL', ...DEVICE, ...params,
    })) url.searchParams.set(k, String(v));
    const body = await this.request(url, { headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (Linux; U; Android 13; zh-cn; M2004J7AC Build/UKQ1.231108.001) AppleWebKit/533.1 (KHTML, like Gecko) Mobile Safari/533.1',
      'x-pan-tm': ts, 'x-pan-token': hash('sha256', `GET&${path}&${ts}&${SIGN_KEY}`), 'x-pan-client-id': CLIENT_ID,
    } }, signal, { polling });
    if (isAuthError(body)) {
      if (!retried && this.refreshToken) {
        await this.refresh(signal);
        return this.call(path, params, signal, { retried: true, polling });
      }
      throw new QuarkError('夸克登录已失效，请重新扫码', 401, 'AUTH');
    }
    if (hasError(body)) {
      const info = String(body.error_info || '');
      if (polling && /expir|过期|失效|取消|cancel|denied|拒绝/i.test(info)) {
        throw new QuarkError('二维码已过期或授权已取消，请重新获取', 410, 'EXPIRED');
      }
      if (polling && /not.?scan|not.?confirm|waiting|pending|未扫码|未扫描|未确认|等待|未授权|code.*not.*(?:exist|found)/i.test(info)) return {};
      throw new QuarkError('夸克接口请求失败，请稍后重试');
    }
    return body;
  }

  async beginLogin(signal) {
    const body = await this.call('/oauth/authorize', {
      auth_type: 'code', client_id: CLIENT_ID, scope: 'netdisk', qrcode: '1', qr_width: '460', qr_height: '460',
    }, signal);
    if (typeof body.qr_data !== 'string' || !body.qr_data || body.qr_data.length > 2 * 1024 * 1024 || typeof body.query_token !== 'string' || !body.query_token) {
      throw new QuarkError('夸克未返回有效二维码');
    }
    return { qrData: body.qr_data, queryToken: body.query_token };
  }

  async pollLogin(queryToken, signal) {
    const body = await this.call('/oauth/code', { client_id: CLIENT_ID, scope: 'netdisk', query_token: queryToken }, signal, { polling: true });
    return typeof body.code === 'string' && body.code ? body.code : null;
  }

  async token(grant, signal) {
    const body = await this.request(this.tokenApi + '/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ req_id: hash('md5', this.deviceId + Date.now()), app_ver: APP_VER,
        device_id: this.deviceId, channel: 'GENERAL', ...DEVICE, ...grant }),
    }, signal);
    if (body.code !== 200 || typeof body.data?.access_token !== 'string' || !body.data.access_token || typeof body.data.refresh_token !== 'string' || !body.data.refresh_token) {
      throw new QuarkError('夸克授权已失效或令牌交换失败，请重新扫码', 401, 'AUTH');
    }
    this.accessToken = body.data.access_token;
    this.refreshToken = body.data.refresh_token;
    await this.onRefreshToken?.(this.refreshToken);
    return { refreshToken: this.refreshToken };
  }
  exchangeCode(code, signal) { return this.token({ code }, signal); }
  async refresh(signal) {
    if (!this.refreshToken) throw new QuarkError('请先扫码登录夸克网盘', 401, 'AUTH');
    return this.token({ refresh_token: this.refreshToken }, signal);
  }
  async userInfo(signal) {
    if (!this.accessToken) await this.refresh(signal);
    await this.call('/user', { method: 'user_info' }, signal);
  }
  async list(parentFid, pageIndex = 0, pageSize = 50, signal) {
    if (!this.accessToken) await this.refresh(signal);
    const body = await this.call('/file', { method: 'list', parent_fid: parentFid, order_by: '1', desc: '0',
      category: '', source: '', ex_source: '', list_all: '0', page_size: String(pageSize), page_index: String(pageIndex) }, signal);
    if (!Array.isArray(body.data?.files)) throw new QuarkError('夸克未返回有效目录数据');
    const entries = body.data.files.map(f => ({
      fid: String(f.fid), name: String(f.filename || ''), isDir: Number(f.isdir) === 1,
      isVideo: Number(f.category) === 1 || /\.(mp4|mkv|avi|mov|webm|m4v|ts|m2ts|flv|wmv)$/i.test(f.filename || ''),
      size: Math.max(0, Number(f.size) || 0), updatedAt: Math.max(0, Number(f.updated_at) || 0),
    }));
    return { entries, hasMore: (pageIndex + 1) * pageSize < Number(body.data.total_count || 0) };
  }
}
