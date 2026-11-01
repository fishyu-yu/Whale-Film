import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWikisourceInfo,parseWikisourceChapters,parseWikisourceParagraphs,mangaDexPages,searchPublicSource,getPublicChapters,getPublicContent} from '../backend/lib/reading-public-sources.mjs';

test('文库目录排除页首导航、红链、编辑和重复条目，保留序与正文',()=>{
 const html='<div class="mw-parser-output"><div id="headerContainer"><a title="三國演義/第120回">上一回</a></div><a title="三國演義/序">序</a><a title="三國演義/第001回">第一回</a><a title="三國演義/第001回">重复</a><a class="new" title="三國演義/第002回">第二回</a><a title="三國演義/目錄">目录</a><a title="其他作品/第001回">其他</a></div>';
 assert.deepEqual(parseWikisourceChapters('三國演義',html),[{id:'三國演義/序',title:'序',index:0},{id:'三國演義/第001回',title:'第一回',index:1}]);
});

test('文库正文去掉目录/版权导航，但保留表格中的诗句',()=>{
 const html='<div class="mw-parser-output"><div id="headerContainer"><p>导航</p></div><p><a href="/">上一回</a> · <a href="/">下一回</a></p><p>第一段正文。<sup class="reference">[1]</sup></p><table><tr><td><p>诗句仍然保留。</p></td></tr></table><div class="ws-noexport"><p>下载提示</p></div></div>';
 assert.deepEqual(parseWikisourceParagraphs(html),['第一段正文。','诗句仍然保留。']);
});

test('文库资料识别作者、保留简繁别名，不把标志图片当作封面',()=>{
 const row=parseWikisourceInfo('西遊記','<div class="mw-parser-output"><div id="headerContainer"><a title="Author:吳承恩">吳承恩</a></div><img width="20" src="//upload.wikimedia.org/Wikisource-logo.svg.png"><p>这是足够长的作品简介，说明这本作品的内容与背景。</p></div>');
 assert.equal(row.title,'西游记');assert.equal(row.author,'吴承恩');assert.ok(row.aliases.includes('西遊記'));assert.equal(row.cover,'');assert.match(row.summary,/作品简介/);
});

test('MangaDex图片路径固定为官方域名，拒绝非法hash和文件路径',()=>{
 const row=mangaDexPages({baseUrl:'http://169.254.169.254',chapter:{hash:'abc123abc123abc123abc123abc123ab',data:['page-1.jpg','../secret','https://evil.test/a.jpg']}});
 assert.equal(row.pages.length,1);assert.equal(new URL(row.pages[0].url).hostname,'uploads.mangadex.org');
 assert.throws(()=>mangaDexPages({chapter:{hash:'../x',data:[]}}),/尚不可用/);
});

test('小说完整公开API契约：真实书影元数据补齐，目录复用parse缓存，正文分章取',async()=>{
 const original=globalThis.fetch,requests=[];
 globalThis.fetch=async value=>{
  const u=new URL(value);requests.push(u);
  const title='測試小說公開源';let data;
  if(u.hostname==='zh.wikipedia.org')data={query:{pages:[{title,thumbnail:{source:'https://upload.wikimedia.org/wikipedia/commons/a/a1/real-cover.jpg?utm_source=test'},pageimage:'real-cover.jpg',extract:'可追溯的作品资料介绍。'}]}};
  else if(u.searchParams.get('list')==='search')data={query:{search:[{title}]}};
  else{const page=u.searchParams.get('page');data={parse:{title:page,text:page===title?'<div class="mw-parser-output"><div id="headerContainer"><a title="Author:測試作者">測試作者</a></div><a title="'+title+'/第一回">第一回</a></div>':'<div class="mw-parser-output"><p>第一回真实正文。</p></div>'}};}
  return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
 };
 try{
  const source={engine:'wikisource'},result=await searchPublicSource(source,'测试小说公开源');
  assert.equal(result.items.length,1);assert.equal(result.items[0].cover,'https://upload.wikimedia.org/wikipedia/commons/a/a1/real-cover.jpg');assert.match(result.items[0].detail.coverSource,/commons.wikimedia.org/);
  const count=requests.length,chapters=await getPublicChapters(source,result.items[0]);assert.equal(requests.length,count);assert.equal(chapters.length,1);
  const content=await getPublicContent(source,result.items[0],chapters[0]);assert.deepEqual(content.paragraphs,['第一回真实正文。']);
 }finally{globalThis.fetch=original;}
});
