import {keys, sourceRows, replayInputs, type SourceRow, type SourceBundle, type SourceTables} from './input.ts';
import {addMonth, iso, usd, sum, integer, cents, day, timestamp} from './units.ts';

type ControlValue = string | number;
interface Control {
  name: string; expected: ControlValue; observed: ControlValue; source: string;
  status: 'Pass' | 'Hold' | 'Review';
}
type WorkingBundle = SourceBundle & {reviewedAmendments?: unknown};
type ApplyApprovals = (bundle: WorkingBundle, contracts: SourceRow[], terms: Map<string, SourceRow>,
  check: (name: string, expected: ControlValue, observed: ControlValue, source: string, blocking?: boolean) => void) => void;

export function prepare(data: SourceTables,bundle: WorkingBundle,month: string,cutoff: string,commercialOnly=false,platformOnly=false){
  const start=day(month+'-01'),end=addMonth(start,1),asof=timestamp(cutoff);
  const period=new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'}).format(start*86400000);
  const control: Control[]=[], warnings: string[]=[];
  function check(name: string,expected: ControlValue,observed: ControlValue,source: string,blocking=true){
    control.push({name,expected,observed,source,status:expected===observed?'Pass':blocking?'Hold':'Review'});
  }
  const visible=<T extends SourceRow>(rows: T[],field: string)=>rows.filter(x=>timestamp(x[field])<=asof);
  const accounts=data.salesforce_accounts, meter=visible(data.product_usage||[],'ingested_at');
  const active=new Map<string,SourceRow>(), conflicts=new Set<string>(), duplicates: SourceRow[]=[];
  for(const x of meter){
    integer(x.units);if(Number(x.units)<0||x.sku!=='WORKFLOW_RUN')throw Error('Unexpected metering units or SKU on '+x.record_id);
    if(active.has(x.record_id)){
      if(JSON.stringify(active.get(x.record_id))!==JSON.stringify(x))conflicts.add(x.record_id);else duplicates.push(x);
    } else active.set(x.record_id,x);
  }
  check('Meter status or replacement references requiring review',0,meter.filter(x=>!['active','superseded','void'].includes(x.record_status)||(x.replaces_record_id&&!active.has(x.replaces_record_id))).length,'product_usage.csv');
  const replaced=new Set([...active.values()].map(x=>x.replaces_record_id).filter(Boolean));
  const usage=[...active.values()].filter(x=>x.record_status==='active'&&!replaced.has(x.record_id));
  for(const n of data['verified/source_counts'].filter(n=>!commercialOnly||data[n.source]))check(n.source+' export count',integer(n.expected_rows),data[n.source]?.length??'Missing','verified/source_counts.csv and source report');
  const countSources=data['verified/source_counts'].map(x=>x.source);
  for(const name of Object.keys(data).filter(n=>!n.includes('/')&&n!=='product_usage')){
    if(!countSources.includes(name))check('Source count supplied for '+name,'Declared','Missing','verified/source_counts.csv');
  }
  for(const [table,cols] of Object.entries(keys)){
    if(table==='product_usage'||!data[table])continue;
    const all=sourceRows(data[table],cols);
    check(table+' keys',all.length,new Set(all).size,table+'.csv');
  }
  check('Conflicting usage versions',0,conflicts.size,'product_usage.csv');
  const batches=visible(data.usage_batch_controls||[],'extracted_at');
  const byBatch=new Map(batches.map(x=>[x.batch_id,x]));
  const withoutBatch=usage.filter(x=>!byBatch.has(x.batch_id)||x.service_date!==byBatch.get(x.batch_id)?.service_date);
  const meterDays=new Map(withoutBatch.map(x=>[x.service_date.slice(0,10),false]));
  check('Usage rows without a dated source batch',0,withoutBatch.length,'usage_batch_controls.csv');
  if(!platformOnly)check('Service days with source controls',end-start,new Set(batches.filter(x=>day(x.service_date)>=start&&day(x.service_date)<end).map(x=>x.service_date)).size,'usage_batch_controls.csv');
  for(const b of batches){
    const rows=usage.filter(x=>x.batch_id===b.batch_id);
    const expected=integer(b.distinct_active_record_count)+' rows / '+integer(b.active_units_total)+' runs';
    const observed=rows.length+' rows / '+sum(rows,x=>integer(x.units))+' runs';
    check('Meter '+b.service_date,expected,observed,b.batch_id);
    const date=b.service_date.slice(0,10);
    meterDays.set(date,expected===observed&&meterDays.get(date)!==false);
  }
  const maps=visible(data.product_account_mapping||[],'mapping_updated_at');
  const byAccount=new Map(accounts.map(x=>[x.AccountId,x]));
  const byProduct=new Map<string,SourceRow[]>();
  for(const m of maps){
    const history=byProduct.get(m.product_account_id)||[];
    if((m.effective_to&&day(m.effective_to)<=day(m.effective_from))||history.some(p=>(!m.effective_to||p.effective_from<m.effective_to)&&(!p.effective_to||m.effective_from<p.effective_to))){
      check('Workspace assignment periods · '+m.product_account_id,'Distinct nonempty intervals','Invalid or overlapping dates','product_account_mapping.csv');
    }
    history.push(m);byProduct.set(m.product_account_id,history);
  }
  const monthUsage=usage.filter(x=>day(x.service_date)>=start&&day(x.service_date)<end);
  const grouped=new Map<string,SourceRow[]>(), unassigned: SourceRow[]=[];
  for(const x of monthUsage){
    const m=(byProduct.get(x.product_account_id)||[]).find(m=>x.service_date>=m.effective_from&&(!m.effective_to||x.service_date<m.effective_to));
    if(!m||!byAccount.has(m.salesforce_account_id)||x.service_date<m.effective_from||(m.effective_to&&x.service_date>=m.effective_to)){unassigned.push(x);continue;}
    const group=grouped.get(m.salesforce_account_id);
    if(group)group.push(x);
    else grouped.set(m.salesforce_account_id,[x]);
  }
  if(duplicates.length)warnings.push(duplicates.length+' repeated meter row(s) excluded by record ID. '+[...new Set(duplicates.map(x=>x.record_id))].join(', '));
  const contracts=visible(data.contract_register,'signed_at'),terms=new Map(data['verified/terms'].map(x=>[x.document_id,x]));
  if(commercialOnly&&bundle.reviewedAmendments){
    const approvals = replayInputs as typeof replayInputs & {applyDraftApprovals: ApplyApprovals};
    approvals.applyDraftApprovals(bundle,contracts,terms,check);
  }
  check('Contracts without a Salesforce account',0,contracts.filter(x=>!byAccount.has(x.salesforce_account_id)).length,'contract_register.csv and salesforce_accounts.csv');
  check('Blank Salesforce account IDs',0,accounts.filter(a=>!a.AccountId).length,'salesforce_accounts.csv');
  for(const c of contracts){
    const t=terms.get(c.document_id),actual=bundle.hashes['contracts/'+c.document_filename];
    if(t&&(t.effective_from!==c.effective_from||t.effective_to!==c.effective_to))check('Signed dates · '+c.document_id,t.effective_from+' to '+t.effective_to,c.effective_from+' to '+c.effective_to,'verified/terms.csv and signed PDF versus contract_register.csv');
    if(!actual||!t||t.pdf_sha256!==actual)check('Verified signed terms · '+c.document_id,'Matching PDF fingerprint','Missing or changed','verified/terms.csv / '+c.document_filename);
  }
  const decisions=visible(data['verified/decisions']||[],'known_at').filter(x=>x.service_month===month);
  if(commercialOnly)return {start,end,asof,month,period,accounts,control,warnings,duplicates,usage,monthUsage,meterDays,maps,grouped,unassigned,contracts,terms,decisions};
  const gl=visible(data.netsuite_gl_detail,'Created At'),oct=gl.filter(x=>x['Posting Period']===period);
  const opening=data.netsuite_opening_balances.filter(x=>day(x['As Of Date'])===start-1);
  const glmove=(x: SourceRow)=>cents(x.Debit)-cents(x.Credit);
  const journals=new Map<string,number>();
  for(const x of gl){const k=x['Internal ID'];journals.set(k,(journals.get(k)||0)+glmove(x));}
  check('Unbalanced source journals',0,[...journals.values()].filter(v=>v!==0).length,'netsuite_gl_detail.csv · debits less credits');
  const plans=visible(data.netsuite_revenue_plan_detail,'Plan Updated At').filter(x=>x['Posting Period']===period);
  let unmatchedPlans=0;
  for(const x of plans.filter(x=>x['Plan Type']==='Actual'&&cents(x['Recognized Amount']||'0')!==0)){
    const links=oct.filter(y=>y['Internal ID']===x['Journal Internal ID']&&y['Revenue Plan ID']===x['Revenue Plan ID']&&y['Customer Internal ID']===x['Customer Internal ID']&&y['Account Number']==='4000');
    if(!links.length||sum(links,y=>-glmove(y))!==cents(x['Recognized Amount']))unmatchedPlans++;
  }
  check('Recognized plan lines missing a matching posting',0,unmatchedPlans,'netsuite_revenue_plan_detail.csv → netsuite_gl_detail.csv');
  const recognizedPlanByCustomer=new Map<string,number>();
  for(const x of plans)recognizedPlanByCustomer.set(x['Customer Internal ID'],(recognizedPlanByCustomer.get(x['Customer Internal ID'])||0)+cents(x['Recognized Amount']||'0'));
  const invoices=visible(data.stripe_invoices.filter(x=>x.finalized_at),'finalized_at').filter(x=>!['void','draft'].includes(x.status));
  const invoiceMap=new Map(invoices.map(x=>[x.id,x]));
  const lines=data.stripe_invoice_lines.filter(x=>invoiceMap.has(x.invoice_id));
  const notes=visible(data.stripe_credit_notes,'created');
  const noteIds=new Set(notes.map(x=>x.id)),creditLines=data.stripe_credit_note_lines.filter(x=>noteIds.has(x.credit_note_id));
  const issued=new Set(notes.filter(x=>x.status==='issued'||(x.status==='void'&&x.voided_at&&timestamp(x.voided_at)>asof)).map(x=>x.id));
  const orphan=(children: SourceRow[],key: string,parents: Set<string>)=>children.filter(x=>!parents.has(x[key])).length;
  check('Invoice line → header exceptions',0,orphan(data.stripe_invoice_lines,'invoice_id',new Set(data.stripe_invoices.map(x=>x.id))),'stripe_invoice_lines.csv');
  check('Credit line → original invoice line exceptions',0,orphan(data.stripe_credit_note_lines,'invoice_line_item_id',new Set(data.stripe_invoice_lines.map(x=>x.id))),'stripe_credit_note_lines.csv');
  check('Credit line → credit header exceptions',0,orphan(data.stripe_credit_note_lines,'credit_note_id',new Set(data.stripe_credit_notes.map(x=>x.id))),'stripe_credit_note_lines.csv');
  check('Credit → original invoice exceptions',0,orphan(notes,'invoice_id',new Set(data.stripe_invoices.map(x=>x.id))),'stripe_credit_notes.csv');
  const stripeIDs=new Set(accounts.map(x=>x.StripeCustomerId__c)),nsIDs=new Set(accounts.map(x=>x.NetSuiteCustomerInternalId__c));
  check('Unique nonblank Stripe customer mappings',accounts.length,[...stripeIDs].filter(Boolean).length,'salesforce_accounts.csv');check('Unique nonblank ledger customer mappings',accounts.length,[...nsIDs].filter(Boolean).length,'salesforce_accounts.csv');
  check('Invoices without mapped customer',0,orphan(invoices,'customer_id',stripeIDs),'salesforce_accounts.csv → stripe_invoices.csv');
  check('GL without mapped customer',0,orphan(gl,'Customer Internal ID',nsIDs),'salesforce_accounts.csv → netsuite_gl_detail.csv');
  let invoiceFails=0;
  for(const h of invoices){
    const detail=lines.filter(x=>x.invoice_id===h.id);
    if(h.currency!=='usd'||sum(detail,x=>integer(x.amount))!==integer(h.subtotal)||sum(detail,x=>integer(x.discount_amount))!==integer(h.total_discount_amount)||integer(h.subtotal)-integer(h.total_discount_amount)!==integer(h.total))invoiceFails++;
  }
  check('Invoice header-to-line exceptions',0,invoiceFails,'stripe_invoices.csv → stripe_invoice_lines.csv');
  check('Credit header-to-line exceptions',0,notes.filter(h=>h.currency!=='usd'||sum(creditLines.filter(x=>x.credit_note_id===h.id),x=>integer(x.amount))!==integer(h.amount)).length,'stripe_credit_notes.csv → stripe_credit_note_lines.csv');
  for(const a of accounts){
    const ns=a.NetSuiteCustomerInternalId__c;
    const open=opening.filter(x=>x['Customer Internal ID']===ns);
    if(!['1100','1150','1160','2200'].every(k=>open.filter(x=>x['Account Number']===k).length===1))check(a.AccountName+' opening balances',4,open.length+' valid accounts unconfirmed','netsuite_opening_balances.csv');
    const booked=sum(oct.filter(x=>x['Customer Internal ID']===ns&&x['Account Number']==='4000'),y=>-glmove(y));
    if(booked!==(recognizedPlanByCustomer.get(ns)||0))check(a.AccountName+' plan to platform GL',booked,recognizedPlanByCustomer.get(ns)||0,'revenue plan and 4000, cents');
  }
  const startDate=iso(start);
  const currentInvoiceHeaders=invoices.filter(h=>h.finalized_at.slice(0,10)>=startDate);
  // Reconcile both journal legs, customer, and posting period for each issued document.
  const nsForStripe=new Map(accounts.map(a=>[a.StripeCustomerId__c,a.NetSuiteCustomerInternalId__c]));
  const sourceLines=new Map(data.stripe_invoice_lines.map(l=>[l.id,l]));
  function verifyDocument(h: SourceRow,parts: SourceRow[],isCredit: boolean){
    const expected=new Map<string,number>(),observed=new Map<string,number>();
    const amount=isCredit?-integer(h.amount):integer(h.total),shouldPost=!isCredit||issued.has(h.id);
    if(shouldPost){
      expected.set('1100',amount);
      for(const part of parts){
        const original=isCredit?sourceLines.get(part.invoice_line_item_id):part;
        const contra=original?.product_id==='prod_platform'?'2200':original?.product_id==='prod_workflow_run'?'1150':'unknown product';
        const net=isCredit?integer(part.amount):integer(part.amount)-integer(part.discount_amount);
        expected.set(contra,(expected.get(contra)||0)+(isCredit?net:-net));
      }
    }
    const actual=gl.filter(x=>x['External Source ID']===h.id);
    const expectedPeriod=new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'}).format(day((isCredit?h.created:h.finalized_at).slice(0,10))*86400000);
    for(const x of actual){
      const k=x['Account Number'];observed.set(k,(observed.get(k)||0)+glmove(x));
    }
    const errors=[];
    if(actual.some(x=>x['Customer Internal ID']!==nsForStripe.get(h.customer_id)))errors.push('wrong customer');
    if(actual.some(x=>x['Posting Period']!==expectedPeriod))errors.push('wrong posting period');
    if(!shouldPost&&actual.length)errors.push('void credit has posted lines');
    for(const k of new Set([...expected.keys(),...observed.keys()])){
      if((expected.get(k)||0)!==(observed.get(k)||0))errors.push(k+' expected '+usd(expected.get(k)||0)+' / posted '+usd(observed.get(k)||0));
    }
    if(errors.length)check(h.number+' · '+expectedPeriod+' ledger import','Customer, period and signed account amounts tie',errors.join('; '),h.id+' → netsuite_gl_detail.csv');
    return errors.length===0;
  }
  const invoiceImports=currentInvoiceHeaders.filter(h=>!verifyDocument(h,lines.filter(l=>l.invoice_id===h.id),false));
  check('Invoice customer, posting period and both ledger legs',0,invoiceImports.length,'Stripe → NetSuite AR, deferred platform or unbilled usage');
  const creditImports=notes.filter(h=>h.created.slice(0,10)>=startDate).filter(h=>!verifyDocument(h,creditLines.filter(l=>l.credit_note_id===h.id),true));
  check('Credit customer, posting period, both ledger legs and voids',0,creditImports.length,'Credits → NetSuite AR and offset account');
  const invalidCreditLines=creditLines.filter(cl=>{
    const note=notes.find(h=>h.id===cl.credit_note_id),line=data.stripe_invoice_lines.find(l=>l.id===cl.invoice_line_item_id),h=data.stripe_invoices.find(h=>h.id===line?.invoice_id);
    return !note||!h||note.invoice_id!==h.id||note.customer_id!==h.customer_id;
  });
  check('Credits linked to the original customer and invoice',0,invalidCreditLines.length,'stripe_credit_note_lines.csv + original invoice');
  check('Unsupported invoice product lines',0,lines.filter(l=>!['prod_platform','prod_workflow_run'].includes(l.product_id)).length,'stripe_invoice_lines.csv');
  const checks=data['verified/checks'];
  for(const c of checks){
    if(c.rule==='unique_usage')check(c.name,usage.length,new Set(usage.map(x=>x.record_id)).size,c.reference);
    else if(c.rule==='issued_credits')check(c.name,0,notes.filter(x=>x.status==='void'&&x.voided_at&&timestamp(x.voided_at)<=asof&&issued.has(x.id)).length,c.reference);
    else throw Error('Unknown named check '+c.rule+'. Use unique_usage or issued_credits.');
  }
  return {start,end,period,month,asof,data,control,warnings,accounts,usage,monthUsage,meterDays,duplicates,unassigned,grouped,byProduct,maps,gl,oct,glmove,opening,plans,invoices,invoiceMap,lines,notes,issued,creditLines,contracts,terms,decisions};
}

export function prepareForClose(data: SourceTables, bundle: SourceBundle, month: string, cutoff: string) {
  const result = prepare(data, bundle, month, cutoff);
  if (!result.glmove) throw Error('A period close requires ledger records.');
  return result;
}

Object.assign(replayInputs, {prepare});
