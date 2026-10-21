/* 索引升级、游标、增量历史与有界管理接口；使用独立临时旧版数据库。 */
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {queryMovies} from '../dist/lib/catalog.mjs';
import {pgFixture} from './pg-fixture.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(new URL('../dist/package.json',import.meta.url));
const Database=require('better-sqlite3');
const tempRoot=resolve(tmpdir()),dataDir=mkdtempSync(join(tempRoot,'yingji-catalog-test-'));
let child,base,admin,a,b,fixture;
const id=n=>'tt'+String(n).padStart(7,'0');
const call=async(path,{method='GET',body,token}={})=>fetch(base+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
const data=async(path,options)=>{const r=await call(path,options);assert.equal(r.status,200,await r.clone().text());return r.json()};

before(async()=>{
 const legacy=new Database(join(dataDir,'movie.db'));
 const source=readFileSync(join(root,'scripts/legacy/sqlite-db-source.txt'),'utf8');
 legacy.exec(source.match(/db\.exec\(`([\s\S]*?)`\);/)[1]);
 const insert=legacy.prepare('INSERT INTO movies(id,ord,title,originalTitle,year,channel,genres,countries,language,director,summary,poster,py,pyAb,extra) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 legacy.transaction(()=>{
  for(let i=0;i<620;i++)insert.run(id(i),Math.floor(i/3),i===550?'特殊样本':'影片'+i,'Movie '+i,i===0?null:2000+i%5,i%2?'movie':'tv',i%3?'["剧情"]':'["科幻","剧情"]','["中国","美国"]','普通话',i===611?'冷门导演':'导演甲','独立测试剧情',i===619?'':'assets/sample.jpg','yingpian'+i,'yp'+i,JSON.stringify(i%2?{rating:8.5}:{imdbRating:'6.0'}));
  for(let i=0;i<75;i++)legacy.prepare("INSERT INTO users(id,username,role,salt,hash,createdAt) VALUES(?,?,'user','salt','hash',?)").run('seed-'+i,'种子用户'+String(i).padStart(3,'0'),i);
 })();legacy.close();
 fixture=await pgFixture({dataDir,source:join(dataDir,'movie.db')});
 child=spawn(process.execPath,['dist/server.js'],{cwd:root,env:fixture.env,stdio:['ignore','pipe','pipe']});
 const port=await new Promise((accept,reject)=>{let output='';const timer=setTimeout(()=>reject(new Error('启动超时')),20000);child.stdout.on('data',d=>{output+=d;const m=output.match(/Listening on http:\/\/0\.0\.0\.0:(\d+)/);if(m){clearTimeout(timer);accept(m[1])}});child.stderr.on('data',d=>process.stderr.write(d));child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);reject(new Error('服务退出:'+code))});});
 base='http://127.0.0.1:'+port;
 const login=await data('/api/auth/login',{method:'POST',body:{username:'admin',password:'admin12345678'}});
 admin=(await data('/api/auth/change-password',{method:'POST',token:login.token,body:{oldPassword:'admin12345678',newPassword:'new-pass-123456789'}})).token;
 a=(await data('/api/auth/register',{method:'POST',body:{username:'增量用户甲',password:'pass-123456789'}})).token;
 b=(await data('/api/auth/register',{method:'POST',body:{username:'增量用户乙',password:'pass-123456789'}})).token;
});
after(async()=>{
 if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}
 const checked=resolve(dataDir);assert.ok(checked.startsWith(tempRoot+sep)&&checked.slice(tempRoot.length+1).startsWith('yingji-catalog-test-'));
 await fixture?.close();
 rmSync(checked,{recursive:true,force:true});
});

test('旧版数据库升级前备份，资料完整保留',async()=>{
 assert.equal(fixture.report.verified,true);assert.equal(fixture.report.tables.movies.count,620);assert.equal(readdirSync(dataDir).filter(n=>n.startsWith('movie.before-postgres-')).length,1);
 const f=await data('/api/filters');assert.equal(f.total,619);assert.ok(f.genres.includes('科幻'));assert.ok(f.regions.includes('中国'));
 const d=await data('/api/movies/'+id(611));assert.equal(d.movie.director,'冷门导演');assert.equal(d.movie.summary,'独立测试剧情');
});

