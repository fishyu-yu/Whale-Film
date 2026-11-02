import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve('apps/api');
const bases = [
  'src/features/reading/x.ts', 'src/auth/x.ts', 'src/lib/x.ts', 'src/routes/x.ts',
  'dist/features/reading/x.js', 'dist/auth/x.js', 'dist/lib/x.js', 'dist/routes/x.js',
];
const rels = ['../../../../frontend/assets', '../../../../../frontend/assets', '../../../../backend/data', '../../../../../backend/data'];
for (const base of bases) {
  const dir = path.dirname(path.join(root, base));
  for (const rel of rels) {
    const p = path.resolve(dir, rel);
    if (p.endsWith(path.join('yingji-cinema', 'frontend', 'assets')) || p.endsWith(path.join('yingji-cinema', 'backend', 'data'))) {
      console.log('OK  ', base.padEnd(34), rel, '->', p.slice(-40));
    }
  }
}
