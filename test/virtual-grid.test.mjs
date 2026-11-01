import {test} from 'node:test';
import assert from 'node:assert/strict';
import {QueryCache,libraryQuery} from '../frontend/query-cache.js';
import {VirtualGrid} from '../frontend/virtual-grid.js';

const page=(id,{hasMore=true,size=2}={})=>({items:Array.from({length:size},(_,i)=>({id:id+'-'+i})),hasMore,nextCursor:hasMore?id:null});

test('筛选键与实际请求共用规范化参数，视图无关，排序和每项筛选相互隔离',()=>{
 const base={q:'  ＤＵＮＥ   2 ',channel:'movie',genre:'科幻',region:'美国',language:'英语',year:'02025',sort:'newest'};
 const query=libraryQuery(base);
 assert.equal(query.get('q'),'dune 2');assert.equal(query.get('yearBefore'),'2025');
 assert.equal(String(query),String(libraryQuery({...base,q:'dune 2',year:'2025',view:'discover'})));
 for(const field of ['q','channel','genre','region','language','year','sort'])assert.notEqual(String(query),String(libraryQuery({...base,[field]:field==='year'?'2024':''})),field);
});

test('切回筛选复用已加载批次、游标、结束状态和滚动锚点，包括空结果',()=>{
 const cache=new QueryCache(),a=cache.open('a');cache.put(a,0,page('a'),2);cache.put(a,1,page('tail',{hasMore:false,size:1}),2);
 a.anchor={index:2,offset:-12};cache.put(cache.open('b'),0,page('b',{hasMore:false,size:0}),2);
 assert.equal(cache.open('a'),a);assert.equal(a.count,3);assert.equal(a.done,true);assert.equal(a.cursors.get(1),'a');assert.deepEqual(a.anchor,{index:2,offset:-12});
 assert.equal(cache.open('b').done,true);assert.equal(cache.open('b').count,0);
});

test('全查询共用批次和字节预算，最近读取的批次保留，被淘汰批次仍可用原游标补读',()=>{
 const cache=new QueryCache({maxPages:2,maxBytes:100000}),a=cache.open('a'),b=cache.open('b');
 cache.put(a,0,page('a0'),2);cache.put(a,1,page('a1'),2);cache.get(a,0);cache.put(b,0,page('b0'),2);cache.trim(b,new Set([0]));
 assert.equal(cache.pageCount,2);assert.equal(a.pages.has(0),true);assert.equal(a.pages.has(1),false);assert.equal(a.cursors.get(1),'a0');
 const before=cache.bytes;cache.put(a,1,page('refetch'),2);cache.trim(a,new Set([1]));
 assert.equal(a.next,2);assert.equal(a.count,4);assert.equal(cache.pageCount,2);assert.ok(cache.bytes>=before);
 const byteCache=new QueryCache({maxBytes:100,maxPages:200}),x=byteCache.open('x');
 byteCache.put(x,0,page('long-title'.repeat(20)),2);byteCache.put(x,1,page('small'),2);byteCache.trim(x,new Set([1]));
 assert.equal(x.pages.has(0),false);assert.ok(byteCache.bytes<=100);
});

test('查询数量限制、绝对过期和历史失效都会释放预算，公共筛选独立保留',()=>{
 let time=0;const cache=new QueryCache({maxQueries:2,ttl:100,now:()=>time}),a=cache.open('catalog:a');cache.put(a,0,page('a'),2);
 cache.put(cache.open('history:guest:1'),0,page('h'),2);cache.open('catalog:a');cache.open('catalog:b');
 assert.equal(cache.entries.has('history:guest:1'),false);assert.equal(cache.pageCount,1);
 time=101;assert.notEqual(cache.open('catalog:a'),a);assert.equal(cache.bytes,0);
 cache.put(cache.open('history:guest:2'),0,page('h'),2);cache.invalidate('history:');assert.equal(cache.bytes,0);assert.ok(cache.entries.has('catalog:a'));
});

