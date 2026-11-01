import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pgFixture} from './pg-fixture.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
test('阅读历史按账号持久化，清除进度保留收藏，虚拟作品重启可恢复',{timeout:90000},async t=>{
 const dataDir=mkdtempSync(join(tmpdir(),'yingji-history-'));
 let fixture,app,base;
 async function stop(){if(app&&app.exitCode===null){app.kill();await new Promise(resolve=>app.once('exit',resolve));}}
 t.after(async()=>{await stop();await fixture?.close();rmSync(dataDir,{recursive:true,force:true});});
fixture=await pgFixture({dataDir});
/* 漫画与小说都不再落库（迁移 010 删除 comics/novels）：小说作品由阅读条目承载，
   漫画作品由虚拟快照承载，两者分别覆盖「有作品表时代」的两条历史路径。 */
await fixture.db.prepare("INSERT INTO reading_sources(id,name,kind,engine,enabled,config,created_at,updated_at) VALUES(?,?,?,?,?,?::jsonb,?,?)").run('fixture-source','测试源','novel','legado',true,'{}',Date.now(),Date.now());
await fixture.db.prepare("INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run('entry-history-novel','history-novel','fixture-source','ext-1','历史小说','测试作者','','assets/reading-cover.svg','',Date.now(),Date.now());
const work={id:'vw-history',title:'持久化漫画',channel:'comic',type:'comic',poster:'assets/reading-cover.svg'};
await fixture.db.prepare('INSERT INTO reading_virtual_works(work_id,snapshot) VALUES(?,?::jsonb)').run(work.id,JSON.stringify({workId:work.id,entryId:'ve-history',sourceId:'missing-source',sourceName:'测试源',comicId:'external-1',work,enriched:true}));
const plainWork={id:'vw-history-comic',title:'历史漫画',channel:'comic',type:'comic',poster:'assets/reading-cover.svg'};
await fixture.db.prepare('INSERT INTO reading_virtual_works(work_id,snapshot) VALUES(?,?::jsonb)').run(plainWork.id,JSON.stringify({workId:plainWork.id,entryId:'ve-history-comic',sourceId:'missing-source',sourceName:'测试源',comicId:'external-2',work:plainWork,enriched:true}));
 async function start(){app=spawn(process.execPath,['backend/server.js'],{cwd:root,env:fixture.env,stdio:['ignore','pipe','pipe']});base=await new Promise((resolve,reject)=>{let output='',errors='';const timer=setTimeout(()=>reject(new Error(errors||'服务启动超时')),15000);app.stdout.on('data',d=>{output+=d;const match=output.match(/Listening on http:\/\/0\.0\.0\.0:(\d+)/);if(match){clearTimeout(timer);resolve('http://127.0.0.1:'+match[1]);}});app.stderr.on('data',d=>errors+=d);app.once('exit',code=>{clearTimeout(timer);reject(new Error('服务提前退出 '+code+' '+errors));});});}
 async function request(path,token,method='GET',body){const response=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return {status:response.status,body:await response.json()};}
 await start();
 const alice=(await request('/api/auth/register',null,'POST',{username:'历史测试甲',password:'historyUser123456'})).body.token;
 const bob=(await request('/api/auth/register',null,'POST',{username:'历史测试乙',password:'historyUser123456'})).body.token;
 assert.ok(alice&&bob);
 assert.equal((await request('/api/reading/history?kind=comic',null,'DELETE')).status,401);
 assert.equal((await request('/api/reading/works/history-novel/history',null,'PUT',{})).status,401);
 assert.equal((await request('/api/reading/history?kind=audio',alice,'DELETE')).status,400);
 assert.equal((await request('/api/reading/works/missing/history',alice,'PUT',{})).status,404);
 let visited=await request('/api/reading/works/history-novel/history',alice,'PUT',{});
 assert.equal(visited.status,200);assert.ok(visited.body.state.historyAt>0);
 assert.equal((await request('/api/reading/library?kind=novel',alice)).body.items.length,1);
 assert.equal((await request('/api/reading/library?kind=novel',bob)).body.items.length,0);
 const saved=await request('/api/reading/works/history-novel/state',alice,'PUT',{expectedRevision:visited.body.state.revision,favorite:true,chapterId:'chapter-1',chapterTitle:'第一章',position:.4,page:2});
 assert.equal(saved.status,200);
 assert.equal((await request('/api/reading/works/history-novel/state',alice,'PUT',{expectedRevision:visited.body.state.revision,page:9})).status,409);
 assert.equal((await request('/api/reading/works/vw-history-comic/history',alice,'PUT',{})).status,200);
 const virtualVisit=await request('/api/reading/works/vw-history/history',alice,'PUT',{});
 assert.equal(virtualVisit.status,200);
 assert.equal((await request('/api/reading/works/vw-history',bob)).body.state,null);
 assert.equal((await request('/api/reading/works/vw-history/history',alice,'PUT',{})).body.state.revision,virtualVisit.body.state.revision);
 const virtualSaved=await request('/api/reading/works/vw-history/state',alice,'PUT',{expectedRevision:virtualVisit.body.state.revision,favorite:true,chapterId:'virtual-chapter',chapterTitle:'虚拟章节',page:3,position:.6});
 assert.equal(virtualSaved.status,200);
 const attempts=await Promise.all([1,2].map(page=>request('/api/reading/works/vw-history/state',alice,'PUT',{expectedRevision:virtualSaved.body.state.revision,page})));
 assert.deepEqual(attempts.map(result=>result.status).sort(),[200,409]);
 await stop();await start();
 assert.equal((await request('/api/reading/works/vw-history',alice)).body.work.title,'持久化漫画');
 assert.equal((await request('/api/reading/library?kind=comic',alice)).body.items.length,2);
 let state=(await request('/api/reading/works/history-novel',alice)).body.state;
 assert.equal(state.page,2);assert.equal(state.favorite,true);assert.ok(state.historyAt>0);
 assert.equal((await request('/api/reading/works/history-novel/history',alice,'DELETE')).status,200);
 state=(await request('/api/reading/works/history-novel',alice)).body.state;
 assert.equal(state.favorite,true);assert.equal(state.historyAt,0);assert.equal(state.chapterId,null);assert.equal(state.page,0);
 assert.equal((await request('/api/reading/library?kind=novel',alice)).body.items.length,0);
 assert.equal((await request('/api/reading/library?kind=novel&favorite=true',alice)).body.items.length,1);
 const beforeClear=(await request('/api/reading/works/vw-history',alice)).body.state;
 const clearing=await Promise.all([request('/api/reading/history?kind=comic',alice,'DELETE'),request('/api/reading/works/vw-history/state',alice,'PUT',{expectedRevision:beforeClear.revision,chapterId:'stale-chapter',page:8})]);
 assert.equal(clearing[0].status,200);assert.ok([200,409].includes(clearing[1].status));
 assert.equal((await request('/api/reading/library?kind=comic',alice)).body.items.length,0);
 const favoriteVirtual=(await request('/api/reading/library?kind=comic&favorite=true',alice)).body.items;
 assert.equal(favoriteVirtual.length,1);assert.equal(favoriteVirtual[0].id,'vw-history');assert.equal(favoriteVirtual[0].readingState.page,0);
});
