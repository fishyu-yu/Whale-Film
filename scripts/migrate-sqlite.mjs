/* Final migration requires stopped SQLite writers. No incremental merge is attempted. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createDatabase} from '../backend/lib/postgres.mjs';
import {movieRecord} from '../backend/lib/movie-codec.mjs';
const require=createRequire(new URL('../backend/package.json',import.meta.url));
const SQLite=require('better-sqlite3');
const canonical=v=>v&&typeof v==='object'?(Array.isArray(v)?v.map(canonical):Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]))):v;
const digest=rows=>{const h=crypto.createHash('sha256');for(const r of rows)h.update(JSON.stringify(canonical(r))+'\n');return h.digest('hex');};
const parse=(v,fallback)=>{try{return JSON.parse(v);}catch{return fallback;}};
export async function migrateSQLite({source,connectionString=process.env.DATABASE_URL,backupDir,reportFile}){
 if(!source||!fs.existsSync(source))throw new Error('Existing SQLite source is required');
 const backup=path.join(backupDir||path.dirname(source),'movie.before-postgres-'+Date.now()+'-'+crypto.randomBytes(3).toString('hex')+'.db');
 const original=new SQLite(source,{readonly:true,fileMustExist:true});
 try{await original.backup(backup);}finally{original.close();}
 const legacy=new SQLite(backup,{readonly:true,fileMustExist:true}),db=createDatabase(connectionString);
 const tables=['movies','users','shelves','hero','watched','watched_imports'];
 const has=name=>!!legacy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 const columns={movies:['id','ord','title','originalTitle','year','channel','type','genres','countries','language','director','runtime','summary','source','sourceUrl','poster','backdrop','logo','py','pyAb','extra'],users:['id','username','role','builtin','mustChangePassword','createdAt','salt','hash','tokenVer'],shelves:['id','idx','name','channel','region','genre','year','sort','lim','enabled'],hero:['idx','movie_id'],watched:['user_id','movie_id','at'],watched_imports:['user_id','import_id']};
 const order={movies:'id',users:'id',shelves:'id',hero:'idx',watched:'user_id,movie_id',watched_imports:'user_id,import_id'};
 const rowsOf=t=>{if(!has(t))return [];const available=new Set(legacy.prepare('PRAGMA table_info('+t+')').all().map(c=>c.name));return legacy.prepare('SELECT '+columns[t].map(c=>available.has(c)?c:'0 AS '+c).join(',')+' FROM '+t+' ORDER BY '+order[t]).iterate();};
 const normalizeRow=(t,r)=>t==='movies'?{...r,genres:parse(r.genres,[]),countries:parse(r.countries,[]),extra:parse(r.extra,{})}:r;
 try{
  // Fail atomically on dirty target, duplicate names, orphan references, invalid data or hash mismatch.
  const report=await db.transaction(async()=>{
   await db.lock('sqlite-migration');
   await db.exec('LOCK TABLE movies,users,shelves,hero,watched,watched_imports IN ACCESS EXCLUSIVE MODE');
   for(const t of tables)if((await db.prepare('SELECT count(*) c FROM '+t).get()).c)throw new Error('Target must be empty: '+t);
   const result={backup,tables:{},verified:false,createdAt:new Date().toISOString()};
   for(const t of tables){
    const before=crypto.createHash('sha256');let count=0,batch=[];
    const flush=async()=>{if(!batch.length)return;const keys=Object.keys(batch[0]),values=batch.flatMap(r=>keys.map(k=>r[k]));await db.query('INSERT INTO '+t+'('+keys.join(',')+') VALUES '+batch.map((_,i)=>'('+keys.map((_,j)=>'$'+(i*keys.length+j+1)).join(',')+')').join(','),values);batch=[];};
    for(const raw of rowsOf(t)){
     const r=normalizeRow(t,raw);before.update(JSON.stringify(canonical(r))+'\n');count++;
     let record=r;
     if(t==='movies')record=movieRecord({...r.extra,...r,order:r.ord,extra:undefined,ord:undefined},{preservePinyin:true});
     // Preserve original JSON metadata exactly; derived indexes can be rebuilt.
     if(t==='movies'){record.extra=JSON.stringify(r.extra);record.genres=r.genres;record.countries=r.countries;}
     batch.push(record);if(batch.length>=200)await flush();
    }
    await flush();
    const expected=before.digest('hex');
    // Read in bounded primary-key batches, avoiding a million-row JS array.
    let after=null,seen=0;const actual=crypto.createHash('sha256'),keys=order[t].split(',');
    for(;;){const batch=await db.query('SELECT '+columns[t].join(',')+' FROM '+t+(after?' WHERE ('+keys.join(',')+') > ('+keys.map((_,i)=>'$'+(i+1)).join(',')+')':'')+' ORDER BY '+order[t]+' LIMIT 500',after||[]);if(!batch.rows.length)break;for(const r of batch.rows){actual.update(JSON.stringify(canonical(r))+'\n');seen++;}after=keys.map(k=>batch.rows.at(-1)[k]);}
    const got=actual.digest('hex');if(seen!==count||got!==expected)throw new Error('Verification mismatch: '+t);
    result.tables[t]={count,sha256:got};
   }
   result.verified=true;return result;
  })();
  await db.exec('ANALYZE');
  if(reportFile)fs.writeFileSync(reportFile,JSON.stringify(report,null,2));
  return report;
 }finally{legacy.close();await db.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const source=process.argv[2];
 if(process.env.SQLITE_WRITES_STOPPED!=='1')throw new Error('Stop all SQLite writers, then set SQLITE_WRITES_STOPPED=1 for final cutover');
 const report=await migrateSQLite({source,reportFile:process.argv[3]});
 console.log(JSON.stringify({verified:report.verified,backup:report.backup,counts:Object.fromEntries(Object.entries(report.tables).map(([k,v])=>[k,v.count]))}));
}
