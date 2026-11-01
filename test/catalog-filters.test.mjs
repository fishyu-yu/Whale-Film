import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {pgFixture} from './pg-fixture.mjs';
import {queryMovies,clearPublicCache} from '../backend/lib/catalog.mjs';
import {movieRecord} from '../backend/lib/movie-codec.mjs';

const sorts=['curated','newest','oldest','rating','title'];
const ordering={curated:[['ord',1],['id',1]],newest:[['year_sort',-1],['ord',1],['id',1]],oldest:[['year_sort',1],['ord',1],['id',1]],rating:[['rating_sort',-1],['ord',1],['id',1]],title:[['title_sort',1],['id',1]]};
const records=[];
let fixture,db;
before(async()=>{
 fixture=await pgFixture();db=fixture.db;
 for(let i=0;i<96;i++)records.push(movieRecord({
  id:'mix:'+String(i).padStart(3,'0'),order:Math.floor(i/4),
  title:i===7?"字面 A%_\\B's 😀":i%8===0?'星际样本':'条目'+Math.floor(i/3),
  originalTitle:i%2?'Dune Sample':'Other Sample',py:'xingjiyangben'+i,pyAb:'xjyb'+i,
  year:i%9===0?null:1990+i%30,channel:['movie','tv','anime'][i%3],
  genres:i%2?['剧情','悬疑']:['科幻','冒险'],countries:i%5?['中国','日本']:['美国','日本'],
  language:['普通话','英语','日语'][i%3],director:i%4?'导演乙':'导演甲',
  poster:i%11===0?'':'assets/test.jpg',rating:i%7
 },{preservePinyin:true}));
 for(let i=0;i<2001;i++)records.push(movieRecord({id:'bulk:'+String(i).padStart(4,'0'),order:i%13,title:'Bulk '+i,year:i%10?2000+i%20:null,genres:i<2000?['大集合','边界2000']:['大集合'],countries:['法国'],language:'法语',poster:'assets/test.jpg',rating:i%10},{preservePinyin:true}));
 const rows=records.map(r=>Object.fromEntries(Object.entries({...r,extra:JSON.parse(r.extra)}).map(([key,value])=>[key.toLowerCase(),value])));
 await db.query('INSERT INTO movies SELECT * FROM jsonb_populate_recordset(NULL::movies,$1::jsonb)',[JSON.stringify(rows)]);
});
after(async()=>{await fixture?.close();});

// Independent in-memory membership and ordering oracle, without reusing query SQL.
function expected(sp,options={}){
 const q=(sp.get('q')||'').normalize('NFKC').toLowerCase().trim().slice(0,100),words=q.split(/\s+/u).filter(Boolean);
 const selected=records.filter(r=>(options.includeHidden||r.poster)&&
  ['channel','language'].every(key=>!sp.get(key)||r[key]===sp.get(key).trim())&&
  (!sp.get('genre')||r.genres.includes(sp.get('genre').trim()))&&
  (!sp.get('region')||r.countries.includes(sp.get('region').trim()))&&
  (!sp.get('year')||r.year_sort===Number(sp.get('year')))&&
  (!sp.get('yearBefore')||r.year_sort>0&&r.year_sort<Number(sp.get('yearBefore')))&&
  (!options.ids||options.ids.includes(r.id))&&words.every(word=>r.search_text.includes(word)));
 return selected.sort((a,b)=>{
  for(const [key,direction]of ordering[sp.get('sort')||'curated']){
   const compared=typeof a[key]==='number'?a[key]-b[key]:Buffer.compare(Buffer.from(a[key]),Buffer.from(b[key]));
   if(compared)return direction*compared;
  }
  return 0;
 }).map(r=>r.id);
}
async function traverse(parameters,options={}){
 const sp=new URLSearchParams({pagination:'cursor',pageSize:'23',includeTotal:'true',...parameters}),ids=expected(sp,options),seen=[];
 let cursor=null,calls=0;
 do{
  if(cursor)sp.set('cursor',cursor);
  const result=await queryMovies(db,sp,options);
  assert.equal(result.total,ids.length,sp.toString());assert.equal(result.pages,Math.max(1,Math.ceil(ids.length/23)));
  assert.equal(result.hasMore,seen.length+result.items.length<ids.length);
  seen.push(...result.items.map(m=>m.id));cursor=result.nextCursor;
  assert.ok(++calls<=Math.ceil(ids.length/23)+1,'cursor must advance');
 }while(cursor);
 assert.deepEqual(seen,ids,sp.toString());assert.equal(new Set(seen).size,seen.length);
}
function observe(t){
 clearPublicCache(db);const calls={probe:0,count:0,materialized:0,constrained:0};
 const original=db.prepare.bind(db);
 t.mock.method(db,'prepare',sql=>{
  const statement=original(sql);
  for(const method of ['all','get']){
   const execute=statement[method];statement[method]=(...args)=>{
    if(sql.startsWith('SELECT m.id FROM movies m WHERE '))calls.probe++;
    if(sql.startsWith('SELECT COUNT(*) c FROM movies m WHERE '))calls.count++;
    if(sql.startsWith('WITH candidates AS MATERIALIZED'))calls.materialized++;
    if(sql.includes(' AND m.id=ANY(?::text[])'))calls.constrained++;
    return execute(...args);
   };
  }
  return statement;
 });
 return calls;
}

