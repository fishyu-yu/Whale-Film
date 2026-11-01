/* 漫画正文图片「直连 / 代理」的按源判定。

   背景：`imageViewFor()` 原本让 Venera 源的 https 图优先直连，失败再靠前端
   `onerror` 回退代理。实测发现两类源会让这个策略失效：
   1. 防盗链源（漫画人 / dm5）：无 Referer 直连返回 200，但内容是「请到官网
      浏览」的提示图，尺寸与真图完全不同；因为 HTTP 成功，onerror 不触发，
      读者看到的每页都是同一张提示图。
   2. 直接拒绝直连的源（爱看漫、GoDa 等）：首屏每页都先发一次失败请求再回退。

   所以改成「不认识就先走代理 + 后台探测一次并记住结论」：探测比对直连与代理
   的字节数、图片尺寸，结论落盘 24 小时，之后同源直接按结论给地址。
   首次打开某源的一章会走代理（略慢但内容正确），后续章节自动切到直连。 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fetchSourceImage } from './reading-providers.mjs';

const root = path.resolve(import.meta.dirname, '..');
const stateFile = path.join(root, 'data', 'comic-image-direct.json');
const TTL = 24 * 60 * 60 * 1000;
const PROBE_TIMEOUT = 12000;
const DIRECT_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9',
};

let table = read();
const inflight = new Map();

function read() {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function write() {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(table, null, 2));
  } catch { /* 落盘失败只影响下次重启重探，不影响本次判定 */ }
}

function fresh(entry) {
  return entry && typeof entry.checkedAt === 'number' && Date.now() - entry.checkedAt < TTL;
}

/* 已确定的结论：true=可直连，false=必须走代理，undefined=还没探测过。 */
export function directDecision(sourceId, source) {
  const entry = table[sourceId];
  if (!fresh(entry)) return undefined;
  /* 源脚本换过之后，旧的请求头/地址规律不再成立，重新探测。 */
  if (source && entry.stamp && entry.stamp !== stampOf(source)) return undefined;
  return entry.direct === true;
}

/* 用源配置生成指纹，供上面的失效判断使用。 */
function stampOf(source) {
  return crypto.createHash('sha1').update(String(source?.engine || '') + '\n' + JSON.stringify(source?.config || {})).digest('hex').slice(0, 12);
}

export function directDecisionReason(sourceId) {
  const entry = table[sourceId];
  return fresh(entry) ? entry.reason || '' : '';
}

async function readImage(buffer, label) {
  try {
    const meta = await sharp(buffer, { limitInputPixels: 200000000 }).metadata();
    return { width: meta.width || 0, height: meta.height || 0, format: meta.format || '' };
  } catch { return null; }
}

/* 探测：用浏览器同款请求头直连一次，再通过来源脚本代理一次，按内容判断。 */
export async function probeDirectImage(source, url, headers) {
  const signal = AbortSignal.timeout(PROBE_TIMEOUT);
  let direct = null;
  try {
    const response = await fetch(url, { headers: DIRECT_HEADERS, signal, redirect: 'follow' });
    const buffer = Buffer.from(await response.arrayBuffer());
    direct = { ok: response.ok, status: response.status, buffer };
  } catch (error) {
    return { direct: false, reason: `直连请求失败（${error?.name || error?.message || '网络错误'}）` };
  }
  if (!direct.ok) return { direct: false, reason: `直连返回 ${direct.status}` };

  let proxied = null;
  try { proxied = await fetchSourceImage(source, url, headers); } catch { return { direct: true, reason: '代理取图失败，暂按可直连处理' }; }
  if (!proxied?.data?.length) return { direct: true, reason: '代理未返回内容，暂按可直连处理' };

  const directMeta = await readImage(direct.buffer, 'direct');
  const proxyMeta = await readImage(proxied.data, 'proxy');
  if (directMeta && proxyMeta && proxyMeta.width && proxyMeta.height) {
    const dw = Math.abs(directMeta.width - proxyMeta.width) / proxyMeta.width;
    const dh = Math.abs(directMeta.height - proxyMeta.height) / proxyMeta.height;
    if (dw > 0.1 || dh > 0.1) {
      return { direct: false, reason: `直连拿到 ${directMeta.width}x${directMeta.height}，代理是 ${proxyMeta.width}x${proxyMeta.height}（疑防盗链图）` };
    }
    return { direct: true, reason: `直连与代理尺寸一致（${proxyMeta.width}x${proxyMeta.height}）` };
  }
  /* 尺寸读不出来时退化为体积判断：直连明显更小视为防盗链占位图。 */
  if (direct.buffer.length < proxied.data.length * 0.4) {
    return { direct: false, reason: `直连 ${(direct.buffer.length / 1024).toFixed(0)}KB，代理 ${(proxied.data.length / 1024).toFixed(0)}KB` };
  }
  return { direct: true, reason: '体积接近，按可直连处理' };
}

/* 同一源并发只探一次；失败不写死结论，下次打开再试。 */
export async function ensureDirectDecision(source, url, headers) {
  if (!source?.id || !url || !/^https:\/\//i.test(String(url))) return undefined;
  if (fresh(table[source.id])) return table[source.id].direct === true;
  if (inflight.has(source.id)) return inflight.get(source.id);
  const task = (async () => {
    try {
      const result = await probeDirectImage(source, url, headers);
      table[source.id] = { direct: result.direct, reason: result.reason, checkedAt: Date.now(), stamp: stampOf(source) };
      write();
      return result.direct;
    } catch { return undefined; }
    finally { inflight.delete(source.id); }
  })();
  inflight.set(source.id, task);
  return task;
}

/* 源被重新导入/删除后，旧结论不再可信。 */
export function forgetDirectDecision(sourceId) {
  if (table[sourceId]) { delete table[sourceId]; write(); }
}
