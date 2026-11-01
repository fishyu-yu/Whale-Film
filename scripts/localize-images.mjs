/* 把远端海报、背景图下载到本地 assets，避免 images.metahub.space
   在当前网络不可达时首页轮播黑屏、货架海报破图。
   用法：node --env-file=.local-postgres/app.env scripts/localize-images.mjs
   可选：--fields=poster,backdrop  --limit=20  --concurrency=5  --dry-run
   下载走 images.weserv.nl 代理（已在服务端海报来源白名单内），落盘复用 saveImage 转 WebP。 */
import { db } from '../backend/lib/db.mjs';
import { saveImage } from '../backend/lib/images.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const hit = args.find(arg => arg.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const fields = option('fields', 'poster,backdrop').split(',').map(value => value.trim()).filter(Boolean);
const limit = Number(option('limit', '0')) || 0;
const concurrency = Math.min(8, Number(option('concurrency', '5')) || 5);
const dryRun = args.includes('--dry-run');
const proxy = 'https://images.weserv.nl/?url=';
const isRemote = value => /^https?:\/\//i.test(String(value || ''));

const log = (...parts) => console.log(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...parts);

/* 仅处理海报与背景图；片名图已下线。 */
function sourceFor(row, field) {
  return row[field];
}

/* 小海报在 2x 屏上偏糊，统一换成 medium。 */
function upgrade(url) {
  return String(url).replace('/poster/small/', '/poster/medium/');
}

async function download(url) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(proxy + encodeURIComponent(upgrade(url).replace(/^https?:\/\//, '')), {
        signal: AbortSignal.timeout(45000),
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length) throw new Error('空响应');
      return await saveImage(buffer);
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 900 * attempt));
    }
  }
  throw lastError;
}

const rows = await db.prepare('SELECT id,poster,backdrop FROM movies ORDER BY ord,id').all();
const pending = rows.filter(row => fields.some(field => isRemote(row[field])));
const targets = limit ? pending.slice(0, limit) : pending;
log(`共 ${rows.length} 条，待处理 ${targets.length} 条，字段 ${fields.join('/')}`);

let cursor = 0, done = 0, skipped = 0;
const failures = [];

async function worker() {
  while (cursor < targets.length) {
    const row = targets[cursor++];
    const patch = {};
    for (const field of fields) {
      const source = sourceFor(row, field);
      if (!source) { skipped++; continue; }
      if (!isRemote(source)) { skipped++; continue; }
      if (dryRun) { log('[dry]', row.id, field, source); continue; }
      try {
        patch[field] = await download(source);
      } catch (error) {
        failures.push(`${row.id} ${field}: ${error.message}`);
        log('[失败]', row.id, field, error.message);
      }
    }
    const keys = Object.keys(patch);
    if (keys.length) {
      await db.prepare(`UPDATE movies SET ${keys.map(key => `${key}=?`).join(',')} WHERE id=?`)
        .run(...keys.map(key => patch[key]), row.id);
    }
    done++;
    if (done % 10 === 0 || done === targets.length) log(`进度 ${done}/${targets.length}`);
  }
}

await Promise.all(Array.from({ length: concurrency }, worker));
log(`完成：${done} 条，跳过 ${skipped} 项，失败 ${failures.length} 项`);
for (const item of failures.slice(0, 30)) log('  失败:', item);
await db.close();
if (failures.length) process.exitCode = 1;
