import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {pgFixture} from './pg-fixture.mjs';
import {createDatabase} from '../backend/lib/postgres.mjs';
import {applyMigrations} from '../backend/lib/migrations.mjs';
import {queryMovies,filters,cached,movieDependency,clearPublicCache,touchCatalog} from '../backend/lib/catalog.mjs';
import {queryMovies as baseline} from '../docs/benchmarks/catalog-before-cache-2026-10-20.mjs';
let fixture,db,peer;
before(async()=>{
 fixture=await pgFixture();db=fixture.db;peer=createDatabase(fixture.url);
 await db.exec(`INSERT INTO movies(id,ord,title,year,year_sort,channel,genres,countries,poster)
 SELECT 'hot:'||lpad(i::text,5,'0'),i%17,'样本'||i,CASE WHEN i%10=0 THEN NULL ELSE 2000+i%23 END,CASE WHEN i%10=0 THEN 0 ELSE 2000+i%23 END,CASE WHEN i%2=0 THEN 'movie' ELSE 'tv' END,ARRAY['科幻','剧情'],ARRAY['美国','中国'],CASE WHEN i%20=0 THEN '' ELSE 'assets/test.jpg' END FROM generate_series(1,3003) i`);
});
after(async()=>{await peer?.close();await fixture?.close();});

test('专用索引路径的完整游标遍历与原实现一致，涵盖同值、缺年份、附加筛选和后台隐藏资料',async()=>{
 for(const extra of ['sort=curated','sort=newest','sort=newest&channel=movie&yearBefore=2018','sort=newest&year=2015','sort=newest&language=不存在','sort=oldest','sort=rating','sort=title']){
  const common='pagination=cursor&pageSize=60&genre=科幻&region=美国&'+extra;let cursor=null,baselineCursor=null,seen=new Set(),page=0;
  do{
   const sp=new URLSearchParams(common);if(cursor)sp.set('cursor',cursor);
   const bp=new URLSearchParams(common);if(baselineCursor)bp.set('cursor',baselineCursor);
   const actual=await queryMovies(db,sp),expected=await baseline(db,bp);
   // Channel scoping added after this benchmark changes the opaque fingerprint,
   // but must preserve every item, sort key, terminal flag and page boundary.
   const comparable=result=>({...result,nextCursor:result.nextCursor?JSON.parse(Buffer.from(result.nextCursor,'base64url')).k:null});
   assert.deepEqual(comparable(actual),comparable(expected),extra+' page '+page++);
   for(const movie of actual.items){assert.equal(seen.has(movie.id),false);seen.add(movie.id);assert.notEqual(movie.poster,'');}
   cursor=actual.nextCursor;baselineCursor=expected.nextCursor;
  }while(cursor);
 }
 const sp=new URLSearchParams('pagination=cursor&pageSize=60&genre=科幻&region=美国&sort=newest');
 const hiddenActual=await queryMovies(db,sp,{includeHidden:true}),hiddenExpected=await baseline(db,sp,{includeHidden:true});
 assert.deepEqual({...hiddenActual,nextCursor:!!hiddenActual.nextCursor},{...hiddenExpected,nextCursor:!!hiddenExpected.nextCursor});
});
test('真实触发器细分摘要与字典变更，本实例写入后立即可见',async()=>{
 clearPublicCache(db);const first=await filters(db),id='hot:00001';let builds=0;
 const read=()=>cached(db,'detail-test',60000,async()=>{builds++;return db.prepare('SELECT summary FROM movies WHERE id=?').get(id);},{kind:'detail',id});
 await read();await db.prepare('UPDATE movies SET summary=? WHERE id=?').run('新摘要',id);
 assert.equal((await read()).summary,'新摘要');assert.equal(builds,2);assert.equal(await filters(db),first);
 await db.prepare('UPDATE movies SET genres=ARRAY[?] WHERE id=?').run('新字典值',id);
 assert.ok((await filters(db)).genres.includes('新字典值'));
});
test('跨连接读取合并版本查询；更新不会在 250 毫秒窗口后继续漏失',async()=>{
 clearPublicCache(peer);const initial=await filters(peer);
 await db.prepare("UPDATE movies SET genres=ARRAY['跨连接字典'] WHERE id='hot:00002'").run();
 await new Promise(resolve=>setTimeout(resolve,275));const next=await filters(peer);assert.notEqual(next,initial);assert.ok(next.genres.includes('跨连接字典'));
});
test('事务回滚不推进本实例 epoch，不把未提交值泄漏进公共缓存',async()=>{
 clearPublicCache(db);const first=await filters(db),epoch=db.catalogEpoch,version=(await db.prepare("SELECT value FROM catalog_meta WHERE key='revision'").get()).value;
 await assert.rejects(db.transaction(async()=>{
  await db.exec("UPDATE movies SET genres=ARRAY['不应提交'] WHERE id='hot:00003'");assert.ok((await filters(db)).genres.includes('不应提交'));throw Error('rollback');
 })(),/rollback/);
 assert.equal(db.catalogEpoch,epoch);assert.equal((await db.prepare("SELECT value FROM catalog_meta WHERE key='revision'").get()).value,version);assert.equal(await filters(db),first);assert.equal(first.genres.includes('不应提交'),false);
});
test('大批写入使用有界变更记录，日志只保留最近 512 条；缺口时重新构建',async()=>{
 clearPublicCache(peer);await filters(peer);
 await db.exec("UPDATE movies SET summary='批量摘要' WHERE id<'hot:00030'");
 assert.equal((await db.prepare('SELECT change FROM catalog_changes ORDER BY revision DESC LIMIT 1').get()).change.all,true);
 await db.exec("DO $$ BEGIN FOR i IN 1..515 LOOP UPDATE movies SET summary=i::text WHERE id='hot:00003'; END LOOP; END $$");
 assert.equal((await db.prepare('SELECT count(*) c FROM catalog_changes').get()).c,512);
 await db.exec("UPDATE movies SET genres=ARRAY['日志缺口后'] WHERE id='hot:00003'");await new Promise(resolve=>setTimeout(resolve,275));assert.ok((await filters(peer)).genres.includes('日志缺口后'));
});
test('重复和并发迁移不覆盖新版触发器，优化索引及版本保持完整',async()=>{
 await Promise.all([applyMigrations(db),applyMigrations(peer)]);
 assert.equal((await db.prepare('SELECT max(version) v FROM schema_migrations').get()).v,17);
 assert.equal((await db.prepare("SELECT count(*) c FROM pg_indexes WHERE indexname LIKE 'idx_movies_hot_%'").get()).c,2);
 await db.exec("UPDATE movies SET summary='迁移后' WHERE id='hot:00001'");const change=(await db.prepare('SELECT change FROM catalog_changes ORDER BY revision DESC LIMIT 1').get()).change;
 assert.equal(change.kind,'movies');assert.equal(change.items[0].card,false);
});
test('显式全量失效也服从事务提交与回滚，不额外推进未提交 epoch',async()=>{
 clearPublicCache(db);const first=await filters(db),epoch=db.catalogEpoch;
 await assert.rejects(db.transaction(async()=>{await touchCatalog(db);throw Error('rollback-touch');})(),/rollback-touch/);
 assert.equal(db.catalogEpoch,epoch);assert.equal(await filters(db),first);
 await touchCatalog(db);assert.equal(db.catalogEpoch,epoch+1);assert.notEqual(await filters(db),first);
});
