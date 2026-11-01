import crypto from 'node:crypto';
import {imageURL} from './asset-url.mjs';
import {cached,movieDependency} from './public-cache.mjs';
import {tableFor,ALL_MEDIA} from './db.mjs';
export {cached,movieDependency,clearPublicCache} from './public-cache.mjs';

/* 现在只有影视落库，漫画/小说频道没有对应表：这类请求回落到 movies，
   再由 channel 过滤得到空结果，而不是把整张影视表当成漫画返回。
   需要跨频道检索的地方显式使用 ALL_MEDIA（详情、批量查找）。 */
export function mediaSource(sp){
 const single=(sp.get('channel')||'').trim();
 if(single)return tableFor(single)||'movies';
 const list=(sp.get('channels')||'').split(',').map(value=>value.trim()).filter(Boolean);
 if(!list.length)return 'movies';
 const tables=[...new Set(list.map(channel=>tableFor(channel)).filter(Boolean))];
 if(!tables.length)return 'movies';
 return tables.length===1?tables[0]:'('+tables.map(table=>'SELECT * FROM '+table).join(' UNION ALL ')+')';
}
export class InputError extends Error{constructor(message,status=400){super(message);this.status=status;}}
export const touchCatalog=async db=>db.prepare("SELECT publish_catalog_change('{\"kind\":\"all\"}')").get();
export const card=r=>({id:r.id,order:r.ord,title:r.title,originalTitle:r.originalTitle,year:r.year,channel:r.channel,type:r.type,genres:r.genres,countries:r.countries,language:r.language,director:r.director,poster:imageURL(r.poster),rating:r.rating_sort});
const SORTS={curated:[['ord',1],['id',1]],newest:[['year_sort',-1],['ord',1],['id',1]],oldest:[['year_sort',1],['ord',1],['id',1]],rating:[['rating_sort',-1],['ord',1],['id',1]],title:[['title_sort',1],['id',1]]};
function integer(sp,key,fallback,max){const raw=sp.get(key);if(!raw)return fallback;const n=Number(raw);if(!Number.isSafeInteger(n)||n<1||n>max)throw new InputError(key+' 超出有效范围');return n;}
export async function queryMovies(db,sp,options={}){
 const pageSize=integer(sp,'pageSize',24,60),sort=sp.get('sort')||'curated';if(!SORTS[sort])throw new InputError('排序方式无效');
 const cursorMode=sp.get('pagination')==='cursor',page=cursorMode?1:integer(sp,'page',1,1000000);
 const media=mediaSource(sp);
 if(!cursorMode&&(page-1)*pageSize>1000000)throw new InputError('页码过深，请使用游标分页');
 const clauses=[],args=[],signature={includeHidden:!!options.includeHidden};
 if(!options.includeHidden)clauses.push("m.poster<>''");
 for(const [key,column,max]of [['channel','channel',50],['language','language',50],['genre','genres',30],['region','countries',30]]){
  const value=(sp.get(key)||'').trim().slice(0,max);signature[key]=value;if(!value)continue;
  if(key==='channel'&&!['movie','tv','anime','comic','novel'].includes(value))throw new InputError('频道无效');
  clauses.push(['genre','region'].includes(key)?'m.'+column+' @> ?::text[]':'m.'+column+'=?');args.push(['genre','region'].includes(key)?[value]:value);
 }
 for(const key of ['year','yearBefore']){const raw=sp.get(key)||'';signature[key]=raw;if(!raw)continue;const n=Number(raw);if(!Number.isInteger(n)||n<1889||n>2100)throw new InputError('年份需为1889至2100之间的整数');clauses.push(key==='year'?'m.year_sort=?':'m.year_sort>0 AND m.year_sort<?');args.push(n);}
 const q=(sp.get('q')||'').normalize('NFKC').toLowerCase().trim().slice(0,100);signature.q=q;
 const words=[...new Set(q.split(/\s+/u).filter(Boolean))];if(words.length>8)throw new InputError('搜索关键词最多8个');
 for(const word of words){const chars=Array.from(word),grams=chars.length<3?[word]:[...new Set(chars.slice(0,-2).map((_,i)=>chars.slice(i,i+3).join('')))];clauses.push('m.search_grams @> ?::text[]');args.push(grams);if(chars.length>=3){clauses.push("m.search_text LIKE ? ESCAPE '\\'");args.push('%'+word.replace(/[\\%_]/g,'\\$&')+'%');}}
 if(options.ids){signature.ids=options.ids;clauses.push('m.id=ANY(?::text[])');args.push(options.ids);}
 // Membership is independent of ordering; cursors must still bind both.
 const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
 const where=clauses.join(' AND ')||'TRUE',filterFingerprint=digest(signature),fingerprint=digest({sort,...signature}),keys=SORTS[sort];
 const ordering=keys.map(([k,d])=>'m.'+k+' '+(d===1?'ASC':'DESC')).join(',');let seek='',seekArgs=[];
 if(cursorMode&&sp.get('cursor')){
  const raw=sp.get('cursor');if(raw.length>4096)throw new InputError('分页游标无效');let c;try{c=JSON.parse(Buffer.from(raw,'base64url').toString());}catch{throw new InputError('分页游标无效');}
  if(c.f!==fingerprint||!Array.isArray(c.k)||c.k.length!==keys.length||c.k.some((v,i)=>['id','title_sort'].includes(keys[i][0])?typeof v!=='string'||v.length>1000:typeof v!=='number'||!Number.isFinite(v)))throw new InputError('分页游标与筛选条件不匹配');
  if(keys.every(([,d])=>d===1)){seek=' AND ('+keys.map(([k])=>'m.'+k).join(',')+')>('+keys.map(()=>'?').join(',')+')';seekArgs=c.k;}
  else{const parts=keys.map(([k,d],i)=>{const prefix=keys.slice(0,i).map(([p],j)=>{seekArgs.push(c.k[j]);return 'm.'+p+'=?';});seekArgs.push(c.k[i]);return '('+[...prefix,'m.'+k+(d===1?'>':'<')+'?'].join(' AND ')+')';});seek=' AND m.'+keys[0][0]+'<=? AND ('+parts.join(' OR ')+')';seekArgs.unshift(c.k[0]);}
 }
 // Large summaries and derived search arrays never enter card responses.
 const select=options.map?'m.*':'m.id,m.ord,m.title,m.originalTitle,m.year,m.channel,m.type,m.genres,m.countries,m.language,m.director,m.poster,m.rating_sort,m.year_sort,m.title_sort';
 // Separate candidate discovery from ordering when filters are selective. This
 // prevents an ordered scan through tens of thousands of unrelated records.
 const membership=!!(words.length||signature.genre||signature.region);
 const hotPath=!options.includeHidden&&!options.ids&&!words.length&&signature.genre==='科幻'&&signature.region==='美国'&&['curated','newest'].includes(sort);
 let candidateIds=null;
 if(membership&&!hotPath){const probe=await cached(db,'candidates:'+filterFingerprint,60000,async()=>{const rows=await db.prepare('SELECT m.id FROM '+media+' m WHERE '+where+' LIMIT 2001').all(...args);return rows.length<=2000?rows.map(r=>r.id):null;},movieDependency(sp,'candidates',options));candidateIds=probe;}
 const materialize=membership&&!hotPath&&candidateIds===null&&sort!=='curated'&&sort!=='title';
 const constrain=candidateIds?' AND m.id=ANY(?::text[])':'';
 const limit=' LIMIT ?'+(cursorMode?'':' OFFSET ?');
 const sql=materialize?'WITH candidates AS MATERIALIZED (SELECT m.id,m.ord,m.year_sort,m.rating_sort,m.title_sort FROM '+media+' m WHERE '+where+'), chosen AS (SELECT m.* FROM candidates m WHERE TRUE'+seek+' ORDER BY '+ordering+limit+') SELECT '+select+' FROM chosen c JOIN '+media+' m ON m.id=c.id ORDER BY '+ordering:'SELECT '+select+' FROM '+media+' m WHERE '+where+constrain+seek+' ORDER BY '+ordering+limit;
 const rows=await db.prepare(sql).all(...args,...(candidateIds?[candidateIds]:[]),...seekArgs,pageSize+1,...(cursorMode?[]:[(page-1)*pageSize]));
 const hasMore=rows.length>pageSize;if(hasMore)rows.pop();const last=rows.at(-1);
 const result={items:rows.map(options.map||card),hasMore,nextCursor:hasMore&&last?Buffer.from(JSON.stringify({f:fingerprint,k:keys.map(([k])=>last[k])})).toString('base64url'):null,pageSize};
 if(!cursorMode||sp.get('includeTotal')==='true'){result.total=await cached(db,'count:'+filterFingerprint,30000,async()=>(await db.prepare('SELECT COUNT(*) c FROM '+media+' m WHERE '+where).get(...args)).c,movieDependency(sp,'count',options));result.page=page;result.pages=Math.max(1,Math.ceil(result.total/pageSize));}
 return result;
}
export async function filters(db){return cached(db,'filters',60000,async()=>{const rows=await db.prepare('SELECT kind,value,amount FROM catalog_counts WHERE amount>0 ORDER BY value').all();const values=kind=>rows.filter(r=>r.kind===kind&&r.value).map(r=>r.value);return {genres:values('genre'),regions:values('region'),languages:values('language'),total:rows.find(r=>r.kind==='visible')?.amount||0};},{kind:'filters'});}
