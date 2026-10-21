import {createDatabase} from './lib/postgres.mjs';
import {applyMigrations} from './lib/migrations.mjs';
const db=createDatabase();
try {await applyMigrations(db);console.log('PostgreSQL schema version 3 ready');}
finally{await db.close();}
