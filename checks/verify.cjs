'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scenario,modify,R}=require('./scenario.cjs');

test('signed allowance and rate determine expected billing and revenue on each independently generated period',()=>{
  for(const month of ['2024-02','2025-04','2025-07']){
    for(const options of [{rate:0.17,invoiceRate:0.31},{rate:0.43,invoiceRate:0.11},{rate:0.08,invoiceRate:0.08}]){
      const s=scenario(month,options), {report}=R.snapshot(s.bundle), delta=s.expectedUsage-s.issuedUsage;
      assert.equal(report.globalHold,false);
      assert.equal(report.rows.length,2);
      const usage=report.rows.find(r=>r.type==='Usage'), platform=report.rows.find(r=>r.type==='Platform');
      assert.deepEqual([usage.allowance,usage.units,usage.expected,usage.actual,usage.rev],[s.included,s.days*s.dailyUnits,s.expectedUsage,s.issuedUsage,delta]);
      assert.equal(platform.expected,s.fee);
      assert.equal(platform.earned,s.days*100);
      assert.equal(report.totals.revenue,delta);
      assert.deepEqual([report.totals.under,report.totals.over],[Math.max(delta,0),Math.max(-delta,0)]);
      const entries=report.entries.filter(e=>e.finding===usage.id);
      assert.equal(entries.length,delta?1:0);
      if(delta) {
        assert.deepEqual([entries[0].amount,entries[0].debit,entries[0].credit],delta>0?[delta,'1150','4010']:[-delta,'4010','1150']);
        assert.equal(usage.revenueSupport.recordedBasis.kind,'rate');
        const billed=R.exportsFor(report).billing.find(line=>line[0]===usage.id);
        assert.equal(billed[4],delta>0?'Supplemental invoice':'Linked credit note');
      }
      const actions=R.recommendationCSV(report);
      assert.deepEqual(actions[0],['Finding','Evidence','Next step']);
      assert.ok(actions.slice(1).every(row=>row.length===3&&row.every(text=>text.trim())));
    }
  }
});

test('unmapped runs are excluded from financial proposals and retained for investigation',()=>{
  const s=scenario(), after=modify(s,d=>{
    for(const b of d.usage_batch_controls){
      const known=d.product_usage.find(r=>r.batch_id===b.batch_id);
      d.product_usage.push({...known,record_id:'extra-'+b.batch_id,product_account_id:'unknown-owner',units:'7'});
      b.distinct_active_record_count='2'; b.active_units_total=String(Number(b.active_units_total)+7);
    }
  });
  const report=R.snapshot(after).report;
  assert.equal(report.globalHold,false);
  assert.equal(report.workspaceCases[0].units,s.days*7);
  assert.deepEqual(report.entries,R.snapshot(s.bundle).report.entries);
  assert.ok(R.exportsFor(report).findings.some(r=>r[0]==='unknown-owner'&&r[3]==='Product Operations'));
});

test('source controls catch broken ledger legs, plan links, meter totals, file hashes and register dates',()=>{
  const s=scenario();
  for(const corrupt of [
    d=>{d.netsuite_gl_detail.find(l=>l['External Source ID'] && l['Account Number']==='1150')['Account Number']='2200';},
    d=>{d.netsuite_revenue_plan_detail[0]['Journal Internal ID']='unknown';},
    d=>{d.product_usage[0].units='9001';},
    (d,b)=>{b.hashes[Object.keys(b.hashes)[0]]='bad';},
    d=>{d.contract_register[1].effective_from=s.first;},
    d=>{d.stripe_invoices[0].total='1';},
    d=>{d.netsuite_gl_detail[0]['Customer Internal ID']='another-id';}
  ]){
    const report=R.snapshot(modify(s,corrupt)).report;
    assert.equal(report.globalHold,true); assert.equal(report.entries.length,0);
  }
  const cloned=modify(s,d=>d.product_usage.push({...d.product_usage[0]}));
  assert.deepEqual(R.snapshot(cloned).report.totals,R.snapshot(s.bundle).report.totals);
});

test('effective-dated history reprices the correct days and overlapping ownership blocks all entries',()=>{
  const s=scenario();
  const split=overlap=>modify(s,d=>{
    const [owner]=d.product_account_mapping;
    owner.effective_to=s.middle;
    d.product_account_mapping.push({...owner,effective_from:overlap?s.first:s.middle,effective_to:''});
    d['verified/source_counts'].find(row=>row.source==='product_account_mapping').expected_rows=2;
  });
  assert.equal(R.snapshot(split(false)).report.globalHold,false);
  assert.equal(R.snapshot(split(true)).report.globalHold,true);
  const expired=modify(s,d=>{
    for(const table of [d.contract_register,d['verified/terms']])table[1].effective_to=R.iso(R.day(s.middle)+1);
  });
  const usage=R.snapshot(expired).report.rows.find(r=>r.type==='Usage');
  assert.deepEqual(usage.revenueSupport.allowanceTerms.map(w=>w.days),[15,1,14]);
});

test('a late invoice and a fully accrued service month may require different corrections',()=>{
  const s=scenario(), revised=modify(s,d=>{
    for(const l of d.netsuite_gl_detail.filter(l=>l['Internal ID']==='usage-accrual')){
      l[Number(l.Debit)?'Debit':'Credit']=(s.expectedUsage/100).toFixed(2);
    }
  });
  const report=R.snapshot(revised).report, usage=report.rows.find(r=>r.type==='Usage');
  assert.equal(usage.rev,0);assert.notEqual(usage.diff,0);
  assert.ok(!report.entries.some(e=>e.finding===usage.id));
  assert.equal(usage.revenueSupport.recordedBasis,undefined);
});

