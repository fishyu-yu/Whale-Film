/* First-load budget gate: reads the built web bundle and fails when the gzip
   budgets in the task are exceeded (JS <= 80 KB, CSS <= 30 KB). */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dist = path.resolve('apps/web/dist');
const JS_BUDGET = 80 * 1024;
const CSS_BUDGET = 30 * 1024;

if (!fs.existsSync(dist)) {
  console.error('apps/web/dist is missing; run `npm run build -w @yingji/web` first');
  process.exit(1);
}

const files = [];
const walk = dir => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(full);
  }
};
walk(dist);

const gz = file => zlib.gzipSync(fs.readFileSync(file), { level: 9 }).length;
const js = files.filter(f => f.endsWith('.js'));
const css = files.filter(f => f.endsWith('.css'));
const jsTotal = js.reduce((sum, f) => sum + gz(f), 0);
const cssTotal = css.reduce((sum, f) => sum + gz(f), 0);

/* Every <script>/<link> the initial HTML pulls in counts toward first load. */
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const initial = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(m => m[1]);

console.log('initial requests in index.html:', initial.length);
for (const f of js) console.log('  js ', path.relative(dist, f), (gz(f) / 1024).toFixed(1) + ' KB gz');
for (const f of css) console.log('  css', path.relative(dist, f), (gz(f) / 1024).toFixed(1) + ' KB gz');
console.log(`total js ${(jsTotal / 1024).toFixed(1)} KB gz (budget 80), css ${(cssTotal / 1024).toFixed(1)} KB gz (budget 30)`);

if (jsTotal > JS_BUDGET) { console.error('JS budget exceeded'); process.exit(1); }
if (cssTotal > CSS_BUDGET) { console.error('CSS budget exceeded'); process.exit(1); }
