import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import iconv from 'iconv-lite';

const blocked = message => Object.assign(new Error(message), { code: 'SOURCE_NETWORK' });
export function isPublicLegadoAddress(address) {
  if (!net.isIPv4(address)) return false; // 最小版本拒绝全部 IPv6，避免映射/隧道地址绕过。
  const [a, b, c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 2))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}
export async function resolveLegadoAddress(hostname, lookup = dns.lookup) {
  const host = hostname.replace(/^\[|\]$/g, '');
  const records = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { family: 4, all: true, verbatim: true });
  if (!records.length || records.some(row => !isPublicLegadoAddress(row.address))) throw blocked('书源地址不是允许的公网 IPv4 地址');
  return records[0];
}

// 不采用“先解析再 fetch”：连接的 lookup 固定到已检查的 IP，保留原 Host 和 TLS 证书校验。
export function createLegadoFetcher({ lookup = dns.lookup, request: requestTransport } = {}) {
return async function fetchLegadoText(value, { origin, maxBytes = 2 * 1024 * 1024, timeoutMs = 10000, method = 'GET', body, charset, binary = false } = {}) {
  if (!['GET', 'POST'].includes(method) || body !== undefined && (method !== 'POST' || typeof body !== 'string' || Buffer.byteLength(body) > 16384)) throw blocked('不支持的请求方法或正文');
  if (charset && !['utf-8', 'utf8', 'gbk', 'gb2312', 'gb18030'].includes(charset.toLowerCase())) throw blocked('不支持的页面编码');
  const deadline = Date.now() + timeoutMs;
  let target = new URL(value);
  const allowedOrigin = origin || target.origin;
  for (let hop = 0; hop <= 3; hop++) {
    if (!/^https?:$/.test(target.protocol) || target.origin !== allowedOrigin || target.username || target.password || !['', '80', '443'].includes(target.port)) throw blocked('书源跳转或请求必须保持同源标准 HTTP(S)');
    let timer;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw blocked('书源请求超时');
    const response = await new Promise((resolve, reject) => {
      let request;
      const fail = error => { clearTimeout(timer); request?.destroy(); reject(error); };
      timer = setTimeout(() => fail(blocked('书源请求超时')), remaining);
      resolveLegadoAddress(target.hostname, lookup).then(record => {
        if (Date.now() >= deadline) return;
        request = (requestTransport || (target.protocol === 'https:' ? https : http).request)(target, {
          agent: false, method, maxHeaderSize: 16384,
          headers: { 'User-Agent': 'YingjiReader/1.0', Accept: 'text/html,application/json', 'Accept-Encoding': 'identity', ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=' + (charset || 'utf-8') } : {}) },
          lookup: (_host, options, callback) => options.all ? callback(null, [record]) : callback(null, record.address, record.family),
        }, res => {
          if (res.statusCode >= 300 && res.statusCode < 400) {
            const location = res.headers.location;
            res.destroy(); clearTimeout(timer);
            if (!location) return reject(blocked('无效重定向'));
            if (res.statusCode === 303 || method === 'POST' && [301, 302].includes(res.statusCode)) { method = 'GET'; body = undefined; }
            return resolve({ location });
          }
          if (res.statusCode !== 200 || (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) return fail(blocked('来源 HTTP 状态或编码不支持'));
          if (Number(res.headers['content-length']) > maxBytes) return fail(blocked('书源响应过大'));
          const chunks = []; let size = 0;
          res.on('data', chunk => {
            size += chunk.length;
            if (size > maxBytes) { res.destroy(); fail(blocked('书源响应过大')); } else chunks.push(chunk);
          });
          res.on('error', fail);
          res.on('end', () => {
            clearTimeout(timer);
            const data = Buffer.concat(chunks);
            if (binary) {
              const mime = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
              if (!/^image\/(?:jpeg|png|gif|webp|avif)$/.test(mime)) return reject(blocked('来源未返回支持的封面图片'));
              return resolve({ data, mime, url: target.toString() });
            }
            const detected = /charset\s*=\s*["']?([\w-]+)/i.exec(res.headers['content-type'] || '')?.[1] || /charset\s*=\s*["']?([\w-]+)/i.exec(data.subarray(0, 4096).toString('ascii'))?.[1];
            const encoding = charset || detected || 'utf-8';
            if (!['utf-8', 'utf8', 'gbk', 'gb2312', 'gb18030', 'big5'].includes(encoding.toLowerCase())) return reject(blocked('来源页面编码不支持'));
            resolve({ text: iconv.decode(data, encoding), url: target.toString() });
          });
        });
        request.on('error', fail);
        request.end(body === undefined ? undefined : iconv.encode(body, charset || 'utf-8'));
      }).catch(fail);
    });
    if (!response.location) return response;
    target = new URL(response.location, target);
  }
  throw blocked('书源重定向次数过多');
};
}
export const fetchLegadoText = createLegadoFetcher();
