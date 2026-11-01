import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cached,clearPublicCache,movieDependency} from '../backend/lib/public-cache.mjs';

const profile=(id='a',overrides={})=>({id,visible:true,channel:'movie',genres:['科幻'],countries:['美国'],language:'英语',year:2020,...overrides});
function fixture(t){
 let clock=1000,version=1,reads=0,fail=false;const changes=[],built=new Map();
 t.mock.method(Date,'now',()=>clock);
 const db={catalogEpoch:0,prepare(){return {async get(since){reads++;if(fail)throw Error('offline');return {revision:version,changes:changes.filter(event=>event.revision>since)};}};}};
 const get=(key,dependency)=>cached(db,key,60000,()=>{built.set(key,(built.get(key)||0)+1);return {key,build:built.get(key)};},dependency);
 return {db,get,built,changes,get reads(){return reads;},tick:()=>{clock+=251;},fail:value=>{fail=value;},change(change,local=true){changes.push({revision:++version,change});if(local)db.catalogEpoch++;}};
}
test('100 次串行命中不查版本，100 个冷并发只校验一次，嵌套缓存共用校验',async t=>{
 const f=fixture(t);let builds=0,inner=0;
 const read=()=>cached(f.db,'outer',60000,async()=>{builds++;return cached(f.db,'inner',60000,()=>++inner);});
 await read();for(let i=0;i<100;i++)await read();assert.equal(f.reads,1);assert.equal(builds,1);assert.equal(inner,1);
 clearPublicCache(f.db);await Promise.all(Array.from({length:100},read));assert.equal(f.reads,2);assert.equal(builds,2);assert.equal(inner,2);
});
test('摘要修改只失效对应详情与轮播，列表、筛选字典、其他影片详情保留',async t=>{
 const f=fixture(t),query=movieDependency(new URLSearchParams('genre=科幻'));
 const dependencies={list:query,filters:{kind:'filters'},detail:{kind:'detail',id:'a'},other:{kind:'detail',id:'b'},home:{kind:'home',queries:[query],heroIds:['a'],fallbackHero:false}};
 const before={};for(const [key,dependency]of Object.entries(dependencies))before[key]=await f.get(key,dependency);
 f.change({kind:'movies',items:[{before:profile(),after:profile(),card:false,member:false,search:false,filters:false}]});
 for(const [key,dependency]of Object.entries(dependencies)){const value=await f.get(key,dependency);assert.equal(value===before[key],!['detail','home'].includes(key),key);}
});
test('影片移入/移出筛选会更新相关卡片、计数和空货架，不刷新无关频道及全库计数',async t=>{
 const f=fixture(t),sf=new URLSearchParams('genre=科幻'),dependencies={sf:movieDependency(sf),sfCount:movieDependency(sf,'count'),anime:movieDependency(new URLSearchParams('channel=anime')),total:movieDependency(new URLSearchParams(),'count'),filters:{kind:'filters'},home:{kind:'home',queries:[movieDependency(new URLSearchParams('genre=剧情'))],heroIds:['unrelated'],fallbackHero:false}};
 const before={};for(const [key,dependency]of Object.entries(dependencies))before[key]=await f.get(key,dependency);
 f.change({kind:'movies',items:[{before:profile(),after:profile('a',{genres:['剧情']}),card:true,member:true,search:true,filters:true}]});
 for(const [key,dependency]of Object.entries(dependencies))assert.equal(await f.get(key,dependency)===before[key],['anime','total'].includes(key),key);
});
test('关键词变更、海报可见性、插入和删除不会漏掉候选集与计数失效',async t=>{
 const f=fixture(t),query=movieDependency(new URLSearchParams('q=新片名'),'candidates');
 const first=await f.get('search',query);
 f.change({kind:'movies',items:[{before:profile(),after:profile(),card:true,member:false,search:true,filters:false}]});
 assert.notEqual(await f.get('search',query),first);
 for(const [before,after]of [[profile(),profile('a',{visible:false})],[null,profile()],[profile(),null]]){
  const initial=await f.get('count',movieDependency(new URLSearchParams(),'count'));
  f.change({kind:'movies',items:[{before,after,card:true,member:true,search:true,filters:true}]});
  assert.notEqual(await f.get('count',movieDependency(new URLSearchParams(),'count')),initial);
 }
});
test('货架和轮播配置只失效首页；跨实例写入在下个合并校验窗口被观察',async t=>{
 const f=fixture(t),home={kind:'home',queries:[],heroIds:[],fallbackHero:false},filters={kind:'filters'};
 for(const kind of ['shelves','hero']){
  const beforeHome=await f.get('home',home),beforeFilters=await f.get('filters',filters);
  f.change({kind},false);assert.equal(await f.get('home',home),beforeHome);f.tick();
  assert.notEqual(await f.get('home',home),beforeHome);assert.equal(await f.get('filters',filters),beforeFilters);
 }
});
test('变更日志缺口或批量变更安全失效，数据库校验失败不会返回旧缓存',async t=>{
 const f=fixture(t),dependency={kind:'filters'};let before=await f.get('filters',dependency);
 f.change({kind:'hero'});f.changes.length=0;assert.notEqual(await f.get('filters',dependency),before);
 before=await f.get('filters',dependency);f.change({kind:'movies',all:true});assert.notEqual(await f.get('filters',dependency),before);
 f.tick();f.fail(true);await assert.rejects(f.get('filters',dependency),/offline/);f.fail(false);await f.get('filters',dependency);
});
test('变更期间完成的旧构建不能重新填回缓存；事务读取不共享未提交结果',async t=>{
 const f=fixture(t);let resolve;const wait=new Promise(done=>{resolve=done;});
 const pending=cached(f.db,'list',60000,()=>wait,movieDependency(new URLSearchParams()));
 await new Promise(done=>setImmediate(done));
 f.change({kind:'movies',all:true});const fresh=await f.get('list',movieDependency(new URLSearchParams()));resolve('old');assert.equal(await pending,'old');
 assert.equal(await f.get('list',movieDependency(new URLSearchParams())),fresh);
 f.db.inTransaction=()=>true;assert.equal(await cached(f.db,'list',60000,()=> 'transaction-only'),'transaction-only');f.db.inTransaction=()=>false;
 assert.equal(await f.get('list',movieDependency(new URLSearchParams())),fresh);
});
test('正在进行的版本读取不能掩盖随后提交的本实例写入',async t=>{
 const f=fixture(t);await f.get('key');f.tick();
 const original=f.db.prepare.bind(f.db);let release,started;
 const ready=new Promise(resolve=>{started=resolve;});
 f.db.prepare=()=>{const statement=original();return {async get(since){const snapshot=await statement.get(since);started();await new Promise(resolve=>{release=resolve;});f.db.prepare=original;return snapshot;}};};
 const old=f.get('key');await ready;f.change({kind:'all'});const next=f.get('key');release();
 await old;assert.equal((await next).build,2);assert.equal(f.reads,3);
});
test('首页依赖收集未完成时，影片变更也会淘汰正在构建的首页',async t=>{
 const f=fixture(t),dependency={kind:'home',queries:[],heroIds:[],fallbackHero:false,ready:false};let release;
 const wait=new Promise(resolve=>{release=resolve;});
 const old=cached(f.db,'home',60000,()=>wait,dependency);await new Promise(resolve=>setImmediate(resolve));
 f.change({kind:'movies',items:[{before:profile(),after:profile(),card:false,filters:false}]});
 const next=await f.get('home',dependency);release('old');await old;assert.equal(await f.get('home',dependency),next);
});
