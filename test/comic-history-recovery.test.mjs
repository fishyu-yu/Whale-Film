import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const reading = await readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
const sources = await readFile(new URL('../backend/lib/comic-sources.mjs', import.meta.url), 'utf8');

function recoveryClient(request, records = {}) {
  const source = reading.slice(reading.indexOf('  async function recoverExpiredWork('), reading.indexOf('  async function loadSources('));
  const context = vm.createContext({request, records, URLSearchParams, AbortSignal, endpoint:id => '/api/reading/works/' + id});
  vm.runInContext(source + '\nthis.recover = recoverExpiredWork;', context);
  return context.recover;
}

test('saved identity restores the same work without searching', async () => {
  const calls = [];
  const work = {id:'vw-original', title:'同名漫画', recovery:{sourceId:'source-a', comicId:'comic-a'}};
  const recover = recoveryClient(async (url, options) => {
    calls.push({url, options});
    return {work:{...work}};
  });
  assert.equal((await recover(work)).id, work.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/reading/works/vw-original/restore');
  assert.equal(calls[0].options.body.comicId, 'comic-a');
});

test('legacy search uses original source and never selects a same-name work from another source', async () => {
  const calls = [];
  const work = {id:'vw-original', title:'同名漫画', sourceId:'source-a'};
  let items = [{id:'vw-other', title:work.title, channel:'comic'}];
  const recover = recoveryClient(async url => { calls.push(url); return {items}; });
  assert.equal(await recover(work), null);
  assert.equal(new URL(calls[0], 'http://localhost').searchParams.get('source'), 'source-a');
  items.push({...work, channel:'comic'});
  assert.equal((await recover(work)).id, work.id);
});

test('failed direct identity recovery does not fall back to another source', async () => {
  const calls = [];
  const recover = recoveryClient(async url => { calls.push(url); throw new Error('unavailable'); });
  assert.equal(await recover({id:'vw-a', title:'漫画', recovery:{sourceId:'a', comicId:'1'}}), null);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/restore$/);
});

test('server validates exact identity and rejects a disabled source', async () => {
  const code = sources.slice(sources.indexOf('export async function restoreVirtualIdentity('), sources.indexOf('export async function getVirtualSources(')).replace('export async function', 'async function');
  const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
  let source = {id:'source-a', enabled:true}, created = 0;
  const context = vm.createContext({hash, now:() => 1, works:new Map(), getComicSource:async id => id === source?.id ? source : null,
    makeVirtualWork:(selected, comic) => { created++; return {selected, comic}; }, getVirtualWork:async id => ({id})});
  vm.runInContext(code + '\nthis.restore = restoreVirtualIdentity;', context);
  const id = 'vw-' + hash('source-a\ncomic-a').slice(0, 20);
  assert.equal((await context.restore(id, {sourceId:'source-a', comicId:'comic-a'})).id, id);
  assert.equal(created, 1);
  assert.equal(await context.restore(id, {sourceId:'source-a', comicId:'other'}), null);
  source = {...source, enabled:false};
  assert.equal(await context.restore(id, {sourceId:'source-a', comicId:'comic-a'}), null);
  assert.equal(created, 1);
});

test('saved guest metadata retains source identity and progress', () => {
  const code = reading.slice(reading.indexOf('  function compactWork('), reading.indexOf('  function getState('));
  const context = vm.createContext({descriptionOf:() => ''});
  vm.runInContext(code + '\nthis.compactWork = compactWork;', context);
  const compact = context.compactWork({id:'vw-a', title:'漫画', channel:'comic', sourceId:'a', recovery:{sourceId:'a', comicId:'1'}});
  assert.equal(compact.sourceId, 'a');
  assert.equal(compact.recovery.comicId, '1');
  assert.match(reading, /if \(refreshed\?\.state\) remember\(detail\.work, refreshed\.state\)/);
  assert.doesNotMatch(reading, /history\.replaceState\([^\n]*yingjiDetail/);
});