test('游标所有排序遍历完整片库，同值排序不重复、不遗漏',async()=>{
 for(const sort of ['curated','newest','oldest','rating','title']){
  let cursor=null,seen=[],calls=0;
  do{
   const p=new URLSearchParams({pagination:'cursor',pageSize:'60',sort});if(cursor)p.set('cursor',cursor);
   const d=await data('/api/movies?'+p);assert.equal(d.total,undefined);assert.ok(d.items.length<=60);assert.equal('summary' in (d.items[0]||{}),false);
   seen.push(...d.items.map(m=>m.id));cursor=d.nextCursor;if(!d.hasMore)assert.equal(cursor,null);assert.ok(++calls<20);
  }while(cursor);
  assert.equal(seen.length,619,sort);assert.equal(new Set(seen).size,619,sort);assert.ok(!seen.includes(id(619)));
 }
});

test('游标绑定筛选和排序，参数错误明确拒绝，不静默更改页码',async()=>{
 const first=await data('/api/movies?pagination=cursor&pageSize=2');
 assert.equal((await call('/api/movies?pagination=cursor&channel=movie&cursor='+encodeURIComponent(first.nextCursor))).status,400);
 assert.equal((await call('/api/movies?pagination=cursor&cursor=not-json')).status,400);
 for(const q of ['pageSize=61','page=-1','sort=bad','year=NaN','yearBefore=1800','channel=bad'])assert.equal((await call('/api/movies?'+q)).status,400,q);
 assert.equal((await data('/api/movies?page=10001')).page,10001);
 assert.equal((await call('/api/movies?page=100000&pageSize=60')).status,400);
});

test('中文一字、两字、长词、导演和拼音检索，包含特殊字符时按字面匹配',async()=>{
 for(const q of ['特','特殊','特殊样本','冷门导演','yp550','yingpian550']){
  const d=await data('/api/movies?'+new URLSearchParams({q,pagination:'cursor',pageSize:'60'}));
  assert.ok(d.items.some(m=>m.id===id(q==='冷门导演'?611:550)),q);
 }
 assert.equal((await data('/api/movies?q='+encodeURIComponent('绝无此词'))).total,0);
 assert.equal((await data('/api/movies?q='+encodeURIComponent('特殊 美国'))).total,1);
 assert.equal((await data('/api/movies?genre='+encodeURIComponent('科幻')+'&channel=tv')).items.every(m=>m.genres.includes('科幻')&&m.channel==='tv'),true);
 assert.equal((await data('/api/movies?genre='+encodeURIComponent('科幻%'))).total,0);
 assert.equal((await call('/api/movies?q='+encodeURIComponent('"'))).status,200);
});

test('后台影片与用户均分页，用户响应不含密码字段，轮播支持页外影片',async()=>{
 const movies=await data('/api/admin/movies?page=2&pageSize=50',{token:admin});assert.equal(movies.movies.length,50);assert.equal(movies.total,620);assert.ok('summary' in movies.movies[0]);
 const users=await data('/api/admin/users?page=2&pageSize=50',{token:admin});assert.equal(users.users.length,28);assert.equal(users.total,78);
 for(const user of users.users){assert.equal('hash' in user,false);assert.equal('salt' in user,false);}
 const selected=await data('/api/admin/users?q='+encodeURIComponent('种子用户07'),{token:admin});assert.equal(selected.total,5);
 await data('/api/admin/hero/save',{method:'POST',token:admin,body:{ids:[id(611)]}});
 const home=await data('/api/home');assert.equal(home.hero[0].id,id(611));assert.ok(home.shelves.length<=4);
});

test('首页货架分组且每组数据有界，配置写入后缓存失效',async()=>{
 const shelves=Array.from({length:7},(_,i)=>({id:'s'+i,name:'货架'+i,channel:'movie',limit:100,enabled:true}));
 await data('/api/admin/shelves/save',{method:'POST',token:admin,body:{shelves}});
 const first=await data('/api/home');assert.equal(first.shelves.length,4);assert.equal(first.hasMore,true);assert.ok(first.shelves.every(s=>s.items.length<=60));
 const second=await data('/api/home?offset='+first.nextOffset);assert.equal(second.shelves.length,3);assert.equal(second.hasMore,false);
});

