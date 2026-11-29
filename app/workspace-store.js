'use strict';
(() => {
  const R=globalThis.Replay;
  let opening;
  function database(){
    if(!opening)opening=new Promise((resolve,reject)=>{
      const request=indexedDB.open('billing-replay-operations-v1',1);
      request.onupgradeneeded=()=>{
        // Keep the version 1 schema compatible with previously opened copies.
        for(const store of ['periods','reviews','intake','outbox','imports','settings'])request.result.createObjectStore(store);
      };
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(Error('Close other copies of the app to open the workspace database.'));
    });
    return opening;
  }
  const result=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  async function transaction(names,mode,work){
    if(R.hostedStore)return R.hostedStore.transaction(names,mode,work);
    const db=await database(),tx=db.transaction(names,mode);
    const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('The local transaction was cancelled.'));});
    function table(name){
      const store=tx.objectStore(name);
      return {get:key=>result(store.get(key)),getAll:()=>result(store.getAll()),getAllKeys:()=>result(store.getAllKeys()),
        put:(value,key)=>{store.put(value,key);},add:(value,key)=>{store.add(value,key);}};
    }
    try{const value=await work(table);await done;return value;}
    catch(e){try{tx.abort();}catch{}await done.catch(()=>{});throw e;}
  }
  let seed,seedMonth;
  function setPublishedSeed(record){
    seed=record;seedMonth=record.month;R.seed=record;
  }
  async function workspace(month){
    return transaction(['periods','settings','reviews','intake','imports'],'readonly',async table=>{
      const periods=await table('periods').getAllKeys();
      const available=[...new Set([...periods,...(!R.hostedStore&&seed?[seedMonth]:[])])].sort().reverse();
      if(!available.length&&!month)return {record:null,periods:[],reviews:[],intake:[],imports:[],rejectedImports:[]};
      const preferred=R.hostedStore?.preferredPeriod()||await table('settings').get('period');
      const selected=month||(available.includes(preferred)?preferred:null)||(available.includes(seedMonth)?seedMonth:available[0]);
      const [stored,reviews,intake,imports,holds]=await Promise.all([
        table('periods').get(selected),table('reviews').getAll(),table('intake').getAll(),
        table('imports').getAll(),table('settings').get('importHolds')]);
      const record=stored||(!R.hostedStore&&selected===seedMonth?seed:null);
      if(!record)throw Error('Service period is unavailable. Reopen the workspace.');
      for(const review of reviews)review.basis=R.signedBasis(...JSON.parse(review.basis));
      const rejectedImports=(holds||[]).filter(h=>h.month===selected||(!available.includes(h.month)&&h.fromMonth===selected));
      return {record,periods:available,reviews,intake,imports,rejectedImports};
    });
  }
  // Use the previous close only to identify incoming contracts. Every month's books still stand alone.
  async function earlierContracts(periods,month,example){
    const keys=(await periods.getAllKeys()).filter(key=>key<month);
    const candidates=[...new Set([...keys,...(!R.hostedStore&&seedMonth<month?[seedMonth]:[])])].sort().reverse();
    for(const candidate of candidates){
      const previous=await periods.get(candidate)||(!R.hostedStore&&candidate===seedMonth?seed:null);
      if(!previous)throw Error('The prior service period is unavailable. Reload the workspace.');
      if(Boolean(previous.conf?.example)!==Boolean(example))continue;
      const data=R.read(previous.bundle,['contract_register','verified/terms']);
      const cutoff=R.timestamp(previous.conf?.cutoff||JSON.parse(previous.bundle.files['verified/run.json']).cutoff);
      return {docs:data.contract_register.filter(d=>R.timestamp(d.signed_at)<=cutoff),terms:new Map(data['verified/terms'].map(t=>[t.document_id,t]))};
    }
    return null;
  }
  const previousContracts=(month,example)=>transaction(['periods'],'readonly',t=>earlierContracts(t('periods'),month,example));
  async function checkRevision(table,month,revision){
    const stored=await table('periods').get(month);
    if(R.hostedStore&&!stored&&month===seedMonth)throw Error('The initial close is missing from the shared workspace.');
    if((stored?.revision||(month===seedMonth?'packaged':null))!==revision)throw Error('This period changed in another window. Reload the workspace before continuing.');
    return stored;
  }
  async function saveImportHold(hold,revision){
    await transaction(['settings','periods'],'readwrite',async table=>{
      await checkRevision(table,hold.fromMonth,revision);
      const settings=table('settings'),holds=await settings.get('importHolds')||[];
      settings.put([...holds.filter(h=>h.month!==hold.month||h.feedId!==hold.feedId),hold],'importHolds');
    });
  }
  async function commitImport(bundle,model,label,revision,reviewer='',feedId=''){
    R.assertGood(model);
    const month=model.conf.month,at=new Date().toISOString(),id=crypto.randomUUID();
    await transaction(['periods','imports','settings','intake','reviews'],'readwrite',async table=>{
      const old=await checkRevision(table,month,revision);
      const oldConf=old?old.conf:month===seedMonth?seed.conf:null;
      if(model.mode==='draft'&&(old?.mode==='close'||(!old&&month===seedMonth)))throw Error('A close snapshot already exists for this period. Import a draft for a later service period.');
      if(oldConf&&R.timestamp(model.conf.cutoff)<R.timestamp(oldConf.cutoff))throw Error('This snapshot predates the saved cutoff. The later period remains active.');
      const prior=old?R.snapshot(old.bundle):month===seedMonth?R.snapshot(seed.bundle):null;
      R.assertHistory(prior,model);
      const baseline=prior||await earlierContracts(table('periods'),month,model.conf.example);
      const changed=model.docs.filter(d=>{
        const prev=baseline?.docs.find(p=>p.document_id===d.document_id);
        return !prev||R.docBasis(prev,baseline)!==R.docBasis(d,model);
      });
      const changedDocs=changed.map(d=>d.document_id);
      function recordReview(d,name,time){
        const basis=R.docBasis(d,model);
        table('reviews').put({doc:d.document_id,basis,reviewer:name,at:time},JSON.stringify([d.document_id,basis]));
      }
      if(reviewer.trim())for(const doc of changed)recordReview(doc,reviewer.trim(),at);
      table('periods').put({month,revision:id,bundle,label,conf:model.conf,mode:model.mode||'close'},month);
      table('imports').put({month,label,at,cutoff:model.conf.cutoff,controls:model.report.controls.length,example:Boolean(model.conf.example),changedDocs,reviewer,id},id);
      table('settings').put(month,'period');
      const holds=await table('settings').get('importHolds');
      if(holds) table('settings').put(holds.filter(h=>h.month!==month||(feedId&&h.feedId!==feedId)),'importHolds');
      for(const item of await table('intake').getAll()){
        const doc=!item.resolvedAt&&R.resolvedIntake(item,model);
        if(doc){
          table('intake').put({...item,resolvedAt:at,effectiveTo:doc.effective_to},item.hash);
          if(item.approval)recordReview(doc,item.approval.reviewer,item.approval.at);
        }
      }
    });
    R.hostedStore?.rememberPeriod(month);
  }
  function choosePeriod(month){
    if(R.hostedStore){R.hostedStore.rememberPeriod(month);return;}
    return transaction(['settings'],'readwrite',t=>t('settings').put(month,'period'));}
  function saveReview(doc,basis,reviewer,month,revision){
    return transaction(['reviews','periods'],'readwrite',async t=>{
      await checkRevision(t,month,revision);
      t('reviews').put({doc,basis,reviewer,at:new Date().toISOString()},JSON.stringify([doc,basis]));
    });
  }
  function intakeFile(item,month,revision){
    return transaction(['intake','periods'],'readwrite',async t=>{
      await checkRevision(t,month,revision);
      if(await t('intake').get(item.hash))throw Error('This PDF is already in the intake register.');
      t('intake').add(item,item.hash);
    });
  }
  async function approveAmendment(hash,values,reviewer,preview,record,model){
    if(!reviewer.trim())throw Error('Enter the reviewer name.');
    return transaction(['intake','periods'],'readwrite',async t=>{
      await checkRevision(t,record.month,record.revision);
      const store=t('intake'),all=await store.getAll(),item=all.find(i=>i.hash===hash);
      if(!item||item.kind!=='amendment'||item.resolvedAt)throw Error('This intake is no longer open for amendment approval.');
      if(item.approval)throw Error('This amendment is already approved. Reopen its review record.');
      if((item.testSource||item.extraction?.example)&&!model.conf.example)throw Error('Test documents cannot change operational billing terms.');
      const priced=R.calculateChange(model,item,values,all);
      if(JSON.stringify(priced)!==JSON.stringify(preview))throw Error('The bill basis changed during review. Reload and review the updated amounts.');
      const approval={...priced,reviewer:reviewer.trim(),at:new Date().toISOString()};
      store.put({...item,customer:values.customer,effective:values.effective,effectiveTo:approval.doc.effective_to,approval},hash);
      return approval;
    });
  }
  function updateExtraction(hash,info){
    return transaction(['intake'],'readwrite',async t=>{
      const store=t('intake'),item=await store.get(hash);
      if(item&&!item.extraction)store.put({...item,...info},hash);
    });
  }
  Object.assign(R,{setPublishedSeed,workspace,previousContracts,saveImportHold,commitImport,choosePeriod,saveReview,intakeFile,approveAmendment,updateExtraction});
})();
