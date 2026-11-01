/* 有界片库查询；不依赖HTTP，便于后续替换为PostgreSQL存储实现。 */
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const {pinyin}=createRequire(new URL('../../backend/package.json',import.meta.url))('pinyin-pro');

export class InputError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export const normalize = s => String(s ?? '').normalize('NFKC').toLowerCase();
const array = s => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
const caches = new WeakMap();
export const revision = db => db.prepare("SELECT value FROM catalog_meta WHERE key='revision'").get().value;
export const touchCatalog = db => db.prepare("UPDATE catalog_meta SET value=value+1 WHERE key='revision'").run();

export function indexMovie(db, row) {
  const genres = array(row.genres), countries = array(row.countries);
  const text = normalize([row.title, row.originalTitle, row.director, row.language, ...genres, ...countries, row.year, row.py, row.pyAb].filter(v => v != null).join('\n'));
  let titleSort = normalize(row.title);
  try { titleSort = pinyin(row.title, { toneType: 'none', type: 'array', nonZh: 'consecutive' }).join('').toLowerCase(); } catch {}
  let extra = {}; try { extra = JSON.parse(row.extra); } catch {}
  const rawRating = extra.rating ?? extra.imdbRating;
  const rating = Number.isFinite(Number(rawRating)) ? Math.max(0, Math.min(10, Number(rawRating))) : 0;
  db.prepare('UPDATE movies SET search_text=?,title_sort=?,year_sort=?,rating_sort=? WHERE id=?').run(text, titleSort, row.year ?? 0, rating, row.id);
  db.prepare('DELETE FROM movie_facets WHERE movie_id=?').run(row.id);
  const addFacet = db.prepare('INSERT OR IGNORE INTO movie_facets(kind,value,movie_id) VALUES(?,?,?)');
  for (const [kind, values] of [['genre', genres], ['region', countries], ['language', [row.language]]]) {
    for (const value of values) if (value) addFacet.run(kind, value, row.id);
  }
  db.prepare('DELETE FROM movie_grams WHERE movie_id=?').run(row.id);
  const grams = new Set(), chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    if (!/\s/u.test(chars[i])) grams.add(chars[i]);
    if (i + 1 < chars.length && !/\s/u.test(chars[i] + chars[i + 1])) grams.add(chars[i] + chars[i + 1]);
  }
  const addGram = db.prepare('INSERT INTO movie_grams(gram,movie_id) VALUES(?,?)');
  for (const gram of grams) addGram.run(gram, row.id);
}

