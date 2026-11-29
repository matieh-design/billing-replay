import { Pool } from 'pg';
import { HttpError } from './http.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

interface ReadOptions {
  stores: string[]; key: string | null; version: number | null;
  afterStore: string; afterHash: string; keysOnly: boolean;
}
interface WorkspaceChange {store: string; key: string; removed: boolean; value?: unknown}
interface WriteOptions { version: number; changes: WorkspaceChange[] }
interface DatabaseRow {
  version: string; store: string | null; row_key: string;
  cursor_hash: string; payload: unknown; available: number;
}
const STORES = new Set(['periods','reviews','intake','imports','settings']);
const MAX_VALUE = 2 * 1024 * 1024;
const MAX_KEY = 64 * 1024;
export const MAX_REQUEST = 3584 * 1024;
let pool: Pool | undefined;
export function database(): Pool {
  if (!process.env.DATABASE_URL) throw new HttpError(503,'Workspace storage has not been configured.');
  if (!pool) {
    pool = new Pool({connectionString:process.env.DATABASE_URL,max:3,connectionTimeoutMillis:10000,
      idleTimeoutMillis:10000,allowExitOnIdle:true});
    pool.on('error',error=>console.error('Billing Replay connection interrupted',{code:error.name}));
  }
  return pool;
}
function requestVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new HttpError(400,'Invalid workspace version.');
  return value;
}
function validKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && Buffer.byteLength(value) <= MAX_KEY;
}
const conflict = () => new HttpError(409,'The shared workspace changed. Refresh and check the updated records.');
export function parseRead(params: URLSearchParams): ReadOptions {
  const stores = [...new Set(params.getAll('store'))];
  if (!stores.length || stores.some(store=>!STORES.has(store))) throw new HttpError(400,'Select a workspace store.');
  const key = params.get('key');
  if (key !== null && (!validKey(key) || stores.length !== 1)) throw new HttpError(400,'Invalid record key.');
  let afterStore = '', afterHash = '';
  if (params.has('cursor')) {
    const matched = /^(\w+)\.([a-f0-9]{64})$/.exec(params.get('cursor') || '');
    if (!matched || !stores.includes(matched[1])) throw new HttpError(400,'Invalid page cursor.');
    [,afterStore,afterHash] = matched;
  }
  let version = null;
  if (params.has('version')) {
    if (!/^\d+$/.test(params.get('version') || '')) throw new HttpError(400,'Invalid workspace version.');
    version = requestVersion(Number(params.get('version')));
  } else if (afterStore) throw new HttpError(400,'Include the version with the page cursor.');
  return {stores,key,version,afterStore,afterHash,keysOnly:params.get('keysOnly') === '1'};
}
// The version and page come from one Postgres snapshot. Keep the largest possible
// response below Vercel's limit, even if a period follows several smaller records.
const READ = `
WITH clock AS (SELECT version FROM billing_replay_clock WHERE singleton),
candidates AS MATERIALIZED (
  SELECT store, key_hash, row_key, CASE WHEN $6::boolean THEN NULL ELSE value END AS payload
    FROM billing_replay_records
   WHERE store = ANY($1::text[])
     AND ($2::text IS NULL OR (key_hash = sha256(convert_to($2,'UTF8')) AND row_key = $2))
     AND (store, key_hash) > ($3::text, decode($4,'hex'))
     AND EXISTS (SELECT 1 FROM clock WHERE $5::bigint IS NULL OR version = $5)
   ORDER BY store, key_hash LIMIT 101
),
sized AS (
  SELECT *, count(*) OVER () AS available,
         row_number() OVER w AS pos,
         coalesce(sum(octet_length(to_json(row_key)::text) + coalesce(octet_length(payload::text),0) + 128)
                   OVER (w ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS prior_bytes
    FROM candidates WINDOW w AS (ORDER BY store, key_hash)
)
SELECT clock.version::text AS version, p.store, p.row_key, encode(p.key_hash,'hex') AS cursor_hash,
       p.payload, p.available::int
  FROM clock LEFT JOIN sized p ON p.prior_bytes < 1048576 AND p.pos <= 100
 ORDER BY p.store, p.key_hash`;
export async function read(options: ReadOptions, db: Pick<Pool, "query"> = database()) {
  const {stores,key,version,afterStore,afterHash,keysOnly} = options;
  const {rows} = await db.query<DatabaseRow>(READ,[stores,key,afterStore,afterHash,version,keysOnly]);
  if (!rows.length) throw new HttpError(503,'Workspace storage has not been initialized.');
  const current = Number(rows[0].version);
  if (version !== null && current !== version) throw conflict();
  const records = rows[0].store ? rows : [];
  const last = records.at(-1);
  return {version:current, entries:records.map(r=>keysOnly?{store:r.store,key:r.row_key}:{store:r.store,key:r.row_key,value:r.payload}),
    next:last && records.length < last.available ? last.store+'.'+last.cursor_hash : null};
}
export function parseWrite(body: unknown): WriteOptions {
  if (!isRecord(body)) throw new HttpError(400,'Invalid workspace update.');
  const version = requestVersion(body.version);
  if (!Array.isArray(body.changes) || !body.changes.length || body.changes.length>2000) {
    throw new HttpError(400,'Send one to 2,000 record changes.');
  }
  const keys = new Set();
  const changes = body.changes.map((change: unknown) => {
    if (!isRecord(change) || typeof change.store !== 'string' || !STORES.has(change.store) || !validKey(change.key)) throw new HttpError(400,'Invalid workspace record.');
    const deletion = change.delete === true;
    if (deletion === Object.hasOwn(change,'value')) throw new HttpError(400,'Supply a value or a deletion for each change.');
    if (!deletion && Buffer.byteLength(JSON.stringify(change.value))>MAX_VALUE) {
      throw new HttpError(413,'A record is too large. Store large content in chunks.');
    }
    const identity = change.store + '\0' + change.key;
    if (keys.has(identity)) throw new HttpError(400,'A record appears twice in this update.');
    keys.add(identity);
    return {store:change.store,key:change.key,removed:deletion,value:change.value};
  });
  return {version,changes};
}
// Competing writers first lock and recheck the same clock row. With a stale
// version neither the upsert nor the delete has input, including across stores.
const WRITE = `
WITH bumped AS (
  UPDATE billing_replay_clock SET version = version + 1
    WHERE singleton AND version = $1::bigint RETURNING version
), incoming AS (
  SELECT c.store, c.key, sha256(convert_to(c.key,'UTF8')) AS key_hash, c.value, c.removed
    FROM jsonb_to_recordset($2::jsonb) AS c(store text,key text,value jsonb,removed boolean)
), inserted AS (
  INSERT INTO billing_replay_records (store,key_hash,row_key,value)
    SELECT i.store,i.key_hash,i.key,coalesce(i.value,'null'::jsonb) FROM incoming i CROSS JOIN bumped WHERE NOT i.removed
    ON CONFLICT (store,key_hash) DO UPDATE SET value=EXCLUDED.value
), deleted AS (
  DELETE FROM billing_replay_records r USING incoming i,bumped
    WHERE i.removed AND r.store=i.store AND r.key_hash=i.key_hash AND r.row_key=i.key
)
SELECT version::text AS version FROM bumped`;
export async function write({version,changes}: WriteOptions, db: Pick<Pool, "query"> = database()) {
  const {rows} = await db.query<{version: string}>(WRITE,[version,JSON.stringify(changes)]);
  if (!rows.length) throw conflict();
  return {version:Number(rows[0].version)};
}
