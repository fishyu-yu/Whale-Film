import {pinyin} from 'pinyin-pro';
import {imageURL} from './asset-url.mjs';
const fixed=new Set(['id','order','title','originalTitle','year','channel','type','genres','countries','language','director','runtime','summary','source','sourceUrl','poster','backdrop','logo','py','pyAb']);
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase();
const clean=arr=>arr.join('').replace(/[^a-zA-Z0-9]/g,'').toLowerCase();
export function movieRecord(movie,{preservePinyin=false}={}) {
 const src=[movie.title,movie.originalTitle].filter(Boolean).join(' ');
 const py=preservePinyin ? movie.py||'' : clean(pinyin(src,{toneType:'none',type:'array',nonZh:'consecutive'}));
 const pyAb=preservePinyin ? movie.pyAb||'' : clean(pinyin(src,{pattern:'first',toneType:'none',type:'array',nonZh:'consecutive'}));
 const extra=Object.fromEntries(Object.entries(movie).filter(([k])=>!fixed.has(k)));
 const genres=[...new Set(movie.genres||[])],countries=[...new Set(movie.countries||[])];
 const search_text=normalize([movie.title,movie.originalTitle,movie.director,movie.language,...genres,...countries,movie.year,py,pyAb].filter(Boolean).join('\n'));
 const chars=Array.from(search_text), grams=new Set();
 for(let i=0;i<chars.length;i++)for(let n=1;n<=3&&i+n<=chars.length;n++){const gram=chars.slice(i,i+n).join('');if(!/\s/u.test(gram))grams.add(gram);}
 const rating=Number(extra.rating??extra.imdbRating??0);
 return {id:movie.id,ord:movie.order??0,title:movie.title||'',originalTitle:movie.originalTitle||'',year:movie.year??null,channel:movie.channel||'movie',type:movie.type||'movie',genres,countries,language:movie.language||'',director:movie.director||'',runtime:movie.runtime||0,summary:movie.summary||'',source:movie.source||'',sourceUrl:movie.sourceUrl||'',poster:movie.poster||'',backdrop:movie.backdrop||'',logo:movie.logo||'',py,pyAb,extra:JSON.stringify(extra),search_text,search_grams:[...grams],title_sort:normalize(pinyin(movie.title||'',{toneType:'none',nonZh:'consecutive'})).replaceAll(' ',''),year_sort:movie.year||0,rating_sort:Number.isFinite(rating)&&rating>=0&&rating<=10?rating:0};
}
export function rowToMovie(r){return {...r.extra,id:r.id,order:r.ord,title:r.title,originalTitle:r.originalTitle,year:r.year,channel:r.channel,type:r.type,genres:r.genres,countries:r.countries,language:r.language,director:r.director,runtime:r.runtime,summary:r.summary,source:r.source,sourceUrl:r.sourceUrl,poster:imageURL(r.poster),backdrop:imageURL(r.backdrop),logo:imageURL(r.logo),py:r.py,pyAb:r.pyAb};}
