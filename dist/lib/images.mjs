import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {S3Client,PutObjectCommand} from '@aws-sdk/client-s3';
import {InputError} from './catalog.mjs';
export {imageURL,imagePath} from './asset-url.mjs';
let s3;
export function validateImageStorage(){
 if(process.env.NODE_ENV==='production'&&process.env.ASSET_STORAGE!=='s3')throw new Error('Production requires ASSET_STORAGE=s3 and a CDN/object-storage URL');
 if(process.env.ASSET_STORAGE==='s3'){
  if(!process.env.S3_BUCKET||!process.env.PUBLIC_ASSET_BASE?.startsWith('https://'))throw new Error('S3_BUCKET and HTTPS PUBLIC_ASSET_BASE are required');
  if(process.env.S3_ENDPOINT&&!process.env.S3_ENDPOINT.startsWith('https://'))throw new Error('S3_ENDPOINT must use HTTPS');
 }
}
export async function putAsset(key,buffer,contentType){
 if(!/^assets\/[A-Za-z0-9._-]+$/.test(key))throw new Error('Invalid asset key');
 if(process.env.ASSET_STORAGE==='s3'){
  s3??=new S3Client({region:process.env.S3_REGION||'us-east-1',...(process.env.S3_ENDPOINT?{endpoint:process.env.S3_ENDPOINT}:{}),forcePathStyle:process.env.S3_FORCE_PATH_STYLE==='1',maxAttempts:3});
  await s3.send(new PutObjectCommand({Bucket:process.env.S3_BUCKET,Key:key,Body:buffer,ContentType:contentType,CacheControl:'public, max-age=604800'}));
 }else{const dir=process.env.YINGJI_ASSETS_DIR||path.resolve(import.meta.dirname,'../assets');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,path.basename(key)),buffer);}
 return key;
}
export async function saveImage(raw){
 if(!raw.length||raw.length>12*1024*1024)throw new InputError('图片应小于12MB',413);
 let buffer;
 try{const img=sharp(raw,{limitInputPixels:40000000,animated:false});const meta=await img.metadata();if(!['jpeg','png','webp'].includes(meta.format))throw new Error('format');buffer=await img.resize({width:1920,height:1920,fit:'inside',withoutEnlargement:true}).webp({quality:85}).toBuffer();}
 catch{throw new InputError('仅支持有效的 JPG、PNG、WebP 图片，最大4000万像素');}
 const key='assets/'+crypto.createHash('sha256').update(buffer).digest('hex')+'.webp';return putAsset(key,buffer,'image/webp');
}
export async function downloadPoster(url){
 const parsed=new URL(url);
 const allowed=(process.env.POSTER_SOURCE_HOSTS||'images.metahub.space,live.metahub.space,image.tmdb.org,m.media-amazon.com,images.weserv.nl').split(',').map(s=>s.trim());
 if(parsed.protocol!=='https:'||parsed.port||parsed.username||parsed.password||!allowed.includes(parsed.hostname))throw new InputError('海报来源不在允许列表');
 const r=await fetch(parsed,{signal:AbortSignal.timeout(15000),redirect:'error'});if(!r.ok)throw new Error('poster upstream failed');
 if(Number(r.headers.get('content-length')||0)>12*1024*1024){await r.body.cancel();throw new InputError('图片过大',413);}
 let size=0;const chunks=[];for await(const chunk of r.body){size+=chunk.length;if(size>12*1024*1024)throw new InputError('图片过大',413);chunks.push(chunk);}return saveImage(Buffer.concat(chunks));
}
