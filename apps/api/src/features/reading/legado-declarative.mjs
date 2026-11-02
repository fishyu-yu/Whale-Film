import { load } from 'cheerio';
import { evalJsonPath } from './vendor/dsh-jsonpath.mjs';

const extractors = new Set(['text', 'textNodes', 'ownText', 'html', 'href', 'src', 'content', 'title', 'alt']);
const invalid = message => { throw new Error(message); };

export function parseRequestOptions(text) {
  let index = 0;
  const space = () => { while (/\s/.test(text[index] || '') && index < text.length) index++; };
  const string = () => {
    const quote = text[index++]; let value = '';
    while (index < text.length) {
      const char = text[index++];
      if (char === quote) return value;
      if (char !== '\\') { value += char; continue; }
      const escaped = text[index++];
      if (escaped === 'u') {
        const hex = text.slice(index, index + 4);
        if (!/^[\da-f]{4}$/i.test(hex)) invalid('无效的请求选项转义');
        value += String.fromCharCode(parseInt(hex, 16)); index += 4;
      } else if ('"\'\\/bfnrt'.includes(escaped)) value += ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[escaped] ?? escaped;
      else invalid('无效的请求选项转义');
    }
    invalid('请求选项字符串未闭合');
  };
  const value = depth => {
    if (depth > 5) invalid('请求选项嵌套过深');
    space(); const char = text[index];
    if (char === '"' || char === "'") return string();
    if (char === '{') {
      index++; const result = Object.create(null); space();
      if (text[index] === '}') { index++; return result; }
      for (;;) {
        space(); if (!['"', "'"].includes(text[index])) invalid('请求选项键必须加引号');
        const key = string(); space(); if (text[index++] !== ':') invalid('无效的请求选项');
        if (['__proto__', 'constructor', 'prototype'].includes(key) || Object.hasOwn(result, key)) invalid('无效的请求选项键');
        result[key] = value(depth + 1); space(); const end = text[index++];
        if (end === '}') return result;
        if (end !== ',') invalid('无效的请求选项');
      }
    }
    const match = /^(true|false|null|-?\d+(?:\.\d+)?)/.exec(text.slice(index));
    if (!match) invalid('请求选项只允许声明式数据');
    index += match[0].length; return JSON.parse(match[0]);
  };
  const result = value(0); space();
  if (index !== text.length || !result || typeof result !== 'object') invalid('无效的请求选项');
  return result;
}

export function splitRequest(text) {
  const match = /,\s*(\{)/.exec(text);
  return match ? { url: text.slice(0, match.index), options: parseRequestOptions(text.slice(match.index + match[0].length - 1)) } : { url: text, options: {} };
}

export function compileRule(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) invalid('规则必须是短字符串');
  if (/@js:|<\/?js>|javascript:|@put:|@get:|\{\{(?!\s*(?:baseUrl|bookUrl)\s*\}\})/i.test(raw)) invalid('不支持执行书源脚本或变量');
  const [selector, pattern, replacement = ''] = raw.split('##');
  if (pattern !== undefined) {
    if (pattern.length > 512) invalid('清理规则过长');
    try { new RegExp(pattern, 'g'); } catch { invalid('清理正则无效'); }
  }
  const alternatives = selector.split('||').map(part => part.trim());
  for (const alternative of alternatives) {
    for (const part of alternative.split('&&')) {
      if (part.startsWith('$')) {
        if (!/^\$(?:(?:\.\.?[\w$]+)|(?:\[\*?\])|(?:\[-?\d+(?::-?\d*)?\]))*$/.test(part)) invalid('不支持的 JSONPath 规则');
      } else if (part.startsWith('//')) {
        xpathToCss(part);
      } else if (!/^\{\{(?:baseUrl|bookUrl)\}\}$/.test(part)) {
        const steps = chainSteps(part);
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i];
          if (i === steps.length - 1 && (extractors.has(step) || /^[\w-]+$/.test(step) && part.startsWith('@'))) continue;
          const { selector: css, kind } = stepSelector(step);
          if (kind === 'text' || kind === 'children') continue;
          try { load('')().find(css); } catch { invalid('无效的 CSS 规则：' + step); }
        }
      }
    }
  }
  return { alternatives, pattern, replacement };
}

