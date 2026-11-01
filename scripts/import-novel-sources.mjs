import fs from 'node:fs';
import { prepareLegadoImport, saveLegadoImport } from '../backend/lib/legado-import.mjs';
import { checkedUrl } from '../backend/lib/legado-source.mjs';
import { fetchLegadoText } from '../backend/lib/legado-net.mjs';
import { searchSource, getSourceChapters, getSourceContent } from '../backend/lib/reading-providers.mjs';

const args = process.argv.slice(2);
const target = args.find(arg => !arg.startsWith('--'));
if (!target || args.some(arg => arg.startsWith('--') && !['--apply', '--verify'].includes(arg))) {
  console.error('用法：node --env-file=.local-postgres/app.env scripts/import-novel-sources.mjs <文件或HTTP(S)地址> [--verify] [--apply]');
  process.exitCode = 1;
} else {
  let db;
  try {
    let text;
    if (/^https?:\/\//i.test(target)) text = (await fetchLegadoText(checkedUrl(target), { maxBytes: 2 * 1024 * 1024, timeoutMs: 20000 })).text;
    else {
      if (fs.statSync(target).size > 2 * 1024 * 1024) throw new Error('书源合集超过 2 MiB');
      text = fs.readFileSync(target, 'utf8');
    }
    const prepared = prepareLegadoImport(text);
    if (args.includes('--verify')) {
      for (const source of prepared.sources) {
        if (source.config.importError || !source.enabled) continue;
        try {
          const result = await searchSource(source, '书生');
          if (!result.items.length) throw new Error('测试搜索没有返回结果，尚不能确认可读');
          const entry = result.items[0], chapters = await getSourceChapters(source, entry);
          if (!chapters.length) throw new Error('未取得章节目录');
          const content = await getSourceContent(source, entry, chapters[0]);
          if (!content.paragraphs?.length) throw new Error('未取得小说正文');
          source.config.lastProbe = { ok: true, checkedAt: Date.now(), searchCount: result.items.length, chapterCount: chapters.length, paragraphCount: content.paragraphs.length };
        } catch (error) {
          source.enabled = false;
          source.config.lastProbe = { ok: false, checkedAt: Date.now(), error: error.message };
          prepared.errors.push({ name: source.name, error: '联网验证未通过，已停用：' + error.message, disabled: true });
        }
      }
    }
    let result = prepared;
    if (args.includes('--apply')) {
      if (!prepared.sources.length) throw new Error(prepared.errors[0]?.error || '没有可导入的书源');
      db = (await import('../backend/lib/db.mjs')).db;
      result = await saveLegadoImport(db, prepared);
    }
    console.log(JSON.stringify({
      applied: args.includes('--apply'), total: result.total,
      imported: args.includes('--apply') ? result.imported : 0,
      enabled: result.sources.filter(source => source.enabled).length,
      disabled: result.sources.filter(source => !source.enabled).length,
      sources: result.sources.map(source => ({ id: source.id, name: source.name, enabled: source.enabled, importError: source.config.importError, warnings: source.config.warnings, probe: source.config.lastProbe })),
      errors: result.errors,
    }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally { await db?.close(); }
}