test('CSV quoting and clock/currency precision are stable across imports',()=>{
  assert.equal(R.roundRatio(5,2),3);assert.equal(R.roundRatio(-5,2),-3);
  assert.deepEqual(R.parseCSV('id,value\r\na,"x,y"\r\n'),[['id','value'],['a','x,y']]);
  assert.throws(()=>R.parseCSV('"x"y'));assert.throws(()=>R.timestamp('2020-01-01T01:00:00'));
  const s=scenario();s.bundle.files['stripe_invoices.csv']='wrong\n';assert.throws(()=>R.snapshot(s.bundle),/column/);
});

test('workbook template contains only spreadsheet styles and empty sheet scaffolding',async()=>{
  require('../app/journal-template.js');
  const allowed=new Set(Object.keys(globalThis.JournalTemplate.styles));
  const zip=await require('../app/vendor/jszip.min.js').loadAsync(globalThis.JournalTemplate.bytes,{base64:true});
  const expected=[
    '[Content_Types].xml','_rels/.rels','xl/_rels/workbook.xml.rels','xl/workbook.xml','xl/styles.xml',
    'xl/sharedStrings.xml','xl/theme/theme1.xml','xl/worksheets/sheet1.xml','xl/worksheets/sheet2.xml'
  ];
  assert.deepEqual(Object.keys(zip.files).sort(),expected.sort());
  const shared=await zip.file('xl/sharedStrings.xml').async('string');
  assert.doesNotMatch(shared,/<(?:\w+:)?si[\s>]/);
  for(const sheet of expected.filter(file=>file.startsWith('xl/worksheets/'))){
    const xml=await zip.file(sheet).async('string');
    assert.doesNotMatch(xml,/<(?:\w+:)?(?:f|hyperlink|drawing)\b/);
    const values=Array.from(xml.matchAll(/<(?:\w+:)?(?:v|t)(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?(?:v|t)>/g),m=>m[1]);
    assert.deepEqual(new Set(values),allowed);
  }
});

test('only an approved concession known by cutoff reduces the earned amount',()=>{
  const s=scenario('2025-04',{rate:0.15,invoiceRate:0.15});
  const bundle=modify(s,d=>{
    for(const [i,type,known] of [[1,'approved',s.last],[2,'requested',s.last],[3,'approved',R.iso(R.day(s.next)+3)]]){
      d['verified/decisions'].push({account_id:s.accountId,service_month:s.month,type,amount_usd:'1.21',message:'test-note-'+i,
        page:1,known_at:known+'T13:00:00Z',note:'Synthetic decision for testing the cutoff'});
    }
  });
  const usage=R.snapshot(bundle).report.rows.find(r=>r.type==='Usage');
  assert.equal(usage.expected,s.expectedUsage-121);assert.equal(usage.revenueSupport.concession,121);
  assert.equal(usage.revenueSupport.recordedBasis.kind,'concession');
});

test('a supplemental bill is held when a late meter correction lacks a valid source count',()=>{
  const s=scenario(), wrong=modify(s,d=>{
    const original=d.product_usage[0];
    d.product_usage.push({...original,record_id:'replacement-event',replaces_record_id:original.record_id,units:'7'});
  });
  assert.ok(R.snapshot(wrong).report.globalHold);
  const corrected=modify(s,d=>{
    const original=d.product_usage[0];
    d.product_usage.push({...original,record_id:'replacement-event',replaces_record_id:original.record_id,units:'7'});
    d.usage_batch_controls[0].active_units_total='7';
  });
  const report=R.snapshot(corrected).report;
  assert.equal(report.globalHold,false);
  const usage=report.rows.find(r=>r.type==='Usage');
  assert.equal(usage.units,s.days*s.dailyUnits+7-s.dailyUnits);
  assert.ok(!usage.refs.find(r=>r.table==='product_usage').ids.includes(R.read(s.bundle).product_usage[0].record_id));
});

test('annual advance coverage and monthly earned revenue respect the contract dates independently',()=>{
  const s=scenario('2025-04',{annual:true,revisedAllowance:null}), start=R.iso(R.addMonth(R.day(s.first),-1));
  const bundle=modify(s,d=>{
    for(const table of [d.contract_register,d['verified/terms']]){
      table[0].effective_from=start;table[0].effective_to=R.iso(R.addMonth(R.day(start),12));
    }
    const p=d.stripe_invoice_lines.find(l=>l.product_id==='prod_platform');
    p.period_start=start;p.period_end=R.iso(R.addMonth(R.day(start),12));
    const invoice=d.stripe_invoices.find(h=>h.id===p.invoice_id);
    invoice.finalized_at=start+'T00:00:00Z';
    d.netsuite_opening_balances.find(l=>l['Account Number']==='2200')['Credit Balance']=((s.fee-(R.day(s.first)-R.day(start))*100)/100).toFixed(2);
    d.netsuite_gl_detail=d.netsuite_gl_detail.filter(l=>l['External Source ID']!==invoice.id);
    d['verified/source_counts'].find(c=>c.source==='netsuite_gl_detail').expected_rows=d.netsuite_gl_detail.length;
  });
  const view=R.snapshot(bundle);R.assertGood(view);
  const platform=view.report.rows.find(r=>r.type==='Platform');
  assert.equal(platform.actual,platform.expected);assert.equal(platform.diff,0);
  assert.equal(platform.earned,s.days*100);
  assert.ok(!view.report.entries.some(e=>e.finding===platform.id));
});
