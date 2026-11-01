/* Explicit live check; fetches metadata, one chapter, and only the first image. */
import {searchPublicSource,getPublicChapters,getPublicContent} from '../backend/lib/reading-public-sources.mjs';
import {fetchSourceImage} from '../backend/lib/reading-providers.mjs';
const cases=[{engine:'wikisource',query:'西游记',exact:'西游记'},{engine:'wikisource',query:'三国演义',exact:'三国演义'},{engine:'mangadex',query:'一拳超人',exact:'一拳超人'},{engine:'mangadex',query:'Yotsuba to!',exact:'四叶妹妹!'}];
let failures=0;
for(const item of cases){const start=Date.now(),source={engine:item.engine,config:{}};try{
 const result=await searchPublicSource(source,item.query),work=result.items.find(row=>row.title===item.exact)||result.items[0];if(!work)throw new Error('没有搜索结果');
 const chapters=await getPublicChapters(source,work);if(!chapters.length)throw new Error('没有可读章节');
 const chapter=chapters.find(row=>/第0*1回|第一回|第1话/.test(row.id+' '+row.title))||chapters[0],content=await getPublicContent(source,work,chapter);
 const report={engine:item.engine,query:item.query,title:work.title,author:work.author,hasCover:!!work.cover,summaryChars:work.summary?.length||0,chapters:chapters.length,chapter:chapter.title,type:content.type,elapsedMs:Date.now()-start};
 if(work.cover){const cover=await fetchSourceImage(source,work.cover);report.cover={mime:cover.mime,bytes:cover.data.length};}
 if(content.type==='images'){if(!content.pages.length)throw new Error('没有章节图片');const image=await fetchSourceImage(source,content.pages[0].url);report.image={pages:content.pages.length,mime:image.mime,bytes:image.data.length,magic:image.data.subarray(0,4).toString('hex')};}
 else{if(!content.paragraphs.length)throw new Error('没有章节正文');report.text={paragraphs:content.paragraphs.length,characters:content.paragraphs.join('').length,hasNavigation:content.paragraphs.some(row=>/上一回.*下一回|返回目录/.test(row))};}
 console.log(JSON.stringify(report));
 }catch(error){failures++;console.log(JSON.stringify({engine:item.engine,query:item.query,error:error.message,code:error.code,elapsedMs:Date.now()-start}));}}
process.exitCode=failures?1:0;
