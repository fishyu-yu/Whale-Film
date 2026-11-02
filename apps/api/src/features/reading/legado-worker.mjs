import { parentPort, workerData } from 'node:worker_threads';
import { createRuleReader } from './legado-declarative.mjs';

// 外部规则只作为声明式数据；正则与页面解析均受 worker 的时间、内存上限约束。
try {
  const { text, rule, stage, url, bookUrl } = workerData;
  const reader = createRuleReader(text, url, { bookUrl });
  const absolute = value => value ? new URL(value, url).toString() : '';
  let result;
  if (stage === 'search') {
    const r = rule.ruleSearch;
    result = reader.nodes(r.bookList).slice(0, 50).map(node => ({ title: reader.first(r.name, node).slice(0, 200), url: absolute(reader.first(r.bookUrl, node)), author: reader.first(r.author, node).slice(0, 200), summary: reader.first(r.intro, node).slice(0, 4000), cover: absolute(reader.first(r.coverUrl, node)) })).filter(row => row.title && row.url);
  } else if (stage === 'info') {
    result = absolute(reader.first(rule.ruleBookInfo.tocUrl));
  } else if (stage === 'toc') {
    const r = rule.ruleToc;
    result = { items: reader.nodes(r.chapterList).slice(0, 20000).map(node => ({ title: reader.first(r.chapterName, node).slice(0, 300), url: absolute(reader.first(r.chapterUrl, node)) })).filter(row => row.title && row.url), next: absolute(reader.next(r.nextTocUrl, 'toc')) };
  } else if (stage === 'content') {
    const r = rule.ruleContent;
    let values = reader.values(r.content);
    if (r.replaceRegex) {
      const [pattern, replacement = ''] = (r.replaceRegex.startsWith('##') ? r.replaceRegex.slice(2) : r.replaceRegex).split('##');
      values = values.map(value => String(value).replace(new RegExp(pattern, 'g'), replacement));
    }
    result = { paragraphs: values.flatMap(value => String(value).split(/\r?\n/)).map(value => value.trim()).filter(Boolean), next: absolute(reader.next(r.nextContentUrl, 'content')) };
  } else throw new Error('未知解析阶段');
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: error.message || '规则解析失败' });
}
