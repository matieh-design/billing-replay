'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{webcrypto}=require('node:crypto');
const source=name=>fs.readFileSync(path.join(__dirname,'..','app',name+'.js'),'utf8');
const seed={files:{'verified/run.json':'{"month":"2026-10"}'},hashes:{}};
function database(){
  return {version:0,rows:new Map([['periods',new Map([['2026-10',{month:'2026-10',revision:'packaged',bundle:seed}]])]]),chunks:new Map(),readChunks:[]};
}
function browser(db,protocol='https:'){
  async function fetch(url,options={}){
    const {method='GET',body}=options,u=new URL(url,'https://test.invalid'),q=u.searchParams;
    const respond=(data,status=200)=>new Response(JSON.stringify(data),{status});
    assert.equal(options.credentials,'omit');
    if(u.pathname==='/api/blob'){
      const hash=q.get('hash');
      if(method==='PUT'){
        const bytes=new Uint8Array(body);
        assert.ok(bytes.byteLength<=512*1024);db.chunks.set(hash,bytes);
        return respond({});
      }
      db.readChunks.push(hash);return new Response(db.chunks.get(hash));
    }
    if(u.pathname!=='/api/workspace')throw Error('Unexpected API call '+u.pathname);
    if(method==='POST'){
      const {version,changes}=JSON.parse(body);
      if(version!==db.version)return respond({},409);
      for(const {store,key,value} of changes){
        if(!db.rows.has(store))db.rows.set(store,new Map());
        db.rows.get(store).set(key,value);
      }
      return respond({version:++db.version});
    }
    if(q.has('version')&&Number(q.get('version'))!==db.version)return respond({},409);
    const store=q.get('store'),rows=[...(db.rows.get(store)||[])].filter(([key])=>!q.has('key')||q.get('key')===key);
    const start=Number(q.get('cursor')||0),batch=rows.slice(start,start+2);
    const entries=batch.map(([key,value])=>q.has('keysOnly')?{store,key}:{store,key,value});
    return respond({version:db.version,entries,next:start+2<rows.length?String(start+2):null});
  }
  const context=vm.createContext({Replay:{},location:{protocol},Map,File,Blob,TextEncoder,URLSearchParams,
    crypto:webcrypto,fetch,sessionStorage:{
      getItem(k){return this[k];},setItem(k,v){this[k]=v;}
    }});
  const store=fs.readFileSync(path.join(__dirname,'..','app','hosted-store.ts'),'utf8');
  vm.runInContext(require('esbuild').transformSync(store,{loader:'ts',format:'iife'}).code,context);
  vm.runInContext(source('workspace-store'),context);
  context.Replay.setPublishedSeed({month:'2026-10',revision:'packaged',bundle:seed,conf:{month:'2026-10'},label:'QA period'});
  return context.Replay;
}

test('independent browsers open the shared demo and exchange byte-exact PDF evidence without signing in',async()=>{
  const db=database(),a=browser(db),b=browser(db);
  assert.equal((await a.workspace()).record.revision,'packaged');
  const bytes=new Uint8Array(850000).fill(65);bytes[600000]=95;
  const signed=new File([bytes],'Signed amendment.pdf',{type:'application/pdf',lastModified:12345});
  await a.intakeFile({hash:'doc',file:signed,parts:new Map([['signed',signed]]),source:'A'.repeat(250000)},'2026-10','packaged');
  assert.ok(db.chunks.size>=3,'PDF pieces and the large record live in the blob store');
  const [record]=(await b.workspace()).intake;
  assert.equal(record.file.name,'Signed amendment.pdf');
  assert.equal(record.file.type,'application/pdf');
  assert.equal(record.file.lastModified,12345);
  const url=new URL(b.hostedStore.evidenceURL(record.file,3),'https://test.invalid');
  const params=new URLSearchParams(url.hash.slice(1)),chunks=params.get('chunks').split(',');
  assert.equal(url.pathname,'/evidence');assert.equal(params.get('page'),'3');
  assert.ok(chunks.every(hash=>!db.readChunks.includes(hash)),'opening workspace does not download PDFs');
  assert.deepEqual(new Uint8Array(await (await b.hostedStore.readBytes({chunks,size:record.file.size})).arrayBuffer()),bytes);
  assert.deepEqual(new Uint8Array(await record.file.arrayBuffer()),bytes);
  assert.equal(record.parts.get('signed').size,850000);
  assert.equal(record.source.length,250000);
  await a.choosePeriod('2026-12');
  assert.equal(b.hostedStore.preferredPeriod(),undefined);
});

test('competing writes are atomic and paginated reads return all records',async()=>{
  const db=database(),a=browser(db).hostedStore,b=browser(db).hostedStore;
  const write=(client,key,value)=>client.transaction(['settings'],'readwrite',table=>table('settings').put(value,key));
  await write(a,'shared','initial');
  await assert.rejects(()=>a.transaction(['settings'],'readwrite',async table=>{
    assert.equal(await table('settings').get('shared'),'initial');
    await write(b,'shared','winner');
    table('settings').put('stale','shared');table('settings').put('never saved','extra');
  }),error=>error.status===409);
  assert.equal(db.rows.get('settings').get('shared'),'winner');
  assert.equal(db.rows.get('settings').has('extra'),false);
  for(const key of ['second','third','fourth'])await write(a,key,key);
  assert.deepEqual([...await a.transaction(['settings'],'readonly',t=>t('settings').getAllKeys())],['shared','second','third','fourth']);
});
test('local files keep the offline storage adapter',()=>{
  assert.equal(browser(database(),'file:').hostedStore,undefined);
});
