'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Client } = require('pg');
const { randomBytes, createHash } = require('node:crypto');
const { migrate } = require('../db/migrate.cjs');
const { archiveFiles } = require('../scripts/assets.cjs');

test('published archive preserves original bytes, supports PDF ranges and cannot overwrite the shared period',
  {skip: !process.env.TEST_DATABASE_URL}, async () => {
    const admin = new Client({connectionString: process.env.TEST_DATABASE_URL});
    const schema = 'asset_test_' + randomBytes(8).toString('hex');
    const url = new URL(process.env.TEST_DATABASE_URL);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    const db = new Client({connectionString: url.href});
    const {database} = require('./storage.ts');
    const endpoint = require('../api/assets.ts').default;
    const server = http.createServer(endpoint);
    await admin.connect();
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      await db.connect();
      await migrate(db);
      const month = '2001-01';
      const config = JSON.stringify({month,cutoff:month + '-31T23:59Z'});
      const contents = randomBytes(512 * 1024 + 7);
      const hash = createHash('sha256').update(contents).digest('hex');
      const snapshot = Buffer.from(JSON.stringify({files:{'verified/run.json':config},hashes:{'sample.pdf':hash}}));
      const files = new Map([['published/snapshot.json',snapshot],['October/sample.pdf',contents]]);
      await archiveFiles(db,files);
      await db.query("UPDATE billing_replay_records SET value = jsonb_set(value,'{revision}','\"edited\"') WHERE store='periods'");
      await archiveFiles(db,files);
      const period = await db.query("SELECT value ->> 'revision' AS revision FROM billing_replay_records WHERE store = 'periods' AND row_key=$1",[month]);
      assert.equal(period.rows[0].revision,'edited');
      const conflict = new Map(files);
      conflict.set('October/new.pdf', Buffer.from('new'));
      conflict.set('October/sample.pdf', Buffer.from('changed'));
      await assert.rejects(archiveFiles(db,conflict),/different version/);

      await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
      const endpointURL = 'http://127.0.0.1:' + server.address().port + '/api/assets?';
      const fileURL = endpointURL + new URLSearchParams({path:'October/sample.pdf'});
      const manifest = await (await fetch(endpointURL + 'manifest=1')).json();
      assert.deepEqual(manifest.map(row=>row.path),[...files.keys()].sort());
      assert.equal(manifest[0].sha256,hash);
      const head = await fetch(fileURL,{method:'HEAD'});
      assert.equal(head.headers.get('content-type'),'application/pdf');
      assert.equal(Number(head.headers.get('content-length')),contents.length);
      assert.equal(head.headers.get('access-control-allow-origin'),'*');
      assert.equal((await fetch(fileURL,{headers:{'If-None-Match':head.headers.get('etag')}})).status,304);
      const full = await fetch(fileURL);
      assert.deepEqual(Buffer.from(await full.arrayBuffer()),contents);
      const suffix = await fetch(fileURL,{headers:{Range:'bytes=-9'}});
      assert.equal(suffix.status,206);
      assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),contents.subarray(-9));
      assert.equal((await fetch(fileURL,{headers:{Range:'bytes=999999999-'}})).status,416);
      assert.equal((await fetch(endpointURL + 'path=October/new.pdf')).status,404);
      assert.equal((await fetch(endpointURL + 'path=../other')).status,400);
      assert.equal((await fetch(fileURL,{method:'DELETE'})).status,405);
    } finally {
      if (server.listening) await new Promise(resolve=>server.close(resolve));
      await database().end();
      await db.end();
      try {await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');}
      finally {await admin.end();}
    }
  });
