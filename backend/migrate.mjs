import {createDatabase} from './lib/postgres.mjs';
import {applyMigrations} from './lib/migrations.mjs';
const db=createDatabase();
try {await applyMigrations(db);const {v}=await db.prepare('SELECT max(version) v FROM schema_migrations').get();console.log('PostgreSQL schema version '+v+' ready');}
finally{await db.close();}