test('增量历史幂等、隔离、移除与清空，首次导入重试不复活已删除记录',async()=>{
 let d=await data('/api/watched/'+id(1),{method:'PUT',token:a});assert.equal(d.items.length,1);
 await data('/api/watched/'+id(2),{method:'PUT',token:a});
 d=await data('/api/watched/'+id(2),{method:'PUT',token:a});assert.equal(d.items.length,2);
 assert.deepEqual((await data('/api/watched',{token:b})).items,[]);
 await data('/api/watched/'+id(1),{method:'DELETE',token:a});
 assert.deepEqual((await data('/api/watched',{token:a})).items.map(x=>x.id),[id(2)]);
 const body={importId:'test-import-batch-1',items:[{id:id(3),at:100}]};
 await data('/api/watched/import',{method:'POST',token:a,body});
 await data('/api/watched/'+id(3),{method:'DELETE',token:a});
 d=await data('/api/watched/import',{method:'POST',token:a,body});assert.equal(d.items.some(w=>w.id===id(3)),false);
 d=await data('/api/watched',{method:'DELETE',token:a});assert.deepEqual(d.items,[]);
 assert.equal((await call('/api/watched/'+id(1),{method:'PUT'})).status,401);
});

test('500条历史可完整同步，超大请求返回413并保持服务可用',async()=>{
 const items=Array.from({length:500},(_,i)=>({id:id(i),at:Date.now()-i}));
 assert.ok(Buffer.byteLength(JSON.stringify({items}))>10240);
 const d=await data('/api/watched/import',{method:'POST',token:a,body:{items,importId:'full-import-500'}});assert.equal(d.items.length,500);
 assert.equal((await data('/api/watched',{token:a})).items.length,500);
 assert.equal((await call('/api/watched/import',{method:'POST',token:a,body:{importId:'large-import-500',items:['x'.repeat(70000)]}})).status,413);
 assert.equal((await call('/api/filters')).status,200);
 const cards=await data('/api/movies/lookup',{method:'POST',body:{ids:items.map(w=>w.id)}});assert.equal(cards.items.length,500);
 assert.equal((await call('/api/movies/lookup',{method:'POST',body:{ids:Array(501).fill(id(1))}})).status,400);
});

test('影片编辑更新搜索、类型索引与缓存，删除清理索引和历史',async()=>{
 const movie=(await data('/api/movies/'+id(550))).movie;
 await data('/api/admin/movies/save',{method:'POST',token:admin,body:{movie:{...movie,title:'全新名字',genres:['全新类型'],director:'全新导演'}}});
 assert.equal((await data('/api/movies?q='+encodeURIComponent('特殊样本'))).total,0);
 assert.equal((await data('/api/movies?q='+encodeURIComponent('全新导演'))).total,1);
 assert.ok((await data('/api/filters')).genres.includes('全新类型'));
 await data('/api/watched/'+id(550),{method:'PUT',token:a});
 await data('/api/admin/movies/delete',{method:'POST',token:admin,body:{id:id(550)}});
 assert.equal((await call('/api/movies/'+id(550))).status,404);
 assert.equal((await data('/api/movies?genre='+encodeURIComponent('全新类型'))).total,0);
 assert.equal((await data('/api/watched',{token:a})).items.some(w=>w.id===id(550)),false);
});

test('重复排序值也能交换相邻影片，排序与游标索引保持一致',async()=>{
 const before=await data('/api/movies?pagination=cursor&pageSize=3');
 await data('/api/admin/movies/move',{method:'POST',token:admin,body:{id:before.items[0].id,direction:'down'}});
 const after=await data('/api/movies?pagination=cursor&pageSize=3');
 assert.deepEqual(after.items.map(m=>m.id),[before.items[1].id,before.items[0].id,before.items[2].id]);
});

test('PostgreSQL 常见短词、长词和数组类型可完整翻页',async()=>{
 const local=fixture.db;
 await local.exec(`INSERT INTO movies(id,ord,title,year,genres,poster,search_text,search_grams)
   SELECT 'common:'||i,i,'共同样本'||i,2000,ARRAY['共同类型'],'assets/sample.jpg','共同样本'||i,ARRAY['共','共同','共同样','同','同样','同样本','样','样本','本'] FROM generate_series(1,3003) i`);
 {
  for(const extra of ['q=共同','q=共同样','genre=共同类型','genre=共同类型&sort=newest','q=共同&sort=rating']){
   let cursor=null,seen=new Set();
   do{
    const sp=new URLSearchParams('pagination=cursor&pageSize=60&'+extra);if(cursor)sp.set('cursor',cursor);
    const result=await queryMovies(local,sp);for(const m of result.items){assert.equal(seen.has(m.id),false);seen.add(m.id)}cursor=result.nextCursor;
   }while(cursor);
   assert.equal(seen.size,3003,extra);
  }
 }
});
