import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dns from 'node:dns/promises';
import { validateSource, probeSource, searchSource, getSourceChapters, getSourceContent, fetchSourceImage } from '../backend/lib/reading-providers.mjs';
import { fetchReadingBytes, isPrivateAddress } from '../backend/lib/reading-net.mjs';

let server, base, queries=[];
before(async()=>{
  server=http.createServer(async(req,res)=>{
    if(req.url==='/api/graphql') {
      let raw='';for await(const chunk of req)raw+=chunk;
      const input=JSON.parse(raw);queries.push(input);
      const out=input.query.includes('ReadingSources')?{sources:{nodes:[{id:'1234567890123456789',name:'漫画来源',displayName:'漫画来源',lang:'zh'}]}}:
        input.query.includes('ReadingSearch')?{fetchSourceManga:{hasNextPage:false,mangas:[{id:7,title:'测试漫画',author:'作者甲',description:'简介',thumbnailUrl:'/cover.jpg',sourceId:'1234567890123456789',url:'/manga/7'}]}}:
        input.query.includes('ReadingChapters')?{fetchMangaAndChapters:{chapters:[{id:72,name:'第2话',chapterNumber:2,sourceOrder:0,mangaId:7},{id:71,name:'第1话',chapterNumber:1,sourceOrder:1,mangaId:7}]}}:
        {fetchChapterPages:{chapter:{id:71,mangaId:input.variables.input.chapterId===999?8:7},pages:['/page.jpg']}};
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:out}));return;
    }
    if(req.url==='/page.jpg'){res.writeHead(200,{'Content-Type':'image/jpeg'}).end(Buffer.from([255,216,255,217]));return;}
    if(req.url==='/redirect'){res.writeHead(302,{Location:'http://169.254.169.254/latest/meta-data/'}).end();return;}
    if(req.url==='/large'){res.writeHead(200,{'Content-Type':'text/plain'}).end('x'.repeat(10000));return;}
    if(req.url==='/hang')return;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    if(req.url.startsWith('/search'))res.end('<div class="book"><a href="/book/1"><b class="title">测试小说</b></a><span class="author">作者甲</span><span class="summary">这是简介。</span><img src="/cover.jpg"></div>');
    else if(req.url==='/book/1')res.end('<div class="toc"><a href="/chapter/1">第一章 初见</a><a href="/chapter/2">第二章 重逢</a></div>');
    else res.end('<article><p>这是第一段。</p><p>这是第二段。</p></article><img class="page" src="/page.jpg">');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});

function anyRule(kind='novel'){
  return validateSource({name:'测试书源',kind,engine:'any-reader',config:{trusted:true,rule:{host:base,contentType:kind==='novel'?1:0,searchUrl:'/search?keyword=$keyword&page=$page',searchList:'@css:.book',searchName:'@css:.title@text',searchAuthor:'@css:.author@text',searchCover:'@css:img@src',searchDescription:'@css:.summary@text',searchResult:'@css:a@href',chapterList:'@css:.toc a',chapterName:'@css:a@text',chapterResult:'@css:a@href',contentItems:kind==='novel'?'@css:p@text':'@css:img.page@src'}}});
}

test('管理员源设置只保存约定字段并拒绝不可信脚本和危险地址',()=>{
  assert.deepEqual(validateSource({name:'中文文库',kind:'novel',engine:'wikisource',extra:'discard',config:{baseUrl:'http://169.254.169.254'}}),{name:'中文文库',kind:'novel',engine:'wikisource',enabled:true,config:{}});
  assert.throws(()=>validateSource({name:'错误',kind:'novel',engine:'suwayomi',config:{baseUrl:base}}),/不匹配/);
  assert.throws(()=>validateSource({name:'错误',kind:'novel',engine:'any-reader',config:{rule:{host:base}}}),/信任/);
  assert.throws(()=>validateSource({name:'错误',kind:'comic',engine:'suwayomi',config:{baseUrl:'file:///etc/passwd'}}),/HTTP/);
  assert.throws(()=>validateSource({name:'错误',kind:'comic',engine:'suwayomi',config:{baseUrl:base,headers:{Host:'evil'}}}),/请求头/);
});

test('Suwayomi真实GraphQL契约：搜源、搜索、升序目录、分章取图',async()=>{
  const source=validateSource({name:'Suwayomi',kind:'comic',engine:'suwayomi',config:{baseUrl:base}});
  const probe=await probeSource(source);assert.equal(probe.sources[0].id,'1234567890123456789');
  const result=await searchSource(source,'测试');assert.equal(result.items[0].cover,base+'/cover.jpg');
  assert.equal(queries.at(-1).variables.input.source,'1234567890123456789');
  const entry=result.items[0],chapters=await getSourceChapters(source,entry);
  assert.deepEqual(chapters.map(row=>row.id),['71','72']);
  const content=await getSourceContent(source,entry,chapters[0]);assert.equal(content.pages[0].url,base+'/page.jpg');
  assert.equal((await fetchSourceImage(source,content.pages[0].url)).mime,'image/jpeg');
  await assert.rejects(getSourceContent(source,entry,{id:'999'}),/不属于/);
});

