import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';

// A transaction always uses the same checked-out client, including nested helpers.
const camel = {originaltitle:'originalTitle',sourceurl:'sourceUrl',pyab:'pyAb',createdat:'createdAt',mustchangepassword:'mustChangePassword',tokenver:'tokenVer'};
pg.types.setTypeParser(20, value => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('Database integer exceeds JavaScript safe range');
  return n;
});
export function createDatabase(connectionString = process.env.DATABASE_URL) {
  const scope = new AsyncLocalStorage();
  if (!connectionString) throw new Error('DATABASE_URL is required. Run npm run db:migrate before starting PostgreSQL mode.');
  const url = new URL(connectionString);
  // TLS is configured in one place; do not let URL sslmode override CA verification.
  for (const key of ['sslmode','sslcert','sslkey','sslrootcert']) if (url.searchParams.has(key)) throw new Error('Use PG_TLS / PG_CA_FILE to configure verified TLS');
  const local = ['localhost','127.0.0.1','::1','[::1]'].includes(url.hostname);
  if (process.env.NODE_ENV === 'production' && process.env.PG_TLS !== '1' && !local && process.env.PG_PRIVATE_NETWORK !== '1') throw new Error('Remote PostgreSQL requires PG_TLS=1 or explicit private-network deployment');
  const max = Number(process.env.PG_POOL_MAX || 10);
  if (!Number.isInteger(max) || max<1 || max>100) throw new Error('PG_POOL_MAX must be 1..100');
  const pool = new pg.Pool({connectionString:url.toString(), max, connectionTimeoutMillis:5000, idleTimeoutMillis:30000,
    statement_timeout:5000, lock_timeout:3000, idle_in_transaction_session_timeout:10000,
    application_name:'yingji', ssl:process.env.PG_TLS==='1' ? {rejectUnauthorized:true,...(process.env.PG_CA_FILE ? {ca:fs.readFileSync(process.env.PG_CA_FILE,'utf8')} : {})} : false});
  pool.on('error', err => console.error('[postgres] idle connection error:',err.code || err.name));
  const available=()=>{if(pool.waitingCount>=200)throw Object.assign(new Error('Database queue is full'),{code:'PGBUSY'});};
  const query = async (sql,values=[]) => {
    available();
    const result = await (scope.getStore()?.client || pool).query(sql,values);
    // A committed local catalog write bypasses the cross-instance polling window.
    if(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:public\.)?(?:movies|shelves|hero|catalog_meta)\b/i.test(sql)||/\bpublish_catalog_change\s*\(/i.test(sql)){
      const transaction=scope.getStore();if(transaction)transaction.catalogChanged=true;else db.catalogEpoch++;
    }
    if (result.rows) result.rows = result.rows.map(row => Object.fromEntries(Object.entries(row).map(([k,v])=>[camel[k]||k,v])));
    return result;
  };
  // Only converts bind placeholders outside quoted SQL literals. No SQL dialect emulation.
  function placeholders(sql) {
    let quote=false,n=0,out='';
    for(let i=0;i<sql.length;i++) {
      const c=sql[i];
      if(c==="'") { if(quote && sql[i+1]==="'"){out+="''";i++;continue;} quote=!quote; }
      out+=c==='?'&&!quote ? '$'+(++n) : c;
    }
    return out;
  }
  const db = {pool,query,catalogEpoch:0,inTransaction:()=>!!scope.getStore(),
    prepare(sql) { const text=placeholders(sql); return {
      async all(...args){return (await query(text,args)).rows;},
      async get(...args){return (await query(text,args)).rows[0];},
      async run(...args){const r=await query(text,args);return {changes:r.rowCount};}
    };},
    async exec(sql){await query(sql);},
    transaction(fn) {return async (...args)=>{
      if(scope.getStore()) return fn(...args);
      available();const client=await pool.connect();
      try {return await scope.run({client,catalogChanged:false},async()=>{await client.query('BEGIN');try{const result=await fn(...args);await client.query('COMMIT');if(scope.getStore().catalogChanged)db.catalogEpoch++;return result;}catch(e){await client.query('ROLLBACK');throw e;}});}
      finally {client.release();}
    };},
    // Serializes only writes to the same logical resource across every app instance.
    async lock(key){if(!scope.getStore())throw new Error('lock requires transaction');await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);},
    async close(){await pool.end();}
  };
  return db;
}