test('多频道、国家、类型、语言与年份组合在五种排序下完整翻页，与独立预期一致',async()=>{
 const combinations=[{},...['movie','tv','anime'].map(channel=>({channel})),
  {region:'日本'},{genre:'悬疑'},{language:'英语'},{year:'2000'},{yearBefore:'2000'},
  {genre:'科幻',region:'日本'},{genre:'剧情',region:'中国',language:'英语',channel:'tv',yearBefore:'2015'},
  {genre:'科幻',region:'美国'},{genre:'科幻',region:'美国',channel:'movie',yearBefore:'2010'},
  {year:'2000',yearBefore:'2001'},{year:'2000',yearBefore:'2000'},
  {yearBefore:'1889'},{genre:'不存在'},{region:'不存在'},{language:'不存在'}];
 for(const sort of sorts)for(const filters of combinations)await traverse({...filters,sort});
});

test('搜索单字、双字、长词、拼音、多词、全角大小写和字面特殊字符均可组合筛选',async()=>{
 for(const sort of sorts)for(const q of ['星','星际','星际样本','导演甲','xjyb8','xingjiyangben8','ＤＵＮＥ','  Dune   日本  ','条 条目','A%_\\B\'s','😀','不存在'])await traverse({q,sort});
 for(const sort of sorts)await traverse({q:'sample 日本',genre:'剧情',region:'中国',language:'英语',yearBefore:'2015',sort});
});

test('后台隐藏资料、ID子集和空子集与公开结果隔离，支持自定义映射及偏移分页',async()=>{
 for(const options of [{includeHidden:true},{ids:['mix:000','mix:005','mix:007']},{ids:[]},{includeHidden:true,ids:['mix:000','mix:007']}]){
  for(const sort of sorts)await traverse({genre:'科幻',sort},options);
  for(const sort of sorts){
   const sp=new URLSearchParams({sort,pageSize:'2'}),ids=expected(sp,options);
   for(const page of [1,2,Math.ceil(ids.length/2)+1]){
    sp.set('page',page);const result=await queryMovies(db,sp,{...options,map:r=>({id:r.id,summary:r.summary})});
    assert.deepEqual(result.items,ids.slice((page-1)*2,page*2).map(id=>({id,summary:''})));
    assert.equal(result.total,ids.length);assert.equal(result.page,page);
   }
  }
 }
});

test('同条件跨排序、页大小、游标/偏移分页及并发请求只探测一次候选、计数一次',async t=>{
 const calls=observe(t);
 const results=await Promise.all(sorts.map(sort=>queryMovies(db,new URLSearchParams({genre:'悬疑',region:'中国',sort,pageSize:'2'}))));
 assert.deepEqual(calls,{probe:1,count:1,materialized:0,constrained:5});
 for(const result of results)assert.equal(result.total,results[0].total);
 await queryMovies(db,new URLSearchParams('genre=悬疑&region=中国&sort=title&page=2&pageSize=5'));
 await queryMovies(db,new URLSearchParams('genre=悬疑&region=中国&sort=rating&pagination=cursor&includeTotal=true&pageSize=3'));
 assert.equal(calls.probe,1);assert.equal(calls.count,1);
 const first=await queryMovies(db,new URLSearchParams('genre=悬疑&region=中国&pagination=cursor&pageSize=2'));
 for(const sort of sorts.slice(1))await assert.rejects(queryMovies(db,new URLSearchParams({genre:'悬疑',region:'中国',sort,pagination:'cursor',cursor:first.nextCursor})),/分页游标与筛选条件不匹配/);
});

