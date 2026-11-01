// 当前实现的完整索引基准；内存数据库，不读取真实数据。
import {createRequire} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {setupCatalog,queryMovies} from '../../scripts/legacy/sqlite-catalog.mjs';
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const Database=require('better-sqlite3');
const db=new Database(':memory:');
db.exec(readFileSync(new URL('../../scripts/legacy/sqlite-db-source.txt',import.meta.url),'utf8').match(/db\.exec\(`([\s\S]*?)`\);/)[1]);
db.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<100000)
 INSERT INTO movies(id,ord,title,originalTitle,year,channel,genres,countries,language,director,poster,py,pyAb,extra)
 SELECT 'bench:'||printf('%07d',n),n,'模拟影片'||n,'Sample Movie '||n,1980+n%46,
 CASE WHEN n%3=0 THEN 'tv' ELSE 'movie' END,
 CASE WHEN n%5=0 THEN '["科幻","剧情"]' ELSE '["剧情"]' END,
 CASE WHEN n%3=0 THEN '["中国"]' ELSE '["美国"]' END,'普通话',
 CASE WHEN n=8888 THEN '特定导演' ELSE '导演'||(n%1000) END,'assets/bench.webp','moniyingpian'||n,'mnyp'||n,'{"imdbRating":8.5}' FROM seq`);
const start=performance.now();setupCatalog(db);
const report={rows:100000,node:process.version,indexBuildMs:performance.now()-start,method:'当前完整派生索引，内存库；游标查询默认不计数，预热1次后5次中位数；不是HTTP并发压测。',queries:[]};
const cases=[['curated_first','pagination=cursor'],['genre_first','pagination=cursor&genre=科幻'],['common_short','pagination=cursor&q=模拟'],['short_miss','pagination=cursor&q=未名'],['director','pagination=cursor&q=特定导演'],['newest','pagination=cursor&sort=newest']];
const first=queryMovies(db,new URLSearchParams('pagination=cursor'));
const cursor=JSON.parse(Buffer.from(first.nextCursor,'base64url').toString());cursor.k=[60000,'bench:0060000'];
cases.push(['curated_after_60000','pagination=cursor&cursor='+Buffer.from(JSON.stringify(cursor)).toString('base64url')]);
for(const [name,params]of cases){
 const sp=new URLSearchParams(params);queryMovies(db,sp);const times=[];let result;
 for(let i=0;i<5;i++){const start=performance.now();result=queryMovies(db,sp);times.push(performance.now()-start)}
 times.sort((a,b)=>a-b);const row={name,medianMs:Number(times[2].toFixed(3)),returned:result.items.length};report.queries.push(row);console.log(JSON.stringify(row));
}
report.grams=db.prepare('SELECT COUNT(*) c FROM movie_grams').get().c;
report.facets=db.prepare('SELECT COUNT(*) c FROM movie_facets').get().c;
report.databaseMiB=Number((db.pragma('page_count',{simple:true})*db.pragma('page_size',{simple:true})/1024**2).toFixed(1));
writeFileSync(new URL('phase1-100k.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({indexBuildMs:report.indexBuildMs,grams:report.grams,databaseMiB:report.databaseMiB}));db.close();
