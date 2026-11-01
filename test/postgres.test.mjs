import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pgFixture} from './pg-fixture.mjs';
import {createDatabase} from '../backend/lib/postgres.mjs';
const root=path.resolve(import.meta.dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'yingji-pg-tests-'));
let fixture,servers=[],bases=[],admin,token;
const call=(i,url,{method='GET',body,token:auth,headers={}}={})=>fetch(bases[i]+url,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(auth?{Authorization:'Bearer '+auth}:{}),...headers},body:body?JSON.stringify(body):undefined});
const data=async(i,url,options)=>{const r=await call(i,url,options);assert.equal(r.status,200,await r.clone().text());return r.json();};
before(async()=>{
 fixture=await pgFixture({dataDir:dir});
 await fixture.db.exec("INSERT INTO movies(id,title,poster) SELECT 'p:'||i,'影片'||i,'assets/test.jpg' FROM generate_series(1,520) i");
 for(let i=0;i<2;i++){
  const child=spawn(process.execPath,['backend/server.js'],{cwd:root,env:{...fixture.env,SESSION_SECRET:'test-shared-secret-'.repeat(4)},stdio:['ignore','pipe','pipe']});servers.push(child);
  const port=await new Promise((resolve,reject)=>{let out='';const timer=setTimeout(()=>reject(Error('server timeout')),15000);child.stdout.on('data',d=>{out+=d;const m=out.match(/Listening on http:\/\/0\.0\.0\.0:(\d+)/);if(m){clearTimeout(timer);resolve(m[1]);}});child.stderr.on('data',d=>process.stderr.write(d));child.once('error',reject);child.once('exit',()=>{clearTimeout(timer);reject(Error('server exited'));});});bases.push('http://127.0.0.1:'+port);
 }
 const login=await data(0,'/api/auth/login',{method:'POST',body:{username:'admin',password:'admin12345678'}});
 admin=(await data(0,'/api/auth/change-password',{method:'POST',token:login.token,body:{oldPassword:'admin12345678',newPassword:'strong-admin-123456'}})).token;
 token=(await data(0,'/api/auth/register',{method:'POST',body:{username:'并发测试',password:'strong-user-123456'}})).token;
});
after(async()=>{for(const child of servers)if(child.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}await fixture?.close();assert.ok(dir.startsWith(os.tmpdir()+path.sep+'yingji-pg-tests-'));fs.rmSync(dir,{recursive:true,force:true});});
test('事务复用连接，失败时回滚，独立连接池不会混用事务',async()=>{
 const other=createDatabase(fixture.url);
 try{await assert.rejects(fixture.db.transaction(async()=>{
  const first=(await fixture.db.query('SELECT pg_backend_pid() id')).rows[0].id;
  const nested=await fixture.db.transaction(async()=>(await fixture.db.query('SELECT pg_backend_pid() id')).rows[0].id)();assert.equal(first,nested);
  const second=(await other.query('SELECT pg_backend_pid() id')).rows[0].id;assert.notEqual(first,second);
  await fixture.db.exec("INSERT INTO shelves(id,name) VALUES('rollback','rollback')");throw Error('intentional rollback');
 })());assert.equal((await fixture.db.prepare("SELECT count(*) c FROM shelves WHERE id='rollback'").get()).c,0);}finally{await other.close();}
});
test('并发用户名唯一且不区分大小写',async()=>{
 const results=await Promise.all(['RaceAccount','raceaccount'].map((username,i)=>call(i,'/api/auth/register',{method:'POST',body:{username,password:'strong-user-123456'}})));
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
});
test('两实例并发添加历史仍最多500条，导入重试不会恢复删除记录',async()=>{
 await data(0,'/api/watched/import',{method:'POST',token,body:{importId:'bulk-import-500',items:Array.from({length:500},(_,i)=>({id:'p:'+(i+1),at:100+i}))}});
 const responses=await Promise.all(Array.from({length:20},(_,i)=>call(i%2,'/api/watched/p:'+(i+501),{method:'PUT',token})));
 assert.ok(responses.every(r=>r.status===200));assert.equal((await data(1,'/api/watched',{token})).items.length,500);
 const body={importId:'retry-concurrent-1',items:[{id:'p:1',at:Date.now()+1000}]};
 await Promise.all([0,1].map(i=>data(i,'/api/watched/import',{method:'POST',token,body})));
 await data(0,'/api/watched/p:1',{method:'DELETE',token});
 assert.equal((await data(1,'/api/watched/import',{method:'POST',token,body})).items.some(w=>w.id==='p:1'),false);
});
test('跨实例权限与会话实时校验，公开缓存被数据库写入失效',async()=>{
 const user=(await data(0,'/api/auth/me',{token})).user;
 await data(0,'/api/admin/users/set-role',{method:'POST',token:admin,body:{id:user.id,role:'admin'}});
 assert.equal((await call(1,'/api/admin/users',{token})).status,200);
 await data(0,'/api/admin/users/set-role',{method:'POST',token:admin,body:{id:user.id,role:'user'}});
 assert.equal((await call(1,'/api/admin/users',{token})).status,403);
 await data(1,'/api/filters');
 await data(0,'/api/admin/movies/save',{method:'POST',token:admin,body:{movie:{id:'p:1',title:'缓存更新样本',year:2020,channel:'movie',genres:['新测试类型'],poster:'assets/test.jpg'}}});
 // Public cache checks are coalesced for 250 ms across instances; auth stays live.
 const deadline=Date.now()+1500;let refreshed=false;
 do{if((await data(1,'/api/filters')).genres.includes('新测试类型')){refreshed=true;break;}await new Promise(resolve=>setTimeout(resolve,25));}while(Date.now()<deadline);
 assert.ok(refreshed);
 await data(0,'/api/admin/users/reset-password',{method:'POST',token:admin,body:{id:user.id,newPassword:'new-password-123456'}});
 assert.equal((await call(1,'/api/auth/me',{token})).status,401);
});
test('多实例共享注册限流',async()=>{
 let limited=false;for(let i=0;i<12;i++){const r=await call(i%2,'/api/auth/register',{method:'POST',body:{username:'限流'+i,password:'strong-user-123456'}});if(r.status===429){limited=true;break;}}
 assert.equal(limited,true);
});
test('跨站写入、静态源码泄露及伪造图片被拒绝',async()=>{
 assert.equal((await call(0,'/api/auth/logout',{method:'POST',headers:{Origin:'https://attacker.example'}})).status,403);
 for(const url of ['/lib/db.mjs','/node_modules/pg/package.json','/.env','/server.js'])assert.equal((await call(0,url)).status,404,url);
 assert.equal((await call(0,'/api/auth/me',{headers:{Cookie:'yingji_session=%GG'}})).status,401);
 const r=await fetch(bases[0]+'/api/admin/upload',{method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'image/jpeg'},body:'not an image'});assert.equal(r.status,400);
 assert.equal((await call(0,'/health/ready')).status,200);
});