test('空候选、恰好2000条及超过2000条的探测结果跨排序复用，完整遍历无遗漏',async t=>{
 const calls=observe(t);
 for(const genre of ['不存在','边界2000','大集合']){
  const previous={...calls};
  for(const sort of sorts)await traverse({genre,sort});
  assert.equal(calls.probe-previous.probe,1,genre);assert.equal(calls.count-previous.count,1,genre);
  if(genre==='大集合')assert.ok(calls.materialized>previous.materialized);
  else assert.equal(calls.materialized,previous.materialized);
 }
});

test('常用索引与通用路径切换共用计数，筛选字段、可见性和ID子集保持隔离',async t=>{
 const calls=observe(t);
 for(const sort of sorts)await queryMovies(db,new URLSearchParams({genre:'科幻',region:'美国',sort}));
 assert.equal(calls.count,1);assert.equal(calls.probe,1);
 const queries=[{genre:'悬疑',region:'日本'},...['channel','language','year','yearBefore','q'].map((key,i)=>({genre:'悬疑',region:'日本',[key]:['tv','英语','2000','2010','dune'][i]})),{genre:'悬疑',region:'中国'},{genre:'科幻',region:'日本'}];
 for(const parameters of queries){
  const sp=new URLSearchParams(parameters),result=await queryMovies(db,sp);assert.deepEqual(result.items.map(m=>m.id),expected(sp).slice(0,24));assert.equal(result.total,expected(sp).length);
 }
 assert.equal(calls.count,1+queries.length);assert.equal(calls.probe,1+queries.length);
 for(const options of [{includeHidden:true},{ids:['mix:001']},{ids:['mix:003']},{ids:[]}])await queryMovies(db,new URLSearchParams('genre=悬疑&region=日本'),options);
 assert.equal(calls.count,1+queries.length+4);assert.equal(calls.probe,1+queries.length+4);
});

test('计数30秒、候选60秒独立到期，跨排序复用不会延长TTL',async t=>{
 const calls=observe(t);let clock=Date.now();t.mock.method(Date,'now',()=>clock);
 const read=sort=>queryMovies(db,new URLSearchParams({genre:'悬疑',sort}));
 await read('curated');clock+=30000;await read('newest');assert.equal(calls.count,2);assert.equal(calls.probe,1);
 clock+=30000;await read('rating');assert.equal(calls.count,3);assert.equal(calls.probe,2);
});

test('排序字段更新保留共享候选与计数，成员移入移出、隐藏、增删和搜索修改及时失效',async t=>{
 const calls=observe(t),id='change:001';
 const read=(sort='curated',q='')=>queryMovies(db,new URLSearchParams({genre:'变更类型',sort,q,pageSize:'60'}));
 const write=(sql,...args)=>db.prepare(sql).run(...args);
 const seed=movieRecord({id,order:5,title:'变更样本',genres:['变更类型'],poster:'assets/test.jpg'},{preservePinyin:true});
 const keys=Object.keys(seed);
 try{
  assert.equal((await read()).total,0);
  await write('INSERT INTO movies('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')',...Object.values(seed));
  assert.equal((await read('newest')).total,1);assert.equal(calls.probe,2);assert.equal(calls.count,2);
  await write('UPDATE movies SET ord=100,rating_sort=9 WHERE id=?',id);
  assert.equal((await read('rating')).items[0].rating,9);assert.equal(calls.probe,2);assert.equal(calls.count,2);
  for(const [sql,total]of [["UPDATE movies SET genres=ARRAY['其他类型'] WHERE id=?",0],["UPDATE movies SET genres=ARRAY['变更类型'] WHERE id=?",1],["UPDATE movies SET poster='' WHERE id=?",0],["UPDATE movies SET poster='assets/test.jpg' WHERE id=?",1]]){
   const before={...calls};await write(sql,id);assert.equal((await read('title')).total,total);assert.equal(calls.probe,before.probe+1);assert.equal(calls.count,before.count+1);
  }
  assert.equal((await read('curated','新搜索词')).total,0);const before={...calls};
  await write('UPDATE movies SET search_text=?,search_grams=?::text[] WHERE id=?','新搜索词',['新','新搜','新搜索','搜','搜索','搜索词','索','索词','词'],id);
  assert.equal((await read('oldest','新搜索词')).total,1);assert.equal(calls.probe,before.probe+1);assert.equal(calls.count,before.count+1);
  await write('DELETE FROM movies WHERE id=?',id);assert.equal((await read('newest','新搜索词')).total,0);
 }finally{await write('DELETE FROM movies WHERE id=?',id);}
});