export function setupCatalog(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(movies)').all().map(c => c.name));
  for (const [name, type, initial] of [['search_text','TEXT',"''"], ['title_sort','TEXT',"''"], ['year_sort','INTEGER','0'], ['rating_sort','REAL','0']]) {
    if (!cols.has(name)) db.exec(`ALTER TABLE movies ADD COLUMN ${name} ${type} NOT NULL DEFAULT ${initial}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_meta(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watched_imports(user_id TEXT NOT NULL,import_id TEXT NOT NULL,PRIMARY KEY(user_id,import_id)) WITHOUT ROWID;
    INSERT OR IGNORE INTO catalog_meta VALUES('revision',1);
    CREATE TABLE IF NOT EXISTS movie_facets(kind TEXT NOT NULL,value TEXT NOT NULL,movie_id TEXT NOT NULL,PRIMARY KEY(kind,value,movie_id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_facets_movie ON movie_facets(movie_id);
    CREATE TABLE IF NOT EXISTS movie_grams(gram TEXT NOT NULL,movie_id TEXT NOT NULL,PRIMARY KEY(gram,movie_id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_grams_movie ON movie_grams(movie_id);
    CREATE TABLE IF NOT EXISTS catalog_counts(kind TEXT NOT NULL,value TEXT NOT NULL,amount INTEGER NOT NULL,PRIMARY KEY(kind,value)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS grams_count_add AFTER INSERT ON movie_grams BEGIN
      INSERT INTO catalog_counts VALUES('gram',new.gram,1) ON CONFLICT(kind,value) DO UPDATE SET amount=amount+1;
    END;
    CREATE TRIGGER IF NOT EXISTS grams_count_remove AFTER DELETE ON movie_grams BEGIN
      UPDATE catalog_counts SET amount=amount-1 WHERE kind='gram' AND value=old.gram;
      DELETE FROM catalog_counts WHERE kind='gram' AND value=old.gram AND amount=0;
    END;
    CREATE TRIGGER IF NOT EXISTS facets_count_add AFTER INSERT ON movie_facets BEGIN
      INSERT INTO catalog_counts VALUES(new.kind,new.value,1) ON CONFLICT(kind,value) DO UPDATE SET amount=amount+1;
    END;
    CREATE TRIGGER IF NOT EXISTS facets_count_remove AFTER DELETE ON movie_facets BEGIN
      UPDATE catalog_counts SET amount=amount-1 WHERE kind=old.kind AND value=old.value;
      DELETE FROM catalog_counts WHERE kind=old.kind AND value=old.value AND amount=0;
    END;
    CREATE VIRTUAL TABLE IF NOT EXISTS movies_search USING fts5(search_text,content='movies',content_rowid='rowid',tokenize='trigram');
    CREATE TRIGGER IF NOT EXISTS search_insert AFTER INSERT ON movies BEGIN
      INSERT INTO movies_search(rowid,search_text) VALUES(new.rowid,new.search_text);
    END;
    CREATE TRIGGER IF NOT EXISTS search_update AFTER UPDATE OF search_text ON movies BEGIN
      INSERT INTO movies_search(movies_search,rowid,search_text) VALUES('delete',old.rowid,old.search_text);
      INSERT INTO movies_search(rowid,search_text) VALUES(new.rowid,new.search_text);
    END;
    CREATE TRIGGER IF NOT EXISTS search_delete AFTER DELETE ON movies BEGIN
      INSERT INTO movies_search(movies_search,rowid,search_text) VALUES('delete',old.rowid,old.search_text);
      DELETE FROM movie_facets WHERE movie_id=old.id;
      DELETE FROM movie_grams WHERE movie_id=old.id;
      DELETE FROM watched WHERE movie_id=old.id;
    END;
    CREATE INDEX IF NOT EXISTS idx_movies_ord ON movies(ord,id);
    CREATE INDEX IF NOT EXISTS idx_movies_channel_ord ON movies(channel,ord,id);
    CREATE INDEX IF NOT EXISTS idx_movies_language_ord ON movies(language,ord,id);
    CREATE INDEX IF NOT EXISTS idx_movies_newest ON movies(year_sort DESC,ord,id);
    CREATE INDEX IF NOT EXISTS idx_movies_oldest ON movies(year_sort,ord,id);
    CREATE INDEX IF NOT EXISTS idx_movies_rating ON movies(rating_sort DESC,ord,id);
    CREATE INDEX IF NOT EXISTS idx_movies_title ON movies(title_sort,id);
    CREATE INDEX IF NOT EXISTS idx_movies_title_lookup ON movies(title);
    CREATE INDEX IF NOT EXISTS idx_watched_at ON watched(user_id,at DESC,movie_id);
    CREATE INDEX IF NOT EXISTS idx_users_created ON users(createdAt,id);
  `);
  if (!db.prepare("SELECT 1 FROM catalog_meta WHERE key='counts_v1'").get()) db.transaction(() => {
    db.exec("INSERT INTO catalog_counts SELECT 'gram',gram,COUNT(*) FROM movie_grams GROUP BY gram; INSERT INTO catalog_counts SELECT kind,value,COUNT(*) FROM movie_facets GROUP BY kind,value;");
    db.prepare("INSERT INTO catalog_meta VALUES('counts_v1',1)").run();
  })();
  if (!db.prepare("SELECT 1 FROM catalog_meta WHERE key='index_v1'").get()) {
    console.log('[catalog] building filter and search indexes');
    db.transaction(() => {
      // 旧库的FTS外部内容尚未填充，先重建一次，再由触发器维护。
      db.prepare("INSERT INTO movies_search(movies_search) VALUES('rebuild')").run();
      // better-sqlite3不允许同一连接在iterate游标打开时写入，按主键分批释放读语句。
      let afterId = null;
      for (;;) {
        const batch = afterId === null ? db.prepare('SELECT * FROM movies ORDER BY id LIMIT 500').all()
          : db.prepare('SELECT * FROM movies WHERE id>? ORDER BY id LIMIT 500').all(afterId);
        if (!batch.length) break;
        for (const row of batch) indexMovie(db, row);
        afterId = batch.at(-1).id;
      }
      db.prepare("INSERT INTO catalog_meta VALUES('index_v1',1)").run();
    })();
    db.pragma('optimize');
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS catalog_insert AFTER INSERT ON movies BEGIN UPDATE catalog_meta SET value=value+1 WHERE key='revision'; END;
    CREATE TRIGGER IF NOT EXISTS catalog_update AFTER UPDATE ON movies BEGIN UPDATE catalog_meta SET value=value+1 WHERE key='revision'; END;
    CREATE TRIGGER IF NOT EXISTS catalog_delete AFTER DELETE ON movies BEGIN UPDATE catalog_meta SET value=value+1 WHERE key='revision'; END;
  `);
}

export function cached(db, key, ttl, build) {
  let cache = caches.get(db); if (!cache) { cache = new Map(); caches.set(db, cache); }
  const ver = revision(db) + ':' + db.pragma('data_version', { simple: true });
  const old = cache.get(key);
  if (old && old.ver === ver && old.expires > Date.now()) return old.value;
  const value = build();
  if (cache.size >= 128) cache.delete(cache.keys().next().value);
  cache.set(key, { value, ver, expires: Date.now() + ttl });
  return value;
}

export function card(row) {
  return { id: row.id, order: row.ord, title: row.title, originalTitle: row.originalTitle, year: row.year, channel: row.channel, type: row.type,
    genres: array(row.genres), countries: array(row.countries), language: row.language, director: row.director, poster: row.poster, rating: row.rating_sort };
}

const SORTS = {
  curated: [['ord',1],['id',1]], newest: [['year_sort',-1],['ord',1],['id',1]],
  oldest: [['year_sort',1],['ord',1],['id',1]], rating: [['rating_sort',-1],['ord',1],['id',1]], title: [['title_sort',1],['id',1]]
};
function integer(sp, name, fallback, max) {
  const raw = sp.get(name); if (raw == null || raw === '') return fallback;
  const n = Number(raw); if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new InputError(`${name} 超出有效范围`);
  return n;
}

export function queryMovies(db, sp, options = {}) {
  const pageSize = integer(sp, 'pageSize', 24, 60);
  const sort = sp.get('sort') || 'curated';
  if (!SORTS[sort]) throw new InputError('排序方式无效');
  const cursorMode = sp.get('pagination') === 'cursor';
  const page = cursorMode ? 1 : integer(sp, 'page', 1, 1000000);
  if (!cursorMode && (page - 1) * pageSize > 1000000) throw new InputError('页码过深，请使用游标分页');
  const clauses = [], args = [], signature = { sort, includeHidden: !!options.includeHidden };
  let hasMembership = false, selective = !!options.ids;
  const amount = (kind,value) => db.prepare('SELECT amount FROM catalog_counts WHERE kind=? AND value=?').get(kind,value)?.amount || 0;
  if (!options.includeHidden) clauses.push("m.poster<>''");
  for (const [name, column] of [['channel','channel'],['language','language']]) {
    const value = (sp.get(name) || '').trim().slice(0, 50); signature[name] = value;
    if (value) { if (name === 'channel' && !['movie','tv','anime'].includes(value)) throw new InputError('频道无效'); clauses.push(`m.${column}=?`); args.push(value); }
  }
  for (const name of ['genre','region']) {
    const value = (sp.get(name) || '').trim().slice(0, 30); signature[name] = value;
    if (value) {
      const n=amount(name,value); hasMembership=true;
      if(!n)clauses.push('0');
      else if(n<1000){selective=true;clauses.push('m.id IN (SELECT movie_id FROM movie_facets WHERE kind=? AND value=?)');args.push(name,value);}
      else{clauses.push('EXISTS(SELECT 1 FROM movie_facets WHERE kind=? AND value=? AND movie_id=m.id)');args.push(name,value);}
    }
  }
  for (const name of ['year','yearBefore']) {
    const raw = sp.get(name) || ''; signature[name] = raw;
    if (raw) { const n = Number(raw); if (!Number.isInteger(n) || n < 1889 || n > 2100) throw new InputError('年份需为1889至2100之间的整数'); clauses.push(name === 'year' ? 'm.year_sort=?' : 'm.year_sort>0 AND m.year_sort<?'); args.push(n); }
  }
  const q = normalize(sp.get('q') || '').trim().slice(0, 100); signature.q = q;
  const words = [...new Set(q.split(/\s+/u).filter(Boolean))];
  if (words.length > 8) throw new InputError('搜索关键词最多8个');
  for (const word of words) {
    hasMembership=true;
    if (Array.from(word).length < 3) {
      const n=amount('gram',word);
      if(!n)clauses.push('0');
      else if(n<1000){selective=true;clauses.push('m.id IN (SELECT movie_id FROM movie_grams WHERE gram=?)');args.push(word);}
      else{clauses.push('EXISTS(SELECT 1 FROM movie_grams WHERE gram=? AND movie_id=m.id)');args.push(word);}
    } else {
      const term='"'+word.replaceAll('"','""')+'"';
      const n=cached(db,'fts-size:'+term,30000,()=>db.prepare('SELECT rowid FROM movies_search WHERE movies_search MATCH ? LIMIT 1000').all(term).length);
      if(!n)clauses.push('0');
      else if(n<1000){selective=true;clauses.push('m.rowid IN (SELECT rowid FROM movies_search WHERE movies_search MATCH ?)');args.push(term);}
      else{clauses.push('EXISTS(SELECT 1 FROM movies_search WHERE rowid=m.rowid AND movies_search MATCH ?)');args.push(term);}
    }
  }
  if (options.ids) {
    if (!options.ids.length) clauses.push('0');
    else { clauses.push(`m.id IN (${options.ids.map(() => '?').join(',')})`); args.push(...options.ids); }
    signature.ids = options.ids;
  }
  const where = clauses.length ? clauses.join(' AND ') : '1=1';
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(signature)).digest('hex').slice(0,24);
  const keys = SORTS[sort], ordering = keys.map(([k,d]) => `m.${k} ${d === 1 ? 'ASC' : 'DESC'}`).join(',');
  let seek = '', seekArgs = [];
  if (cursorMode && sp.get('cursor')) {
    const raw = sp.get('cursor');
    if (raw.length > 4096) throw new InputError('分页游标无效');
    let cursor; try { cursor = JSON.parse(Buffer.from(raw,'base64url').toString()); } catch { throw new InputError('分页游标无效'); }
    if (cursor.f !== fingerprint || !Array.isArray(cursor.k) || cursor.k.length !== keys.length || cursor.k.some((v,i) => ['id','title_sort'].includes(keys[i][0]) ? typeof v !== 'string' || v.length > 1000 : typeof v !== 'number' || !Number.isFinite(v))) throw new InputError('分页游标与筛选条件不匹配');
    if (keys.every(([,d]) => d === 1)) {
      seek = ` AND (${keys.map(([k]) => 'm.'+k).join(',')}) > (${keys.map(() => '?').join(',')})`; seekArgs = cursor.k;
    } else {
      const parts = keys.map(([k,d],i) => {
        const prefix = keys.slice(0,i).map(([p],j) => { seekArgs.push(cursor.k[j]); return `m.${p}=?`; });
        seekArgs.push(cursor.k[i]); return '(' + [...prefix, `m.${k}${d === 1 ? '>' : '<'}?`].join(' AND ') + ')';
      });
      seek = ` AND m.${keys[0][0]}<=? AND (${parts.join(' OR ')})`; seekArgs.unshift(cursor.k[0]);
    }
  }
  const orderIndex={curated:signature.channel?'idx_movies_channel_ord':signature.language?'idx_movies_language_ord':'idx_movies_ord',newest:'idx_movies_newest',oldest:'idx_movies_oldest',rating:'idx_movies_rating',title:'idx_movies_title'}[sort];
  // 常见词/类型按排序索引逐项做成员验证，取够一页即停；稀有词从倒排候选定位。
  const indexHint=hasMembership&&!selective?' INDEXED BY '+orderIndex:'';
  const rows = db.prepare(`SELECT m.* FROM movies m${indexHint} WHERE ${where}${seek} ORDER BY ${ordering} LIMIT ?${cursorMode ? '' : ' OFFSET ?'}`).all(...args,...seekArgs,pageSize+1,...(cursorMode ? [] : [(page-1)*pageSize]));
  const hasMore = rows.length > pageSize; if (hasMore) rows.pop();
  const last = rows.at(-1);
  const result = { items: rows.map(options.map || card), hasMore, nextCursor: hasMore && last ? Buffer.from(JSON.stringify({ f:fingerprint,k:keys.map(([k]) => last[k]) })).toString('base64url') : null, pageSize };
  if (!cursorMode || sp.get('includeTotal') === 'true') {
    result.total = cached(db, 'count:'+fingerprint, 30000, () => db.prepare(`SELECT COUNT(*) c FROM movies m WHERE ${where}`).get(...args).c);
    result.page = page; result.pages = Math.max(1,Math.ceil(result.total/pageSize));
  }
  return result;
}

export function filters(db) {
  return cached(db,'filters',60000,() => {
    const values = kind => db.prepare('SELECT value FROM catalog_counts WHERE kind=? AND amount>0 ORDER BY value').all(kind).map(r => r.value);
    return { genres:values('genre'), regions:values('region'), languages:values('language'), total:db.prepare("SELECT COUNT(*) c FROM movies WHERE poster<>''").get().c };
  });
}
