import fs from 'node:fs';
import path from 'node:path';
const root=import.meta.dirname;
const existing=JSON.parse(fs.readFileSync(path.join(root,'../world-cinema/dist/catalog.json'),'utf8'));
const items=existing.items.filter(m=>m.type==='movie'&&m.poster&&fs.existsSync(path.join(root,'../world-cinema/dist',m.poster)));
for(const item of items)fs.copyFileSync(path.join(root,'../world-cinema/dist',item.poster),path.join(root,'dist',item.poster));
const extras={
 '银翼杀手2049':[164,'丹尼斯·维伦纽瓦',['科幻','悬疑'],['美国','英国']],
 '降临':[116,'丹尼斯·维伦纽瓦',['科幻','剧情'],['美国']],
 '火星救援':[144,'雷德利·斯科特',['科幻','冒险'],['美国','英国']],
 '奥本海默':[180,'克里斯托弗·诺兰',['剧情','传记'],['美国','英国']],
 '蝙蝠侠：黑暗骑士':[152,'克里斯托弗·诺兰',['动作','犯罪'],['美国','英国']],
 '爱乐之城':[128,'达米恩·查泽雷',['爱情','音乐'],['美国']],
 '机器人总动员':[98,'安德鲁·斯坦顿',['动画','科幻'],['美国']]
};
const samples=JSON.parse(fs.readFileSync(path.join(root,'../abyss-preview/samples.json'),'utf8'));
const decode=s=>s.replaceAll('&amp;','&').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"');
for(const sample of samples){
 const dir=path.join(root,'../abyss-preview/media',path.basename(sample.directory.replaceAll('\\','/')));
 const nfo=fs.readFileSync(path.join(dir,'movie.nfo'),'utf8');
 const read=tag=>decode(nfo.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]||'');
 let item=items.find(m=>m.title===sample.title);
 if(!item&&extras[sample.title]){
  const [runtime,director,genres,countries]=extras[sample.title];
  item={id:sample.id,type:'movie',title:sample.title,originalTitle:sample.originalTitle,year:Number(sample.year),runtime,director,genres,countries,summary:read('plot'),source:'编辑整理 / Cinemeta',sourceUrl:`https://www.imdb.com/title/${sample.id}/`,order:items.length};
  items.push(item);
 }
 if(!item)continue;
 if(read('plot'))item.summary=read('plot');
 for(const [file,key] of [['poster.jpg','poster'],['backdrop.jpg','backdrop'],['logo.png','logo']]){
  const source=path.join(dir,file);
  if(!fs.existsSync(source))continue;
  const dest=`assets/${sample.id}-${file}`;fs.copyFileSync(source,path.join(root,'dist',dest));item[key]=dest;
 }
}
const preferred=['星际穿越','沙丘2','盗梦空间','银翼杀手2049','千与千寻','布达佩斯大饭店','奥本海默','降临','火星救援','爱乐之城','蝙蝠侠：黑暗骑士','机器人总动员','寄生虫','花样年华','霸王别姬','天使爱美丽','寻梦环游记','上帝之城'];
const rank=m=>preferred.includes(m.title)?preferred.indexOf(m.title):preferred.length+existing.items.findIndex(x=>x.id===m.id);
items.sort((a,b)=>rank(a)-rank(b));
const movieLanguages={
 '花样年华':'粤语','霸王别姬':'普通话','千与千寻':'日语','你的名字。':'日语','小偷家族':'日语','寄生虫':'韩语','天使爱美丽':'法语','触不可及':'法语','上帝之城':'葡萄牙语','三傻大闹宝莱坞':'印地语','天堂电影院':'意大利语','一次别离':'波斯语','开罗车站':'阿拉伯语','潘神的迷宫':'西班牙语'
};
for(const movie of items)movie.language=movieLanguages[movie.title]||'英语';
const languageNames={English:'英语',Japanese:'日语',Korean:'韩语',German:'德语',Spanish:'西班牙语',French:'法语',Italian:'意大利语',Portuguese:'葡萄牙语',Hindi:'印地语',Chinese:'普通话',Mandarin:'普通话',Arabic:'阿拉伯语'};
const series=existing.items.filter(m=>m.type==='tv'&&m.poster&&fs.existsSync(path.join(root,'../world-cinema/dist',m.poster)));
for(let offset=0;offset<series.length;offset+=4){
 await Promise.all(series.slice(offset,offset+4).map(async m=>{
  fs.copyFileSync(path.join(root,'../world-cinema/dist',m.poster),path.join(root,'dist',m.poster));
  try{
   const response=await fetch(`https://api.tvmaze.com/shows/${m.id.split(':')[1]}`,{signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw new Error(`TVmaze HTTP ${response.status}`);
   const detail=await response.json();m.language=languageNames[detail.language]||detail.language||'未收录';
  }catch{m.language='未收录';}
 }));
}
items.push(...series);
for(const item of items)item.channel=item.genres.includes('动画')?'anime':item.type==='tv'?'tv':'movie';
items.forEach((m,i)=>{m.order=i;delete m.posterUrl;delete m.tmdbId;});
fs.writeFileSync(path.join(root,'dist/catalog.json'),JSON.stringify({version:1,curated:true,items},null,2));
// Keep upstream CSS local; remove external font dependency and use the vendored icon font.
const theme=fs.readFileSync(path.join(root,'../abyss-preview/theme/abyss.css'),'utf8').replace(/@import url\('https:\/\/fonts.googleapis.com[^\n]+\n/,'').replace('https://cdn.jsdelivr.net/npm/material-icons@1.13.12/iconfont/material-icons-round.woff2','./material-icons-round.woff2');
fs.writeFileSync(path.join(root,'dist/vendor/abyss/abyss.css'),theme);
console.log(`Prepared ${items.length} movies with local posters and Abyss assets.`);
