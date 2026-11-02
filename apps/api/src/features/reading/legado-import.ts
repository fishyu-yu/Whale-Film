/** Legado book source import: prepare (validate) + save (upsert by URL hash). */

import crypto from 'node:crypto';
import { importLegadoSource, checkedUrl } from './legado-source.mjs';

const MAX_BYTES = 2 * 1024 * 1024;

export interface PreparedSource {
  name: string;
  kind: 'comic' | 'novel';
  engine: string;
  enabled: boolean;
  config: Record<string, unknown>;
}
export interface PreparedImport {
  batch: boolean;
  total: number;
  sources: PreparedSource[];
  errors: { index?: number; name: string; error: string; disabled?: boolean }[];
  disabled: number;
}

export function prepareLegadoImport(json: unknown): PreparedImport {
  let value = json;
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) > MAX_BYTES) throw new Error('书源合集超过 2 MiB');
    try { value = JSON.parse(value.replace(/^﻿/, '')); } catch { throw new Error('书源不是有效 JSON'); }
  }
  if (!value || typeof value !== 'object' || Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) {
    throw new Error('书源合集无效或超过 2 MiB');
  }
  const batch = Array.isArray(value);
  const rows = (batch ? value : [value]) as Record<string, unknown>[];
  if (!rows.length || rows.length > 100) throw new Error('每次导入 1 至 100 个书源');
  const sources: PreparedSource[] = [];
  const errors: PreparedImport['errors'] = [];
  for (const [index, input] of rows.entries()) {
    const name = String((input as { bookSourceName?: string })?.bookSourceName ?? '').trim().slice(0, 60);
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input) || !name) throw new Error('书源名称或对象无效');
      if (Buffer.byteLength(JSON.stringify(input)) > 65536) throw new Error('单个书源超过 64 KiB');
      const url = checkedUrl((input as { bookSourceUrl?: string }).bookSourceUrl);
      const rule: Record<string, unknown> = { ...input, bookSourceUrl: url };
      const warnings: string[] = [];
      delete rule.enabledCookieJar;
      for (const field of ['author', 'intro', 'coverUrl']) {
        const searchRule = rule.ruleSearch as Record<string, unknown> | undefined;
        if (/@js:|<js>/i.test(String(searchRule?.[field] ?? ''))) {
          rule.ruleSearch = { ...searchRule };
          delete (rule.ruleSearch as Record<string, unknown>)[field];
          warnings.push('未执行可选搜索字段脚本：' + field);
        }
      }
      let source: PreparedSource;
      try {
        source = importLegadoSource(rule) as PreparedSource;
        source.config.warnings = warnings;
      } catch (error) {
        if (!batch) throw error;
        const reason = (error as Error).message;
        source = { name, kind: 'novel', engine: 'legado', enabled: false, config: { rule: input, importError: reason, warnings } };
        errors.push({ index, name, error: reason, disabled: true });
      }
      sources.push(source);
    } catch (error) {
      errors.push({ index, name: name || '第 ' + (index + 1) + ' 项', error: (error as Error).message });
    }
  }
  return { batch, total: rows.length, sources, errors, disabled: sources.filter(source => source.config.importError).length };
}

type Tx = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
};

export async function saveLegadoImport(client: Tx, prepared: PreparedImport, { requestedId = '' } = {}): Promise<{
  sources: { id: string }[]; errors: PreparedImport['errors']; total: number; imported: number; disabled: number;
}> {
  const sources: { id: string; [k: string]: unknown }[] = [];
  const errors = [...prepared.errors];
  const hash = (value: string): string => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
  for (const clean of prepared.sources) {
    const id = (!prepared.batch && requestedId) || (clean.engine === 'legado'
      ? 'legado-' + hash(checkedUrl(clean.config.rule && (clean.config.rule as { bookSourceUrl?: string }).bookSourceUrl))
      : 'source-' + crypto.randomUUID());
    const existing = (await client.query('SELECT * FROM reading_sources WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (existing && clean.config.importError && !(existing.config as { importError?: string })?.importError) {
      errors.push({ name: clean.name, error: '新规则不兼容，已保留原有可用配置', skipped: true } as never);
      continue;
    }
    const stamp = Date.now();
    await client.query(
      `INSERT INTO reading_sources(id,name,kind,engine,enabled,config,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,
       engine=excluded.engine,enabled=excluded.enabled,config=excluded.config,updated_at=excluded.updated_at`,
      [id, clean.name, clean.kind, clean.engine, clean.enabled, JSON.stringify(clean.config), stamp, stamp],
    );
    const saved = { id, ...clean };
    const previous = sources.findIndex(source => source.id === id);
    if (previous >= 0) sources[previous] = saved;
    else sources.push(saved);
  }
  return {
    sources,
    errors,
    total: prepared.total,
    imported: sources.length,
    disabled: sources.filter(source => !!(source.config as { importError?: string }).importError).length,
  };
}
