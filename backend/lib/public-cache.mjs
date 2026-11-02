const states=new WeakMap(),interval=250,maxEntries=256,maxBytes=24*1024*1024;
const stateFor=db=>{let state=states.get(db);if(!state){state={entries:new Map(),bytes:0,version:null,checkedAt:-Infinity,epoch:-1,checking:null};states.set(db,state);}return state;};
const remove=(state,key)=>{const entry=state.entries.get(key);if(entry){state.bytes-=entry.bytes||0;state.entries.delete(key);}};
export function clearPublicCache(db){states.delete(db);}
export function movieDependency(sp,usage='cards',options={}){
 const filters={};for(const [key,max]of [['channel',50],['genre',30],['region',30],['language',50]])filters[key]=(sp.get(key)||'').trim().slice(0,max);
 return {kind:'movies',usage,...filters,q:!!(sp.get('q')||'').trim(),year:Number(sp.get('year'))||0,yearBefore:Number(sp.get('yearBefore'))||0,includeHidden:!!options.includeHidden,ids:options.ids};
}
function matches(profile,query){
 return !!profile&&(query.includeHidden||profile.visible)&&(!query.channel||profile.channel===query.channel)&&(!query.genre||profile.genres.includes(query.genre))&&(!query.region||profile.countries.includes(query.region))&&(!query.language||profile.language===query.language)&&(!query.year||profile.year===query.year)&&(!query.yearBefore||profile.year>0&&profile.year<query.yearBefore)&&(!query.ids||query.ids.includes(profile.id));
}
function affectedQuery(query,item){
 const before=matches(item.before,query),after=matches(item.after,query);
 if(query.usage==='cards')return (before||after)&&(item.card||item.member||query.q&&item.search);
 return before!==after||query.q&&item.search&&(before||after)||query.usage==='candidates'&&before&&after&&item.before.id!==item.after.id;
}
function affected(dependency,change){
 if(change.kind==='all'||dependency.kind==='all')return true;
 if(change.kind==='shelves'||change.kind==='hero')return dependency.kind==='home';
 if(change.kind!=='movies')return true;
 if(change.all)return true;
 if(!Array.isArray(change.items))return true;
 return change.items.some(item=>{
  const ids=[item.before?.id,item.after?.id];
  if(dependency.kind==='filters')return item.filters;
  if(dependency.kind==='detail')return ids.includes(dependency.id);
  if(dependency.kind==='movies')return affectedQuery(dependency,item);
  if(dependency.kind==='related')return ids.includes(dependency.id)||!dependency.query||affectedQuery(dependency.query,item);
  if(dependency.kind==='home')return dependency.ready===false||dependency.fallbackHero||dependency.heroIds.some(id=>ids.includes(id))||dependency.queries.some(query=>affectedQuery(query,item));
  return true;
 });
}
async function reconcile(db,state){
 const epoch=db.catalogEpoch||0;
 if(state.checking){await state.checking;if(state.epoch!==(db.catalogEpoch||0))return reconcile(db,state);return;}
 if(state.epoch===epoch&&Date.now()-state.checkedAt<interval)return;
 state.checking=(async()=>{
  // Version and journal share one SQL snapshot. Missing/pruned events fail closed.
  const row=await db.prepare(`SELECT m.value revision,COALESCE((SELECT jsonb_agg(jsonb_build_object('revision',c.revision,'change',c.change) ORDER BY c.revision) FROM catalog_changes c WHERE c.revision>?), '[]'::jsonb) changes FROM catalog_meta m WHERE m.key='revision'`).get(state.version);
  if(!row||!Number.isSafeInteger(row.revision))throw Error('Catalog revision unavailable');
  if(state.version!==null&&row.revision!==state.version){
   const changes=row.changes;let expected=state.version+1;
   const complete=Array.isArray(changes)&&changes.every(event=>event.revision===expected++)&&expected===row.revision+1;
   if(!complete){state.entries.clear();state.bytes=0;}
   else for(const event of changes)for(const [key,entry]of state.entries)if(affected(entry.dependency,event.change))remove(state,key);
  }
  state.version=row.revision;state.checkedAt=Date.now();state.epoch=epoch;
 })().finally(()=>{state.checking=null;});
 return state.checking;
}
export async function cached(db,key,ttl,build,dependency={kind:'all'}){
 if(db.inTransaction?.())return build();
 const state=stateFor(db);await reconcile(db,state);
 const old=state.entries.get(key);
 if(old&&old.expires>Date.now()){state.entries.delete(key);state.entries.set(key,old);return old.value;}
 remove(state,key);
 const entry={value:Promise.resolve().then(build),expires:Date.now()+ttl,bytes:0,dependency};
 state.entries.set(key,entry);
 while(state.entries.size>maxEntries)remove(state,state.entries.keys().next().value);
 try{
  const result=await entry.value;
  if(state.entries.get(key)===entry){entry.bytes=Buffer.byteLength(JSON.stringify(result));state.bytes+=entry.bytes;while(state.bytes>maxBytes&&state.entries.size)remove(state,state.entries.keys().next().value);}
  return result;
 }catch(error){if(state.entries.get(key)===entry)remove(state,key);throw error;}
}
