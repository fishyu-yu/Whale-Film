/* PostgreSQL is the sole application database. SQLite is read only by migration tools. */
import fs from 'node:fs';
import path from 'node:path';
import {movieRecord,rowToMovie} from './movie-codec.mjs';
export {movieRecord,rowToMovie};
import { createDatabase } from './postgres.mjs';
export const root=path.resolve(import.meta.dirname,'..');
export const dataDir=path.resolve(process.env.YINGJI_DATA_DIR || path.join(root,'data'));
export const assetsDir=path.join(root,'assets');
fs.mkdirSync(dataDir,{recursive:true});
export const db=createDatabase();
try { const version=await db.prepare('SELECT max(version) v FROM schema_migrations').get(); if(version?.v!==8)throw new Error('Schema version mismatch'); }
catch(e){await db.close();throw new Error('PostgreSQL schema unavailable; run npm run db:migrate',{cause:e});}
/* 影视、漫画、小说、音乐分表存储；写入与查询按作品类型选表。 */
export const MEDIA_TABLES={movie:'movies',tv:'movies',anime:'movies',comic:'comics',novel:'novels',music:'music'};
export const tableFor=channel=>MEDIA_TABLES[channel]||'movies';
/* 全站检索（跨四类作品）使用的统一来源。 */
export const ALL_MEDIA='(SELECT * FROM movies UNION ALL SELECT * FROM comics UNION ALL SELECT * FROM novels UNION ALL SELECT * FROM music)';
export async function writeMovie(movie,options={}) {
 const record=movieRecord(movie,options),keys=Object.keys(record),table=tableFor(record.channel);
 await db.query(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map((_,i)=>'$'+(i+1)).join(',')}) ON CONFLICT(id) DO UPDATE SET ${keys.filter(k=>k!=='id').map(k=>`${k}=excluded.${k}`).join(',')}`,Object.values(record));
}
export const allMovies=async()=>(await db.prepare(`SELECT * FROM ${ALL_MEDIA} m ORDER BY m.ord,m.id`).all()).map(rowToMovie);
/* 按 id 在三张作品表中定位记录，供后台管理与详情查询使用。 */
export async function findMedia(id){
 for(const table of ['movies','comics','novels','music']){
  const row=await db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  if(row)return {table,row};
 }
 return null;
}
export const rowToUser=r=>({...r,builtin:!!r.builtin,mustChangePassword:!!r.mustChangePassword,tokenVer:r.tokenVer||0});
export const getUserById=async id=>{const r=await db.prepare('SELECT * FROM users WHERE id=?').get(id);return r?rowToUser(r):null;};
export const getUserByName=async name=>{const r=await db.prepare('SELECT * FROM users WHERE lower(username)=lower(?)').get(name);return r?rowToUser(r):null;};
export async function insertUser(u){await db.prepare('INSERT INTO users(id,username,role,builtin,mustChangePassword,createdAt,salt,hash,tokenVer) VALUES(?,?,?,?,?,?,?,?,?)').run(u.id,u.username,u.role,u.builtin?1:0,u.mustChangePassword?1:0,u.createdAt,u.salt,u.hash,u.tokenVer||0);}
export const rowToUserPublic=rowToUser;
export const allShelves=async()=>(await db.prepare('SELECT * FROM shelves ORDER BY idx').all()).map(r=>({id:r.id,name:r.name,channel:r.channel,region:r.region,genre:r.genre,year:r.year,sort:r.sort,limit:r.lim,enabled:!!r.enabled}));
export const allHero=async()=>(await db.prepare('SELECT movie_id FROM hero ORDER BY idx').all()).map(r=>r.movie_id);
export async function replaceShelves(list){await db.transaction(async()=>{await db.lock('shelves');await db.prepare('DELETE FROM shelves').run();for(const [i,s]of list.entries())await db.prepare('INSERT INTO shelves(id,idx,name,channel,region,genre,year,sort,lim,enabled) VALUES(?,?,?,?,?,?,?,?,?,?)').run(s.id,i,s.name,s.channel||'',s.region||'',s.genre||'',s.year||'',s.sort||'curated',s.limit||20,s.enabled===false?0:1);})();}
export async function replaceHero(ids){await db.transaction(async()=>{await db.lock('hero');await db.prepare('DELETE FROM hero').run();for(const [i,id]of ids.entries())await db.prepare('INSERT INTO hero(idx,movie_id) VALUES(?,?)').run(i,id);})();}
