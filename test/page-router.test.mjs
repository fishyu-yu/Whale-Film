import test from 'node:test';
import assert from 'node:assert/strict';
import {readPageRoute,pageURL,detailURL,isPagePath,localAsset} from '../dist/page-router.js';

test('四频道及子列表有明确路径，解析与生成往返一致',()=>{
 for(const media of ['movie','comic','novel','music'])for(const view of ['discover','categories','history','favorites']){
  const input=readPageRoute('/'+media+(view==='discover'?'':'/'+view));
  assert.equal(input.state.media,media);assert.equal(input.state.view,view);
  assert.deepEqual(readPageRoute(pageURL(input.state)),input);
 }
});
test('搜索关键词、来源与筛选可恢复',()=>{
 const route=readPageRoute('/comic/search?q=鬼灭之刃&source=src-test&genre=冒险');
 assert.equal(route.state.q,'鬼灭之刃');assert.equal(route.state.source,'src-test');
 assert.deepEqual(readPageRoute(pageURL(route.state)),route);
});
test('从不同列表打开详情，路径编码并保留背景状态',()=>{
 const state=readPageRoute('/novel/favorites?genre=玄幻').state;
 const url=detailURL({id:'作品/一',channel:'novel'},state);
 assert.ok(url.startsWith('/novel/detail/'));
 const detail=readPageRoute(url);assert.equal(detail.detailId,'作品/一');assert.deepEqual(detail.state,state);
});
test('兼容旧query和hash，明确pathname优先于media参数',()=>{
 const route=readPageRoute('/?media=novel&view=history#movie=book-1');
 assert.equal(pageURL(route.state,{detailId:route.detailId}),'/novel/detail/book-1?view=history');
 assert.equal(readPageRoute('/comic?media=novel').state.media,'comic');
 assert.equal(readPageRoute('/').state.media,'movie');
});
test('页面白名单不吞掉静态资源与未知地址',()=>{
 for(const path of ['/movie','/comic/search','/novel/favorites/','/music/detail/id','/index.html'])assert.equal(isPagePath(path),true,path);
 for(const path of ['/missing','/api/missing','/comic/app.js','/novel/detail/a/b','/movie/detail/..','/data/db'])assert.equal(isPagePath(path),false,path);
});
test('深层路由本地素材始终从根路径加载',()=>{
 assert.equal(localAsset('assets/cover.svg'),'/assets/cover.svg');
 assert.equal(localAsset('https://example.com/cover.jpg'),'https://example.com/cover.jpg');
});