// Request lifecycle tests do not need a browser: RAF is held until an explicit paint.
function harness(t,options={}){
 const original=new Map(),replace=(key,value)=>{original.set(key,globalThis[key]);globalThis[key]=value;};
 const events=new Map(),frames=new Map();let frame=0,clears=0;
 replace('window',{addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)});
 replace('ResizeObserver',class{observe(){}disconnect(){}});
 replace('requestAnimationFrame',fn=>{frames.set(++frame,fn);return frame;});replace('cancelAnimationFrame',id=>frames.delete(id));
 const element={style:{},addEventListener(){},removeEventListener(){},replaceChildren(){clears++;},getClientRects:()=>[]};
 const grid=new VirtualGrid({element,renderItem:()=>'',pageSize:2,...options});
 t.after(()=>{grid.destroy();for(const [key,value]of original){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}});
 return {grid,events,frames,replace,get clears(){return clears;}};
}
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

test('同批请求去重；快速切换后即使旧请求忽略取消也不能污染新筛选',async t=>{
 const pending=deferred(),calls=[];const {grid}=harness(t);
 grid.activate('a',(index,cursor,signal)=>{calls.push(signal);return pending.promise;});
 const first=grid.load(0);await grid.load(0);assert.equal(calls.length,1);
 grid.activate('b',async()=>page('b'));assert.equal(calls[0].aborted,true);await grid.load(0);
 pending.resolve(page('a'));await first;
 assert.equal(grid.status().count,2);assert.equal(grid.cache.get(grid.session,0)[0].id,'b-0');assert.equal(grid.status().loading,false);
});

test('切回条件直接读取缓存，过期重新读取；失败和取消状态不带入缓存',async t=>{
 let time=0,calls=0;const cache=new QueryCache({ttl:100,now:()=>time});
 const {grid}=harness(t,{cache}),fetchPage=async()=>{calls++;return page('a',{hasMore:false});};
 grid.activate('a',fetchPage);await grid.load(0);grid.activate('b',async()=>{throw new Error('offline');});await grid.load(0);assert.equal(grid.error.message,'offline');
 grid.activate('a',fetchPage);assert.equal(grid.error,null);await grid.load(0);assert.equal(calls,1);assert.equal(grid.status().done,true);
 grid.suspend();time=100;grid.activate('a',fetchPage);await grid.load(0);assert.equal(calls,2);
});

test('中途失败重试与恢复联网不丢失已有数据，挂起取消请求且停止绘制',async t=>{
 let fails=true;const {grid,events}=harness(t);
 grid.activate('a',async index=>{if(index===1&&fails)throw new Error('offline');return page('a'+index);});
 await grid.load(0);await grid.load(1);assert.equal(grid.status().count,2);assert.equal(grid.error.message,'offline');
 fails=false;events.get('online')();assert.equal(grid.error,null);await grid.load(1);assert.equal(grid.status().count,4);
 const pending=deferred();grid.activate('b',()=>pending.promise);const task=grid.load(0);grid.suspend();pending.resolve(page('b'));await task;
 assert.equal(grid.status().loading,false);assert.equal(grid.status().count,0);assert.equal(grid.active,false);
});

test('错误响应和不前进的游标停止自动续载，避免无限请求',async t=>{
 const {grid}=harness(t);grid.activate('a',async()=>({items:[],hasMore:true,nextCursor:'same'}));await grid.load(0);
 assert.ok(grid.error);assert.equal(grid.status().count,0);assert.equal(grid.session.next,0);
 grid.activate('b',async()=>page('same'));await grid.load(0);await grid.load(1);assert.ok(grid.error);assert.equal(grid.session.next,1);
});

