import fs from 'node:fs';
import { importLegadoSource } from '../backend/lib/legado-source.mjs';
import { validateSource, searchSource, getSourceChapters, getSourceContent } from '../backend/lib/reading-providers.mjs';

// 默认仅离线校验；传入搜索词时只抓取同源公开内容，不写入 PG 或真实源配置。
const [file, query] = process.argv.slice(2);
if (!file) {
  console.error('用法：node scripts/legado-check.mjs <书源.json> [搜索词]');
  process.exitCode = 1;
} else {
  try {
    if (fs.statSync(file).size > 65536) throw new Error('书源超过 64 KiB');
    const source = validateSource(importLegadoSource(fs.readFileSync(file, 'utf8')));
    if (!query) console.log(JSON.stringify({ ok: true, validationOnly: true, source }, null, 2));
    else {
      const search = await searchSource(source, query);
      const entry = search.items[0];
      const chapters = entry ? await getSourceChapters(source, entry) : [];
      const content = chapters[0] ? await getSourceContent(source, entry, chapters[0]) : null;
      console.log(JSON.stringify({ search, chapters, content }, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
