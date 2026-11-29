'use strict';
(() => {
 const R=globalThis.Replay;
 const cash=n=>n===null||n===undefined?'':(n/100).toFixed(2);
 function exportsFor(result){
   const {rows,month,cutoff,entries,controls,rollforward,followups}=result;
   const findings=[['Finding','Customer','Service month','Owner','Status','Proposed action','Calculation','Explanation','Evidence and source IDs']];
   for(const x of rows){
     findings.push([x.id,x.name,month,x.owner,x.status,x.action,x.math.map(v=>v.join(' = ')).join(' | '),x.notes.join(' | '),[...x.links.map(l=>l.path+' p.'+l.page),...x.refs.filter(r=>r.ids.length).map(r=>r.table+'.csv ['+r.ids.join(', ')+']')].join(' | ')]);
   }
   for(const w of result.workspaceCases){
     findings.push([w.id,'Unassigned workspace',month,'Product Operations','Investigate',w.action,w.units+' metered runs; customer and financial effect unresolved','Excluded from confirmed corrections','product_usage.csv ['+w.ids.join(', ')+']; product_account_mapping.csv ['+w.id+']']);
   }
   const journal=[['Finding','Customer','Posting month','Description','Debit account','Credit account','USD'],...entries.map(e=>[e.finding,e.customer,e.period,e.description,e.debit,e.credit,cash(e.amount)])];
   const control=[['Check','Expected','Observed','Result','Source'],...controls.map(c=>[c.name,c.expected,c.observed,c.status,c.source]),...result.warnings.map(w=>['Duplicate metering','Exclude repeated record IDs',w,'Explained','product_usage.csv'])];
   const balances=[['Customer','NetSuite customer','Account','Opening USD signed Dr','Posted movement','Incremental JEs','Adjusted service month end','Later posted movement through cutoff','Adjusted cutoff balance'],...rollforward.map(b=>[b.name,b.ns,b.account,...[b.open,b.move,b.adjust,b.close,b.subsequent,b.cutoff].map(cash)])];
   const subsequent=[['Customer','Service month','Billing difference USD','Next action'],...followups.map(f=>[f.name,f.period,cash(f.amount),f.note])];
   const billing=[['Finding','Customer','Issue month','Service month','Document','USD','Original invoice or support','Approval'],...rows.filter(r=>!r.held&&r.diff).map(r=>[r.id,r.name,R.iso(R.addMonth(R.day(month+'-01'),1)).slice(0,7),month,r.billingDocument,cash(Math.abs(r.diff)),r.refs.find(x=>x.table==='stripe_invoices')?.ids.join(', ')||r.links.map(l=>l.label).join(', '),'Proposed for Controller approval'])];
   const summary=[['Service month','Evidence cutoff','Underbilling USD','Overbilling USD','Revenue movement USD','Investigations','Source controls'],[month,cutoff,cash(result.totals.under),cash(result.totals.over),cash(result.totals.revenue),result.totals.unresolved,result.globalHold?'HOLD':'Passed']];
   return {summary,findings,billing,journal,controls:control,balances,followups:subsequent};
 }
 R.exportsFor=exportsFor;
})();
