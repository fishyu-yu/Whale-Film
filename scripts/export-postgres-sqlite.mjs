// Freeze PostgreSQL writes before using this export for rollback.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createDatabase} from '../backend/lib/postgres.mjs';
const require=createRequire(new URL('../backend/package.json',import.meta.url)),SQLite=require('better-sqlite3');
const target=process.argv[2];if(!target||fs.existsSync(target))throw new Error('Specify a new SQLite output filename');
if(process.env.POSTGRES_WRITES_STOPPED!=='1')throw new Error('Stop all PostgreSQL writers, then set POSTGRES_WRITES_STOPPED=1');
const db=createDatabase(),sqlite=new SQLite(target);
try{
 const legacy=fs.readFileSync(new URL('./legacy/sqlite-db-source.txt',import.meta.url),'utf8');
 sqlite.exec(legacy.match(/db\.exec\(`([\s\S]*?)`\);/)[1]);
 sqlite.exec('ALTER TABLE users ADD COLUMN tokenVer INTEGER NOT NULL DEFAULT 0; CREATE TABLE watched_imports(user_id TEXT NOT NULL,import_id TEXT NOT NULL,PRIMARY KEY(user_id,import_id)); BEGIN');
 const tables={movies:'id',users:'id',shelves:'id',hero:'idx',watched:'user_id,movie_id',watched_imports:'user_id,import_id'};
 const report=await db.transaction(async()=>{
  await db.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');const counts={};
  for(const [table,order]of Object.entries(tables)){
   const columns=sqlite.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name),keys=order.split(',');let after=null,count=0;
   const insert=sqlite.prepare('INSERT INTO '+table+'('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')');
   for(;;){const rows=(await db.query('SELECT '+columns.join(',')+' FROM '+table+(after?' WHERE ('+keys.join(',')+') > ('+keys.map((_,i)=>'$'+(i+1)).join(',')+')':'')+' ORDER BY '+order+' LIMIT 500',after||[])).rows;if(!rows.length)break;for(const row of rows){insert.run(...columns.map(k=>['genres','countries','extra'].includes(k)?JSON.stringify(row[k]):row[k]));count++;}after=keys.map(k=>rows.at(-1)[k]);}
   counts[table]=count;
  }return counts;
 })();
 sqlite.exec('COMMIT');console.log(JSON.stringify({output:path.resolve(target),counts:report,note:'Restore the previous SQLite release and the same session secret. It rebuilds its derived indexes on first start.'}));
}catch(e){try{sqlite.exec('ROLLBACK');}catch{}throw e;}
finally{sqlite.close();await db.close();}
