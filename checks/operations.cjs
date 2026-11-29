'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {scenario,modify,draft,R}=require('./scenario.cjs');
test('compatible usage feeds validate before merge, and signed document history survives updates',()=>{
  const s=scenario(), model=R.snapshot(s.bundle), usage=R.feeds.find(f=>f.id==='usage');
  const patch={files:{},hashes:{},raw:new Map()};
  for(const name of [...usage.tables.map(n=>n+'.csv'),'verified/source_counts.csv','verified/run.json'])patch.files[name]=s.bundle.files[name];
  R.assertGood(R.snapshot(R.replaceFeed(s.bundle,patch,usage)));
  const changed=structuredClone(patch);
  changed.files['verified/run.json']=JSON.stringify({...s.conf,example:true});
  assert.throws(()=>R.replaceFeed(s.bundle,changed,usage),/provenance/);
  delete patch.files['product_usage.csv'];assert.throws(()=>R.replaceFeed(s.bundle,patch,usage),/Missing/);
  assert.throws(()=>R.assertHistory(model,{docs:[]}),/signed|histor/i);
  const mixed=structuredClone(s.bundle);mixed.files['draft_run.json']=JSON.stringify({example:true});
  assert.throws(()=>R.snapshot(mixed),/manifests/);
});
test('a draft has its own source count and corresponding partial data holds',()=>{
  const s=scenario(), bundle=draft(s), view=R.prebill(bundle);
  const usage=view.rows.find(r=>r.kind==='usage');
  assert.equal(view.globalHold,false);assert.equal(usage.expected,s.expectedUsage);
  assert.equal(usage.actual,s.issuedUsage);
  const cfg=JSON.parse(bundle.files['draft_run.json']);cfg.expected_line_count=0;
  bundle.files['draft_run.json']=JSON.stringify(cfg);assert.equal(R.prebill(bundle).gross,null);
});
test('amendment extraction cites the signed page; approval changes the preview within the signed term',()=>{
  const s=scenario(),model=R.snapshot(s.bundle), newFee='71.29', future=R.iso(R.addMonth(R.day(s.next),1)-1);
  const lines=['Amendment ID: AM-UNIT-TERM. Customer: '+s.name+'. Original order: '+s.order+'.',
    'Signed on: '+s.last+'. Effective date: '+s.next+'. The monthly platform fee is USD '+newFee+'. This price expires on '+future+'.'];
  const extraction=R.extractTerms(['Cover',lines.join(' ')],model);
  assert.equal(extraction.quotes.fee.page,2);assert.equal(extraction.found.until,future);
  const item={hash:'signed-change',pageCount:2,extraction};
  const values={...extraction.found,fee:newFee,allowance:'',rate:'',units:'',page:'2',clause:'Fee'};
  const approval=R.calculateChange(model,item,values,[]);
  assert.equal(approval.lines[0].before,s.fee);assert.equal(approval.lines[0].after,R.cents(newFee));
  assert.equal(approval.doc.effective_to,R.iso(R.day(future)+1));
  assert.throws(()=>R.calculateChange(model,item,{...values,page:'3'},[]),/page/);
  assert.throws(()=>R.calculateChange(model,item,{...values,parent:'other'},[]),/signed order/);
  assert.ok(R.extractTerms(['The price is tiered.'],model).complex);
});
