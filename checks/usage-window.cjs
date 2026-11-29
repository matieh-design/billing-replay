'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {scenario,modify,draft,R}=require('./scenario.cjs');
test('issued and draft usage honor inclusive starts and exclusive ends',()=>{
  const s=scenario('2025-04',{revisedAllowance:null});
  for(const [field,bound] of [['effective_from',s.middle],['effective_to',s.middle],['effective_to',s.first]]){
    const bundle=modify(s,d=>{for(const docs of [d.contract_register,d['verified/terms']])docs[0][field]=bound;});
    const close=R.snapshot(bundle), preview=R.snapshot(draft(s,bundle));R.assertGood(close);R.assertGood(preview);
    const issued=close.report.rows.find(r=>r.type==='Usage'), row=preview.draft.rows.find(r=>r.kind==='usage');
    const excludedDays=bound===s.first?s.days:s.days/2;
    for(const charge of [row,issued]){
      assert.equal(charge.outsideUsage.length,excludedDays);
      assert.equal(charge.outsideUsage.some(r=>r.service_date===bound),field==='effective_to');
      assert.equal(charge.expected,bound===s.first?null:Math.round((s.dailyUnits*(s.days-excludedDays)-s.allowance/2)*s.rate*100));
    }
  }
});