test('AnyReader实际npm引擎在隔离子进程中完成搜索、目录、小说正文',async()=>{
  const source=anyRule(),result=await searchSource(source,'测试小说');
  assert.equal(result.items[0].title,'测试小说');assert.equal(result.items[0].author,'作者甲');assert.equal(result.items[0].summary,'这是简介。');
  assert.equal(result.items[0].externalId,base+'/book/1');
  const chapters=await getSourceChapters(source,result.items[0]);assert.equal(chapters.length,2);assert.equal(chapters[0].title,'第一章 初见');
  const content=await getSourceContent(source,result.items[0],chapters[0]);assert.deepEqual(content,{type:'text',paragraphs:['这是第一段。','这是第二段。']});
  await assert.rejects(searchSource(source,'url@http://169.254.169.254@url'),/地址指令/);
});

test('同一AnyReader协议也能按漫画类型返回图片页',async()=>{
  const source=anyRule('comic'),result=await searchSource(source,'测试');
  const chapters=await getSourceChapters(source,result.items[0]);
  const content=await getSourceContent(source,result.items[0],chapters[0]);
  assert.deepEqual(content,{type:'images',pages:[{url:base+'/page.jpg'}]});
});

test('网络层限制体积、取消、重定向与未经配置的内网访问',async()=>{
  assert.equal(isPrivateAddress('127.0.0.1'),true);assert.equal(isPrivateAddress('::ffff:7f00:1'),true);assert.equal(isPrivateAddress('169.254.169.254'),true);assert.equal(isPrivateAddress('8.8.8.8'),false);
  await assert.rejects(fetchReadingBytes(base+'/page.jpg'),error=>error.code==='SOURCE_PRIVATE');
  await assert.rejects(fetchReadingBytes(base+'/large',{localOrigin:base,maxBytes:30}),error=>error.code==='SOURCE_TOO_LARGE');
  await assert.rejects(fetchReadingBytes(base+'/redirect',{localOrigin:base}),error=>error.code==='SOURCE_PRIVATE');
  const controller=new AbortController();const pending=fetchReadingBytes(base+'/hang',{localOrigin:base,signal:controller.signal});setTimeout(()=>controller.abort(),20);
  await assert.rejects(pending,error=>error.code==='SOURCE_ABORTED');
});

test('公共来源图片代理只接受服务端白名单',async()=>{
  await assert.rejects(fetchSourceImage({engine:'mangadex',config:{}},base+'/page.jpg'),/域名/);
  for(const url of ['https://evil.example/web/novel/images/NovelCover/x.jpg','https://rs.sfacg.com/other/image.jpg','http://rs.sfacg.com/web/novel/images/NovelCover/x.jpg','https://rs.sfacg.com:8443/web/novel/images/NovelCover/x.jpg','https://rs.sfacg.com/web/novel/images/NovelCover/x.jpg?track=1'])
    await assert.rejects(fetchSourceImage({engine:'sfacg',config:{}},url),/图片地址无效/);
});

test('两个新增官方来源限定作品类型并忽略额外配置',()=>{
  assert.deepEqual(validateSource({name:'SF',kind:'novel',engine:'sfacg',config:{baseUrl:base}}).config,{});
  assert.deepEqual(validateSource({name:'Pepper',kind:'comic',engine:'peppercarrot',config:{baseUrl:base}}).config,{});
  assert.throws(()=>validateSource({name:'SF',kind:'comic',engine:'sfacg'}),/不匹配/);
  assert.throws(()=>validateSource({name:'Pepper',kind:'novel',engine:'peppercarrot'}),/不匹配/);
});

test('管理员脚本运行超时后不会挂起主服务，也不能直接读取主进程环境',async()=>{
  const source=anyRule();source.config.rule.searchName='@js:while(true) {}';
  const started=Date.now();await assert.rejects(searchSource(source,'测试'),error=>error.code==='RULE_PARSE');
  assert.ok(Date.now()-started<10000);
  source.config.rule.searchName='@js:process.env.DATABASE_URL';
  await assert.rejects(searchSource(source,'测试'),error=>error.code==='RULE_PARSE');
});

test('系统HTTP代理连接已校验的目标IP，并继续阻止私网DNS重绑定',async()=>{
 const saved={proxy:process.env.HTTP_PROXY,noProxy:process.env.NO_PROXY,lowerNoProxy:process.env.no_proxy},lookup=dns.lookup;
 let destination='',requestText='';const sockets=new Set();
 const proxy=http.createServer();proxy.on('connect',(req,socket)=>{destination=req.url;sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');socket.on('data',chunk=>{requestText+=chunk;if(requestText.includes('\r\n\r\n'))socket.end('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');});});
 await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
 process.env.HTTP_PROXY='http://127.0.0.1:'+proxy.address().port;process.env.NO_PROXY='';process.env.no_proxy='';
 dns.lookup=async host=>[{address:host==='private.reader.test'?'127.0.0.1':'8.8.8.8',family:4}];
 try{
  const response=await fetchReadingBytes('http://public.reader.test/book',{timeoutMs:3000}).catch(error=>{error.message+=' (CONNECT '+destination+', received '+requestText.slice(0,120)+')';throw error;});
  assert.equal(response.data.toString(),'ok');assert.equal(destination,'8.8.8.8:80');assert.match(requestText,/host: public.reader.test/i);
  await assert.rejects(fetchReadingBytes('http://private.reader.test/book'),error=>error.code==='SOURCE_PRIVATE');
 }finally{
  dns.lookup=lookup;for(const [key,value]of [['HTTP_PROXY',saved.proxy],['NO_PROXY',saved.noProxy],['no_proxy',saved.lowerNoProxy]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  for(const socket of sockets)socket.destroy();await new Promise(resolve=>proxy.close(resolve));
 }
});
