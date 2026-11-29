'use strict';
const { strict: assert } = require('node:assert');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');
const JSZip = require('../app/vendor/jszip.min.js');
const { migrate, migrationURL } = require('../db/migrate.cjs');

const snapshotPath = 'published/snapshot.json';
const rerunPath = 'published/rerun.zip';
const folders = ['October', 'October results', 'checks/fixtures'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function permitted(file) {
  if (typeof file !== 'string' || file.length > 1024 || /[\x00-\x1f\\]/.test(file) ||
      file.split('/').some(part => !part || part.startsWith('.'))) return false;
  return file === snapshotPath || file === rerunPath ||
    (folders.some(folder => file.startsWith(folder + '/')) && /\.(csv|json|pdf|xlsx)$/i.test(file));
}

async function recordsIn(root, folder, files) {
  let entries;
  try { entries = await fs.readdir(path.join(root, folder), { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const file = folder + '/' + entry.name;
    if (entry.isSymbolicLink()) throw Error('Published sources must be ordinary files: ' + file);
    if (entry.isDirectory()) await recordsIn(root, file, files);
    else if (entry.isFile() && permitted(file)) files.set(file, await fs.readFile(path.join(root, file)));
  }
}

async function readFiles(root) {
  const files = new Map();
  for (const folder of folders) await recordsIn(root, folder, files);
  const bundle = { files: {}, hashes: {} };
  const zip = new JSZip();
  const epoch = new Date('1980-01-01T00:00:00Z');
  for (const [file, bytes] of files) {
    if (file.startsWith('October/')) {
      const key = file.slice('October/'.length);
      if (key.endsWith('.pdf')) bundle.hashes[key] = digest(bytes);
      else bundle.files[key] = bytes.toString('utf8').replace(/^\uFEFF/, '');
    }
    if (/^checks\/fixtures\/(period|amendment)\//.test(file)) {
      zip.file(file.slice('checks/fixtures/'.length), bytes, { date: epoch, createFolders: false });
    }
  }
  // Derive the snapshot from source bytes; verify a previously published copy when present.
  let snapshot = Buffer.from(JSON.stringify(bundle));
  try {
    const previous = await fs.readFile(path.join(root, snapshotPath));
    assert.deepEqual(JSON.parse(previous), bundle, 'The published snapshot differs from its sources.');
    snapshot = previous;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  files.set(snapshotPath, snapshot);
  if (Object.keys(zip.files).length) {
    files.set(rerunPath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  }
  return files;
}

async function archiveFiles(db, files) {
  const snapshot = files.get(snapshotPath);
  if (!Buffer.isBuffer(snapshot)) throw Error('Supply a published snapshot.');
  const bundle = JSON.parse(snapshot.toString('utf8'));
  const config = bundle.files?.['verified/run.json'];
  if (typeof config !== 'string') throw Error('The source folder must contain October/verified/run.json.');
  const conf = JSON.parse(config);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(conf.month) || !Number.isFinite(Date.parse(conf.cutoff))) {
    throw Error('Supply published sources with a valid service month and cutoff.');
  }
  const items = [];
  for (const [file, bytes] of files) {
    if (!permitted(file) || !Buffer.isBuffer(bytes)) throw Error('Invalid archive entry.');
    items.push({ path: file, size: bytes.length, sha256: digest(bytes), content: bytes.toString('base64') });
  }
  await db.query('BEGIN');
  try {
    await db.query('SELECT pg_advisory_xact_lock(283684147, 2)');
    await db.query(`
      INSERT INTO billing_replay_assets (path, contents)
      SELECT path, decode(content,'base64') FROM jsonb_to_recordset($1::jsonb) AS input(path text, content text)
      ON CONFLICT (path) DO NOTHING`, [JSON.stringify(items)]);
    const verified = await db.query(`
      SELECT path, octet_length(contents) AS size, encode(digest,'hex') AS sha256
      FROM billing_replay_assets WHERE path = ANY($1::text[])`, [items.map(item => item.path)]);
    const saved = new Map(verified.rows.map(file => [file.path, file]));
    for (const item of items) {
      if (saved.get(item.path)?.sha256 !== item.sha256 || saved.get(item.path).size !== item.size) {
        throw Error('A different version of this published file already exists: ' + item.path);
      }
    }
    const record = {month: conf.month, revision: 'packaged', mode: 'close', conf, bundle, label: 'Initial close snapshot'};
    await db.query(`
      WITH seeded AS (
        INSERT INTO billing_replay_records (store,key_hash,row_key,value)
        VALUES ('periods',sha256(convert_to($1,'UTF8')),$1,$2::jsonb) ON CONFLICT DO NOTHING RETURNING 1
      ) UPDATE billing_replay_clock SET version = version + 1 WHERE singleton AND EXISTS (SELECT 1 FROM seeded)`,
    [conf.month, JSON.stringify(record)]);
    await db.query('COMMIT');
    return items.length;
  } catch (e) { await db.query('ROLLBACK'); throw e; }
}
async function importAssets(db, root) { return archiveFiles(db, await readFiles(root)); }

async function restore(root, manifest, getFile) {
  if (!manifest.length) throw Error('There are no published files to restore.');
  for (const item of manifest) {
    if (!permitted(item.path) || !/^[0-9a-f]{64}$/.test(item.sha256) || !Number.isSafeInteger(item.size) || item.size < 0) {
      throw Error('Invalid published manifest.');
    }
    const directory = path.dirname(path.join(root, item.path));
    await fs.mkdir(directory, {recursive: true});
    const real = await fs.realpath(directory);
    const relative = path.relative(await fs.realpath(root), real);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Refusing to restore outside the destination.');
    const target = path.join(directory, path.basename(item.path));
    const bytes = await getFile(item.path);
    if (bytes.length !== item.size || digest(bytes) !== item.sha256) throw Error('Checksum mismatch: ' + item.path);
    try { await fs.writeFile(target, bytes, { flag: 'wx' }); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!(await fs.lstat(target)).isFile() || digest(await fs.readFile(target)) !== item.sha256) {
        throw Error('A different file already exists at the destination: ' + item.path);
      }
    }
  }
  return manifest.length;
}

async function main() {
  const [action, directory, origin] = process.argv.slice(2);
  if (!directory || !['import', 'restore'].includes(action) || (action === 'import' && origin)) {
    throw Error('Use: node scripts/assets.cjs import <source-folder> | restore <destination> [published-URL]');
  }
  let count;
  if (origin) {
    const endpoint = new URL('/api/assets', origin);
    const get = async params => {
      const url = new URL(endpoint);
      url.search = new URLSearchParams(params);
      const response = await fetch(url);
      if (!response.ok) throw Error('Published archive request failed: HTTP ' + response.status);
      return response;
    };
    const manifest = await (await get({manifest:'1'})).json();
    count = await restore(directory, manifest, async file => Buffer.from(await (await get({path:file})).arrayBuffer()));
  } else {
    const db = new Client({ connectionString: migrationURL(), connectionTimeoutMillis: 15000 });
    await db.connect();
    try {
      if (action === 'import') {
        await migrate(db);
        count = await importAssets(db, directory);
      } else {
        const { rows } = await db.query("SELECT path, octet_length(contents) AS size, encode(digest,'hex') AS sha256 FROM billing_replay_assets ORDER BY path");
        count = await restore(directory, rows, async file => (await db.query('SELECT contents FROM billing_replay_assets WHERE path=$1', [file])).rows[0].contents);
      }
    } finally { await db.end(); }
  }
  console.log('Verified ' + count + ' published files.');
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { importAssets, archiveFiles, readFiles, restore };