function chainSteps(raw) {
  const text = raw.replace(/^@css:/, '');
  const result = []; let current = '', quote = '', depth = 0;
  for (const char of text) {
    if (quote) { current += char; if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") { current += char; quote = char; continue; }
    if (char === '[' || char === '(') depth++;
    if (char === ']' || char === ')') depth--;
    if (char === '@' && depth === 0) { if (current) result.push(current); current = ''; }
    else current += char;
  }
  if (current) result.push(current);
  return result;
}

function stepSelector(raw) {
  let selector = raw, index = null, end = null, exclude = false;
  let match = /\[(-?\d+)(?::(-?\d+))?\]$/.exec(selector);
  if (!match) match = /\.(!?-?\d+)(?::(-?\d+))?$/.exec(selector);
  if (match) {
    exclude = match[1].startsWith('!'); index = Number(match[1].replace('!', '')); end = match[2] === undefined ? null : Number(match[2]); selector = selector.slice(0, match.index);
  } else {
    match = /!(-?\d+)$/.exec(selector);
    if (match) { index = Number(match[1]); exclude = true; selector = selector.slice(0, match.index); }
  }
  const named = /^(class|id|tag|text)\.(.+)$/.exec(selector);
  let kind = 'css';
  if (named) {
    kind = named[1]; selector = named[2];
    if (kind === 'class') selector = '.' + selector;
    if (kind === 'id') selector = '#' + selector;
  } else if (selector === 'children') kind = 'children';
  return { selector, index, end, exclude, kind };
}

function indexed(nodes, { index, end, exclude }) {
  if (index === null) return nodes;
  const position = n => n < 0 ? nodes.length + n : n;
  if (end !== null) {
    const a = position(index), b = position(end), direction = a <= b ? 1 : -1, result = [];
    for (let i = a; direction > 0 ? i <= b : i >= b; i += direction) if (nodes[i]) result.push(nodes[i]);
    return result;
  }
  return exclude ? nodes.filter((_, i) => i !== position(index)) : nodes[position(index)] ? [nodes[position(index)]] : [];
}

function xpathToCss(raw) {
  const terminal = /\/(?:@([\w:-]+)|text\(\))$/.exec(raw);
  const path = terminal ? raw.slice(0, terminal.index) : raw;
  let selector = '', part = '', depth = 0, quote = '';
  const flush = () => {
    if (!part) return;
    const match = /^([\w*-]+)((?:\[[^\]]*\])*)$/.exec(part);
    if (!match) invalid('不支持的 XPath 规则');
    selector += match[1];
    for (const [, expression] of match[2].matchAll(/\[([^\]]*)\]/g)) {
      const attr = /^@([\w-]+)\s*=\s*(['"])([^'"]*)\2$/.exec(expression);
      const text = /^text\(\)\s*=\s*(['"])([^'"]*)\1$/.exec(expression);
      if (attr) selector += '[' + attr[1] + '=' + JSON.stringify(attr[3]) + ']';
      else if (text) selector += ':contains(' + JSON.stringify(text[2]) + ')';
      else if (/^\d+$/.test(expression)) selector += ':nth-of-type(' + Number(expression) + ')';
      else if (expression === 'last()') selector += ':last-of-type';
      else invalid('不支持的 XPath 条件');
    }
    part = '';
  };
  for (let i = 2; i < path.length; i++) {
    const char = path[i];
    if (quote) { part += char; if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") { quote = char; part += char; continue; }
    if (char === '[') depth++;
    if (char === ']') depth--;
    if (char === '/' && depth === 0) {
      flush();
      if (path[i + 1] === '/') { selector += ' '; i++; }
      else selector += ' > ';
    } else part += char;
  }
  if (quote || depth !== 0) invalid('无效的 XPath 规则');
  flush();
  return { selector, attr: terminal ? terminal[1] || 'text' : null };
}

export function createRuleReader(text, url, variables = {}) {
  const $ = load(text);
  $('script,style,iframe,object,noscript').remove();
  let json; try { json = JSON.parse(text); } catch {}
  const htmlText = html => {
    const doc = load(html); doc('br').replaceWith('\n'); doc('p,div,li,h1,h2,h3').each((_, node) => { doc(node).append('\n'); });
    return doc.root().text();
  };
  const read = (raw, context, wantNodes = false) => {
    if (!raw) return [];
    const compiled = compileRule(raw);
    for (const alternative of compiled.alternatives) {
      let values = [];
      for (const part of alternative.split('&&')) {
        let result;
        if (part.startsWith('$')) {
          const data = context === undefined ? json : typeof context === 'string' ? JSON.parse(context) : context;
          const found = evalJsonPath(part, data, { segmentIndex: 0, segmentRaw: part }, 'legado');
          result = found.kind === 'list' ? found.items : found.kind === 'value' ? [found.text] : [];
          if (wantNodes && Array.isArray(result[0])) result = result[0];
        } else if (/^\{\{(?:baseUrl|bookUrl)\}\}$/.test(part)) result = [part.includes('bookUrl') ? variables.bookUrl || url : url];
        else {
          const xpath = part.startsWith('//') ? xpathToCss(part) : null;
          const steps = xpath ? [xpath.selector, ...(xpath.attr ? [xpath.attr] : [])] : chainSteps(part);
          let nodes = context === undefined ? [$.root()[0]] : [context];
          let attr = wantNodes ? null : 'text';
          const terminalExtractor = xpath?.attr || (steps.length > 1 || !part.startsWith('@css:')) && extractors.has(steps.at(-1)) || /^@[\w-]+$/.test(part);
          if (steps.length && terminalExtractor) {
            const terminal = steps.pop();
            if (!wantNodes) attr = terminal;
          }
          for (const step of steps) {
            const spec = stepSelector(step);
            let found = [];
            for (const node of nodes) {
              let selected;
              if (spec.kind === 'children') selected = $(node).children().toArray();
              else if (spec.kind === 'text') selected = $(node).find('*').addBack().filter((_, n) => $(n).text().includes(spec.selector) && !$(n).children().toArray().some(c => $(c).text().includes(spec.selector))).toArray();
              else selected = $(node).find(spec.selector).toArray();
              found.push(...indexed(selected, spec));
            }
            nodes = found.slice(0, 20000);
          }
          result = attr === null ? nodes : nodes.map(node => {
            if (attr === 'text') return $(node).text().trim();
            if (attr === 'html') return htmlText($(node).html() || '');
            if (attr === 'textNodes' || attr === 'ownText') return $(node).contents().toArray().filter(n => n.type === 'text').map(n => n.data || '').join(attr === 'textNodes' ? '\n' : '').trim();
            return $(node).attr(attr) || '';
          });
        }
        values.push(...result);
      }
      if (compiled.pattern !== undefined && !wantNodes) values = values.map(value => String(value).replace(new RegExp(compiled.pattern, 'g'), compiled.replacement));
      if (values.some(value => value !== '' && value != null)) return values;
    }
    return [];
  };
  return {
    values: (raw, context) => read(raw, context),
    nodes: raw => read(raw, undefined, true),
    first: (raw, context) => String(read(raw, context)[0] ?? ''),
    next(raw, stage) {
      if (!raw) return '';
      const nodes = read(raw, undefined, true);
      const forbidden = stage === 'content' ? /上一|上页|目录|目錄|下一[章话話]|next\s*chapter/i : /上一|上页|previous/i;
      for (const node of nodes) {
        if (typeof node === 'string' && node.trim()) return node.trim();
        if (typeof node !== 'object' || !node.type) continue;
        if (forbidden.test($(node).text())) continue;
        const href = $(node).attr('href');
        if (href && href !== '#') return href;
      }
      return '';
    },
  };
}
