import fs from 'node:fs';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {createDatabase} from '../backend/lib/postgres.mjs';
import {applyMigrations} from '../backend/lib/migrations.mjs';
import {migrateSQLite} from '../scripts/migrate-sqlite.mjs';
export async function pgFixture({dataDir,source}={}){
 const connectionString=process.env.TEST_DATABASE_URL||process.env.DATABASE_URL;
 if(!connectionString)throw new Error('TEST_DATABASE_URL is required (isolated databases are created automatically)');
 const name='yingji_test_'+crypto.randomBytes(10).toString('hex'),admin=createDatabase(connectionString);
 const installer=await admin.pool.connect();
 try{await installer.query('SET statement_timeout=30000');await installer.query('CREATE DATABASE '+name);}
 finally{await installer.query('SET statement_timeout=5000');installer.release();}
 const url=new URL(connectionString);url.pathname='/'+name;
 const db=createDatabase(url.toString());
 await applyMigrations(db);
 let report;
 if(source)report=await migrateSQLite({source,connectionString:url.toString()});
 return {db,report,url:url.toString(),env:{...process.env,DATABASE_URL:url.toString(),PORT:'0',YINGJI_DATA_DIR:dataDir,YINGJI_ASSETS_DIR:dataDir,BOOTSTRAP_ADMIN_PASSWORD:'admin12345678'},async close(){await db.close();await admin.exec('DROP DATABASE '+name+' WITH (FORCE)');await admin.close();}};
}
