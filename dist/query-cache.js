// Use the same normalized values for the cache key and the outgoing request.
export function libraryQuery(state){
 const query=new URLSearchParams({pagination:'cursor',pageSize:'60',sort:state.sort||'curated'});
 const search=(state.q||'').normalize('NFKC').toLowerCase().trim().slice(0,100).replace(/\s+/gu,' ');
 if(search)query.set('q',search);
 for(const [key,max]of [['channel',50],['genre',30],['region',30],['language',50]]){
  const value=(state[key]||'').trim().slice(0,max);if(value)query.set(key,value);
 }
 if(state.year)query.set('yearBefore',String(Number(state.year)));
 return query;
}

// One budget for all filter combinations; cursor metadata survives page eviction.
export class QueryCache {
 constructor({maxQueries=12,maxPages=200,maxBytes=32*1024*1024,ttl=60000,now=Date.now}={}){
  Object.assign(this,{maxQueries,maxPages,maxBytes,ttl,now});
  this.entries=new Map();this.bytes=0;this.pageCount=0;this.clock=0;
 }
 open(key){
  let entry=this.entries.get(key);
  if(entry&&this.now()-entry.createdAt>=this.ttl){this.delete(key);entry=null;}
  if(!entry)entry={key,createdAt:this.now(),pages:new Map(),cursors:new Map([[0,null]]),count:0,next:0,done:false,anchor:null};
  this.entries.delete(key);this.entries.set(key,entry);
  while(this.entries.size>this.maxQueries)this.delete(this.entries.keys().next().value);
  return entry;
 }
 delete(key){
  const entry=this.entries.get(key);if(!entry)return;
  for(const page of entry.pages.values()){this.bytes-=page.bytes;this.pageCount--;}
  this.entries.delete(key);
 }
 invalidate(prefix){for(const key of this.entries.keys())if(key.startsWith(prefix))this.delete(key);}
 get(entry,index){const page=entry.pages.get(index);if(page)page.used=++this.clock;return page?.items;}
 put(entry,index,result,pageSize){
  if(this.entries.get(entry.key)!==entry)return;
  const bytes=new TextEncoder().encode(JSON.stringify(result.items)).length,old=entry.pages.get(index);
  this.bytes+=bytes-(old?.bytes||0);if(!old)this.pageCount++;
  entry.pages.set(index,{items:result.items,bytes,used:++this.clock});
  entry.count=Math.max(entry.count,index*pageSize+result.items.length);
  if(index===entry.next){entry.next++;if(result.hasMore)entry.cursors.set(entry.next,result.nextCursor);else entry.done=true;}
 }
 trim(active,protectedPages=new Set()){
  if(this.pageCount<=this.maxPages&&this.bytes<=this.maxBytes)return;
  const candidates=[];
  for(const entry of this.entries.values())for(const [index,page]of entry.pages){
   if(entry!==active||!protectedPages.has(index))candidates.push({entry,index,...page});
  }
  candidates.sort((a,b)=>a.used-b.used);
  for(const {entry,index,bytes}of candidates){
   if(this.pageCount<=this.maxPages&&this.bytes<=this.maxBytes)break;
   entry.pages.delete(index);this.pageCount--;this.bytes-=bytes;
  }
  // Do not retain empty inactive cursor chains or an obsolete scroll position.
  for(const [key,entry]of this.entries)if(entry!==active&&!entry.pages.size)this.delete(key);
 }
}
