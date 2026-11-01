/* Legado（阅读 3.0）书源规则求值：只实现常用子集，超出范围时抛出明确错误。
   支持：默认语法（class./id./tag./text.）、@css:、XPath 子集、JSONPath 子集、
   ##正则##替换、!索引、@text/@html/@href/@src/@content 提取。
   不支持：@js: 全功能脚本、加密签名、登录态、webView 规则。 */
import vm from 'node:vm';
import { load } from 'cheerio';

export class LegadoRuleError extends Error {
  constructor(message, code = 'LEGADO_RULE') { super(message); this.code = code; }
}

const EXTRACTORS = new Set(['text', 'ownText', 'html', 'href', 'src', 'content', 'tag', 'all', 'className']);

export function loadHtml(html) { return load(String(html || '')); }

/* ---------- 规则清洗：##正则##替换 ---------- */

function splitClean(rule) {
  const text = String(rule ?? '').trim();
  const start = text.indexOf('##');
  if (start < 0) return { text, clean: null };
  const rest = text.slice(start + 2);
  const end = rest.indexOf('##');
  if (end < 0) return { text: text.slice(0, start).trim(), clean: null };
  let replacement = rest.slice(end + 2);
  if (replacement.endsWith('###')) replacement = replacement.slice(0, -3);
  return { text: text.slice(0, start).trim(), clean: { pattern: rest.slice(0, end), replacement } };
}

function applyClean(values, clean) {
  if (!clean || !clean.pattern) return values;
  let re;
  try { re = new RegExp(clean.pattern, 'g'); } catch { return values; }
  const replacement = clean.replacement.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  return values.map(value => String(value ?? '').replace(re, replacement));
}

/* ---------- 模式判定 ---------- */

function variantList(text) {
  return String(text || '').split('||').map(part => part.trim()).filter(Boolean);
}

