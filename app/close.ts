import { ref, provenance, replayInputs, type SourceBundle, type SourceRow, type SourceTables } from './input.ts';
import { prepareForClose } from './controls.ts';
import { day, iso, addMonth, integer, cents, rate, roundRatio, sum, usd, timestamp, scaled } from './units.ts';
import {
  overage, coverageProblem, signedTerms, cadenceReview, platformServiceTerms, platformObligations,
  usageTerms, usageInTerm
} from './contract-terms.ts';

interface RevenueComponent {documentId: string; label: string; amount: number; days: number; basisDays: number; earned: number}
interface PlatformSupport {serviceTerms: ReturnType<typeof platformServiceTerms>; components: RevenueComponent[]; rounding: number}
interface RecordedUsage {
  kind: 'allowance' | 'cutoff' | 'rate' | 'concession'; units: number; allowance: number;
  price: number; concession: number; excessRuns: number; grossCharge: number; amount: number;
}
interface UsageSupport {
  platformFees: {documentId: string; cadence: string; amount: number; from: string; through: string}[];
  excessRuns: number; grossCharge: number; concession: number; periodDays: number;
  allowanceTerms: ReturnType<typeof usageTerms>['allowanceTerms'];
  originalAllowance?: number; lateRuns?: number; invoiceRates?: number[]; recordedBasis?: RecordedUsage;
}
export interface Finding {
  id: string; accountId: string; ns: string; name: string; type: 'Platform' | 'Usage'; period: string;
  actual: number; gross: number; applied: number; posted: number;
  expected: number|null; earned: number|null; diff: number|null; rev: number|null;
  held: boolean; action: string; owner: string; status?: string;
  notes: string[]; math: [string, string][]; refs: ReturnType<typeof ref>[];
  links: {path: string; page: string|number; label: string}[];
  revenueSupport?: PlatformSupport|UsageSupport; revenueReason?: string;
  units?: number; allowance?: number; price?: number; attributionHold?: boolean;
  usageReview?: string; outsideUsage?: SourceRow[]; conditionalUsage?: {runs: number; amount: number};
  billingDocument?: string;
}
export interface ProposedJournalEntry {
  finding: string; ns: string; customer: string; period: string; description: string;
  debit: string; credit: string; amount: number;
}
interface BalanceRollforward {
  name: string; ns: string; account: string;
  open: number; move: number; adjust: number; close: number; subsequent: number; cutoff: number;
}
interface ServiceFollowup {
  name: string; sf: string; document: string; orig: string[]; invoices: string[];
  expected: number; issued: number; period: string; amount: number; note: string;
}
interface CloseScenario {lostOwner?: string}

const number = (n: number) => n.toLocaleString('en-US');
const each = (from: number,to: number) => Array.from({length:Math.max(0,to-from)},(_,i)=>from+i);
const inside = (d: number,a: number,b: number) => d>=a&&d<b;
const overlaps = (a: number,b: number,c: number,d: number) => a<d&&b>c;
const balance = (x: SourceRow) => cents(x['Debit Balance'])-cents(x['Credit Balance']);

