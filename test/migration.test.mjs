import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pgFixture} from './pg-fixture.mjs';
import {migrateSQLite} from '../scripts/migrate-sqlite.mjs';
const require=createRequire(new URL('../backend/package.json',import.meta.url)),SQLite=require('better-sqlite3'),exec=promisify(execFile);
const schema=fs.readFileSync(new URL('../scripts/legacy/sqlite-db-source.txt',import.meta.url),'utf8').match(/db\.exec\(`([\s\S]*?)`\);/)[1];
test('SQLite导入与PostgreSQL回滚导出保留资料、密码版本和删除状态',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yingji-migration-test-')),source=path.join(dir,'source.db'),target=path.join(dir,'rollback.db');let fixture;
 try{const old=new SQLite(source);old.exec(schema);old.exec("ALTER TABLE users ADD COLUMN tokenVer INTEGER NOT NULL DEFAULT 0; CREATE TABLE watched_imports(user_id TEXT,import_id TEXT,PRIMARY KEY(user_id,import_id));");
 old.prepare('INSERT INTO movies(id,title,genres,countries,extra,poster) VALUES(?,?,?,?,?,?)').run('movie:test','电影资料','["剧情"]','["中国"]','{"custom":{"b":2,"a":1},"rating":8.8}','assets/test.jpg');
 old.prepare('INSERT INTO users(id,username,salt,hash,tokenVer) VALUES(?,?,?,?,?)').run('user:test','迁移用户','salt-value','hash-value',7);
 old.exec("INSERT INTO watched VALUES('user:test','movie:test',1790000000000); INSERT INTO watched_imports VALUES('user:test','already-imported');");old.close();
 fixture=await pgFixture({source,dataDir:dir});assert.equal(fixture.report.verified,true);
 await fixture.db.exec("DELETE FROM watched WHERE user_id='user:test'");
 const result=await exec(process.execPath,['scripts/export-postgres-sqlite.mjs',target],{cwd:path.resolve(import.meta.dirname,'..'),env:{...fixture.env,POSTGRES_WRITES_STOPPED:'1'}});assert.ok(JSON.parse(result.stdout).counts.movies===1);
 const rollback=new SQLite(target,{readonly:true});try{const row=rollback.prepare('SELECT * FROM users').get();assert.equal(row.hash,'hash-value');assert.equal(row.salt,'salt-value');assert.equal(row.tokenVer,7);assert.equal(rollback.prepare('SELECT COUNT(*) c FROM watched').get().c,0);assert.equal(rollback.prepare('SELECT COUNT(*) c FROM watched_imports').get().c,1);assert.deepEqual(JSON.parse(rollback.prepare('SELECT extra FROM movies').get().extra),{custom:{a:1,b:2},rating:8.8});}finally{rollback.close();}
 await assert.rejects(migrateSQLite({source,connectionString:fixture.url}),/Target must be empty/);
 assert.equal((await fixture.db.prepare('SELECT count(*) c FROM movies').get()).c,1);
 }finally{await fixture?.close();assert.ok(dir.startsWith(os.tmpdir()+path.sep+'yingji-migration-test-'));fs.rmSync(dir,{recursive:true,force:true});}
});
test('孤立历史导致迁移失败时，目标库整笔回滚且保留源备份',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'yingji-migration-test-')),source=path.join(dir,'source.db');let fixture;
 try{const old=new SQLite(source);old.exec(schema);old.exec("INSERT INTO movies(id,title) VALUES('valid','valid'); INSERT INTO watched VALUES('missing-user','missing-movie',1)");old.close();fixture=await pgFixture({dataDir:dir});
 await assert.rejects(migrateSQLite({source,connectionString:fixture.url}),e=>e.code==='23503');
 assert.equal((await fixture.db.prepare('SELECT count(*) c FROM movies').get()).c,0);assert.ok(fs.readdirSync(dir).some(n=>n.startsWith('movie.before-postgres-')));
 }finally{await fixture?.close();assert.ok(dir.startsWith(os.tmpdir()+path.sep+'yingji-migration-test-'));fs.rmSync(dir,{recursive:true,force:true});}
});
