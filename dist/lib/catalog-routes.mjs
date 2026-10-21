import {db,rowToMovie,allShelves,allHero} from './db.mjs';
import {currentUser} from './auth.mjs';
import {queryMovies,card,filters,cached,movieDependency,InputError} from './catalog.mjs';
const publicCache={'Cache-Control':'public, max-age=0, s-maxage=15, stale-while-revalidate=30'};
const watchedItems=id=>db.prepare('SELECT movie_id AS id,at FROM watched WHERE user_id=? ORDER BY at DESC,movie_id LIMIT 500').all(id);
const trimHistory=id=>db.prepare('DELETE FROM watched WHERE user_id=? AND movie_id IN (SELECT movie_id FROM watched WHERE user_id=? ORDER BY at DESC,movie_id OFFSET 500)').run(id,id);
function checkedItems(items){if(!Array.isArray(items)||items.length>500)throw new InputError('观影记录应为不超过500条的数组');return items.map(w=>{const id=String(w?.id||'').trim(),at=Number(w?.at);if(!id||id.length>60||!Number.isSafeInteger(at)||at<0||at>Date.now()+86400000)throw new InputError('观影记录无效');return {id,at};});}
export async function handleCatalogRoutes(req,res,pathname,{json,readBody}){
 const sp=new URL(req.url,'http://localhost').searchParams,route=req.method+' '+pathname;
 if(route==='GET /api/movies'){const key=new URLSearchParams(sp);key.sort();json(res,200,await cached(db,'movies:'+key.toString(),60000,()=>queryMovies(db,sp),movieDependency(sp)),publicCache);return true;}
 if(route==='GET /api/search'){if(!(sp.get('q')||'').trim())throw new InputError('请输入搜索词');sp.set('pagination','cursor');sp.set('pageSize','40');json(res,200,{results:(await queryMovies(db,sp)).items});return true;}
 if(route==='POST /api/movies/lookup'){
  const body=await readBody(req);if(!Array.isArray(body.ids)||body.ids.length>500||body.ids.some(id=>typeof id!=='string'||id.length>60))throw new InputError('影片ID列表无效');
  const rows=await db.prepare('SELECT * FROM movies WHERE id=ANY(?::text[])').all([...new Set(body.ids)]);json(res,200,{items:rows.map(r=>({...card(r),py:r.py,pyAb:r.pyAb}))});return true;
 }
 if(route==='GET /api/filters'){json(res,200,await filters(db),publicCache);return true;}
 if(route==='GET /api/home'){
  const offset=Number(sp.get('offset')||0);if(!Number.isSafeInteger(offset)||offset<0||offset>30)throw new InputError('货架分页无效');
  const dependency={kind:'home',queries:[],heroIds:[],fallbackHero:false,ready:false};
  const home=await cached(db,'home:'+offset,300000,async()=>{
   let configured=(await allShelves()).filter(s=>s.enabled!==false);if(!configured.length)configured=['movie','tv','anime'].map(channel=>({id:channel,name:{movie:'电影',tv:'电视剧',anime:'动漫'}[channel],channel,limit:20}));
   const shelves=(await Promise.all(configured.slice(offset,offset+4).map(async s=>{const p=new URLSearchParams({pagination:'cursor',pageSize:String(Math.min(60,Number(s.limit)||20)),sort:s.sort||'curated'});for(const key of ['channel','region','genre'])if(s[key])p.set(key,s[key]);if(s.year)p.set('yearBefore',s.year);dependency.queries.push(movieDependency(p));return {...s,items:(await queryMovies(db,p)).items};}))).filter(s=>s.items.length);
   let hero=await db.prepare('SELECT m.* FROM hero h JOIN movies m ON m.id=h.movie_id ORDER BY h.idx').all();
   dependency.fallbackHero=!hero.length;
   if(!hero.length){const titles=['千与千寻','蝙蝠侠：黑暗骑士','星际穿越','沙丘2','银翼杀手2049','爱乐之城','降临'];hero=(await db.prepare("SELECT * FROM movies WHERE title=ANY(?::text[]) AND poster<>'' ORDER BY ord,id LIMIT 7").all(titles));}
   if(!hero.length)hero=await db.prepare("SELECT * FROM movies WHERE poster<>'' ORDER BY ord,id LIMIT 1").all();
   dependency.heroIds=hero.map(m=>m.id);
   dependency.ready=true;
   return {hero:hero.map(rowToMovie),shelves,hasMore:offset+4<configured.length,nextOffset:offset+4};
  },dependency);json(res,200,home,publicCache);return true;
 }
 const match=pathname.match(/^\/api\/movies\/([^/]+)(\/related)?$/);
 if(req.method==='GET'&&match){
  const id=match[1],dependency={kind:match[2]?'related':'detail',id,query:null};
  const result=await cached(db,(match[2]?'related:':'detail:')+id,60000,async()=>{
   const row=await db.prepare('SELECT * FROM movies WHERE id=?').get(id);if(!row)throw new InputError('影片不存在',404);
   if(!match[2])return {movie:rowToMovie(row)};
   const p=new URLSearchParams({pagination:'cursor',pageSize:'9',channel:row.channel});if(row.genres[0])p.set('genre',row.genres[0]);dependency.query=movieDependency(p);
   return {items:(await queryMovies(db,p)).items.filter(m=>m.id!==row.id).slice(0,4)};
  },dependency);json(res,200,result,publicCache);return true;
 }
 if(route==='GET /api/watched'||route==='DELETE /api/watched'||route==='POST /api/watched/import'||/^\/api\/watched\/[^/]+$/.test(pathname)&&['PUT','DELETE'].includes(req.method)){
  const user=await currentUser(req);if(!user)throw new InputError('未登录',401);
  if(route==='GET /api/watched'){json(res,200,{items:await watchedItems(user.id)});return true;}
  // One account's add/remove/import/clear operations are serialized across instances.
  const body=route==='POST /api/watched/import'?await readBody(req):null;
  const items=body?checkedItems(body.items):null,importId=String(body?.importId||'');
  if(body&&!/^[A-Za-z0-9_-]{8,100}$/.test(importId))throw new InputError('导入标识无效');
  const authoritative=await db.transaction(async()=>{
   await db.lock('history:'+user.id);
   if(route==='DELETE /api/watched')await db.prepare('DELETE FROM watched WHERE user_id=?').run(user.id);
   else if(body){
    if(!(await db.prepare('SELECT 1 FROM watched_imports WHERE user_id=? AND import_id=?').get(user.id,importId))){
     // Single batched statement, preserving newest timestamp for duplicated IDs.
     const merged=new Map();for(const w of items)merged.set(w.id,Math.max(merged.get(w.id)||0,w.at));
     const list=[...merged].map(([id,at])=>({id,at}));
     await db.prepare(`INSERT INTO watched(user_id,movie_id,at) SELECT ?,x.id,x.at FROM jsonb_to_recordset(?::jsonb) AS x(id text,at bigint) JOIN movies m ON m.id=x.id
       ON CONFLICT(user_id,movie_id) DO UPDATE SET at=GREATEST(watched.at,excluded.at)`).run(user.id,JSON.stringify(list));
     await trimHistory(user.id);await db.prepare('INSERT INTO watched_imports(user_id,import_id) VALUES(?,?)').run(user.id,importId);
    }
   }else{const id=pathname.slice('/api/watched/'.length);if(!id||id.length>60)throw new InputError('影片ID无效');
    if(req.method==='DELETE')await db.prepare('DELETE FROM watched WHERE user_id=? AND movie_id=?').run(user.id,id);
    else{const info=await db.prepare(`INSERT INTO watched(user_id,movie_id,at) SELECT ?,id,? FROM movies WHERE id=? ON CONFLICT(user_id,movie_id) DO UPDATE SET at=excluded.at`).run(user.id,Date.now(),id);if(!info.changes)throw new InputError('影片不存在',404);await trimHistory(user.id);}
   }
   return watchedItems(user.id);
  })();json(res,200,{ok:true,items:authoritative});return true;
 }
 return false;
}