// Small DOM adapter for paint tests: layout is controlled, node identity is real.
function viewport(t){
 const env=harness(t,{pageSize:60}),geometry={top:100,width:1200,cols:6},doc={activeElement:null};
 class Element {
  constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.dataset={};this.classes=new Set();this.classList={add:name=>this.classes.add(name),contains:name=>this.classes.has(name)};}
  get firstElementChild(){return this.children[0]||null;}
  get lastElementChild(){return this.children.at(-1)||null;}
  get nextElementSibling(){const siblings=this.parentElement?.children||[];return siblings[siblings.indexOf(this)+1]||null;}
  append(child){this.insertBefore(child,null);}
  insertBefore(child,next){child.remove();const index=next?this.children.indexOf(next):this.children.length;this.children.splice(index,0,child);child.parentElement=this;}
  remove(){if(this.parentElement){const siblings=this.parentElement.children;siblings.splice(siblings.indexOf(this),1);this.parentElement=null;}if(this.contains(doc.activeElement))doc.activeElement=doc.body;}
  replaceChildren(){for(const child of [...this.children])child.remove();}
  contains(node){while(node){if(node===this)return true;node=node.parentElement;}return false;}
  getClientRects(){return [{}];}
  getBoundingClientRect(){return {top:geometry.top,width:geometry.width};}
  closest(){let node=this;while(node){if(node.dataset.virtualIndex!==undefined)return node;node=node.parentElement;}return null;}
  querySelectorAll(selector){const nodes=[];for(const child of this.children){if(selector.startsWith('[data-virtual-index')?child.dataset.virtualIndex!==undefined:['a','button','input','select'].includes(child.tag))nodes.push(child);nodes.push(...child.querySelectorAll(selector));}return nodes;}
  querySelector(selector){const index=selector.match(/data-virtual-index="(\d+)"/)?.[1];return this.querySelectorAll('[data-virtual-index]').find(node=>node.dataset.virtualIndex===index)||null;}
  set innerHTML(html){this.replaceChildren();this.markup=html.replaceAll('&#39;',"'");for(const tag of html.matchAll(/<(a|button|input|select)\b/g))this.append(new Element(tag[1]));}
  get innerHTML(){return this.markup||'';}
  focus(){doc.activeElement=this;}
  addEventListener(){}removeEventListener(){}
 }
 const element=new Element();doc.createElement=tag=>new Element(tag);doc.body=new Element('body');doc.activeElement=doc.body;
 env.replace('document',doc);env.replace('innerHeight',600);env.replace('getComputedStyle',()=>({gridTemplateColumns:Array(geometry.cols).fill('100px').join(' '),columnGap:'16px',rowGap:'24px'}));
 window.scrollBy=({top})=>{geometry.top-=top;};
 env.grid.element=element;env.grid.renderItem=movie=>'<a>'+movie.id+'&#39;</a><button>移除</button>';
 env.grid.activate('paint',async()=>{throw new Error('unexpected fetch');});
 for(let index=0;index<4;index++)env.grid.cache.put(env.grid.session,index,page('page'+index,{size:60,hasMore:index<3}),60);
 return {...env,geometry,element,doc};
}

test('视口渲染有界；刷新和滚动复用已有 DOM，保留精确控件焦点和对应缓存',t=>{
 const {grid,geometry,element,doc}=viewport(t);grid.paint();
 assert.ok(element.querySelectorAll('[data-virtual-index]').length<=60);
 const first=element.querySelector('[data-virtual-index="0"]'),button=first.querySelectorAll('a,button')[1];button.focus();
 grid.refresh();grid.paint();assert.equal(element.querySelector('[data-virtual-index="0"]'),first);assert.equal(doc.activeElement,button);assert.equal(first.querySelectorAll('a,button')[1],button);
 geometry.top=-3800;grid.cache.maxPages=2;grid.paint();
 assert.equal(doc.activeElement,button);assert.equal(grid.session.pages.has(0),true);assert.ok(element.querySelectorAll('[data-virtual-index]').length<=66);
 doc.activeElement=doc.body;grid.paint();assert.equal(element.querySelector('[data-virtual-index="0"]'),null);assert.ok(grid.cache.pageCount<=2);
});

test('列数变化保留首个可见影片和像素偏移，切回条件恢复锚点',t=>{
 const {grid,geometry}=viewport(t);grid.paint();geometry.top=-3800;grid.paint();const before=grid.anchor();assert.equal(before.index,60);
 geometry.cols=3;geometry.width=600;grid.paint();assert.deepEqual(grid.anchor(),before);
 const saved=grid.anchor();grid.suspend();geometry.top=100;grid.activate('paint');grid.paint();assert.deepEqual(grid.anchor(),saved);
});
