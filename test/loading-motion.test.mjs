import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const reading = await readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
const app = await readFile(new URL('../frontend/app.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../frontend/motion.css', import.meta.url), 'utf8');
const html = await readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
const adminHtml = await readFile(new URL('../frontend/admin.html', import.meta.url), 'utf8');
const admin = await readFile(new URL('../frontend/admin.js', import.meta.url), 'utf8');

test('reading loading markup announces status and escapes chapter names', () => {
  const declaration = reading.match(/  const spinnerHTML = .*;/)?.[0];
  assert.ok(declaration);
  const context = vm.createContext({esc:value => String(value).replaceAll('<','&lt;')});
  const render = vm.runInContext(declaration + '\nspinnerHTML;', context);
  const output = render('加载 <章节>');
  assert.match(output, /role="status"/);
  assert.match(output, /class="reading-spinner" aria-hidden="true"/);
  assert.match(output, /加载 &lt;章节>/);
});

test('loading treatments cover details, reading, source picker and lists', () => {
  assert.match(app, /motion-loading-detail/);
  assert.match(app, /motion-mark-small/);
  assert.match(app, /motion-inline/);
  assert.match(app, /firstLoad\?`<div class="library-loading-grid" aria-hidden="true">\$\{comicLoadingCards\(7\)\}/);
  assert.match(css, /\.library-loading-grid\{display:grid/);
  assert.match(reading, /contentBox\.innerHTML = `<div class="reader-message reader-message-loading">\$\{spinnerHTML/);
  assert.match(reading, /list\.innerHTML = spinnerHTML\('正在查找来源…'\)/);
  assert.match(css, /comic-loading-card>div/);
  assert.match(css, /virtual-placeholder/);
  assert.match(html, /motion\.css\?v=/);
});

test('loading animation respects reduced motion and has a light theme palette', () => {
  assert.match(css, /html\[data-theme="light"\]/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*?\.reading-spinner[\s\S]*?animation:none/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*?\.comic-loading-card>div[\s\S]*?animation:none/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*?\.source-picker\[open\][\s\S]*?animation:none/);
});

test('panel and chapter transitions only run on action-triggered surfaces', () => {
  assert.match(css, /\.source-picker\[open\],#detail-directory:not\(\[hidden\]\),#reader-directory:not\(\[hidden\]\)\{animation:motion-drawer-in/);
  assert.match(css, /#reading-preview \.reading-preview-pages\{animation:motion-content-in/);
  assert.match(reading, /hint\.dataset\.loading = 'true'/);
  assert.match(reading, /hint\.removeAttribute\('data-loading'\)/);
  assert.match(reading, /version !== sourcePickerRequest/);
});

test('admin placeholders and metadata search use the shared motion language', () => {
  assert.match(adminHtml, /motion\.css\?v=/);
  assert.equal((adminHtml.match(/class="motion-loading motion-loading-admin" role="status"/g) || []).length, 4);
  assert.match(admin, /mf-results'\)\.innerHTML = '<div class="motion-loading motion-loading-admin" role="status">/);
  assert.match(css, /\.motion-loading-admin\{min-height:84px/);
});

test('initial library request shows poster skeletons and clears them on completion', () => {
  const source = app.slice(app.indexOf('function renderResults(error){'), app.indexOf('grid=new VirtualGrid('));
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      innerHTML:'', textContent:'', hidden:false, setAttribute(){}, before(){},
      classList:{value:false,toggle(name,enabled){if(name==='is-initial-loading')this.value=enabled;}},
    });
    return elements.get(id);
  };
  element('reading-catalog-note');
  let result = {count:0, loading:true, done:false};
  const context = vm.createContext({
    $:element, historySummary(){}, MEDIA_KEYS:['movie'], MEDIA_LIBS:{movie:{name:'影视'}},
    state:{media:'movie',view:'categories'}, grid:{status:()=>result}, loading:false, filterData:{total:0},
    readingCatalogWarnings:[], readingSourceCount:null, escapeHTML:String,
    comicLoadingCards:count=>'<i class="comic-loading-card"></i>'.repeat(count),
  });
  vm.runInContext(source, context);
  context.renderResults();
  assert.equal(element('library-status').classList.value,true);
  assert.equal((element('library-status').innerHTML.match(/comic-loading-card/g) || []).length,7);
  assert.match(element('library-status').innerHTML,/正在加载作品…/);
  result = {count:7, loading:false, done:true};
  context.renderResults();
  assert.equal(element('library-status').classList.value,false);
  assert.equal(element('library-status').innerHTML,'已经到底了');
});
