import {QueryCache} from './query-cache.js';

export class VirtualGrid {
 constructor({element,fetchPage,renderItem,onState,pageSize=60,cache=new QueryCache()}){
  Object.assign(this,{element,fetchPage,renderItem,onState,pageSize,cache});
  this.generation=0;this.frame=0;this.renderRevision=0;this.rows=new Map();this.pending=new Map();this.active=false;
  this.schedule=this.schedule.bind(this);this.online=()=>{if(this.error)this.retry();};
  this.resize=new ResizeObserver(this.schedule);this.resize.observe(element);
  window.addEventListener('scroll',this.schedule,{passive:true});window.addEventListener('resize',this.schedule,{passive:true});window.addEventListener('online',this.online);
  element.addEventListener('focusin',this.schedule);element.addEventListener('focusout',this.schedule);
 }
 activate(key,fetchPage=this.fetchPage){
  if(this.active&&this.session?.key===key){this.schedule();return;}
  this.suspend();this.fetchPage=fetchPage;this.session=this.cache.open(key);this.active=true;
  this.controller=new AbortController();this.error=null;this.rows.clear();this.layout=null;this.protectedPages=new Set();
  this.element.replaceChildren();this.element.style.height='0px';this.restoreAnchor=this.session.anchor;
  this.onState?.(this.status());this.schedule();
 }
 suspend(){
  if(this.active)this.rememberAnchor();
  this.active=false;this.controller?.abort();this.generation++;this.pending.clear();this.error=null;
 }
 refresh(){this.renderRevision++;this.schedule();}
 retry(){this.error=null;this.schedule();}
 schedule(){if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;if(this.active)this.paint();});}
 anchor(rect=this.element.getBoundingClientRect(),layout=this.layout){
  if(!layout||!this.session?.count||rect.top>=0)return null;
  const row=Math.min(Math.floor(-rect.top/layout.stride),Math.ceil(this.session.count/layout.cols)-1);
  return {index:row*layout.cols,offset:rect.top+row*layout.stride};
 }
 rememberAnchor(){if(this.element.getClientRects().length)this.session.anchor=this.anchor();}
 async load(index){
  const session=this.session;
  if(!this.active||session.pages.has(index)||this.pending.has(index)||!session.cursors.has(index)||this.error)return;
  const generation=this.generation,signal=this.controller.signal,fetchPage=this.fetchPage;
  this.pending.set(index,true);this.onState?.(this.status());
  try{
   const result=await fetchPage(index,session.cursors.get(index),signal);
   if(generation!==this.generation||signal.aborted)return;
   if(!Array.isArray(result.items)||result.items.length>this.pageSize||typeof result.hasMore!=='boolean'||result.hasMore&&(result.items.length!==this.pageSize||typeof result.nextCursor!=='string'||!result.nextCursor||result.nextCursor===session.cursors.get(index)))throw new Error('列表数据无效，请重试');
   this.cache.put(session,index,result,this.pageSize);this.cache.trim(session,this.protectedPages);
  }catch(error){if(generation===this.generation&&error.name!=='AbortError')this.error=error;}
  finally{if(generation===this.generation){this.pending.delete(index);this.onState?.(this.status());this.schedule();}}
 }
 status(){return {count:this.session?.count||0,loading:this.pending.size>0,done:this.session?.done||false,error:this.error,cachedPages:this.session?.pages.size||0,cachedQueries:this.cache.entries.size,cachedBytes:this.cache.bytes};}
 paint(){
  if(!this.element.getClientRects().length)return;
  let rect=this.element.getBoundingClientRect();if(!rect.width)return;
  const session=this.session,style=getComputedStyle(this.element),cols=Math.max(1,style.gridTemplateColumns.split(/\s+/).length);
  const gap=parseFloat(style.columnGap)||0,rowGap=parseFloat(style.rowGap)||0,width=(rect.width-gap*(cols-1))/cols;
  const cardHeight=width*1.5+(this.element.classList.contains('history-grid')?122:76),stride=cardHeight+rowGap;
  // Keep the first visible movie in place when a breakpoint changes columns.
  const resized=this.layout&&(this.layout.cols!==cols||Math.abs(this.layout.stride-stride)>.5);
  const anchor=this.restoreAnchor||(resized?this.anchor(rect):null);this.restoreAnchor=null;
  const rows=Math.ceil(session.count/cols),height=rows?rows*stride-rowGap:0;
  this.element.classList.add('virtual-grid');this.element.style.height=height+'px';this.layout={cols,stride};
  if(anchor&&session.count){
   const row=Math.floor(Math.min(anchor.index,session.count-1)/cols),delta=rect.top+row*stride-anchor.offset;
   if(Math.abs(delta)>.5)window.scrollBy({top:delta,behavior:'instant'});
   rect=this.element.getBoundingClientRect();
  }
  const first=Math.min(Math.max(0,Math.floor(-rect.top/stride)-3),Math.max(0,rows-1));
  const last=Math.min(rows,Math.max(first+1,Math.ceil((innerHeight-rect.top)/stride)+4));
  const focus=this.element.contains(document.activeElement)?document.activeElement:null;
  const focusedCell=focus?.closest('[data-virtual-index]'),focusedIndex=focusedCell?Number(focusedCell.dataset.virtualIndex):null;
  const focusSlot=focusedCell?[...focusedCell.querySelectorAll('a,button,input,select,[tabindex]')].indexOf(focus):-1;
  const rowIndices=new Set(Array.from({length:Math.max(0,last-first)},(_,i)=>first+i));
  if(focusedIndex!==null)rowIndices.add(Math.floor(focusedIndex/cols));
  const protectedPages=new Set();
  for(const row of rowIndices)for(let j=0;j<cols&&row*cols+j<session.count;j++)protectedPages.add(Math.floor((row*cols+j)/this.pageSize));
  this.protectedPages=protectedPages;
  const pages=new Map();for(const index of protectedPages){const items=this.cache.get(session,index);if(items)pages.set(index,items);else this.load(index);}
  this.cache.trim(session,protectedPages);
  for(const [row,node]of this.rows)if(!rowIndices.has(row)){node.remove();this.rows.delete(row);}
  let previous=null;
  for(const row of [...rowIndices].sort((a,b)=>a-b)){
   let node=this.rows.get(row);
   if(!node){node=document.createElement('div');node.className='virtual-grid-row';this.rows.set(row,node);}
   const layoutKey=[row,stride,cardHeight,cols,gap].join(':');
   if(node.layoutKey!==layoutKey){Object.assign(node.style,{top:row*stride+'px',height:cardHeight+'px',gridTemplateColumns:'repeat('+cols+',minmax(0,1fr))',columnGap:gap+'px'});node.layoutKey=layoutKey;}
   for(let j=0;j<cols;j++){
    const index=row*cols+j;if(index>=session.count)break;
    let cell=node.children[j];if(!cell){cell=document.createElement('div');node.append(cell);}
    const movie=pages.get(Math.floor(index/this.pageSize))?.[index%this.pageSize];
    if(cell.dataset.virtualIndex!==String(index)||cell.movie!==movie||cell.renderRevision!==this.renderRevision){
     const html=movie?this.renderItem(movie,index):'<div class="virtual-placeholder" aria-label="正在加载"></div>';
     if(cell.html!==html){cell.innerHTML=html;cell.html=html;}
     cell.dataset.virtualIndex=String(index);cell.movie=movie;cell.renderRevision=this.renderRevision;
    }
   }
   const cellCount=Math.min(cols,session.count-row*cols);while(node.children.length>cellCount)node.lastElementChild.remove();
   const next=previous?previous.nextElementSibling:this.element.firstElementChild;
   if(node!==next)this.element.insertBefore(node,next);previous=node;
  }
  if(focus&&document.activeElement!==focus){
   this.element.querySelector('[data-virtual-index="'+focusedIndex+'"]')?.querySelectorAll('a,button,input,select,[tabindex]')[focusSlot]?.focus({preventScroll:true});
  }
  this.rememberAnchor();
  if(!session.done&&!this.error&&(session.count===0||rect.top+height<innerHeight+stride*2))this.load(session.next);
 }
 destroy(){
  this.suspend();cancelAnimationFrame(this.frame);this.resize.disconnect();
  window.removeEventListener('scroll',this.schedule);window.removeEventListener('resize',this.schedule);window.removeEventListener('online',this.online);
  this.element.removeEventListener('focusin',this.schedule);this.element.removeEventListener('focusout',this.schedule);
  this.rows.clear();this.element.replaceChildren();
 }
}
