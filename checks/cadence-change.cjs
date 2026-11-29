'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {scenario,modify,draft,R}=require('./scenario.cjs');
test('unsupported changes in cadence hold the platform while preserving usage calculations',()=>{
  const s=scenario(), bundle=modify(s,d=>{
    const term=d['verified/terms'][1];
    term.cadence='annual';term.invoice_change_from=s.first;
  });
  const close=R.snapshot(bundle), proposed=R.snapshot(draft(s,bundle));
  const platform=close.report.rows.find(r=>r.type==='Platform');
  assert.match(platform.action,/billing frequency/);assert.equal(platform.held,true);assert.equal(platform.earned,null);
  assert.equal(close.report.rows.find(r=>r.type==='Usage').expected,s.expectedUsage);
  assert.ok(close.report.entries.every(e=>e.finding!==platform.id));
  assert.equal(proposed.draft.rows.find(r=>r.kind==='platform').expected,null);
});
