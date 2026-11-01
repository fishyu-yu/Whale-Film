import fs from 'node:fs';
export async function applyMigrations(db,{indexes=true}={}){
 // Hold one session lock while discovering versions, including concurrent installers.
 const client=await db.pool.connect();
 try{
  await client.query('SELECT pg_advisory_lock(184322)');
  const exists=(await client.query("SELECT to_regclass('schema_migrations') name")).rows[0].name;
  const applied=exists?new Set((await client.query('SELECT version FROM schema_migrations')).rows.map(r=>r.version)):new Set();
  for(const [version,file]of [[1,'001-postgres.sql'],[2,'002-cache-scopes.sql'],[3,'003-hot-filters.sql'],[4,'004-quark.sql'],[5,'005-reading.sql'],[6,'006-split-media.sql'],[8,'008-drop-quark.sql'],[9,'009-reading-history.sql'],[10,'010-drop-media-tables.sql'],[11,'011-comic-shelves.sql'],[12,'012-comic-search-cache.sql'],[13,'013-comic-shelves-source.sql'],[14,'014-reading-chapter-total.sql'],[15,'015-reading-work-snapshot.sql'],[16,'016-novel-shelf-cache.sql'],[17,'017-reading-cache.sql']]){
   if(applied.has(version)||version===3&&!indexes)continue;
   await client.query(fs.readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  }
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
 finally{try{await client.query('SELECT pg_advisory_unlock(184322)');}finally{client.release();}}
}
