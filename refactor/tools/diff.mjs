/* Pixel diff between two screenshots of the same viewport. */
import fs from 'node:fs';
import zlib from 'node:zlib';
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { PNG } = (() => { try { return require(PWC + '/lib/utilsBundle'); } catch { return {}; } })();
const [a, b] = process.argv.slice(2);
if (!PNG) { console.log('PNG decoder unavailable; install pngjs'); process.exit(2); }
const pa = PNG.sync.read(fs.readFileSync(a));
const pb = PNG.sync.read(fs.readFileSync(b));
const w = Math.min(pa.width, pb.width), h = Math.min(pa.height, pb.height);
let diff = 0;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const i = (y * pa.width + x) * 4, j = (y * pb.width + x) * 4;
    if (Math.abs(pa.data[i] - pb.data[j]) > 8 || Math.abs(pa.data[i + 1] - pb.data[j + 1]) > 8 || Math.abs(pa.data[i + 2] - pb.data[j + 2]) > 8) diff++;
  }
}
console.log(`${a} vs ${b}: ${((diff / (w * h)) * 100).toFixed(3)}% differ (${w}x${h})`);
