// Same deterministic million-row dataset, paired timings in one isolated database.
import fs from 'node:fs';
import crypto from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {pgFixture} from '../../test/pg-fixture.mjs';
import {movieRecord} from '../../backend/lib/movie-codec.mjs';
import {queryMovies as baseline,cached as baselineCached} from './catalog-before-cache-2026-10-20.mjs';
const count=Number(process.argv[2]||1000000),out=process.argv[3]||'docs/benchmarks/postgres-optimization-1m.json';
if(![100000,1000000].includes(count))throw Error('Use 100000 or 1000000');
const fixture=await pgFixture();
try{
 // Always begin with the original movie indexes, even on a freshly migrated fixture.
 await fixture.db.exec('DROP INDEX IF EXISTS idx_movies_hot_us_scifi_newest; DROP INDEX IF EXISTS idx_movies_hot_us_scifi_ord; DELETE FROM schema_migrations WHERE version=3');
 const seeds=Array.from({length:1000},(_,i)=>movieRecord({id:'seed:'+i,order:i,title:i===997?'罕见星球样本':'中文电影样本'+i,originalTitle:'Cinema Sample '+i,year:1990+i%36,channel:['movie','tv','anime'][i%3],genres:[['剧情','科幻','冒险','喜剧'][i%4]],countries:[['中国','美国','日本'][i%3]],language:['普通话','英语','日语'][i%3],director:'导演'+i,summary:'电影资料用于模拟分页和过滤查询，'.repeat(20),poster:'assets/sample.webp',rating:(i%100)/10}));
 const keys=Object.keys(seeds[0]),seedDigest=crypto.createHash('sha256').update(JSON.stringify(seeds)).digest('hex');
 await fixture.db.query('CREATE TEMP TABLE benchmark_seed (LIKE movies INCLUDING DEFAULTS)');
 await fixture.db.query('INSERT INTO benchmark_seed('+keys.join(',')+') VALUES '+seeds.map((_,i)=>'('+keys.map((_,j)=>'$'+(i*keys.length+j+1)).join(',')+')').join(','),seeds.flatMap(r=>Object.values(r)));
 const started=performance.now();
 await fixture.db.transaction(async()=>{
  await fixture.db.exec('SET LOCAL statement_timeout=0; ALTER TABLE movies DISABLE TRIGGER USER');
  const expressions=keys.map(k=>k==='id'?"'b:'||lpad(i::text,8,'0')":k==='ord'?'i':'s.'+k);
  await fixture.db.query('INSERT INTO movies('+keys.join(',')+') SELECT '+expressions.join(',')+' FROM generate_series(1,$1) i JOIN benchmark_seed s ON s.ord=(i-1)%1000',[count]);
  await fixture.db.exec("ALTER TABLE movies ENABLE TRIGGER USER; INSERT INTO catalog_counts SELECT 'genre',unnest(genres),count(*) FROM movies GROUP BY unnest(genres); INSERT INTO catalog_counts SELECT 'region',unnest(countries),count(*) FROM movies GROUP BY unnest(countries); INSERT INTO catalog_counts SELECT 'language',language,count(*) FROM movies GROUP BY language; INSERT INTO catalog_counts VALUES('visible','all',"+count+"); ANALYZE movies;");
 })();
 console.log('Seeded '+count+' records in '+Math.round(performance.now()-started)+'ms; ready for paired benchmark');
 if(process.env.BENCH_WAIT==='1'){console.log('Waiting for continue on stdin');await new Promise(resolve=>process.stdin.once('data',resolve));process.stdin.pause();}
 const checksum=()=>fixture.db.transaction(async()=>{await fixture.db.exec('SET LOCAL statement_timeout=0');return (await fixture.db.query('SELECT count(*) c,min(ord) min_ord,max(ord) max_ord,sum(ord)::text ord_sum,sum(year_sort)::text year_sum FROM movies')).rows[0];})();
 const summary={count,seedDigest,baselineSourceSHA256:crypto.createHash('sha256').update(fs.readFileSync(new URL('./catalog-before-cache-2026-10-20.mjs',import.meta.url))).digest('hex'),dataChecksum:await checksum(),postgres:(await fixture.db.query('SELECT version()')).rows[0].version,createdAt:new Date().toISOString(),scope:'same isolated database and original 1000 deterministic templates; 1 warmup / 20 samples; no result cache for query timings; user triggers disabled only during seeding; no concurrent test workload during measurements; no HTTP/cloud/write-throughput claims',variants:[]};
 const scenarios=[['first',''],['genre','genre=科幻'],['combined','genre=科幻&region=美国&sort=newest'],['single','q=罕'],['double','q=罕见'],['long','q=罕见星球'],['common','q=中文'],['pinyin','q=hanjian'],['absent','q=不存在的绝对罕见内容'],['newest','sort=newest']];
 async function measure(name,query){
  const results=[];for(const [scenario,extra]of scenarios){
   const sp=new URLSearchParams('pagination=cursor&pageSize=60&'+extra);const first=await query(fixture.db,sp),timings=[];
   for(let i=0;i<20;i++){const start=performance.now();const result=await query(fixture.db,sp);const elapsed=performance.now()-start;if(JSON.stringify(result)!==JSON.stringify(first))throw Error('Unstable results: '+scenario);timings.push(elapsed);}
   timings.sort((a,b)=>a-b);results.push({name:scenario,p50ms:+timings[9].toFixed(2),p95ms:+timings[18].toFixed(2)});
  }summary.variants.push({name,results});console.log(name+': '+JSON.stringify(results.find(r=>r.name==='combined')));
 }
 await measure('baseline',baseline);
 // The next phase imports the final implementation and applies only additive migrations.
 const {applyMigrations}=await import('../../backend/lib/migrations.mjs');
 await applyMigrations(fixture.db,{indexes:false});
 const {queryMovies,cached,clearPublicCache}=await import('../../backend/lib/catalog.mjs');
 await measure('optimized-routing-before-index',queryMovies);
 const indexStart=performance.now();await applyMigrations(fixture.db);summary.indexBuildMs=Math.round(performance.now()-indexStart);
 await fixture.db.exec('ANALYZE movies');await measure('optimized-with-index',queryMovies);
 const sp=new URLSearchParams('pagination=cursor&pageSize=60&genre=科幻&region=美国&sort=newest');
 const expected=await baseline(fixture.db,sp),actual=await queryMovies(fixture.db,sp);if(JSON.stringify(expected)!==JSON.stringify(actual))throw Error('Baseline result mismatch');
 summary.indexes=(await fixture.db.query("SELECT indexrelname,pg_relation_size(indexrelid) bytes FROM pg_stat_user_indexes WHERE indexrelname LIKE 'idx_movies_hot_%' ORDER BY indexrelname")).rows;
 summary.plans={};let captured;
 const traced={get catalogEpoch(){return fixture.db.catalogEpoch;},prepare(sql){const statement=fixture.db.prepare(sql);return {...statement,all(...args){captured={sql,args};return statement.all(...args);}};}};
 for(const sort of ['newest','curated']){
  await queryMovies(traced,new URLSearchParams('pagination=cursor&pageSize=60&genre=科幻&region=美国&sort='+sort));
  summary.plans[sort]=(await fixture.db.prepare('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+captured.sql).all(...captured.args))[0]['QUERY PLAN'];
 }
 let reads=0;const counted={get catalogEpoch(){return fixture.db.catalogEpoch;},prepare(sql){const statement=fixture.db.prepare(sql);if(sql.includes('catalog_meta'))return {...statement,async get(...args){reads++;return statement.get(...args);}};return statement;}};
 let oldBuilds=0;await baselineCached(counted,'baseline-hit',60000,()=>{oldBuilds++;return actual;});const oldInitialReads=reads;
 for(let i=0;i<100;i++)await baselineCached(counted,'baseline-hit',60000,()=>{oldBuilds++;return actual;});
 summary.baselineCacheSerial100={versionReads:reads-oldInitialReads,builds:oldBuilds};reads=0;
 clearPublicCache(counted);let builds=0;const build=()=>{builds++;return {items:actual.items};};
 await cached(counted,'bench-hit',60000,build);const initialReads=reads;for(let i=0;i<100;i++)await cached(counted,'bench-hit',60000,build);
 summary.cacheSerial100={versionReads:reads-initialReads,builds};
 clearPublicCache(counted);reads=0;builds=0;await Promise.all(Array.from({length:100},()=>cached(counted,'bench-hit',60000,build)));
 summary.cacheConcurrent100={versionReads:reads,builds};summary.databaseBytes=(await fixture.db.query('SELECT pg_database_size(current_database()) bytes')).rows[0].bytes;
 if(JSON.stringify(await checksum())!==JSON.stringify(summary.dataChecksum))throw Error('Benchmark movie data changed');
 fs.writeFileSync(out,JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
}finally{await fixture.close();}
