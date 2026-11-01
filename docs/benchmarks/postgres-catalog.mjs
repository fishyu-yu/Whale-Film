// Isolated PostgreSQL read benchmark. This does not measure cloud capacity or write throughput.
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {pgFixture} from '../../test/pg-fixture.mjs';
import {movieRecord} from '../../backend/lib/movie-codec.mjs';
import {queryMovies} from '../../backend/lib/catalog.mjs';
const count=Number(process.argv[2]||100000),out=process.argv[3];
if(![100000,1000000].includes(count))throw new Error('Use 100000 or 1000000');
const fixture=await pgFixture();
try{
 const seeds=Array.from({length:1000},(_,i)=>movieRecord({id:'seed:'+i,order:i,title:i===997?'罕见星球样本':'中文电影样本'+i,originalTitle:'Cinema Sample '+i,year:1990+i%36,channel:['movie','tv','anime'][i%3],genres:[['剧情','科幻','冒险','喜剧'][i%4]],countries:[['中国','美国','日本'][i%3]],language:['普通话','英语','日语'][i%3],director:'导演'+i,summary:'电影资料用于模拟分页和过滤查询，'.repeat(20),poster:'assets/sample.webp',rating:(i%100)/10}));
 const keys=Object.keys(seeds[0]);
 await fixture.db.query('CREATE TEMP TABLE benchmark_seed (LIKE movies INCLUDING DEFAULTS)');
 await fixture.db.query('INSERT INTO benchmark_seed('+keys.join(',')+') VALUES '+seeds.map((_,i)=>'('+keys.map((_,j)=>'$'+(i*keys.length+j+1)).join(',')+')').join(','),seeds.flatMap(r=>Object.values(r)));
 const started=performance.now();
 await fixture.db.transaction(async()=>{
  await fixture.db.exec('SET LOCAL statement_timeout=0; ALTER TABLE movies DISABLE TRIGGER movies_counts');
  const expressions=keys.map(k=>k==='id'?"'b:'||lpad(i::text,8,'0')":k==='ord'?'i':'s.'+k);
  await fixture.db.query('INSERT INTO movies('+keys.join(',')+') SELECT '+expressions.join(',')+' FROM generate_series(1,$1) i JOIN benchmark_seed s ON s.ord=(i-1)%1000',[count]);
  await fixture.db.exec("ALTER TABLE movies ENABLE TRIGGER movies_counts; INSERT INTO catalog_counts SELECT 'genre',unnest(genres),count(*) FROM movies GROUP BY unnest(genres); INSERT INTO catalog_counts SELECT 'region',unnest(countries),count(*) FROM movies GROUP BY unnest(countries); INSERT INTO catalog_counts SELECT 'language',language,count(*) FROM movies GROUP BY language; INSERT INTO catalog_counts VALUES('visible','all',"+count+"); ANALYZE movies;");
 })();
 console.log('Seeded '+count+' synthetic movie records in '+Math.round(performance.now()-started)+'ms');
 const summary={count,seedMs:Math.round(performance.now()-started),postgres:(await fixture.db.query('SELECT version()')).rows[0].version,createdAt:new Date().toISOString(),scope:'local database query timings; 1000 repeated metadata templates; no HTTP/CDN/images/write throughput; counts triggers disabled during synthetic load only',results:[]};
 const scenarios=[['first',''],['genre','genre=科幻'],['combined','genre=科幻&region=美国&sort=newest'],['single','q=罕'],['double','q=罕见'],['long','q=罕见星球'],['common','q=中文'],['pinyin','q=hanjian'],['absent','q=不存在的绝对罕见内容'],['newest','sort=newest']];
 for(const [name,extra]of scenarios){const sp=new URLSearchParams('pagination=cursor&pageSize=60&'+extra);await queryMovies(fixture.db,sp);const timings=[];for(let i=0;i<20;i++){const t=performance.now();await queryMovies(fixture.db,sp);timings.push(performance.now()-t);}timings.sort((a,b)=>a-b);summary.results.push({name,p50ms:+timings[9].toFixed(2),p95ms:+timings[18].toFixed(2)});}
 const sp=new URLSearchParams('pagination=cursor&pageSize=60'),first=await queryMovies(fixture.db,sp);const cursor=JSON.parse(Buffer.from(first.nextCursor,'base64url'));cursor.k=[Math.floor(count*.9),'b:'+String(Math.floor(count*.9)).padStart(8,'0')];sp.set('cursor',Buffer.from(JSON.stringify(cursor)).toString('base64url'));
 const t=performance.now();await queryMovies(fixture.db,sp);summary.deepCursorMs=+(performance.now()-t).toFixed(2);
 const batchStart=performance.now();const timings=await Promise.all(Array.from({length:50},async()=>{const t=performance.now();await queryMovies(fixture.db,new URLSearchParams('pagination=cursor&pageSize=60'));return performance.now()-t;}));timings.sort((a,b)=>a-b);summary.concurrent50={elapsedMs:+(performance.now()-batchStart).toFixed(2),p95ms:+timings[47].toFixed(2),poolMax:10};
 summary.databaseBytes=(await fixture.db.query('SELECT pg_database_size(current_database()) bytes')).rows[0].bytes;
 if(out)fs.writeFileSync(out,JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
}finally{await fixture.close();}
