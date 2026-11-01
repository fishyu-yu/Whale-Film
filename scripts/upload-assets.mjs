// Run once against a private S3 bucket. Existing asset keys remain stable.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createDatabase} from '../backend/lib/postgres.mjs';
import {putAsset,validateImageStorage} from '../backend/lib/images.mjs';
if(process.env.ASSET_STORAGE!=='s3')throw new Error('Configure ASSET_STORAGE=s3 before uploading');
validateImageStorage();const db=createDatabase();
const types={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp'};
try{
 let after=null,uploaded=0;const seen=new Set();
 for(;;){const rows=await db.prepare('SELECT id,poster,backdrop,logo FROM movies WHERE (?::text IS NULL OR id>?) ORDER BY id LIMIT 500').all(after,after);if(!rows.length)break;
  for(const movie of rows)for(const key of [movie.poster,movie.backdrop,movie.logo]){if(!/^assets\/[A-Za-z0-9._-]+$/.test(key)||seen.has(key))continue;seen.add(key);const type=types[path.extname(key).toLowerCase()];if(!type)throw new Error('Unsupported referenced image: '+key);const buffer=await fs.readFile(path.resolve(import.meta.dirname,'../dist',key));await putAsset(key,buffer,type);uploaded++;}
  after=rows.at(-1).id;console.log('Uploaded referenced assets: '+uploaded);
 }
}finally{await db.close();}
