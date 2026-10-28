import {db,rowToMovie,ALL_MEDIA} from './db.mjs';
import {currentUser} from './auth.mjs';
import {queryMovies,card,filters,cached,movieDependency,InputError} from './catalog.mjs';
import {isVirtualWork,getVirtualWork} from './comic-sources.mjs';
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
  const rows=await db.prepare('SELECT * FROM '+ALL_MEDIA+' m WHERE m.id=ANY(?::text[])').all([...new Set(body.ids)]);json(res,200,{items:rows.map(r=>({...card(r),py:r.py,pyAb:r.pyAb}))});return true;
 }
 if(route==='GET /api/filters'){json(res,200,await filters(db),publicCache);return true;}
 if(route==='GET /api/home'){
  /* 首页固定铺开全部频道，不再依赖后台货架配置。 */
  const dependency={kind:'home',queries:[],heroIds:[],fallbackHero:false,ready:false};
  const home=await cached(db,'home:channels',300000,async()=>{
   /* 影视首页只铺影视三频道；漫画/小说/音乐在各自频道内展示，不混进来。 */
   const channels=[
    {id:'movie',name:'电影',channel:'movie'},
    {id:'tv',name:'电视剧',channel:'tv'},
    /* 动漫没有独立的 channel 数据，按动画类型从影视库里取。 */
    {id:'anime',name:'动漫',channels:'movie,tv,anime',genre:'动画'},
   ];
   const shelves=(await Promise.all(channels.map(async channel=>{
    const p=new URLSearchParams({pagination:'cursor',pageSize:'18',sort:'curated'});
    if(channel.channels)p.set('channels',channel.channels);else p.set('channel',channel.media||channel.channel);
    if(channel.genre)p.set('genre',channel.genre);
    dependency.queries.push(movieDependency(p));
    return {...channel,items:(await queryMovies(db,p)).items};
   }))).filter(shelf=>shelf.items.length);
   /* 后台配置过轮播就按配置顺序；没有配置时按北京时间当天随机，同一天内稳定，跨天换一批。
      未配置的随机池只取有背景图的作品，避免轮播大图空白。 */
   let hero=await db.prepare('SELECT m.* FROM hero h JOIN movies m ON m.id=h.movie_id ORDER BY h.idx LIMIT 7').all();
   if(!hero.length){
    const seed=new Date(Date.now()+8*3600*1000).toISOString().slice(0,10);
    hero=await db.prepare("SELECT * FROM movies WHERE backdrop<>'' AND channel IN ('movie','tv','anime') AND rating_sort>=6.5 ORDER BY md5(id || ?) LIMIT 7").all(seed);
    if(!hero.length)hero=await db.prepare("SELECT * FROM movies WHERE backdrop<>'' AND channel IN ('movie','tv','anime') ORDER BY md5(id || ?) LIMIT 7").all(seed);
   }
   dependency.fallbackHero=!hero.length;
   dependency.heroIds=hero.map(m=>m.id);
   dependency.ready=true;
   return {hero:hero.map(rowToMovie),shelves,hasMore:false,nextOffset:0};
  },dependency);json(res,200,home,publicCache);return true;
 }
 const match=pathname.match(/^\/api\/movies\/([^/]+)(\/related)?$/);
 if(req.method==='GET'&&match&&isVirtualWork(match[1])){
  if(match[2]){json(res,200,{items:[]});return true;}
  const work=await getVirtualWork(match[1]);
  if(!work)throw new InputError('作品缓存已过期，请重新搜索',404);
  json(res,200,{movie:work});return true;
 }
 if(req.method==='GET'&&match){
  const id=match[1],dependency={kind:match[2]?'related':'detail',id,query:null};
  const result=await cached(db,(match[2]?'related:':'detail:')+id,60000,async()=>{
   const row=await db.prepare('SELECT * FROM '+ALL_MEDIA+' m WHERE m.id=?').get(id);if(!row)throw new InputError('影片不存在',404);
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
