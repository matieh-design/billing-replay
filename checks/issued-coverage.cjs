'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {scenario,modify,R}=require('./scenario.cjs');
test('annual advance invoices require continuous contract coverage, including when the total matches',()=>{
  const s=scenario('2024-04',{annual:true}), half=R.iso(R.addMonth(R.day(s.first),6));
  function check(parts){
    const bundle=modify(s,d=>{
      const base=d.stripe_invoice_lines.find(l=>l.product_id==='prod_platform');
      d.stripe_invoice_lines=d.stripe_invoice_lines.filter(l=>l!==base);
      parts.forEach(([from,to,amount],i)=>d.stripe_invoice_lines.push({...base,id:'part-'+i,period_start:from,period_end:to,amount:String(amount),unit_amount_decimal:String(amount)}));
      d['verified/source_counts'].find(r=>r.source==='stripe_invoice_lines').expected_rows=d.stripe_invoice_lines.length;
    });
    const model=R.snapshot(bundle);R.assertGood(model);return model.report;
  }
  const part=s.fee/2;
  const exact=check([[s.first,half,part],[half,s.through,part]]).rows.find(r=>r.type==='Platform');
  assert.equal(exact.diff,0);assert.equal(exact.held,false);
  assert.equal(exact.earned,s.days*100);
  for(const parts of [
    [[s.first,s.middle,s.fee]],
    [[s.first,half,part],[R.iso(R.day(half)+1),s.through,part]],
    [[s.first,R.iso(R.day(half)+1),part],[half,s.through,part]],
    [[s.first,s.through,0],[s.first,s.middle,s.fee]]
  ]){
    const report=check(parts), row=report.rows.find(r=>r.type==='Platform');
    assert.equal(row.actual,row.expected);assert.equal(row.status,'Review coverage');
    assert.ok(row.held);assert.equal(row.diff,null);
    assert.ok(!R.exportsFor(report).billing.some(line=>line[0]===row.id));
  }
});

test('credit-note evidence is limited to the issued original customer, line and service window',()=>{
  const s=scenario(), creditAmount=125;
  const withCredit=(status,late=false)=>modify(s,d=>{
    const source=d.stripe_invoice_lines.find(l=>l.product_id==='prod_workflow_run');
    const id='qa-credit', date=s.next,stamp=date+'T12:00:00Z';
    d.stripe_credit_notes.push({id,number:id,invoice_id:source.invoice_id,customer_id:s.stripeId,status,created:stamp,voided_at:status==='void'?stamp:'',currency:'usd',amount:creditAmount.toString()});
    d.stripe_credit_note_lines.push({id:'qa-credit-line',credit_note_id:id,invoice_line_item_id:source.id,amount:creditAmount.toString(),service_start:s.first,service_end_exclusive:late?R.iso(R.day(s.next)+1):s.next});
    if(status==='issued'){
      const original=d.netsuite_gl_detail.filter(l=>l['External Source ID']===source.invoice_id);
      for(const l of original)d.netsuite_gl_detail.push({...l,'Internal ID':id,'Document Number':id,'External Source ID':id,Debit:Number(l.Credit)?'1.25':'0',Credit:Number(l.Debit)?'1.25':'0'});
    }
    for(const count of d['verified/source_counts'])count.expected_rows=d[count.source].length;
  });
  const issued=R.snapshot(withCredit('issued')), voided=R.snapshot(withCredit('void'));
  R.assertGood(issued);R.assertGood(voided);
  const row=r=>r.report.rows.find(x=>x.type==='Usage');
  assert.equal(row(issued).actual,s.issuedUsage-creditAmount);assert.equal(row(voided).actual,s.issuedUsage);
  assert.equal(row(R.snapshot(withCredit('issued',true))).status,'Review coverage');
});