export function calculate(data: SourceTables, bundle: SourceBundle, month: string, cutoff: string, scenarioInfo: CloseScenario={}){
  const c=prepareForClose(data,bundle,month,cutoff), {start,end,period,glmove}=c;
  const rows: Finding[]=[], entries: ProposedJournalEntry[]=[], rollforward: BalanceRollforward[]=[], followups: ServiceFollowup[]=[];
  const globalHold=c.control.some(k=>k.status==='Hold');
  const next=iso(end).slice(0,7);
  function book(row: Finding, description: string, debit: string, credit: string, value: number){
    if(!value||row.held||globalHold)return;
    entries.push({finding:row.id,ns:row.ns,customer:row.name,period:month,description,debit:value>0?debit:credit,credit:value>0?credit:debit,amount:Math.abs(value)});
  }
  for(const a of c.accounts){
    const name=a.AccountName, id=a.AccountId, ns=a.NetSuiteCustomerInternalId__c;
    const {docs,bases,base,valid}=signedTerms(c,bundle,id);
    const amendments=docs.filter(x=>x.document_type==='amendment');
    const platformSchedule=valid?platformObligations(docs,base,start,end):[];
    const serviceTerms=valid?platformServiceTerms(base,amendments,start,end):[];
    const customerGL=c.gl.filter(x=>x['Customer Internal ID']===ns), posted=customerGL.filter(x=>x['Posting Period']===period);
    const prior=c.opening.filter(x=>x['Customer Internal ID']===ns);
    const plans=c.plans.filter(x=>x['Customer Internal ID']===ns);
    const owned=c.maps.filter(x=>x.salesforce_account_id===id&&overlaps(day(x.effective_from),x.effective_to?day(x.effective_to):Infinity,start,end));
    const {metered,units,outsideUsage,usageReview}=usageInTerm(c.grouped.get(id)||[],bases);
    const inv=c.invoices.filter(x=>x.customer_id===a.StripeCustomerId__c), invIds=new Set(inv.map(x=>x.id));
    const linePool=c.lines.filter(x=>invIds.has(x.invoice_id));
    const notes=c.notes.filter(x=>x.customer_id===a.StripeCustomerId__c);
    const decisions=c.decisions.filter(x=>x.account_id===id);
    const booked=(k: string)=>sum(posted.filter(x=>x['Account Number']===k),x=>-glmove(x));
    for(const type of ['Platform','Usage'] as const){
      const platform=type==='Platform',product=platform?'prod_platform':'prod_workflow_run';
      const signedSchedule=platform?platformSchedule:[];
      const schedule=signedSchedule.filter(slot=>slot.amount!==null);
      // Include every issued segment of an advance period, even outside the close month.
      const firstBilled=Math.min(start,...signedSchedule.map(p=>day(p.start))),lastBilled=Math.max(end,...signedSchedule.map(p=>day(p.end)));
      const lines=linePool.filter(x=>x.product_id===product&&overlaps(day(x.period_start),day(x.period_end),firstBilled,lastBilled));
      const allProductLines=new Set(linePool.filter(x=>x.product_id===product).map(x=>x.id));
      const credits=c.creditLines.filter(x=>allProductLines.has(x.invoice_line_item_id)&&overlaps(day(x.service_start),day(x.service_end_exclusive),firstBilled,lastBilled));
      const relatedNotes=notes.filter(x=>credits.some(y=>y.credit_note_id===x.id));
      const applied=sum(credits.filter(x=>c.issued.has(x.credit_note_id)),x=>integer(x.amount));
      const gross=sum(lines,x=>integer(x.amount)-integer(x.discount_amount)),actual=gross-applied;
      const account=platform?'4000':'4010';
      const refs=[ref('salesforce_accounts',[a],'Customer identifiers'),ref('contract_register',docs.map(({terms,...record})=>record),'Signed documents and load dates'),ref('verified/terms',docs.map(x=>x.terms).filter(x=>x.document_id),'Verified contract terms')];
      const links: Finding['links']=docs.map(x=>({path:'contracts/'+x.document_filename,page:x.terms.page||1,label:x.document_id+' · '+(x.terms.clause||'signed terms')}));
      const row: Finding={id:ns+'-'+(platform?'P':'U'),accountId:id,ns,name,type,actual,gross,applied,expected:null,earned:null,posted:booked(account),diff:null,rev:null,held:false,action:'',owner:'Revenue Accounting',notes:[],math:[],refs,links,period:month};
      rows.push(row);
      if(!platform){refs.push(ref('product_account_mapping',owned,'Verified workspace mapping'),ref('product_usage',metered,number(units)+' runs · '+metered.length+' source records'));}
      if(!platform&&usageReview){
        Object.assign(row,{usageReview,outsideUsage});
        row.notes.push(usageReview);
        refs.push(ref('product_usage',outsideUsage,'Meter records outside the signed order dates'));
      }
      refs.push(ref('stripe_invoices',inv.filter(h=>lines.some(l=>l.invoice_id===h.id)),'Invoice headers'),ref('stripe_invoice_lines',lines,'Invoice line amounts and service dates'),ref('netsuite_gl_detail',posted.filter(x=>platform?['4000','2200','1160'].includes(x['Account Number']):['4010','1150'].includes(x['Account Number'])),'Posted accounting evidence'));
      if(credits.length)refs.push(ref('stripe_credit_notes',relatedNotes,'Credit status'),ref('stripe_credit_note_lines',credits,'Original credit allocation'));
      if(platform)refs.push(ref('netsuite_revenue_plan_detail',plans,'Revenue plans'),ref('netsuite_opening_balances',prior,'Opening balances'));
      for(const x of docs.filter(x=>x.document_type==='amendment')){
        const applies=platform?!!x.terms.annual_usd:!!x.terms.allowance_runs;
        if(applies)row.notes.push(x.document_id+' effective '+x.effective_from+'; billing-system load '+(x.billing_loaded_at||'not recorded')+'.');
      }
      if(!valid){row.held=true;row.action='Verify executed terms before recommending a correction.';row.status='Investigate';continue;}
      const first=day(base.effective_from),last=day(base.effective_to), serviceDays=each(Math.max(start,first),Math.min(end,last)),t=base.terms;
      let recordedBasis: RecordedUsage|undefined, basisReason: string|undefined;
      if(platform){
        const components: RevenueComponent[]=[];
        row.revenueSupport={serviceTerms,components,rounding:0};
        const heldSlot=signedSchedule.find(slot=>slot.amount===null);
        if(heldSlot){
          row.held=true;row.status='Investigate';row.owner='Billing Operations';row.action=heldSlot.hold;
          continue;
        }
        row.math.push(['Advance billing periods',schedule.filter(x=>x.kind==='platform').map(x=>x.start+' through '+iso(day(x.end)-1)+' = '+usd(x.amount)).join(' + ')]);
        for(const line of schedule.filter(x=>x.kind==='upgrade'))row.math.push(['Signed catch-up charge',usd(line.amount)+' · amendment § 04']);
        row.expected=sum(schedule,x=>x.amount);
        const annual=cents(t.annual_usd),baseRevenue=roundRatio(annual*serviceDays.length,365);
        components.push({documentId:base.document_id,label:'Base subscription',amount:annual,days:serviceDays.length,basisDays:365,earned:baseRevenue});
        row.earned=baseRevenue;row.math.push(['Base platform revenue',usd(cents(t.annual_usd))+' × '+serviceDays.length+' / 365 = '+usd(baseRevenue)]);
        for(const am of amendments.filter(x=>x.terms.increment_usd)){
          const activeDays=serviceDays.filter(d=>inside(d,day(am.effective_from),day(am.effective_to))).length;
          const termDays=day(am.effective_to)-day(am.effective_from);
          const increment=cents(am.terms.increment_usd),inc=roundRatio(increment*activeDays,termDays);
          components.push({documentId:am.document_id,label:'Signed amendment',amount:increment,days:activeDays,basisDays:termDays,earned:inc});
          row.earned+=inc;row.math.push(['Incremental recognition',usd(cents(am.terms.increment_usd))+' × '+activeDays+' / '+termDays+' days = '+usd(inc)]);
        }
        // Allocate the component's rounding remainder to the final service period.
        if(last<=end&&last>start){
          let final=0;
          for(const comp of components){
            const doc=docs.find(d=>d.document_id===comp.documentId);
            if(!doc)throw Error('Missing signed document for revenue component '+comp.documentId);
            const from=day(doc.effective_from),to=day(doc.effective_to);
            let recognized=0;
            for(let p=day(iso(from).slice(0,7)+'-01');p<start;p=addMonth(p,1)){
              const span=Math.max(0,Math.min(to,addMonth(p,1))-Math.max(from,p));
              recognized+=roundRatio(comp.amount*span,comp.basisDays);
            }
            final+=comp.amount-recognized;
          }
          row.revenueSupport.rounding=final-row.earned;
          if(final!==row.earned)row.math.push(['Final-period rounding',usd(final-row.earned)+' residual from prior monthly component rounding']);
          row.earned=final;
        }
        if(row.posted===baseRevenue&&row.earned!==baseRevenue&&components.length>1&&!row.revenueSupport.rounding){
          row.revenueReason='The ledger matches the base fee before the amendment.';
        }
        for(const am of amendments.filter(x=>x.terms.invoice_change_from)){
          const from=am.terms.invoice_change_from;
          const later=linePool.filter(x=>x.product_id===product&&x.period_start.slice(0,10)===from&&day(from)>=end);
          if(!later.length)continue;
          const finish=Math.max(...later.map(l=>day(l.period_end)));
          const future=signedTerms({...c,start:day(from),end:finish},bundle,id);
          if(!future.valid||cadenceReview(future.docs,future.base,day(from),finish))continue;
          const expected=cents(am.terms.invoice_usd),issued=sum(later,x=>integer(x.amount)-integer(x.discount_amount));
          if(expected===issued)continue;
          const orig=[...new Set(later.map(l=>l.invoice_id))];
          const invoices=orig.map(key=>c.invoiceMap.get(key)?.number||key);
          followups.push({name,sf:id,document:am.document_id,orig,invoices,expected,issued,period:from.slice(0,7),amount:expected-issued,
            note:'Review later platform invoice'+(invoices.length===1?' ':'s ')+invoices.join(', ')+' against '+am.document_id+'. Correct the billing rate and the revenue plan. Final invoice credit '+usd(cents(am.terms.final_credit_usd||'0'))+'. Excluded from '+month+' totals.'});
        }
      } else {
        const {weights,allowanceTerms,allowance,price,multiplePrices}=usageTerms(docs,base,start,end);
        if(multiplePrices){row.held=true;row.action='Verify allocation of the amended overage rate.';row.status='Investigate';continue;}
        const concession=sum(decisions.filter(x=>x.type==='approved'),x=>cents(x.amount_usd));
        row.allowance=allowance;row.units=units;row.price=price;
        const grossCharge=overage(units,allowance,price);
        const platformFees=platformSchedule.some(slot=>slot.hold)||serviceTerms.some(term=>!term.periodVerified)?[]:
          platformSchedule.filter(slot=>slot.kind==='platform'&&slot.amount!==null).map(slot=>({documentId:slot.documentId,cadence:t.cadence,
            amount:slot.recurringFee,from:slot.start,through:iso(day(slot.end)-1)}));
        row.revenueSupport={platformFees,excessRuns:Math.max(0,units-allowance),grossCharge,concession,periodDays:end-start,allowanceTerms};
        row.expected=grossCharge-concession;row.earned=row.expected;
        // A comparison may explain a variance only when its amount reproduces the posting.
        function matchPosting(kind: RecordedUsage['kind'], reason: string, used: number, included: number, unitPrice: number, credit: number){
          if(row.posted===row.earned)return;
          const grossCharge=overage(used,included,unitPrice),amount=grossCharge-credit;
          if(amount!==row.posted)return;
          recordedBasis={kind,units:used,allowance:included,price:unitPrice,concession:credit,
            excessRuns:Math.max(0,used-included),grossCharge,amount};
          basisReason=reason;
        }
        row.math.push(['Included workflow runs','('+[...weights].map(([v,n])=>number(v)+' × '+n).join(' + ')+') / '+(end-start)+' days = '+number(allowance)+' runs, rounded once'],
          ['Service-month usage',number(units)+' verified runs across '+owned.length+' workspace(s)'],
          ['Expected usage charge',number(Math.max(0,units-allowance))+' excess runs × $'+(price===rate(t.rate_usd)?t.rate_usd:String(price/1e6))+' = '+usd(overage(units,allowance,price))]);
        if(concession)row.math.push(['Approved concession','Less '+usd(concession)+' = '+usd(row.expected)]);
        const priorAllowance=roundRatio(integer(t.allowance_runs)*serviceDays.length,end-start);
        if(priorAllowance!==allowance){
          const originalCharge=overage(units,priorAllowance,price);
          row.revenueSupport.originalAllowance=priorAllowance;
          row.math.push(['Replay with original allowance',number(Math.max(0,units-priorAllowance))+' excess runs × $'+(price===rate(t.rate_usd)?t.rate_usd:String(price/1e6))+' = '+usd(originalCharge)+' under original terms']);
          matchPosting('allowance','The accrual matches the allowance in effect before the amendment.',units,priorAllowance,price,concession);
        }
        if(owned.length>1)row.notes.push('Combine '+owned.length+' verified workspaces before applying one allowance.');
        if(priorAllowance!==allowance&&actual===overage(units,priorAllowance,price)-concession)row.notes.push('The finalized invoice matches the original allowance calculation. The amendment is effective for this service month.');
        if(actual!==row.expected&&!lines.length&&row.expected>0)row.notes.push('The supplied Stripe extract is complete through the close cutoff; no finalized invoice was found for this service.');
        for(const dup of c.duplicates.filter(x=>metered.some(y=>y.record_id===x.record_id)&&day(x.service_date)>=start&&day(x.service_date)<end).slice(0,1))row.notes.push('Repeated meter record '+dup.record_id+' excluded; '+number(integer(dup.units))+' runs counted once.');
        const billedAt=lines.length?Math.max(...lines.map(l=>timestamp(c.invoiceMap.get(l.invoice_id)!.finalized_at))):null;
        const late=metered.filter(x=>billedAt&&timestamp(x.ingested_at)>billedAt);
        if(late.length){
          const lateRuns=sum(late,x=>integer(x.units));
          row.revenueSupport.lateRuns=lateRuns;
          row.notes.push(number(lateRuns)+' runs arrived after invoice finalization and before the close cutoff. Latest ingestion '+late.map(x=>x.ingested_at).sort().at(-1)+'.');
          matchPosting('cutoff','The accrual matches usage before the late meter records arrived.',units-lateRuns,allowance,price,concession);
        }
        const invoiceRates=[...new Set(lines.map(x=>scaled(x.unit_amount_decimal,4)))];
        if(invoiceRates.some(value=>value!==price)){
          row.revenueSupport.invoiceRates=invoiceRates;
          const showRate=(value: number)=>'$'+(value/1e6).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
          row.notes.push('Invoice unit price '+invoiceRates.map(showRate).join(', ')+'; signed price '+showRate(price)+' per run.');
          const [billedRate]=invoiceRates;
          if(invoiceRates.length===1&&row.posted===actual)matchPosting('rate','The accrual matches an invoice rate that differs from the signed rate.',units,allowance,billedRate,concession);
        }
        if(concession)matchPosting('concession','The accrual matches usage before the approved concession.',units,allowance,price,0);
        for(const d of decisions){row.notes.push(d.note+' ['+d.message+']');links.push({path:'billing_followups.pdf',page:d.page,label:d.message+' · p. '+d.page});}
        if(decisions.length)refs.push(ref('verified/decisions',decisions,'Approvals and context'));
        if(relatedNotes.length)row.math.push(['Credits on record',relatedNotes.map(x=>x.number+' · '+usd(integer(x.amount))+' · '+x.status).join(' / ')]);
        if(!owned.length||scenarioInfo.lostOwner===id){
          row.held=true; row.attributionHold=true; const orphans=usageInTerm(c.unassigned,bases),orphanUnits=orphans.units;
          row.conditionalUsage={runs:orphanUnits,amount:overage(units+orphanUnits,allowance,price)-overage(units,allowance,price)};
          row.notes.push('Ownership is unverified. Known mapped subtotal '+usd(row.expected)+'. If all '+number(orphanUnits)+' unverified runs belonged here, incremental charge would be '+usd(row.conditionalUsage.amount)+'. Conditional only; Product Operations must establish ownership.');
          refs.push(ref('product_usage',orphans.metered,'Unassigned meter records · conditional only'));
          for(const d of c.decisions.filter(x=>x.type==='unverified'))links.push({path:'billing_followups.pdf',page:d.page,label:d.message+' · ownership'});
          row.expected=null;row.earned=null;row.status='Investigate';row.owner='Product Operations';row.action='Verify workspace ownership before billing or booking.';continue;
        }
      }
      const signedPeriods=platform?schedule:[{kind:'usage',start:iso(Math.max(start,first)),end:iso(Math.min(end,last)),amount:row.expected}];
      const coverage=coverageProblem(signedPeriods,lines,credits.filter(x=>c.issued.has(x.credit_note_id)),platform?null:{start,end});
      if(coverage){
        row.held=true;row.status='Review coverage';row.owner='Billing Operations';row.action=coverage;continue;
      }
      row.diff=row.expected-actual;row.rev=row.earned-row.posted;
      row.math.push(['Actual billing',usd(gross)+' finalized charges − '+usd(applied)+' issued credits = '+usd(actual)],
        ['Billing difference',usd(row.expected)+' expected − '+usd(actual)+' billed = '+usd(row.diff)],
        ['Revenue difference',usd(row.earned)+' earned − '+usd(row.posted)+' booked = '+usd(row.rev)]);
      row.status=globalHold?'On hold':row.diff>0?'Underbilled':row.diff<0?'Overbilled':row.rev?'Adjust books':'Explained';
      row.owner=row.diff?'Billing / Controller':row.rev?'Revenue Accounting':'Revenue Accounting';
      row.action='No billing correction.';
      if(row.diff){
        row.billingDocument=row.diff<0?'Linked credit note':lines.length?'Supplemental invoice':'Initial invoice';
        row.action='Propose '+usd(Math.abs(row.diff))+' '+row.billingDocument.toLowerCase()+' in '+next+'.';
      }
      row.action+=row.rev?' '+(row.rev>0?'Increase':'Reduce')+' '+month+' revenue by '+usd(Math.abs(row.rev))+'.':' No service-month revenue entry.';
      if(row.usageReview){
        if(!globalHold&&!row.diff&&!row.rev)row.status='Review usage';
        row.action+=' '+row.usageReview;
      }
      if(globalHold){row.held=true;row.action='Resolve failed source controls before approval.';}
      if(recordedBasis&&!row.held&&row.revenueSupport&&'excessRuns' in row.revenueSupport){row.revenueSupport.recordedBasis=recordedBasis;row.revenueReason=basisReason;}
      if(platform&&row.rev)row.notes.push('Review the affected revenue plan and retain the original base schedule.');
      if(!platform&&!lines.length&&row.expected===0)row.notes.push('Verified usage is within the included allowance. No usage invoice is due.');
      if(!platform&&row.diff&&row.rev===0&&row.billingDocument)row.notes.push('The usage accrual already records the earned amount. Apply the '+row.billingDocument.toLowerCase()+' to the unbilled usage receivable.');
      if(!platform&&lines.length===0&&row.diff>0)row.notes.push('No finalized usage line covers this service month for the matched Stripe customer.');
      book(row,platform?'Platform recognition':'Usage accrual',platform?'2200':'1150',account,row.rev);
      if(platform){
        const pre=sum(prior.filter(x=>x['Account Number']==='2200'),balance)+sum(posted.filter(x=>x['Account Number']==='2200'),glmove);
        const asset=sum(prior.filter(x=>x['Account Number']==='1160'),balance)+sum(posted.filter(x=>x['Account Number']==='1160'),glmove);
        const target=Math.max(0,pre+asset+row.rev),additional=target-asset;
        if(additional){row.math.push(['Platform contract asset',usd(asset)+' existing; '+usd(target)+' required after recognition; incremental reclass '+usd(additional)]);book(row,'Incremental contract-asset presentation','1160','2200',additional);}
      }
    }
    for(const account of ['1100','1150','1160','2200']){
      const open=sum(prior.filter(x=>x['Account Number']===account),balance),move=sum(posted.filter(x=>x['Account Number']===account),glmove);
      const adjust=sum(entries.filter(e=>e.ns===ns),e=>(e.debit===account?e.amount:0)-(e.credit===account?e.amount:0));
      const subsequent=sum(customerGL.filter(x=>day(x.Date)>=end&&x['Account Number']===account),glmove);
      rollforward.push({name,ns,account,open,move,adjust,close:open+move+adjust,subsequent,cutoff:open+move+adjust+subsequent});
    }
  }
  const confirmed=rows.filter((x): x is Finding & {diff: number; rev: number}=>!x.held&&x.diff!==null&&x.rev!==null);
  const workspaceCases=[...new Set(c.unassigned.map(x=>x.product_account_id))].map(workspace=>{
    const records=c.unassigned.filter(x=>x.product_account_id===workspace);
    return {id:workspace,units:sum(records,x=>integer(x.units)),ids:records.map(x=>x.record_id),
      action:'Product Operations must verify the billing owner and effective dates before allocating these runs. Confirmed charges use verified activity only.'};
  });
  // One ownership investigation per workspace. Customer cards explain conditional exposure.
  const investigations=workspaceCases.length+rows.filter(x=>x.usageReview||x.held&&(!x.attributionHold||workspaceCases.length===0)).length;
  const totals={under:sum(confirmed,x=>Math.max(0,x.diff)),over:sum(confirmed,x=>Math.max(0,-x.diff)),revenue:sum(confirmed,x=>x.rev),unresolved:investigations};
  return {month,cutoff,example:provenance(bundle),rows,totals,entries,workspaceCases,rollforward,followups,controls:c.control,warnings:c.warnings,globalHold,unassigned:c.unassigned,usageStats:{physical:data.product_usage.length,unique:c.usage.length,all:sum(c.usage,x=>integer(x.units)),month:sum(c.monthUsage,x=>integer(x.units)),unknown:sum(c.unassigned,x=>integer(x.units))}};
}
Object.assign(replayInputs, {calculate});