function detect(text) {
  if (/^@css:/i.test(text)) return { mode: 'css', body: text.slice(5) };
  if (/^@xpath:/i.test(text)) return { mode: 'xpath', body: text.slice(7) };
  if (/^@json:/i.test(text)) return { mode: 'json', body: text.slice(6) };
  if (text.startsWith('/')) return { mode: 'xpath', body: text };
  if (/^\$[.\[]/.test(text)) return { mode: 'json', body: text };
  return { mode: 'chain', body: text };
}

/* ---------- 链式语法：class.a@tag.li@text!0 ---------- */

function splitChain(text) {
  const parts = [];
  let buffer = '', quote = null, depth = 0;
  for (const char of String(text)) {
    if (quote) { buffer += char; if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") { quote = char; buffer += char; continue; }
    if (char === '[') depth += 1;
    if (char === ']') depth -= 1;
    if (char === '@' && depth === 0) { parts.push(buffer); buffer = ''; continue; }
    buffer += char;
  }
  parts.push(buffer);
  return parts.map(part => part.trim()).filter(Boolean);
}

function splitIndex(step) {
  const match = /!(-?\d+)$/.exec(step);
  if (!match) return { step, index: null };
  return { step: step.slice(0, match.index), index: Number(match[1]) };
}

function applyIndex(items, index) {
  if (index === null || index === undefined) return items;
  const position = index < 0 ? items.length + index : index;
  return position >= 0 && position < items.length ? [items[position]] : [];
}

function selectorOf(step) {
  const match = /^(class|id|tag|text)\.(.+)$/s.exec(step);
  if (match) {
    const [, kind, value] = match;
    if (kind === 'class') return { css: '.' + value.split('.').filter(Boolean).join('.') };
    if (kind === 'id') return { css: '#' + value.trim() };
    if (kind === 'tag') return { css: value.trim() };
    return { text: value };
  }
  if (/^[.#\[]/.test(step)) return { css: step };
  return null;
}

function ownText($, node) {
  let text = '';
  for (const child of node.children || []) if (child.type === 'text') text += child.data || '';
  return text.replace(/\s+/g, ' ').trim();
}

/* text.正文：取包含该文本的最深元素 */
function textNodeSearch($, scope, needle) {
  const target = String(needle);
  const matches = [];
  $(scope).find('*').addBack().each((_, node) => {
    if ($(node).children().length) return;
    if ($(node).text().includes(target)) matches.push(node);
  });
  if (matches.length) return matches[0];
  const loose = $(scope).find('*').addBack().filter((_, node) => $(node).text().includes(target)).toArray();
  return loose.at(-1) || null;
}

function selectWithin($, node, step) {
  const selector = selectorOf(step);
  if (!selector) return [];
  if (selector.text !== undefined) {
    const found = textNodeSearch($, node, selector.text);
    return found ? [found] : [];
  }
  return $(node).find(selector.css).toArray();
}

function extractValue($, node, kind, base) {
  if (kind === 'text') return $(node).text().trim();
  if (kind === 'ownText') return ownText($, node);
  if (kind === 'html') return $(node).html() || '';
  if (kind === 'tag') return node.tagName || '';
  if (kind === 'className') return $(node).attr('class') || '';
  if (kind === 'all') return $(node).text().trim();
  const attr = kind === 'href' ? 'href' : kind === 'src' ? 'src' : kind === 'content' ? 'content' : kind;
  const value = $(node).attr(attr) || '';
  return /^(href|src)$/.test(kind) ? absolute(base, value) : value;
}

function absolute(base, value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try { return new URL(text, base || 'http://localhost/').toString(); } catch { return text; }
}

/* ---------- XPath 子集 ---------- */

function splitXPath(path) {
  let body = String(path).trim();
  let terminal = 'nodes', attr = '';
  const textMatch = /\/text\(\)$/.exec(body);
  if (textMatch) { terminal = 'text'; body = body.slice(0, textMatch.index); }
  else {
    const attrMatch = /\/@([\w:-]+)$/.exec(body);
    if (attrMatch) { terminal = 'attr'; attr = attrMatch[1]; body = body.slice(0, attrMatch.index); }
  }
  return { body, terminal, attr };
}

function parseXPathSteps(body) {
  const steps = [];
  let i = 0;
  while (i < body.length) {
    let descendant = false;
    if (body.startsWith('//', i)) { descendant = true; i += 2; }
    else if (body[i] === '/') i += 1;
    let end = i, depth = 0;
    while (end < body.length) {
      const char = body[end];
      if (char === '[') depth += 1;
      else if (char === ']') depth -= 1;
      else if (char === '/' && depth === 0) break;
      end += 1;
    }
    const raw = body.slice(i, end).trim();
    i = end;
    if (!raw) continue;
    const head = /^([\w*-]+|\*)/.exec(raw);
    if (!head) throw new LegadoRuleError('暂不支持该 XPath：' + raw);
    const predicates = [...raw.slice(head[0].length).matchAll(/\[([^\]]*)\]/g)].map(match => match[1].trim());
    steps.push({ descendant, name: head[0], predicates });
  }
  return steps;
}

function filterPredicates($, nodes, predicates) {
  let current = nodes;
  for (const predicate of predicates) {
    if (!predicate) continue;
    if (/^\d+$/.test(predicate)) {
      const position = Number(predicate) - 1;
      current = current[position] ? [current[position]] : [];
      continue;
    }
    if (predicate === 'last()') { current = current.length ? [current.at(-1)] : []; continue; }
    const contains = /^contains\(\s*@([\w:-]+)\s*,\s*['"](.*)['"]\s*\)$/.exec(predicate);
    if (contains) {
      current = current.filter(node => String($(node).attr(contains[1]) || '').includes(contains[2]));
      continue;
    }
    const equal = /^@([\w:-]+)\s*=\s*['"](.*)['"]$/.exec(predicate);
    if (equal) {
      current = current.filter(node => String($(node).attr(equal[1]) || '') === equal[2]);
      continue;
    }
    const exists = /^@([\w:-]+)$/.exec(predicate);
    if (exists) { current = current.filter(node => $(node).attr(exists[1]) !== undefined); continue; }
    throw new LegadoRuleError('暂不支持该 XPath 条件：' + predicate);
  }
  return current;
}

function evalXPath($, root, path) {
  const { body, terminal, attr } = splitXPath(path);
  const steps = parseXPathSteps(body);
  let current = [root];
  for (const step of steps) {
    const next = [];
    for (const node of current) {
      const selector = step.name === '*' ? '*' : step.name;
      const found = step.descendant ? $(node).find(selector).toArray() : $(node).children(selector).toArray();
      next.push(...filterPredicates($, found, step.predicates));
    }
    current = next;
    if (!current.length) break;
  }
  if (terminal === 'text') return current.map(node => $(node).text());
  if (terminal === 'attr') return current.map(node => $(node).attr(attr) || '');
  return current;
}

/* ---------- JSONPath 子集 ---------- */

function jsonValues(data, path) {
  const tokens = [];
  const body = String(path).replace(/^\$/, '');
  const pattern = /\.\.([\w$-]+)|\.([\w$-]+)|\[(\*|\d+)\]|\[['"]([^'"]+)['"]\]/g;
  let match, consumed = 0;
  while ((match = pattern.exec(body))) {
    if (match.index !== consumed) throw new LegadoRuleError('暂不支持该 JSON 路径：' + path);
    consumed = pattern.lastIndex;
    if (match[1]) tokens.push({ deep: true, key: match[1] });
    else if (match[2]) tokens.push({ key: match[2] });
    else if (match[3]) tokens.push({ index: match[3] });
    else tokens.push({ key: match[4] });
  }
  if (consumed !== body.length) throw new LegadoRuleError('暂不支持该 JSON 路径：' + path);

  let current = [data];
  for (const token of tokens) {
    const next = [];
    for (const value of current) {
      if (token.deep) {
        const walk = node => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) { for (const item of node) walk(item); return; }
          for (const [key, child] of Object.entries(node)) {
            if (key === token.key) next.push(child);
            walk(child);
          }
        };
        walk(value);
      } else if (token.index !== undefined) {
        if (token.index === '*') { if (Array.isArray(value)) next.push(...value); }
        else if (Array.isArray(value) && value[Number(token.index)] !== undefined) next.push(value[Number(token.index)]);
      } else if (value && typeof value === 'object' && token.key in value) {
        next.push(value[token.key]);
      }
    }
    current = next;
  }
  return current;
}

/* ---------- 对外求值 ---------- */

function evaluateChain($, root, body, ctx) {
  const steps = splitChain(body);
  let nodes = [root];
  for (const rawStep of steps) {
    const { step, index } = splitIndex(rawStep);
    if (!step) continue;
    if (EXTRACTORS.has(step) || /^[a-z][\w-]*$/i.test(step) && !selectorOf(step)) {
      const values = nodes.map(node => extractValue($, node, step, ctx.base));
      return { kind: 'values', items: applyIndex(values, index) };
    }
    const next = [];
    for (const node of nodes) next.push(...selectWithin($, node, step));
    nodes = applyIndex(next, index);
    if (!nodes.length) return { kind: 'nodes', items: [] };
  }
  return { kind: 'nodes', items: nodes };
}

function evaluate($, root, rule, ctx) {
  const { text, clean } = splitClean(rule);
  if (!text) return { kind: 'values', items: [] };
  const variants = variantList(text);
  for (const variant of variants) {
    const { mode, body } = detect(variant);
    let result;
    try {
      if (mode === 'xpath') result = { kind: 'nodes', items: evalXPath($, root, body) };
      else if (mode === 'json') result = { kind: 'values', items: jsonValues(ctx.json, body) };
      else if (mode === 'css') result = evaluateChain($, root, body, ctx);
      else result = evaluateChain($, root, body, ctx);
    } catch (error) {
      if (variants.length > 1) continue;
      throw error;
    }
    if (mode === 'xpath' && /\/text\(\)$|\/@[\w:-]+$/.test(body)) {
      result = { kind: 'values', items: result.items.map(node => typeof node === 'string' ? node : '') };
    }
    if (result.items.length) {
      if (result.kind === 'values') result.items = applyClean(result.items.map(value => String(value ?? '')), clean);
      return result;
    }
  }
  return { kind: 'values', items: [] };
}

function asText($, result, ctx) {
  if (result.kind === 'values') return String(result.items[0] ?? '').trim();
  const node = result.items[0];
  return node ? $(node).text().trim() : '';
}

export function pickText($, root, rule, ctx = {}) {
  if (!rule) return '';
  return asText($, evaluate($, root, rule, { base: ctx.base, json: ctx.json }), ctx);
}

export function pickHtml($, root, rule, ctx = {}) {
  if (!rule) return '';
  const result = evaluate($, root, rule, { base: ctx.base, json: ctx.json });
  if (result.kind === 'values') return String(result.items[0] ?? '');
  const node = result.items[0];
  return node ? ($(node).html() || '') : '';
}

export function pickList($, root, rule, ctx = {}) {
  if (!rule) return [];
  const result = evaluate($, root, rule, { base: ctx.base, json: ctx.json });
  return result.items;
}

export function pickTexts($, root, rule, ctx = {}) {
  if (!rule) return [];
  const result = evaluate($, root, rule, { base: ctx.base, json: ctx.json });
  if (result.kind === 'values') return result.items.map(value => String(value ?? '').trim()).filter(Boolean);
  return result.items.map(node => $(node).text().trim()).filter(Boolean);
}

/* 判断一条规则是否按 JSON 处理（决定把响应当 JSON 还是 HTML）。 */
export function isJsonRule(rule) {
  const { text } = splitClean(rule);
  return /^(\$[.\[]|@json:)/i.test(text.split('||')[0]?.trim() || '');
}

/* ---------- 模板变量：{{key}} / {{page}} / {{baseUrl}} ---------- */

const TEMPLATE_PATTERN = /\{\{([\s\S]*?)\}\}/g;

export function renderTemplate(text, vars = {}) {
  return String(text ?? '').replace(TEMPLATE_PATTERN, (_, expression) => {
    const source = String(expression).trim();
    const sandbox = {
      baseUrl: vars.baseUrl || '', page: vars.page ?? 1, key: vars.key || '', bookUrl: vars.bookUrl || '',
      chapterUrl: vars.chapterUrl || '', encodeURIComponent, decodeURIComponent, encodeURI, decodeURI, JSON, Math, String, Number, Boolean,
      java: {
        encodeURI: value => encodeURIComponent(String(value ?? '')),
        encodeURIComponent: value => encodeURIComponent(String(value ?? '')),
        base64Encode: value => Buffer.from(String(value ?? ''), 'utf8').toString('base64'),
        base64Decode: value => Buffer.from(String(value ?? ''), 'base64').toString('utf8'),
        timeFormat: () => String(Date.now()),
      },
    };
    try {
      const value = vm.runInNewContext(source, sandbox, { timeout: 50 });
      return value === undefined || value === null ? '' : String(value);
    } catch { return ''; }
  });
}

/* 搜索地址可能带请求选项：url,{"method":"POST","body":"..."} */
export function splitUrlOptions(raw) {
  const text = String(raw || '').trim();
  const start = text.lastIndexOf(',{');
  if (start < 0 || !text.endsWith('}')) return { url: text, options: {} };
  try {
    const options = JSON.parse(text.slice(start + 1));
    return { url: text.slice(0, start).trim(), options: options && typeof options === 'object' ? options : {} };
  } catch { return { url: text, options: {} }; }
}
