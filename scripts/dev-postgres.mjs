// Local development only. Production connects to an independently managed PostgreSQL.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import pg from '../dist/node_modules/pg/lib/index.js';
const root=path.resolve(import.meta.dirname,'..');
const dir=path.join(root,'.local-postgres');fs.mkdirSync(dir,{recursive:true});
const configFile=path.join(dir,'connection.json');
const config=fs.existsSync(configFile)?JSON.parse(fs.readFileSync(configFile,'utf8')):{port:55432,password:crypto.randomBytes(32).toString('hex')};
fs.writeFileSync(configFile,JSON.stringify(config),{mode:0o600});
const cluster=config.cluster||path.join(os.tmpdir(),'yingji-postgres-'+crypto.createHash('sha256').update(root).digest('hex').slice(0,12));
config.cluster=cluster;fs.writeFileSync(configFile,JSON.stringify(config),{mode:0o600});
const physicalCluster=path.join(dir,'cluster-data');
if(!fs.existsSync(cluster)){fs.mkdirSync(physicalCluster,{recursive:true});fs.symlinkSync(physicalCluster,cluster,'junction');}
if(process.platform!=='win32')throw new Error('This local helper currently targets Windows; use your local PostgreSQL or Docker on other platforms');
// PostgreSQL's Windows binaries also require their own executable path to be ASCII.
const native=path.join(os.tmpdir(),'yingji-pg-bin-18.4');
if(!fs.existsSync(path.join(native,'bin','pg_ctl.exe')))fs.cpSync(path.join(root,'dist/node_modules/@embedded-postgres/windows-x64/native'),native,{recursive:true});
const pg_ctl=path.join(native,'bin','pg_ctl.exe');
if(!fs.existsSync(path.join(cluster,'PG_VERSION'))){
 const pwfile=path.join(os.tmpdir(),'yingji-pg-init-'+crypto.randomBytes(8).toString('hex'));
 fs.writeFileSync(pwfile,config.password+'\n',{mode:0o600});
 try{const r=spawnSync(path.join(native,'bin','initdb.exe'),['-D',cluster,'-U','yingji_dev','--auth=scram-sha-256','--pwfile='+pwfile,'--encoding=UTF8','--locale=C'],{cwd:os.tmpdir(),windowsHide:true,encoding:'utf8'});if(r.status!==0)throw new Error('initdb failed: '+r.stderr);}
 finally{fs.unlinkSync(pwfile);}
}
const status=spawnSync(pg_ctl,['status','-D',cluster],{windowsHide:true,stdio:'ignore'});
if(status.status!==0){const started=spawnSync(pg_ctl,['start','-D',cluster,'-l',path.join(cluster,'postgres.log'),'-o','-h 127.0.0.1 -p '+config.port,'-w'],{windowsHide:true,stdio:'ignore',timeout:20000});if(started.status!==0)throw new Error('Local PostgreSQL start failed; see '+path.join(cluster,'postgres.log'));}
const client=new pg.Client({host:'127.0.0.1',port:config.port,user:'yingji_dev',password:config.password,database:'postgres'});await client.connect();
if(!(await client.query("SELECT 1 FROM pg_database WHERE datname='yingji'")).rowCount)await client.query('CREATE DATABASE yingji');
await client.end();
fs.writeFileSync(path.join(dir,'app.env'),'DATABASE_URL=postgresql://yingji_dev:'+config.password+'@127.0.0.1:'+config.port+'/yingji\n',{mode:0o600});
console.log('Local PostgreSQL ready on 127.0.0.1:'+config.port+'; credentials saved privately in .local-postgres/app.env');
