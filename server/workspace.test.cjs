'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes, createHash} = require('node:crypto');
const {Client} = require('pg');
const workspace = require('../api/workspace.ts').default;
const blob = require('../api/blob.ts').default;
const {database,parseWrite} = require('./storage.ts');
const {migrate} = require('../db/migrate.cjs');

async function invoke(handler,method,url,body,{origin='https://billing.example',media='application/json'}={}) {
  const req = {method,url,body,headers:{host:'billing.example',origin,'content-type':media}};
  const headers = {};
  const res = {setHeader(name,value){headers[name.toLowerCase()]=value;},end(data){this.data=data;}};
  await handler(req,res);
  return {status:res.statusCode,headers,data:Buffer.isBuffer(res.data)?res.data:JSON.parse(res.data)};
}
test('public workspace and evidence still reject cross-origin writes',async ()=>{
  for (const origin of ['https://elsewhere.example','null']) {
    assert.equal((await invoke(workspace,'POST','/api/workspace',{}, {origin})).status,403);
    assert.equal((await invoke(blob,'PUT','/api/blob',Buffer.alloc(1),{origin})).status,403);
  }
  assert.equal((await invoke(workspace,'GET','/api/workspace?store=invalid')).status,400);
  assert.equal((await invoke(blob,'GET','/api/blob?hash=invalid')).status,400);
});
test('rejects malformed versions, unknown stores, duplicate changes and oversized values',()=>{
  const change={store:'reviews',key:'one',value:{reviewer:'Controller'}};
  for (const invalid of [
    {version:-1,changes:[change]}, {version:0,changes:[{...change,store:'other'}]},
    {version:1,changes:[change,change]}, {version:1,changes:[{...change,delete:true}]},
    {version:1,changes:[{...change,value:'x'.repeat(2*1024*1024)}]}
  ]) assert.throws(()=>parseWrite(invalid));
});
test('anonymous Postgres reads, atomic writes, bounded results and immutable evidence uploads',
  {skip:!process.env.TEST_DATABASE_URL},async ()=>{
    const admin = new Client({connectionString:process.env.TEST_DATABASE_URL});
    const schema = 'br_test_' + randomBytes(12).toString('hex');
    const testUrl = new URL(process.env.TEST_DATABASE_URL);
    testUrl.searchParams.set('options','-c search_path='+schema);
    process.env.DATABASE_URL=testUrl.href;
    const db=database();
    await admin.connect();
    try {
      await admin.query('CREATE SCHEMA '+schema);
      const migrationClient=await db.connect();
      try { await migrate(migrationClient); await migrate(migrationClient); }
      finally { migrationClient.release(); }
      const get=params=>invoke(workspace,'GET','/api/workspace?'+params);
      const commit=(version,changes)=>invoke(workspace,'POST','/api/workspace',{version,changes});
      const empty = await get('store=periods');
      assert.equal(empty.status,200);
      assert.deepEqual(empty.data.entries,[]);
      const initial=empty.data.version;
      const transaction=prefix=>[{store:'reviews',key:prefix,value:{reviewer:prefix}},{store:'settings',key:'who',value:prefix}];
      const races=await Promise.all(['A','B'].map(prefix=>commit(initial,transaction(prefix))));
      assert.deepEqual(races.map(r=>r.status).sort(),[200,409]);
      const shared=(await get('store=reviews&store=settings')).data;
      assert.equal(shared.entries.length,2);
      const winner=shared.entries.find(e=>e.store==='reviews').key;
      assert.equal(shared.entries.find(e=>e.store==='settings').value,winner);
      assert.equal((await get('store=reviews&version='+initial)).status,409);
      assert.equal((await get('store=intake&key=missing')).data.version,shared.version);

      const many=Array.from({length:135},(_,i)=>({store:'imports',key:String(i),value:{i}}));
      const inserted=await commit(shared.version,many);
      assert.equal(inserted.status,200);
      const page=(await get('store=imports&keysOnly=1')).data;
      assert.equal(page.entries.length,100);
      assert.ok(page.entries.every(e=>!Object.hasOwn(e,'value')));
      const more=(await get('store=imports&keysOnly=1&version='+page.version+'&cursor='+page.next)).data;
      assert.equal(more.next,null);
      assert.equal(new Set([...page.entries,...more.entries].map(e=>e.key)).size,135);
      const removed=await commit(page.version,[{store:'reviews',key:winner,delete:true}]);
      assert.equal(removed.status,200);
      assert.deepEqual((await get('store=reviews')).data.entries,[]);
      assert.equal((await get('store=imports&version='+page.version+'&cursor='+page.next)).status,409);

      const contents=Buffer.from([0,255,1,0,5,200,127]);
      const hash=createHash('sha256').update(contents).digest('hex');
      const address='/api/blob?hash='+hash, options={media:'application/octet-stream'};
      assert.equal((await invoke(blob,'PUT',address,Buffer.from('different'),options)).status,400);
      for(let i=0;i<2;i++) assert.equal((await invoke(blob,'PUT',address,contents,options)).status,200);
      assert.deepEqual((await invoke(blob,'GET',address)).data,contents);
    } finally {
      await db.end();
      try { await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE'); }
      finally { await admin.end(); }
    }
  });
