import crypto from 'node:crypto';
import { importLegadoSource, checkedUrl } from './legado-source.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
export function prepareLegadoImport(json) {
  if (typeof json === 'string') {
    if (Buffer.byteLength(json) > MAX_BYTES) throw new Error('书源合集超过 2 MiB');
    try { json = JSON.parse(json.replace(/^﻿/, '')); } catch { throw new Error('书源不是有效 JSON'); }
  }
  if (!json || typeof json !== 'object' || Buffer.byteLength(JSON.stringify(json)) > MAX_BYTES) throw new Error('书源合集无效或超过 2 MiB');
  const batch = Array.isArray(json);
  const rows = batch ? json : [json];
  if (!rows.length || rows.length > 100) throw new Error('每次导入 1 至 100 个书源');
  const sources = [], errors = [];
  for (const [index, input] of rows.entries()) {
    let name = String(input?.bookSourceName || '').trim().slice(0, 60);
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input) || !name) throw new Error('书源名称或对象无效');
      if (Buffer.byteLength(JSON.stringify(input)) > 65536) throw new Error('单个书源超过 64 KiB');
      const url = checkedUrl(input.bookSourceUrl);
      const rule = { ...input, bookSourceUrl: url }, warnings = [];
      // Cookie jar 是客户端偏好，不在服务端启用；需要登录的规则仍由严格校验拒绝。
      delete rule.enabledCookieJar;
      for (const field of ['author', 'intro', 'coverUrl']) {
        if (/@js:|<js>/i.test(rule.ruleSearch?.[field] || '')) {
          rule.ruleSearch = { ...rule.ruleSearch }; delete rule.ruleSearch[field];
          warnings.push('未执行可选搜索字段脚本：' + field);
        }
      }
      let source;
      try {
        source = importLegadoSource(rule);
        source.config.warnings = warnings;
      } catch (error) {
        if (!batch) throw error;
        const reason = error.message;
        source = { name, kind: 'novel', engine: 'legado', enabled: false, config: { rule: input, importError: reason, warnings } };
        errors.push({ index, name, error: reason, disabled: true });
      }
      sources.push(source);
    } catch (error) { errors.push({ index, name: name || '第 ' + (index + 1) + ' 项', error: error.message }); }
  }
  return { batch, total: rows.length, sources, errors, disabled: sources.filter(source => source.config.importError).length };
}

export async function saveLegadoImport(db, prepared, { requestedId = '' } = {}) {
  const sources = [], errors = [...prepared.errors];
  await db.transaction(async () => {
    await db.lock('reading-source-import');
    for (const clean of prepared.sources) {
      const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
      const id = !prepared.batch && requestedId || (clean.engine === 'legado' ? 'legado-' + hash(checkedUrl(clean.config.rule.bookSourceUrl)) : 'source-' + crypto.randomUUID());
      const existing = await db.prepare('SELECT * FROM reading_sources WHERE id=? FOR UPDATE').get(id);
      if (existing && clean.config.importError && !existing.config.importError) {
        errors.push({ name: clean.name, error: '新规则不兼容，已保留原有可用配置', skipped: true });
        continue;
      }
      const stamp = Date.now();
      await db.prepare(`INSERT INTO reading_sources(id,name,kind,engine,enabled,config,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,engine=excluded.engine,
        enabled=excluded.enabled,config=excluded.config,updated_at=excluded.updated_at`)
        .run(id, clean.name, clean.kind, clean.engine, clean.enabled, JSON.stringify(clean.config), stamp, stamp);
      const saved = { id, ...clean };
      const previous = sources.findIndex(source => source.id === id);
      if (previous >= 0) sources[previous] = saved;
      else sources.push(saved);
    }
  })();
  return { sources, errors, total: prepared.total, imported: sources.length, disabled: sources.filter(source => !!source.config.importError).length };
}
